import http from 'http'
import https from 'https'
import type { AddressInfo, Socket } from 'net'
import axios, { AxiosError } from 'axios'
import { filterM3u8Playlist, type AdFilterStats } from '../../core/m3u8Filter'
import {
  HlsPrefetchManager,
  type CachedSegment,
  type PrefetchFetchError
} from './hlsPrefetchCache'

export { filterM3u8Playlist, type AdFilterStats }

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 全量 HTTP/HTTPS 长连接池复用，显著降低高 RTT 切片源的重复 TCP/TLS 握手开销
const keepAliveHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 32,
  maxFreeSockets: 12,
  timeout: 30000
})

// 采集站视频 CDN 经常使用自签名或证书链不完整的 HTTPS，宽松 TLS 避免代理 502
const looseHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 32,
  maxFreeSockets: 12,
  timeout: 30000
})

export class LocalStreamProxy {
  private server: http.Server | null = null
  private port = 0
  private activeSockets = new Set<Socket>()
  private lastAdStats = new Map<string, AdFilterStats>()
  private prefetchManager = new HlsPrefetchManager({
    maxBytes: 80 * 1024 * 1024,
    prefetchAhead: 4,
    maxConcurrency: 3,
    cooldownMs: 120_000
  })

  async start(): Promise<number> {
    if (this.server) return this.port

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(502, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
          })
        }
        res.end(`Proxy error: ${err?.message || 'unknown'}`)
      })
    })
    this.server.keepAliveTimeout = 15000
    this.server.on('connection', (socket: Socket) => {
      this.activeSockets.add(socket)
      socket.once('close', () => {
        this.activeSockets.delete(socket)
      })
    })

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address() as AddressInfo
        this.port = addr.port
        resolve()
      })
    })
    return this.port
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  buildM3u8ProxyUrl(targetUrl: string, adFilter = true, referer?: string): string {
    const params = new URLSearchParams({
      url: targetUrl,
      adFilter: adFilter ? '1' : '0'
    })
    if (referer) params.set('referer', referer)
    return `${this.getBaseUrl()}/proxy/m3u8?${params.toString()}`
  }

  buildImageProxyUrl(targetUrl: string, referer = 'https://movie.douban.com/'): string {
    if (!targetUrl) return ''
    const params = new URLSearchParams({ url: targetUrl, referer })
    return `${this.getBaseUrl()}/proxy/image?${params.toString()}`
  }

  getLastAdStats(targetUrl: string): AdFilterStats | null {
    return this.lastAdStats.get(targetUrl) || null
  }

  clearPrefetchCache(): void {
    this.prefetchManager.clear()
  }

  /**
   * 同步强停本地流代理：立即强断全部 Keep-Alive 套接字并释放上游连接池，避免退出或覆盖安装时死等阻塞
   */
  forceStop(): void {
    this.prefetchManager.clear()
    keepAliveHttpAgent.destroy()
    looseHttpsAgent.destroy()

    const srv = this.server
    this.server = null
    this.port = 0

    for (const sock of this.activeSockets) {
      try {
        sock.destroy()
      } catch {
        // ignore socket destroy error
      }
    }
    this.activeSockets.clear()

    if (!srv) return
    try {
      srv.closeIdleConnections?.()
      srv.closeAllConnections?.()
      srv.close()
      srv.unref()
    } catch {
      // ignore server close error
    }
  }

  async stop(): Promise<void> {
    const srv = this.server
    if (!srv) {
      this.forceStop()
      return
    }
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      const guard = setTimeout(finish, 200)
      guard.unref()
      try {
        srv.once('close', () => {
          clearTimeout(guard)
          finish()
        })
      } catch {
        clearTimeout(guard)
        finish()
      }
      this.forceStop()
    })
  }

  private async fetchSegmentWithRetry(targetUrl: string, referer: string): Promise<CachedSegment> {
    const baseHeaders: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    }
    if (referer) baseHeaders['Referer'] = referer

    let lastErr: PrefetchFetchError | null = null

    // 最多 3 次尝试（首请求 + 2 次弱网/去 Referer 快速重试），遇 429/503 立即标记限流状态码
    for (let attempt = 0; attempt < 3; attempt++) {
      const reqHeaders = attempt === 1 ? { 'User-Agent': DEFAULT_UA, Accept: '*/*' } : baseHeaders
      try {
        const res = await axios.get<ArrayBuffer>(targetUrl, {
          headers: reqHeaders,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'arraybuffer',
          timeout: 22000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
        const buf = Buffer.from(res.data)
        const contentType = String(res.headers['content-type'] || 'video/mp2t')
        return {
          data: buf,
          contentType,
          status: res.status,
          byteLength: buf.length
        }
      } catch (err) {
        const axErr = err as AxiosError
        const statusCode = axErr?.response?.status
        const wrapped: PrefetchFetchError = new Error(axErr?.message || 'Segment fetch failed')
        wrapped.statusCode = statusCode
        lastErr = wrapped

        if (statusCode === 429 || statusCode === 503) {
          this.prefetchManager.reportHostThrottle(targetUrl)
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)))
            continue
          }
          throw wrapped
        }
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 180 * (attempt + 1)))
        }
      }
    }

    throw lastErr || new Error('Segment fetch failed')
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', '*')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const reqUrl = new URL(req.url || '/', this.getBaseUrl())
    const pathname = reqUrl.pathname

    if (pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, port: this.port, prefetch: this.prefetchManager.getStats() }))
      return
    }

    const targetUrl = reqUrl.searchParams.get('url')
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'text/plain' })
      res.end('Missing url parameter')
      return
    }

    const referer = reqUrl.searchParams.get('referer') || this.inferReferer(targetUrl)
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    }
    if (referer) headers['Referer'] = referer
    if (req.headers.range) headers['Range'] = String(req.headers.range)

    if (pathname === '/proxy/m3u8') {
      const adFilter = reqUrl.searchParams.get('adFilter') !== '0'
      let upstream
      try {
        upstream = await axios.get<string>(targetUrl, {
          headers,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'text',
          timeout: 15000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
      } catch {
        // 部分视频 CDN 拒绝带 Referer 请求，移除 Referer 自动重试一次
        const retryHeaders = { ...headers }
        delete retryHeaders['Referer']
        upstream = await axios.get<string>(targetUrl, {
          headers: retryHeaders,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'text',
          timeout: 15000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
      }
      const finalUrl = (upstream.request?.res?.responseUrl as string) || targetUrl
      const { content, stats, isMaster, segmentUrls } = filterM3u8Playlist(
        String(upstream.data),
        finalUrl,
        {
          adFilter,
          proxyBaseUrl: this.getBaseUrl(),
          referer
        }
      )
      if (!isMaster) {
        this.lastAdStats.set(targetUrl, stats)
        if (segmentUrls.length > 0) {
          this.prefetchManager.registerPlaylist(segmentUrls)
        }
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-CineBox-Ad-Removed': String(stats.removedSegments),
        'X-CineBox-Ad-Seconds': String(stats.removedDurationSec)
      })
      res.end(content)
      return
    }

    // 纯直连 HLS 切片：无 Range 头时走 3 路并发预取 + 80MB LRU 内存缓存，命中 0ms 吐出
    if (pathname === '/proxy/ts' && !req.headers.range) {
      const { segment, fromCache } = await this.prefetchManager.getOrFetchSegment(
        targetUrl,
        referer,
        (u, ref) => this.fetchSegmentWithRetry(u, ref)
      )
      if (res.writableEnded || res.destroyed) return
      res.writeHead(segment.status, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': segment.contentType || 'video/mp2t',
        'Content-Length': String(segment.byteLength),
        'X-CineBox-Prefetch': fromCache ? 'HIT' : 'MISS'
      })
      res.end(segment.data)
      return
    }

    if (pathname === '/proxy/ts' || pathname === '/proxy/key' || pathname === '/proxy/image') {
      let upstream
      try {
        upstream = await axios.get(targetUrl, {
          headers,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'stream',
          timeout: pathname === '/proxy/image' ? 12000 : 25000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
      } catch {
        const retryHeaders = { ...headers }
        delete retryHeaders['Referer']
        upstream = await axios.get(targetUrl, {
          headers: retryHeaders,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'stream',
          timeout: pathname === '/proxy/image' ? 12000 : 25000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
      }

      const outHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*'
      }
      if (upstream.headers['content-type']) {
        outHeaders['Content-Type'] = String(upstream.headers['content-type'])
      } else if (pathname === '/proxy/ts') {
        outHeaders['Content-Type'] = 'video/mp2t'
      }
      if (upstream.headers['content-length']) {
        outHeaders['Content-Length'] = String(upstream.headers['content-length'])
      }
      if (upstream.headers['content-range']) {
        outHeaders['Content-Range'] = String(upstream.headers['content-range'])
      }
      if (pathname === '/proxy/image') {
        outHeaders['Cache-Control'] = 'public, max-age=86400'
      }

      res.writeHead(upstream.status, outHeaders)
      upstream.data.pipe(res)
      req.on('close', () => {
        if (typeof upstream.data.destroy === 'function') {
          upstream.data.destroy()
        }
      })
      return
    }

    res.writeHead(404)
    res.end('Not found')
  }

  private inferReferer(targetUrl: string): string {
    try {
      const u = new URL(targetUrl)
      if (u.hostname.includes('douban')) return 'https://movie.douban.com/'
      return `${u.protocol}//${u.host}/`
    } catch {
      return ''
    }
  }
}

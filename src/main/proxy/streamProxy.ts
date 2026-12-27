import http from 'http'
import https from 'https'
import type { AddressInfo } from 'net'
import axios from 'axios'
import { filterM3u8Playlist, type AdFilterStats } from '../../core/m3u8Filter'

export { filterM3u8Playlist, type AdFilterStats }

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 采集站视频 CDN 经常使用自签名或证书链不完整的 HTTPS，宽松 TLS 避免代理 502
const looseHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true
})

export class LocalStreamProxy {
  private server: http.Server | null = null
  private port = 0
  private lastAdStats = new Map<string, AdFilterStats>()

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

  async stop(): Promise<void> {
    if (!this.server) return
    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve())
    })
    this.server = null
    this.port = 0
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
      res.end(JSON.stringify({ ok: true, port: this.port }))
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
          httpsAgent: looseHttpsAgent,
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
          httpsAgent: looseHttpsAgent,
          responseType: 'text',
          timeout: 15000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
      }
      const finalUrl = (upstream.request?.res?.responseUrl as string) || targetUrl
      const { content, stats, isMaster } = filterM3u8Playlist(String(upstream.data), finalUrl, {
        adFilter,
        proxyBaseUrl: this.getBaseUrl(),
        referer
      })
      if (!isMaster) {
        this.lastAdStats.set(targetUrl, stats)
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

    if (pathname === '/proxy/ts' || pathname === '/proxy/key' || pathname === '/proxy/image') {
      let upstream
      try {
        upstream = await axios.get(targetUrl, {
          headers,
          httpsAgent: looseHttpsAgent,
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
          httpsAgent: looseHttpsAgent,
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

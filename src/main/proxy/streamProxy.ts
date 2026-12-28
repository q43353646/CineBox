import dns from 'dns'
import http from 'http'
import https from 'https'
import type { AddressInfo, Socket } from 'net'
import type { Readable } from 'stream'
import axios, { AxiosError } from 'axios'
import { filterM3u8Playlist, type AdFilterStats } from '../../core/m3u8Filter'
import type { StreamProbeCandidate, StreamProbeResult, StreamRuntimeStats } from '../../shared/types'
import {
  HlsPrefetchManager,
  type CachedSegment,
  type PrefetchFetchError
} from './hlsPrefetchCache'

export { filterM3u8Playlist, type AdFilterStats }

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * IPv4 优先 DNS 解析器：避免国内家庭宽带/双栈网络遇到 IPv6 路由黑洞白等 3~5 秒再回退 IPv4。
 * 若域名仅存在 IPv6 记录则自动兜底回退 IPv6，不破坏纯 IPv6 站点可达性。
 */
const ipv4FirstLookup: NonNullable<http.AgentOptions['lookup']> = (hostname, options, callback) => {
  const opts = typeof options === 'object' && options !== null ? options : {}
  const cb = typeof options === 'function' ? options : callback
  if ((opts as { all?: boolean }).all) {
    dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err || !Array.isArray(addresses)) {
        ;(cb as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(err, [])
        return
      }
      const sorted = [...addresses].sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1))
      ;(cb as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(null, sorted)
    })
    return
  }
  dns.lookup(hostname, { ...opts, all: false, family: 4 }, (err4, addr4, fam4) => {
    if (!err4 && addr4) {
      ;(cb as (e: NodeJS.ErrnoException | null, a: string, f: number) => void)(null, addr4, fam4)
      return
    }
    dns.lookup(
      hostname,
      { ...opts, all: false },
      cb as (e: NodeJS.ErrnoException | null, a: string, f: number) => void
    )
  })
}

// 全量 HTTP/HTTPS 长连接池复用 + IPv4 优先，降低高 RTT 切片源 TCP/TLS 握手开销
const keepAliveHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 40,
  maxFreeSockets: 16,
  timeout: 30000,
  lookup: ipv4FirstLookup
})

// 采集站视频 CDN 经常使用自签名或证书链不完整的 HTTPS，宽松 TLS 避免代理 502
const looseHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 40,
  maxFreeSockets: 16,
  timeout: 30000,
  lookup: ipv4FirstLookup
})

interface MediaChunkEntry {
  data: Buffer
  contentType: string
  contentRange: string
  status: number
}

const MP4_CHUNK_BYTES = 1024 * 1024 // 1MB 分块预读
const MP4_CACHE_MAX_BYTES = 24 * 1024 * 1024

export class LocalStreamProxy {
  private server: http.Server | null = null
  private port = 0
  private activeSockets = new Set<Socket>()
  private lastAdStats = new Map<string, AdFilterStats>()
  private runtimeStats: StreamRuntimeStats = {
    recentKbps: 0,
    lastHost: '',
    lastUpdatedAt: 0,
    sampleSeq: 0
  }
  private prefetchManager = new HlsPrefetchManager({
    maxBytes: 120 * 1024 * 1024,
    prefetchAhead: 6,
    maxConcurrency: 4,
    cooldownMs: 120_000
  })

  // MP4 直链 Range 1MB 分块预读缓存
  private mediaChunkCache = new Map<string, MediaChunkEntry>()
  private mediaChunkBytes = 0
  private mediaInflight = new Map<string, Promise<MediaChunkEntry | null>>()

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
        if (!res.writableEnded) {
          res.end(`Proxy error: ${err?.message || 'unknown'}`)
        }
      })
    })
    this.server.keepAliveTimeout = 25000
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

  buildMediaProxyUrl(targetUrl: string, referer?: string): string {
    const params = new URLSearchParams({ url: targetUrl })
    if (referer) params.set('referer', referer)
    return `${this.getBaseUrl()}/proxy/media?${params.toString()}`
  }

  buildImageProxyUrl(targetUrl: string, referer = 'https://movie.douban.com/'): string {
    if (!targetUrl) return ''
    const params = new URLSearchParams({ url: targetUrl, referer })
    return `${this.getBaseUrl()}/proxy/image?${params.toString()}`
  }

  getLastAdStats(targetUrl: string): AdFilterStats | null {
    return this.lastAdStats.get(targetUrl) || null
  }

  getRuntimeStats(): StreamRuntimeStats {
    return { ...this.runtimeStats }
  }

  private recordThroughput(targetUrl: string, bytes: number, elapsedMs: number): void {
    if (bytes < 24 * 1024 || elapsedMs <= 0) return
    const sec = Math.max(0.02, elapsedMs / 1000)
    const kbps = Math.round(bytes / 1024 / sec)
    let host = ''
    try {
      host = new URL(targetUrl).host.toLowerCase()
    } catch {
      host = ''
    }
    this.runtimeStats = {
      recentKbps: kbps,
      lastHost: host,
      lastUpdatedAt: Date.now(),
      sampleSeq: this.runtimeStats.sampleSeq + 1
    }
  }

  clearPrefetchCache(): void {
    this.prefetchManager.clear()
    this.mediaChunkCache.clear()
    this.mediaChunkBytes = 0
    this.mediaInflight.clear()
  }

  /**
   * 同步强停本地流代理：立即强断全部 Keep-Alive 套接字并释放上游连接池，避免退出或覆盖安装时死等阻塞
   */
  forceStop(): void {
    this.clearPrefetchCache()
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

  /**
   * 轻量后台真流探针：最多只采样前 256KB 或 3.5 秒，精准测出视频 CDN 真实吞吐 (KB/s) 与首包 TTFB。
   */
  async probeStreamUrl(
    rawUrl: string,
    referer?: string,
    timeoutMs = 3500
  ): Promise<{ ok: boolean; ttfbMs: number; kbps: number; sampleHost?: string }> {
    const cleanUrl = String(rawUrl || '').trim()
    if (!/^https?:\/\//i.test(cleanUrl)) {
      return { ok: false, ttfbMs: 0, kbps: 0 }
    }

    const effectiveRef = referer || this.inferReferer(cleanUrl)
    const baseHeaders: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    }
    if (effectiveRef) baseHeaders['Referer'] = effectiveRef

    let sampleUrl = cleanUrl
    const isHls = /\.m3u8(\?|$)/i.test(cleanUrl) || cleanUrl.toLowerCase().includes('m3u8')

    // 若为 HLS，先取 m3u8 并解析出第一个真实切片地址（兼容二级 master playlist）
    if (isHls) {
      try {
        let playlistUrl = cleanUrl
        for (let depth = 0; depth < 2; depth++) {
          const res = await axios.get<string>(playlistUrl, {
            headers: baseHeaders,
            httpAgent: keepAliveHttpAgent,
            httpsAgent: looseHttpsAgent,
            proxy: false,
            responseType: 'text',
            timeout: Math.min(2500, timeoutMs),
            maxRedirects: 4,
            validateStatus: (s) => s >= 200 && s < 400
          })
          const finalUrl = (res.request?.res?.responseUrl as string) || playlistUrl
          const text = String(res.data || '')
          if (!text.includes('#EXTM3U')) return { ok: false, ttfbMs: 0, kbps: 0 }
          const lines = text
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
          if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
            const sub = lines.find((l) => !l.startsWith('#'))
            if (!sub) return { ok: false, ttfbMs: 0, kbps: 0 }
            playlistUrl = new URL(sub, finalUrl).toString()
            continue
          }
          const { segmentUrls } = filterM3u8Playlist(text, finalUrl, { adFilter: true })
          const firstSeg = segmentUrls[0] || lines.find((l) => !l.startsWith('#'))
          if (!firstSeg) return { ok: false, ttfbMs: 0, kbps: 0 }
          sampleUrl = new URL(firstSeg, finalUrl).toString()
          break
        }
      } catch {
        return { ok: false, ttfbMs: 0, kbps: 0 }
      }
    }

    let sampleHost = ''
    try {
      sampleHost = new URL(sampleUrl).host.toLowerCase()
    } catch {
      sampleHost = ''
    }

    const SAMPLE_TARGET_BYTES = 256 * 1024
    const tStart = Date.now()
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await axios.get<Readable>(sampleUrl, {
          headers: { ...baseHeaders, Range: `bytes=0-${SAMPLE_TARGET_BYTES - 1}` },
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'stream',
          timeout: timeoutMs,
          maxRedirects: 4,
          signal: controller.signal,
          validateStatus: (s) => s >= 200 && s < 400
        })

        const stream = res.data
        let firstByteAt = 0
        let totalBytes = 0

        await new Promise<void>((resolve, reject) => {
          const done = () => {
            try {
              stream.destroy()
            } catch {
              // ignore
            }
            resolve()
          }
          stream.on('data', (chunk: Buffer) => {
            if (!firstByteAt) firstByteAt = Date.now()
            totalBytes += chunk.length
            if (totalBytes >= SAMPLE_TARGET_BYTES) {
              done()
            }
          })
          stream.once('end', done)
          stream.once('close', resolve)
          stream.once('error', (e) => {
            if (totalBytes >= 16 * 1024) resolve()
            else reject(e)
          })
        })

        if (totalBytes <= 0) {
          return { ok: false, ttfbMs: 0, kbps: 0, sampleHost }
        }
        const now = Date.now()
        const ttfbMs = Math.max(1, (firstByteAt || now) - tStart)
        const transferMs = Math.max(25, now - (firstByteAt || tStart))
        const effectiveSec = Math.max(0.03, (now - tStart) / 1000)
        const rawKbps = totalBytes / 1024 / Math.max(0.02, transferMs / 1000)
        const overallKbps = totalBytes / 1024 / effectiveSec
        const kbps = Math.round(Math.min(rawKbps, overallKbps * 1.35))
        return { ok: true, ttfbMs, kbps, sampleHost }
      } finally {
        clearTimeout(timer)
      }
    } catch {
      return { ok: false, ttfbMs: 0, kbps: 0, sampleHost }
    }
  }

  /**
   * 低并发（2 路）批量探测前 4 条备选同集直连源，绝不抢占前台正在播放的主流带宽
   */
  async probeCandidates(candidates: StreamProbeCandidate[]): Promise<StreamProbeResult[]> {
    const targets = candidates.slice(0, 4)
    if (targets.length === 0) return []
    const results: StreamProbeResult[] = new Array(targets.length)
    let cursor = 0
    const worker = async () => {
      while (cursor < targets.length) {
        const idx = cursor++
        const c = targets[idx]
        const probed = await this.probeStreamUrl(c.url, c.referer, 3500)
        results[idx] = {
          lineKey: c.lineKey,
          sourceId: c.sourceId,
          ok: probed.ok,
          ttfbMs: probed.ttfbMs,
          kbps: probed.kbps,
          sampleHost: probed.sampleHost
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, targets.length) }, () => worker()))
    return results
  }

  private async fetchSegmentWithRetry(targetUrl: string, referer: string): Promise<CachedSegment> {
    const baseHeaders: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    }
    if (referer) baseHeaders['Referer'] = referer

    let lastErr: PrefetchFetchError | null = null

    for (let attempt = 0; attempt < 3; attempt++) {
      const reqHeaders = attempt === 1 ? { 'User-Agent': DEFAULT_UA, Accept: '*/*' } : baseHeaders
      const t0 = Date.now()
      try {
        const res = await axios.get<ArrayBuffer>(targetUrl, {
          headers: reqHeaders,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'arraybuffer',
          timeout: 18000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
        const buf = Buffer.from(res.data)
        const contentType = String(res.headers['content-type'] || 'video/mp2t')
        this.recordThroughput(targetUrl, buf.length, Date.now() - t0)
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

  /**
   * Cache-MISS 切片边下边吐（Streaming Pass-Through）：
   * 收到上游响应头即刻向播放器转发字节流（消除整片缓冲等待），同时在内存收集并在完成后写入 LRU 缓存。
   */
  private async streamThroughMissSegment(
    targetUrl: string,
    referer: string,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    this.prefetchManager.schedulePrefetchAfter(targetUrl, referer, (u, ref) =>
      this.fetchSegmentWithRetry(u, ref)
    )

    const baseHeaders: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    }
    if (referer) baseHeaders['Referer'] = referer

    const t0 = Date.now()
    let upstream
    try {
      upstream = await axios.get<Readable>(targetUrl, {
        headers: baseHeaders,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: looseHttpsAgent,
        proxy: false,
        responseType: 'stream',
        timeout: 18000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400
      })
    } catch (err) {
      const axErr = err as AxiosError
      const statusCode = axErr?.response?.status
      if (statusCode === 429 || statusCode === 503) {
        this.prefetchManager.reportHostThrottle(targetUrl)
      }
      upstream = await axios.get<Readable>(targetUrl, {
        headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*' },
        httpAgent: keepAliveHttpAgent,
        httpsAgent: looseHttpsAgent,
        proxy: false,
        responseType: 'stream',
        timeout: 18000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400
      })
    }

    if (res.writableEnded || res.destroyed) {
      upstream.data.destroy?.()
      return
    }

    const contentType = String(upstream.headers['content-type'] || 'video/mp2t')
    const outHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': contentType,
      'X-CineBox-Prefetch': 'STREAM-MISS'
    }
    if (upstream.headers['content-length']) {
      outHeaders['Content-Length'] = String(upstream.headers['content-length'])
    }
    res.writeHead(upstream.status, outHeaders)

    const chunks: Buffer[] = []
    let totalBytes = 0
    let clientClosed = false
    const MAX_CAPTURE_BYTES = 20 * 1024 * 1024

    req.once('close', () => {
      if (!res.writableEnded) {
        clientClosed = true
        upstream.data.destroy?.()
      }
    })

    await new Promise<void>((resolve, reject) => {
      upstream.data.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length
        if (totalBytes <= MAX_CAPTURE_BYTES) {
          chunks.push(chunk)
        }
        if (!res.writableEnded && !res.destroyed) {
          res.write(chunk)
        }
      })
      upstream.data.once('end', () => {
        if (!res.writableEnded && !res.destroyed) {
          res.end()
        }
        if (!clientClosed && totalBytes > 0) {
          this.recordThroughput(targetUrl, totalBytes, Date.now() - t0)
          if (totalBytes <= MAX_CAPTURE_BYTES) {
            const fullBuf = Buffer.concat(chunks, totalBytes)
            this.prefetchManager.putExternalSegment(targetUrl, {
              data: fullBuf,
              contentType,
              status: upstream.status,
              byteLength: fullBuf.length
            })
          }
        }
        resolve()
      })
      upstream.data.once('error', (err) => {
        if (clientClosed) {
          resolve()
          return
        }
        if (!res.writableEnded && !res.destroyed) {
          res.destroy(err)
        }
        reject(err)
      })
    })
  }

  private putMediaChunk(key: string, entry: MediaChunkEntry): void {
    if (entry.data.length <= 0 || entry.data.length > 4 * 1024 * 1024) return
    const prev = this.mediaChunkCache.get(key)
    if (prev) {
      this.mediaChunkBytes -= prev.data.length
      this.mediaChunkCache.delete(key)
    }
    this.mediaChunkCache.set(key, entry)
    this.mediaChunkBytes += entry.data.length
    while (this.mediaChunkBytes > MP4_CACHE_MAX_BYTES && this.mediaChunkCache.size > 1) {
      const oldestKey = this.mediaChunkCache.keys().next().value
      if (!oldestKey) break
      const old = this.mediaChunkCache.get(oldestKey)
      this.mediaChunkCache.delete(oldestKey)
      if (old) this.mediaChunkBytes -= old.data.length
    }
  }

  private prefetchMediaChunk(targetUrl: string, referer: string, startByte: number): void {
    const endByte = startByte + MP4_CHUNK_BYTES - 1
    const key = `${targetUrl}::${startByte}-${endByte}`
    if (this.mediaChunkCache.has(key) || this.mediaInflight.has(key)) return

    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*',
      Range: `bytes=${startByte}-${endByte}`
    }
    if (referer) headers['Referer'] = referer

    const p = axios
      .get<ArrayBuffer>(targetUrl, {
        headers,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: looseHttpsAgent,
        proxy: false,
        responseType: 'arraybuffer',
        timeout: 18000,
        maxRedirects: 5,
        validateStatus: (s) => s === 206
      })
      .then((res) => {
        const buf = Buffer.from(res.data)
        const entry: MediaChunkEntry = {
          data: buf,
          contentType: String(res.headers['content-type'] || 'video/mp4'),
          contentRange: String(res.headers['content-range'] || ''),
          status: res.status
        }
        if (entry.contentRange) {
          this.putMediaChunk(key, entry)
          return entry
        }
        return null
      })
      .catch(() => null)
      .finally(() => {
        this.mediaInflight.delete(key)
      })

    this.mediaInflight.set(key, p)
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
      res.end(
        JSON.stringify({
          ok: true,
          port: this.port,
          prefetch: this.prefetchManager.getStats(),
          runtime: this.runtimeStats
        })
      )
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

    // 纯直连 HLS 切片：缓存命中/在途合流走 0ms 吐出；未命中时走边下边吐（零首包阻塞）并同步预取后 6 片
    if (pathname === '/proxy/ts' && !req.headers.range) {
      if (this.prefetchManager.hasCachedOrInflight(targetUrl)) {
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
      await this.streamThroughMissSegment(targetUrl, referer, req, res)
      return
    }

    // MP4 / 直链媒体 Range 块预读命中加速
    if (pathname === '/proxy/media' && req.headers.range) {
      const m = /^bytes=(\d+)-(\d*)$/i.exec(String(req.headers.range).trim())
      if (m) {
        const reqStart = parseInt(m[1], 10)
        const reqEnd = m[2] ? parseInt(m[2], 10) : reqStart + MP4_CHUNK_BYTES - 1
        const alignedKey = `${targetUrl}::${reqStart}-${reqStart + MP4_CHUNK_BYTES - 1}`
        const cachedChunk = this.mediaChunkCache.get(alignedKey)
        if (cachedChunk && reqEnd >= reqStart + MP4_CHUNK_BYTES - 1) {
          this.prefetchMediaChunk(targetUrl, referer, reqStart + MP4_CHUNK_BYTES)
          res.writeHead(cachedChunk.status, {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': cachedChunk.contentType,
            'Content-Range': cachedChunk.contentRange,
            'Content-Length': String(cachedChunk.data.length),
            'Accept-Ranges': 'bytes',
            'X-CineBox-Prefetch': 'MEDIA-HIT'
          })
          res.end(cachedChunk.data)
          return
        }
        const nextStart = m[2] ? reqEnd + 1 : reqStart + MP4_CHUNK_BYTES
        if (!m[2] || reqEnd - reqStart + 1 >= 256 * 1024) {
          this.prefetchMediaChunk(targetUrl, referer, nextStart)
        }
      }
    }

    if (
      pathname === '/proxy/ts' ||
      pathname === '/proxy/media' ||
      pathname === '/proxy/key' ||
      pathname === '/proxy/image'
    ) {
      const t0 = Date.now()
      let upstream
      try {
        upstream = await axios.get<Readable>(targetUrl, {
          headers,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'stream',
          timeout: pathname === '/proxy/image' ? 12000 : 22000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })
      } catch {
        const retryHeaders = { ...headers }
        delete retryHeaders['Referer']
        upstream = await axios.get<Readable>(targetUrl, {
          headers: retryHeaders,
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'stream',
          timeout: pathname === '/proxy/image' ? 12000 : 22000,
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
      } else if (pathname === '/proxy/media') {
        outHeaders['Content-Type'] = 'video/mp4'
      }
      if (upstream.headers['content-length']) {
        outHeaders['Content-Length'] = String(upstream.headers['content-length'])
      }
      if (upstream.headers['content-range']) {
        outHeaders['Content-Range'] = String(upstream.headers['content-range'])
      }
      if (pathname === '/proxy/media') {
        outHeaders['Accept-Ranges'] = 'bytes'
      }
      if (pathname === '/proxy/image') {
        outHeaders['Cache-Control'] = 'public, max-age=86400'
      }

      res.writeHead(upstream.status, outHeaders)
      let streamedBytes = 0
      if (pathname === '/proxy/media' || pathname === '/proxy/ts') {
        upstream.data.on('data', (chunk: Buffer) => {
          streamedBytes += chunk.length
        })
        upstream.data.once('end', () => {
          this.recordThroughput(targetUrl, streamedBytes, Date.now() - t0)
        })
      }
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

import http from 'http'
import https from 'https'
import type { AddressInfo } from 'net'
import axios from 'axios'

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 采集站视频 CDN 经常使用自签名或证书链不完整的 HTTPS，宽松 TLS 避免代理 502
const looseHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true
})

export interface AdFilterStats {
  removedSegments: number
  totalSegments: number
  removedDurationSec: number
}

interface ParsedSegment {
  headerLines: string[]
  uriLine: string
  absUrl: string
  duration: number
  isDiscontinuity: boolean
  host: string
  dirPrefix: string
}

/**
 * 纯函数：解析并智能剥离 m3u8 播放列表中的插播广告切片
 * 规则：
 * 1. 检测 #EXT-X-DISCONTINUITY 将媒体列表拆分为连续区块（block）
 * 2. 计算整条播放列表的主干域名 / 主干路径前缀及总时长
 * 3. 当某区块位于非首尾或属于独立 discontinuity 块，且满足以下任一特征时判定为广告块并剔除：
 *    - 区块域名或路径目录显著偏离主干流，且时长 <= 60s
 *    - 命中明显广告路径关键字（/ad/, /ads/, /advert, /promo, /banner, /commercial）
 *    - 存在多个 discontinuity 块且该块夹在两个主干块之间、总时长 <= 45s、切片数 <= 15 且路径模板与主干不同
 */
export function filterM3u8Playlist(
  content: string,
  baseUrl: string,
  options: { adFilter: boolean; proxyBaseUrl?: string; referer?: string }
): { content: string; stats: AdFilterStats; isMaster: boolean } {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))

  const resolveUrl = (raw: string): string => {
    try {
      return new URL(raw, baseUrl).toString()
    } catch {
      return raw
    }
  }

  const wrapProxy = (targetUrl: string, kind: 'm3u8' | 'ts' | 'key'): string => {
    if (!options.proxyBaseUrl) return targetUrl
    const params = new URLSearchParams({
      url: targetUrl,
      adFilter: options.adFilter ? '1' : '0'
    })
    if (options.referer) params.set('referer', options.referer)
    return `${options.proxyBaseUrl}/proxy/${kind}?${params.toString()}`
  }

  // 主索引（多码率 Master Playlist）：递归重写子 m3u8 地址到代理
  if (isMaster) {
    const out: string[] = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue
      if (line.startsWith('#')) {
        // 处理 #EXT-X-MEDIA 中的 URI="..."
        if (line.includes('URI="')) {
          out.push(
            line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${wrapProxy(resolveUrl(u), 'm3u8')}"`)
          )
        } else {
          out.push(line)
        }
      } else {
        out.push(wrapProxy(resolveUrl(line), 'm3u8'))
      }
    }
    return {
      content: out.join('\n') + '\n',
      stats: { removedSegments: 0, totalSegments: 0, removedDurationSec: 0 },
      isMaster: true
    }
  }

  // 媒体索引（Media Playlist）
  const preamble: string[] = []
  const trailer: string[] = []
  const segments: ParsedSegment[] = []

  let pendingHeaders: string[] = []
  let pendingDuration = 0
  let pendingDiscontinuity = false
  let seenFirstSegment = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('#EXT-X-ENDLIST')) {
      trailer.push(line)
      continue
    }

    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      pendingDiscontinuity = true
      pendingHeaders.push(line)
      continue
    }

    if (line.startsWith('#EXT-X-KEY')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_, u) => {
        return `URI="${wrapProxy(resolveUrl(u), 'key')}"`
      })
      if (!seenFirstSegment) {
        preamble.push(rewritten)
      } else {
        pendingHeaders.push(rewritten)
      }
      continue
    }

    if (line.startsWith('#EXT-X-MAP')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_, u) => {
        return `URI="${wrapProxy(resolveUrl(u), 'ts')}"`
      })
      if (!seenFirstSegment) {
        preamble.push(rewritten)
      } else {
        pendingHeaders.push(rewritten)
      }
      continue
    }

    if (line.startsWith('#EXTINF:')) {
      seenFirstSegment = true
      const m = line.match(/#EXTINF:([0-9.]+)/)
      pendingDuration = m ? parseFloat(m[1]) || 0 : 0
      pendingHeaders.push(line)
      continue
    }

    if (line.startsWith('#')) {
      if (!seenFirstSegment) {
        preamble.push(line)
      } else {
        pendingHeaders.push(line)
      }
      continue
    }

    // 分片 URI 行
    seenFirstSegment = true
    const absUrl = resolveUrl(line)
    let host = ''
    let dirPrefix = ''
    try {
      const u = new URL(absUrl)
      host = u.host
      const idx = u.pathname.lastIndexOf('/')
      dirPrefix = idx >= 0 ? u.pathname.slice(0, idx) : ''
    } catch {
      // ignore
    }

    segments.push({
      headerLines: pendingHeaders,
      uriLine: line,
      absUrl,
      duration: pendingDuration,
      isDiscontinuity: pendingDiscontinuity,
      host,
      dirPrefix
    })
    pendingHeaders = []
    pendingDuration = 0
    pendingDiscontinuity = false
  }

  // 按 discontinuity 分块
  interface Block {
    segments: ParsedSegment[]
    totalDuration: number
    hasDiscontinuityStart: boolean
    dominantKey: string
  }

  const blocks: Block[] = []
  let current: ParsedSegment[] = []
  for (const seg of segments) {
    if (seg.isDiscontinuity && current.length > 0) {
      blocks.push(buildBlock(current))
      current = []
    }
    current.push(seg)
  }
  if (current.length > 0) {
    blocks.push(buildBlock(current))
  }

  function buildBlock(segs: ParsedSegment[]): Block {
    const totalDuration = segs.reduce((acc, s) => acc + s.duration, 0)
    const key = `${segs[0].host}|${segs[0].dirPrefix}`
    return {
      segments: segs,
      totalDuration,
      hasDiscontinuityStart: segs[0].isDiscontinuity,
      dominantKey: key
    }
  }

  // 统计主干 host|dirPrefix（按总时长加权）
  const keyDurations = new Map<string, number>()
  let totalVideoDuration = 0
  for (const b of blocks) {
    totalVideoDuration += b.totalDuration
    keyDurations.set(b.dominantKey, (keyDurations.get(b.dominantKey) || 0) + b.totalDuration)
  }
  let mainKey = ''
  let maxKeyDur = -1
  for (const [k, dur] of keyDurations.entries()) {
    if (dur > maxKeyDur) {
      maxKeyDur = dur
      mainKey = k
    }
  }

  const AD_URL_PATTERN = /(\/ad\/|\/ads\/|\/advert|\/commercial|\/promo\/|guanggao|ad_ts|_ad\.ts)/i

  const isAdBlock = (block: Block, idx: number): boolean => {
    if (!options.adFilter) return false
    if (blocks.length <= 1) {
      return block.segments.every((s) => AD_URL_PATTERN.test(s.absUrl))
    }
    // 明确命中广告路径词
    if (block.segments.some((s) => AD_URL_PATTERN.test(s.absUrl)) && block.totalDuration <= 90) {
      return true
    }
    // 偏离主干域名/目录且时长较短的插播块（采集站最经典的片中/片头博彩广告注入）
    if (
      block.dominantKey !== mainKey &&
      block.totalDuration > 0 &&
      block.totalDuration <= 60 &&
      totalVideoDuration > 180
    ) {
      return true
    }
    // 夹在主干块之间、通过 DISCONTINUITY 切入的极短异构块（同目录但文件名结构突变，如 5~35 秒插播）
    const prevIsMain = idx > 0 && blocks[idx - 1].dominantKey === mainKey
    const nextIsMain = idx < blocks.length - 1 && blocks[idx + 1].dominantKey === mainKey
    if (
      prevIsMain &&
      nextIsMain &&
      block.hasDiscontinuityStart &&
      block.totalDuration > 0 &&
      block.totalDuration <= 40 &&
      block.segments.length <= 15
    ) {
      const mainSeg = blocks[idx - 1].segments[0]?.uriLine || ''
      const curSeg = block.segments[0]?.uriLine || ''
      const mainLen = mainSeg.length
      const curLen = curSeg.length
      if (Math.abs(mainLen - curLen) >= 6) {
        return true
      }
    }
    return false
  }

  let removedSegments = 0
  let removedDurationSec = 0
  const keptBlocks: Block[] = []

  blocks.forEach((b, idx) => {
    if (isAdBlock(b, idx)) {
      removedSegments += b.segments.length
      removedDurationSec += b.totalDuration
    } else {
      keptBlocks.push(b)
    }
  })

  // 防止极端情况下全删空：如果误删了超过 50% 的时长，则自动回退不过滤
  if (totalVideoDuration > 0 && removedDurationSec > totalVideoDuration * 0.5) {
    keptBlocks.length = 0
    keptBlocks.push(...blocks)
    removedSegments = 0
    removedDurationSec = 0
  }

  const outLines: string[] = [...preamble]
  keptBlocks.forEach((b, bIdx) => {
    b.segments.forEach((seg, sIdx) => {
      for (const h of seg.headerLines) {
        // 如果第一块前被删掉了广告，剥离残留首行 DISCONTINUITY
        if (bIdx === 0 && sIdx === 0 && h.startsWith('#EXT-X-DISCONTINUITY')) continue
        outLines.push(h)
      }
      // 分片走直接绝对地址（如无需 Referer）或通过代理（解决防盗链与 CORS）
      const segUrl = options.proxyBaseUrl ? wrapProxy(seg.absUrl, 'ts') : seg.absUrl
      outLines.push(segUrl)
    })
  })
  outLines.push(...trailer)

  return {
    content: outLines.join('\n') + '\n',
    stats: {
      removedSegments,
      totalSegments: segments.length,
      removedDurationSec: Math.round(removedDurationSec)
    },
    isMaster: false
  }
}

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

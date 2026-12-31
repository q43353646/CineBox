import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import https from 'https'
import path from 'path'
import type { AddressInfo, Socket } from 'net'
import type { Readable } from 'stream'
import axios, { AxiosError } from 'axios'
import { filterM3u8Playlist, type AdFilterStats } from '../../core/m3u8Filter'
import type { StreamProbeCandidate, StreamProbeResult, StreamRuntimeStats } from '../../shared/types'
import { DohEdgeRacer } from './dohEdgeRacer'
import {
  HlsPrefetchManager,
  type CachedSegment,
  type PrefetchFetchError
} from './hlsPrefetchCache'
import { parseHlsMasterResolution, parseVideoHeightFromBytes } from '../../shared/videoResolution'
import type { ComicHostBridge } from '../services/comicHostBridge'

export { filterM3u8Playlist, type AdFilterStats }

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const edgeRacer = new DohEdgeRacer()

// 全量 HTTP/HTTPS 长连接池复用 + 异步 DoH 多边缘 IP 竞速直连（首包 0ms 零阻塞）
const keepAliveHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 40,
  maxFreeSockets: 16,
  timeout: 30000,
  lookup: edgeRacer.createLookup(80)
})

// 采集站视频 CDN 经常使用自签名或证书链不完整的 HTTPS，宽松 TLS 避免代理 502
const looseHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 40,
  maxFreeSockets: 16,
  timeout: 30000,
  lookup: edgeRacer.createLookup(443)
})

const MAX_HOST_TOTAL_CONCURRENCY = 6
const LARGE_TS_RANGE_MIN_BYTES = 2 * 1024 * 1024
const LARGE_TS_RANGE_PARTS = 3

interface MediaChunkEntry {
  data: Buffer
  contentType: string
  contentRange: string
  status: number
}

interface ComicImageCacheEntry {
  data: Buffer
  contentType: string
}

interface ComicImageDiskEntry {
  filePath: string
  metaPath: string
  size: number
  contentType: string
}

interface ComicPrefetchItem {
  url: string
  referer?: string
  origin?: string
  ua?: string
  useProxy?: boolean
  proxy?: string
  fast?: boolean
}

interface CoverPrefetchItem {
  url: string
  referer?: string
}

const COMIC_IMG_CACHE_MAX_BYTES = 40 * 1024 * 1024
const COMIC_IMG_DISK_MAX_BYTES = 300 * 1024 * 1024
const COMIC_PREFETCH_CONCURRENCY = 10
const COVER_IMG_CACHE_MAX_BYTES = 32 * 1024 * 1024
const COVER_IMG_DISK_MAX_BYTES = 120 * 1024 * 1024
const COVER_PREFETCH_CONCURRENCY = 10
const comicDirectHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 20, timeout: 15000 })
const comicDirectHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 64,
  maxFreeSockets: 20,
  timeout: 15000
})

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
    maxBytes: 64 * 1024 * 1024,
    maxDiskBytes: 180 * 1024 * 1024,
    prefetchAhead: 6,
    maxConcurrency: 4,
    pauseBurstMaxAhead: 24,
    pauseBurstConcurrency: 2,
    cooldownMs: 120_000
  })

  // 单域名总并发计数与 Range 206 先验能力表（防“假 206 三倍浪费”与 429 限流）
  private hostActiveConns = new Map<string, number>()
  private hostRangeSupport = new Map<string, 'supported' | 'unsupported'>()
  private hostLargeTsObserved = new Set<string>()

  // MP4 直链 Range 1MB 分块预读缓存
  private mediaChunkCache = new Map<string, MediaChunkEntry>()
  private mediaChunkBytes = 0
  private mediaInflight = new Map<string, Promise<MediaChunkEntry | null>>()

  // 漫画图片代理：L1 40MB 内存 LRU + L2 300MB 磁盘 LRU + 请求合流 + 10 路原生预拉
  private comicBridge: ComicHostBridge | null = null
  private comicImgCache = new Map<string, ComicImageCacheEntry>()
  private comicImgCacheBytes = 0
  private comicDiskDir = ''
  private comicDiskIndex = new Map<string, ComicImageDiskEntry>()
  private comicDiskBytes = 0
  private comicImgInflight = new Map<string, Promise<ComicImageCacheEntry | null>>()
  private activeComicPrefetchToken = ''

  // 独立封面高速缓存池：L1 32MB 内存 LRU + L2 120MB 持久化磁盘 LRU + 10 路并发预热（与用户离线目录严格隔离）
  private coverImgCache = new Map<string, ComicImageCacheEntry>()
  private coverImgCacheBytes = 0
  private coverDiskDir = ''
  private coverDiskIndex = new Map<string, ComicImageDiskEntry>()
  private coverDiskBytes = 0
  private coverImgInflight = new Map<string, Promise<ComicImageCacheEntry | null>>()
  private activeCoverPrefetchToken = ''

  // 用户主动离线下载文件伺服根目录（仅 /offline/ 静态路由读取，绝不被临时缓存清理误删）
  private offlineRootDir = ''

  configureOfflineRoot(dir: string): void {
    this.offlineRootDir = dir ? path.resolve(dir) : ''
    if (this.offlineRootDir) {
      try {
        fs.mkdirSync(this.offlineRootDir, { recursive: true })
      } catch {
        // ignore
      }
    }
  }

  attachComicBridge(bridge: ComicHostBridge): void {
    this.comicBridge = bridge
  }

  private comicHashKey(cacheKey: string): string {
    return crypto.createHash('sha1').update(cacheKey).digest('hex')
  }

  private initComicDiskCache(baseDir: string): void {
    const dir = path.join(path.dirname(baseDir), 'comic-img-cache')
    try {
      fs.mkdirSync(dir, { recursive: true })
      this.comicDiskDir = dir
      this.comicDiskIndex.clear()
      this.comicDiskBytes = 0
      const entries: Array<{ hash: string; entry: ComicImageDiskEntry; mtimeMs: number }> = []
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.bin')) continue
        const hash = name.slice(0, -4)
        const filePath = path.join(dir, name)
        const metaPath = path.join(dir, `${hash}.ct`)
        try {
          const st = fs.statSync(filePath)
          if (!st.isFile() || st.size <= 0) continue
          const ct = fs.existsSync(metaPath)
            ? fs.readFileSync(metaPath, 'utf8').trim() || 'image/jpeg'
            : 'image/jpeg'
          entries.push({
            hash,
            entry: { filePath, metaPath, size: st.size, contentType: ct },
            mtimeMs: st.mtimeMs
          })
        } catch {
          // ignore corrupted file
        }
      }
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (const item of entries) {
        this.comicDiskIndex.set(item.hash, item.entry)
        this.comicDiskBytes += item.entry.size
      }
      this.evictComicDiskIfNeeded()
    } catch {
      this.comicDiskDir = ''
    }
  }

  private evictComicDiskIfNeeded(): void {
    while (this.comicDiskBytes > COMIC_IMG_DISK_MAX_BYTES && this.comicDiskIndex.size > 0) {
      const oldestHash = this.comicDiskIndex.keys().next().value
      if (!oldestHash) break
      const oldest = this.comicDiskIndex.get(oldestHash)
      this.comicDiskIndex.delete(oldestHash)
      if (oldest) {
        this.comicDiskBytes = Math.max(0, this.comicDiskBytes - oldest.size)
        fs.unlink(oldest.filePath, () => {})
        fs.unlink(oldest.metaPath, () => {})
      }
    }
  }

  private getComicImageFromCache(key: string): { entry: ComicImageCacheEntry; tier: 'HIT-MEM' | 'HIT-DISK' } | undefined {
    const hit = this.comicImgCache.get(key)
    if (hit) {
      this.comicImgCache.delete(key)
      this.comicImgCache.set(key, hit)
      return { entry: hit, tier: 'HIT-MEM' }
    }
    if (!this.comicDiskDir) return undefined
    const hash = this.comicHashKey(key)
    const diskEntry = this.comicDiskIndex.get(hash)
    if (!diskEntry) return undefined
    try {
      const data = fs.readFileSync(diskEntry.filePath)
      if (data.length === 0) return undefined
      this.comicDiskIndex.delete(hash)
      this.comicDiskIndex.set(hash, diskEntry)
      const entry: ComicImageCacheEntry = { data, contentType: diskEntry.contentType }
      this.putComicImageToMemory(key, entry)
      return { entry, tier: 'HIT-DISK' }
    } catch {
      this.comicDiskIndex.delete(hash)
      this.comicDiskBytes = Math.max(0, this.comicDiskBytes - diskEntry.size)
      return undefined
    }
  }

  private hasComicImageCached(key: string): boolean {
    if (this.comicImgCache.has(key)) return true
    if (!this.comicDiskDir) return false
    return this.comicDiskIndex.has(this.comicHashKey(key))
  }

  private putComicImageToMemory(key: string, entry: ComicImageCacheEntry): void {
    if (entry.data.length > 8 * 1024 * 1024) return
    const old = this.comicImgCache.get(key)
    if (old) {
      this.comicImgCacheBytes -= old.data.length
      this.comicImgCache.delete(key)
    }
    this.comicImgCache.set(key, entry)
    this.comicImgCacheBytes += entry.data.length
    while (this.comicImgCacheBytes > COMIC_IMG_CACHE_MAX_BYTES && this.comicImgCache.size > 0) {
      const oldestKey = this.comicImgCache.keys().next().value
      if (!oldestKey) break
      const oldest = this.comicImgCache.get(oldestKey)
      this.comicImgCache.delete(oldestKey)
      if (oldest) this.comicImgCacheBytes -= oldest.data.length
    }
  }

  private putComicImageToCache(key: string, entry: ComicImageCacheEntry): void {
    this.putComicImageToMemory(key, entry)
    if (!this.comicDiskDir || entry.data.length === 0 || entry.data.length > 12 * 1024 * 1024) return
    const hash = this.comicHashKey(key)
    const filePath = path.join(this.comicDiskDir, `${hash}.bin`)
    const metaPath = path.join(this.comicDiskDir, `${hash}.ct`)
    try {
      const prev = this.comicDiskIndex.get(hash)
      if (prev) {
        this.comicDiskBytes = Math.max(0, this.comicDiskBytes - prev.size)
        this.comicDiskIndex.delete(hash)
      }
      fs.writeFileSync(filePath, entry.data)
      fs.writeFileSync(metaPath, entry.contentType, 'utf8')
      this.comicDiskIndex.set(hash, {
        filePath,
        metaPath,
        size: entry.data.length,
        contentType: entry.contentType
      })
      this.comicDiskBytes += entry.data.length
      this.evictComicDiskIfNeeded()
    } catch {
      // ignore disk write error
    }
  }

  clearComicImageCache(): number {
    const cleared = this.comicImgCacheBytes + this.comicDiskBytes
    this.comicImgCache.clear()
    this.comicImgCacheBytes = 0
    this.activeComicPrefetchToken = ''
    for (const entry of this.comicDiskIndex.values()) {
      try {
        fs.unlinkSync(entry.filePath)
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(entry.metaPath)
      } catch {
        // ignore
      }
    }
    this.comicDiskIndex.clear()
    this.comicDiskBytes = 0
    return cleared
  }

  private async fetchComicImageCoalesced(params: {
    imgUrl: string
    referer?: string
    origin?: string
    ua?: string
    useProxy: boolean
    fast?: boolean
  }): Promise<ComicImageCacheEntry | null> {
    const cacheKey = `${params.useProxy ? 'P' : 'D'}::${params.referer || ''}::${params.imgUrl}`
    const hit = this.getComicImageFromCache(cacheKey)
    if (hit) return hit.entry

    const existing = this.comicImgInflight.get(cacheKey)
    if (existing) return existing

    const task = (async (): Promise<ComicImageCacheEntry | null> => {
      const imgHeaders: Record<string, string> = {
        'User-Agent': params.ua || this.comicBridge?.cookieJar.getUserAgent() || DEFAULT_UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      }
      if (params.referer && params.referer !== 'none') imgHeaders['Referer'] = params.referer
      if (params.origin) imgHeaders['Origin'] = params.origin
      const ck = this.comicBridge?.cookieJar.getCookieHeaderForUrl(params.imgUrl)
      if (ck) imgHeaders['Cookie'] = ck

      let proxyAgent: http.Agent | undefined
      if (params.useProxy && this.comicBridge) {
        const proxyUrl = await this.comicBridge.resolveProxyUrlForComic(true)
        if (proxyUrl) {
          const { HttpsProxyAgent } = await import('https-proxy-agent')
          proxyAgent = new HttpsProxyAgent(proxyUrl, { rejectUnauthorized: false })
        }
      }

      const fetchOnce = async (hdrs: Record<string, string>, timeoutMs: number, freshConn: boolean) =>
        axios.get<ArrayBuffer>(params.imgUrl, {
          headers: freshConn ? { ...hdrs, Connection: 'close' } : hdrs,
          httpAgent: proxyAgent || comicDirectHttpAgent,
          httpsAgent: proxyAgent || comicDirectHttpsAgent,
          proxy: false,
          responseType: 'arraybuffer',
          timeout: timeoutMs,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400
        })

      // 封面快通道（fast=true）采用 4.2s+5s 短超时防堵槽；正文大图采用 6s+12s
      const firstTimeout = params.fast ? 4200 : 6000
      const retryTimeout = params.fast ? 5000 : 12000
      let upstream
      try {
        upstream = await fetchOnce(imgHeaders, firstTimeout, false)
      } catch (err) {
        const status = (err as AxiosError)?.response?.status
        const retryHeaders = { ...imgHeaders }
        if (status === 403 || status === 401 || status === 400) {
          delete retryHeaders['Referer']
          delete retryHeaders['Origin']
        }
        try {
          upstream = await fetchOnce(retryHeaders, retryTimeout, true)
        } catch {
          return null
        }
      }

      const buf = Buffer.from(upstream.data || [])
      if (buf.length === 0) return null
      const ct = String(upstream.headers['content-type'] || 'image/jpeg')
      const entry: ComicImageCacheEntry = { data: buf, contentType: ct }
      this.putComicImageToCache(cacheKey, entry)
      return entry
    })()

    this.comicImgInflight.set(cacheKey, task)
    try {
      return await task
    } finally {
      this.comicImgInflight.delete(cacheKey)
    }
  }

  private scheduleComicPrefetch(token: string, items: ComicPrefetchItem[]): void {
    this.activeComicPrefetchToken = token
    const queue = items
      .filter((it) => it && typeof it.url === 'string' && /^https?:\/\//i.test(it.url))
      .slice(0, 32)
    if (queue.length === 0) return

    let cursor = 0
    const workerCount = Math.min(COMIC_PREFETCH_CONCURRENCY, queue.length)
    for (let w = 0; w < workerCount; w++) {
      void (async () => {
        while (cursor < queue.length) {
          if (this.activeComicPrefetchToken !== token) break
          const item = queue[cursor++]
          const useProxy = Boolean(item.useProxy)
          const cacheKey = `${useProxy ? 'P' : 'D'}::${item.referer || ''}::${item.url}`
          if (this.hasComicImageCached(cacheKey)) continue
          await this.fetchComicImageCoalesced({
            imgUrl: item.url,
            referer: item.referer,
            origin: item.origin,
            ua: item.ua,
            useProxy,
            fast: Boolean(item.fast)
          }).catch(() => null)
        }
      })()
    }
  }

  // ---- 独立影视封面高速缓存池（L1 32MB 内存 + L2 120MB 磁盘 LRU）----

  private initCoverDiskCache(baseDir: string): void {
    const dir = path.join(path.dirname(baseDir), 'cover-img-cache')
    try {
      fs.mkdirSync(dir, { recursive: true })
      this.coverDiskDir = dir
      this.coverDiskIndex.clear()
      this.coverDiskBytes = 0
      const entries: Array<{ hash: string; entry: ComicImageDiskEntry; mtimeMs: number }> = []
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.bin')) continue
        const hash = name.slice(0, -4)
        const filePath = path.join(dir, name)
        const metaPath = path.join(dir, `${hash}.ct`)
        try {
          const st = fs.statSync(filePath)
          if (!st.isFile() || st.size <= 0) continue
          const ct = fs.existsSync(metaPath)
            ? fs.readFileSync(metaPath, 'utf8').trim() || 'image/jpeg'
            : 'image/jpeg'
          entries.push({
            hash,
            entry: { filePath, metaPath, size: st.size, contentType: ct },
            mtimeMs: st.mtimeMs
          })
        } catch {
          // ignore
        }
      }
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (const item of entries) {
        this.coverDiskIndex.set(item.hash, item.entry)
        this.coverDiskBytes += item.entry.size
      }
      this.evictCoverDiskIfNeeded()
    } catch {
      this.coverDiskDir = ''
    }
  }

  private evictCoverDiskIfNeeded(): void {
    while (this.coverDiskBytes > COVER_IMG_DISK_MAX_BYTES && this.coverDiskIndex.size > 0) {
      const oldestKey = this.coverDiskIndex.keys().next().value
      if (!oldestKey) break
      const oldest = this.coverDiskIndex.get(oldestKey)
      this.coverDiskIndex.delete(oldestKey)
      if (oldest) {
        this.coverDiskBytes = Math.max(0, this.coverDiskBytes - oldest.size)
        try { fs.unlinkSync(oldest.filePath) } catch { /* ignore */ }
        try { fs.unlinkSync(oldest.metaPath) } catch { /* ignore */ }
      }
    }
  }

  private putCoverImageMemoryOnly(cacheKey: string, entry: ComicImageCacheEntry): void {
    if (entry.data.length > 6 * 1024 * 1024) return
    const prev = this.coverImgCache.get(cacheKey)
    if (prev) {
      this.coverImgCacheBytes -= prev.data.length
      this.coverImgCache.delete(cacheKey)
    }
    this.coverImgCache.set(cacheKey, entry)
    this.coverImgCacheBytes += entry.data.length
    while (this.coverImgCacheBytes > COVER_IMG_CACHE_MAX_BYTES && this.coverImgCache.size > 1) {
      const oldestKey = this.coverImgCache.keys().next().value
      if (!oldestKey) break
      const oldest = this.coverImgCache.get(oldestKey)
      this.coverImgCache.delete(oldestKey)
      if (oldest) this.coverImgCacheBytes = Math.max(0, this.coverImgCacheBytes - oldest.data.length)
    }
  }

  private getCoverImageFromCache(
    cacheKey: string
  ): { entry: ComicImageCacheEntry; tier: 'HIT-MEM' | 'HIT-DISK' } | null {
    const mem = this.coverImgCache.get(cacheKey)
    if (mem) {
      this.coverImgCache.delete(cacheKey)
      this.coverImgCache.set(cacheKey, mem)
      return { entry: mem, tier: 'HIT-MEM' }
    }
    if (!this.coverDiskDir) return null
    const hash = this.comicHashKey(cacheKey)
    const disk = this.coverDiskIndex.get(hash)
    if (!disk) return null
    try {
      const data = fs.readFileSync(disk.filePath)
      if (data.length === 0) return null
      this.coverDiskIndex.delete(hash)
      this.coverDiskIndex.set(hash, disk)
      const entry: ComicImageCacheEntry = { data, contentType: disk.contentType }
      this.putCoverImageMemoryOnly(cacheKey, entry)
      return { entry, tier: 'HIT-DISK' }
    } catch {
      this.coverDiskIndex.delete(hash)
      this.coverDiskBytes = Math.max(0, this.coverDiskBytes - disk.size)
      return null
    }
  }

  private hasCoverImageCached(cacheKey: string): boolean {
    if (this.coverImgCache.has(cacheKey)) return true
    if (!this.coverDiskDir) return false
    return this.coverDiskIndex.has(this.comicHashKey(cacheKey))
  }

  private putCoverImageToCache(cacheKey: string, entry: ComicImageCacheEntry): void {
    this.putCoverImageMemoryOnly(cacheKey, entry)
    if (!this.coverDiskDir || entry.data.length === 0 || entry.data.length > 8 * 1024 * 1024) return
    const hash = this.comicHashKey(cacheKey)
    const filePath = path.join(this.coverDiskDir, `${hash}.bin`)
    const metaPath = path.join(this.coverDiskDir, `${hash}.ct`)
    try {
      const prev = this.coverDiskIndex.get(hash)
      if (prev) {
        this.coverDiskBytes = Math.max(0, this.coverDiskBytes - prev.size)
        this.coverDiskIndex.delete(hash)
      }
      fs.writeFileSync(filePath, entry.data)
      fs.writeFileSync(metaPath, entry.contentType, 'utf8')
      this.coverDiskIndex.set(hash, {
        filePath,
        metaPath,
        size: entry.data.length,
        contentType: entry.contentType
      })
      this.coverDiskBytes += entry.data.length
      this.evictCoverDiskIfNeeded()
    } catch {
      // ignore
    }
  }

  private buildCoverMirrorCandidates(targetUrl: string): string[] {
    const out = [targetUrl]
    const m = targetUrl.match(/^(https?:\/\/img)([1239])(\.doubanio\.com\/.*)$/i)
    if (m) {
      const altSub = m[2] === '9' ? '2' : m[2] === '2' ? '9' : '2'
      out.push(`${m[1]}${altSub}${m[3]}`)
    }
    return out
  }

  private inferCoverReferer(targetUrl: string, explicit?: string): string {
    if (explicit && explicit !== 'none') {
      // 防止前端历史遗留逻辑对非豆瓣图片硬塞豆瓣 Referer 导致防盗链 403
      if (explicit.includes('douban.com') && !targetUrl.includes('douban')) {
        return ''
      }
      return explicit
    }
    try {
      const u = new URL(targetUrl)
      if (u.hostname.includes('douban')) return 'https://movie.douban.com/'
      return ''
    } catch {
      return ''
    }
  }

  private async fetchCoverImageCoalesced(
    targetUrl: string,
    explicitReferer?: string,
    forceBypassCache = false
  ): Promise<{ entry: ComicImageCacheEntry; tier: 'HIT-MEM' | 'HIT-DISK' | 'MISS' } | null> {
    const ref = this.inferCoverReferer(targetUrl, explicitReferer)
    const cacheKey = `COVER::${ref}::${targetUrl}`
    if (!forceBypassCache) {
      const hit = this.getCoverImageFromCache(cacheKey)
      if (hit) return hit
    }

    const existing = this.coverImgInflight.get(cacheKey)
    if (existing) {
      const res = await existing
      return res ? { entry: res, tier: 'MISS' } : null
    }

    const task = (async (): Promise<ComicImageCacheEntry | null> => {
      const candidates = this.buildCoverMirrorCandidates(targetUrl)
      for (let i = 0; i < candidates.length; i++) {
        const urlToTry = candidates[i]
        const hdrs: Record<string, string> = {
          'User-Agent': DEFAULT_UA,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
        }
        if (ref) hdrs['Referer'] = ref

        const fetchOnce = (h: Record<string, string>, timeoutMs: number, fresh: boolean) =>
          axios.get<ArrayBuffer>(urlToTry, {
            headers: fresh ? { ...h, Connection: 'close' } : h,
            httpAgent: comicDirectHttpAgent,
            httpsAgent: comicDirectHttpsAgent,
            proxy: false,
            responseType: 'arraybuffer',
            timeout: timeoutMs,
            maxRedirects: 5,
            validateStatus: (s) => s >= 200 && s < 400
          })

        try {
          const resp = await fetchOnce(hdrs, 4500, false)
          const buf = Buffer.from(resp.data || [])
          if (buf.length > 0) {
            const ct = String(resp.headers['content-type'] || 'image/jpeg')
            if (!ct.toLowerCase().includes('text/html')) {
              const entry = { data: buf, contentType: ct }
              this.putCoverImageToCache(cacheKey, entry)
              return entry
            }
          }
        } catch (err) {
          const status = (err as AxiosError)?.response?.status
          // 非豆瓣 403/401/400 或连接失败时立即去 Referer 换新连接快重试一次
          if (!urlToTry.includes('douban') || status === 403 || status === 401) {
            const retryHdrs = { ...hdrs }
            delete retryHdrs['Referer']
            try {
              const resp2 = await fetchOnce(retryHdrs, 5200, true)
              const buf2 = Buffer.from(resp2.data || [])
              if (buf2.length > 0) {
                const ct2 = String(resp2.headers['content-type'] || 'image/jpeg')
                if (!ct2.toLowerCase().includes('text/html')) {
                  const entry = { data: buf2, contentType: ct2 }
                  this.putCoverImageToCache(cacheKey, entry)
                  return entry
                }
              }
            } catch {
              // continue to next mirror candidate
            }
          }
        }
      }
      return null
    })()

    this.coverImgInflight.set(cacheKey, task)
    try {
      const entry = await task
      return entry ? { entry, tier: 'MISS' } : null
    } finally {
      this.coverImgInflight.delete(cacheKey)
    }
  }

  private scheduleCoverPrefetch(token: string, items: CoverPrefetchItem[]): void {
    this.activeCoverPrefetchToken = token
    const queue = items
      .filter((it) => it && typeof it.url === 'string' && /^https?:\/\//i.test(it.url))
      .slice(0, 24)
    if (queue.length === 0) return

    let cursor = 0
    const workerCount = Math.min(COVER_PREFETCH_CONCURRENCY, queue.length)
    for (let w = 0; w < workerCount; w++) {
      void (async () => {
        while (cursor < queue.length) {
          if (this.activeCoverPrefetchToken !== token) break
          const item = queue[cursor++]
          const ref = this.inferCoverReferer(item.url, item.referer)
          const cacheKey = `COVER::${ref}::${item.url}`
          if (this.hasCoverImageCached(cacheKey)) continue
          await this.fetchCoverImageCoalesced(item.url, item.referer, false).catch(() => null)
        }
      })()
    }
  }

  configureDiskCache(dir: string, maxDiskBytes = 180 * 1024 * 1024): void {
    this.prefetchManager.configureDiskCache(dir, maxDiskBytes)
    this.initComicDiskCache(dir)
    this.initCoverDiskCache(dir)
  }

  private getHostOf(url: string): string {
    try {
      return new URL(url).host.toLowerCase()
    } catch {
      return ''
    }
  }

  private tryAcquireHostSlots(host: string, count: number): boolean {
    if (!host) return true
    const cur = this.hostActiveConns.get(host) || 0
    if (cur + count > MAX_HOST_TOTAL_CONCURRENCY) return false
    this.hostActiveConns.set(host, cur + count)
    return true
  }

  private releaseHostSlots(host: string, count: number): void {
    if (!host) return
    const next = Math.max(0, (this.hostActiveConns.get(host) || 0) - count)
    if (next === 0) this.hostActiveConns.delete(host)
    else this.hostActiveConns.set(host, next)
  }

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
    edgeRacer.clear()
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
  ): Promise<{ ok: boolean; ttfbMs: number; kbps: number; sampleHost?: string; videoHeight?: number }> {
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
    let masterHeight = 0
    const isHls = /\.m3u8(\?|$)/i.test(cleanUrl) || cleanUrl.toLowerCase().includes('m3u8')

    // 若为 HLS，先取 m3u8 并解析出第一个真实切片地址（兼容二级 master playlist，并顺带解析 RESOLUTION）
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
          const mh = parseHlsMasterResolution(text)
          if (mh > masterHeight) masterHeight = mh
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
        const sampleChunks: Buffer[] = []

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
            const remain = SAMPLE_TARGET_BYTES - totalBytes
            if (remain > 0) {
              sampleChunks.push(chunk.length > remain ? chunk.subarray(0, remain) : chunk)
            }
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
          return { ok: false, ttfbMs: 0, kbps: 0, sampleHost, videoHeight: masterHeight || undefined }
        }
        const now = Date.now()
        const ttfbMs = Math.max(1, (firstByteAt || now) - tStart)
        const transferMs = Math.max(25, now - (firstByteAt || tStart))
        const effectiveSec = Math.max(0.03, (now - tStart) / 1000)
        const rawKbps = totalBytes / 1024 / Math.max(0.02, transferMs / 1000)
        const overallKbps = totalBytes / 1024 / effectiveSec
        const kbps = Math.round(Math.min(rawKbps, overallKbps * 1.35))
        let detectedHeight = masterHeight
        if (sampleChunks.length > 0) {
          const parsedH = parseVideoHeightFromBytes(Buffer.concat(sampleChunks))
          if (parsedH > 0) detectedHeight = parsedH
        }
        return {
          ok: true,
          ttfbMs,
          kbps,
          sampleHost,
          videoHeight: detectedHeight > 0 ? detectedHeight : undefined
        }
      } finally {
        clearTimeout(timer)
      }
    } catch {
      return { ok: false, ttfbMs: 0, kbps: 0, sampleHost, videoHeight: masterHeight || undefined }
    }
  }

  /**
   * 低并发（2 路）批量探测最多 12 条备选同集直连源，顺带解析真实分辨率，绝不抢占前台带宽
   */
  async probeCandidates(candidates: StreamProbeCandidate[]): Promise<StreamProbeResult[]> {
    const targets = candidates.slice(0, 12)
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
          sampleHost: probed.sampleHost,
          videoHeight: probed.videoHeight
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, targets.length) }, () => worker()))
    return results
  }

  /**
   * 大体积 TS 切片（>= 2 MB）先验 206 Range 多线程并发分块拉取：
   * - 仅在域名已观察到大体积切片、未被标记不支持 Range、且满足单域名总并发 <= 6 时触发；
   * - 首片用轻量 Range 探针校验严格 206 与总长度，遇 200 OK 立即标记 unsupported 避免三倍流量浪费；
   * - 遇 429/503 立即退避降级单连接。
   */
  private async tryFetchLargeSegmentRanged(
    targetUrl: string,
    baseHeaders: Record<string, string>
  ): Promise<CachedSegment | null> {
    const host = this.getHostOf(targetUrl)
    if (!host) return null
    if (this.hostRangeSupport.get(host) === 'unsupported') return null
    if (!this.hostLargeTsObserved.has(host)) return null
    if (this.prefetchManager.getHostEffectiveConcurrency(targetUrl) <= 1) return null

    // 先拿总大小并验明支持 Range
    let totalLength = 0
    let contentType = 'video/mp2t'
    try {
      const head = await axios.head(targetUrl, {
        headers: baseHeaders,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: looseHttpsAgent,
        proxy: false,
        timeout: 4500,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400
      })
      const acceptRanges = String(head.headers['accept-ranges'] || '').toLowerCase()
      totalLength = parseInt(String(head.headers['content-length'] || '0'), 10) || 0
      contentType = String(head.headers['content-type'] || 'video/mp2t')
      if (acceptRanges === 'none') {
        this.hostRangeSupport.set(host, 'unsupported')
        return null
      }
      if (totalLength < LARGE_TS_RANGE_MIN_BYTES || totalLength > 20 * 1024 * 1024) {
        return null
      }
    } catch {
      return null
    }

    const parts = Math.min(LARGE_TS_RANGE_PARTS, totalLength >= 4 * 1024 * 1024 ? 3 : 2)
    if (!this.tryAcquireHostSlots(host, parts)) return null

    const t0 = Date.now()
    try {
      const partSize = Math.ceil(totalLength / parts)
      const ranges = Array.from({ length: parts }, (_, i) => {
        const start = i * partSize
        const end = Math.min(totalLength - 1, (i + 1) * partSize - 1)
        return { start, end }
      }).filter((r) => r.start <= r.end)

      // 若该域名尚未确认过 206，先拉首块验 206，确认后再并发拉剩余块，杜绝假 206 三倍下载
      const buffers: Buffer[] = new Array(ranges.length)
      const fetchPart = async (idx: number): Promise<boolean> => {
        const r = ranges[idx]
        const res = await axios.get<ArrayBuffer>(targetUrl, {
          headers: { ...baseHeaders, Range: `bytes=${r.start}-${r.end}` },
          httpAgent: keepAliveHttpAgent,
          httpsAgent: looseHttpsAgent,
          proxy: false,
          responseType: 'arraybuffer',
          timeout: 15000,
          maxRedirects: 5,
          validateStatus: (s) => s === 200 || s === 206 || s === 429 || s === 503
        })
        if (res.status === 429 || res.status === 503) {
          this.prefetchManager.reportHostThrottle(targetUrl)
          this.hostRangeSupport.set(host, 'unsupported')
          return false
        }
        if (res.status !== 206) {
          // 源站忽略 Range 吐出完整 200，立即永久标为 unsupported 并直接复用这份数据
          this.hostRangeSupport.set(host, 'unsupported')
          if (idx === 0) {
            buffers[0] = Buffer.from(res.data)
          }
          return false
        }
        this.hostRangeSupport.set(host, 'supported')
        buffers[idx] = Buffer.from(res.data)
        return true
      }

      const firstOk = await fetchPart(0)
      if (!firstOk) {
        if (buffers[0] && buffers[0].length >= totalLength) {
          this.recordThroughput(targetUrl, buffers[0].length, Date.now() - t0)
          return {
            data: buffers[0],
            contentType,
            status: 200,
            byteLength: buffers[0].length
          }
        }
        return null
      }

      const restResults = await Promise.all(
        ranges.slice(1).map((_, offset) => fetchPart(offset + 1))
      )
      if (restResults.some((ok) => !ok)) return null

      const merged = Buffer.concat(buffers)
      if (merged.length < totalLength) return null
      this.recordThroughput(targetUrl, merged.length, Date.now() - t0)
      return {
        data: merged,
        contentType,
        status: 200,
        byteLength: merged.length
      }
    } catch {
      return null
    } finally {
      this.releaseHostSlots(host, parts)
    }
  }

  private async fetchSegmentWithRetry(targetUrl: string, referer: string): Promise<CachedSegment> {
    const baseHeaders: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    }
    if (referer) baseHeaders['Referer'] = referer

    const ranged = await this.tryFetchLargeSegmentRanged(targetUrl, baseHeaders)
    if (ranged) return ranged

    const host = this.getHostOf(targetUrl)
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
        if (buf.length >= LARGE_TS_RANGE_MIN_BYTES && host) {
          this.hostLargeTsObserved.add(host)
        }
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
        if (!statusCode && host) {
          edgeRacer.reportFailure(host)
        }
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
          if (totalBytes >= LARGE_TS_RANGE_MIN_BYTES) {
            const h = this.getHostOf(targetUrl)
            if (h) this.hostLargeTsObserved.add(h)
          }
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
    const host = this.getHostOf(targetUrl)
    if (host && this.hostRangeSupport.get(host) === 'unsupported') return
    const endByte = startByte + MP4_CHUNK_BYTES - 1
    const key = `${targetUrl}::${startByte}-${endByte}`
    if (this.mediaChunkCache.has(key) || this.mediaInflight.has(key)) return
    if (!this.tryAcquireHostSlots(host, 1)) return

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
        validateStatus: (s) => s === 200 || s === 206 || s === 429 || s === 503
      })
      .then((res) => {
        if (res.status === 429 || res.status === 503) {
          this.prefetchManager.reportHostThrottle(targetUrl)
          if (host) this.hostRangeSupport.set(host, 'unsupported')
          return null
        }
        if (res.status !== 206) {
          if (host) this.hostRangeSupport.set(host, 'unsupported')
          return null
        }
        if (host) this.hostRangeSupport.set(host, 'supported')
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
        this.releaseHostSlots(host, 1)
      })

    this.mediaInflight.set(key, p)
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS')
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

    if (pathname === '/proxy/state') {
      const paused = reqUrl.searchParams.get('paused') === '1'
      this.prefetchManager.setPausedStealMode(paused, undefined, (u, ref) =>
        this.fetchSegmentWithRetry(u, ref)
      )
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, paused }))
      return
    }

    if (pathname === '/proxy/clear') {
      this.clearPrefetchCache()
      this.clearComicImageCache()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    // 离线缓存本地静态伺服路由：/offline/<relPath>（零跨域、支持 Range 拖拽、严格路径穿越防护）
    if (pathname.startsWith('/offline/')) {
      this.handleOfflineStaticRequest(pathname, req, res)
      return
    }

    if (pathname === '/proxy/image-prefetch' && req.method === 'POST') {
      const chunks: Buffer[] = []
      let totalLen = 0
      req.on('data', (c: Buffer) => {
        totalLen += c.length
        if (totalLen <= 256 * 1024) chunks.push(c)
      })
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            token?: string
            items?: CoverPrefetchItem[]
          }
          const token = String(parsed.token || Date.now())
          const items = Array.isArray(parsed.items) ? parsed.items : []
          this.scheduleCoverPrefetch(token, items)
          res.writeHead(202, {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': 'application/json'
          })
          res.end(JSON.stringify({ ok: true, queued: items.length }))
        } catch {
          res.writeHead(400, {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': 'application/json'
          })
          res.end(JSON.stringify({ ok: false }))
        }
      })
      return
    }

    if (pathname === '/proxy/comic-cache-clear') {
      const clearedBytes = this.clearComicImageCache()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, clearedBytes }))
      return
    }

    if (pathname === '/proxy/comic-prefetch' && req.method === 'POST') {
      const chunks: Buffer[] = []
      let totalLen = 0
      req.on('data', (c: Buffer) => {
        totalLen += c.length
        if (totalLen <= 512 * 1024) chunks.push(c)
      })
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            token?: string
            items?: ComicPrefetchItem[]
          }
          const token = String(parsed.token || Date.now())
          const items = Array.isArray(parsed.items) ? parsed.items : []
          this.scheduleComicPrefetch(token, items)
          res.writeHead(202, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, queued: items.length }))
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false }))
        }
      })
      return
    }

    if (pathname === '/proxy/comic-image') {
      const imgUrl = reqUrl.searchParams.get('url') || ''
      if (!imgUrl) {
        res.writeHead(400, { 'Content-Type': 'text/plain' })
        res.end('Missing url parameter')
        return
      }
      const refParam = reqUrl.searchParams.get('referer') || undefined
      const originParam = reqUrl.searchParams.get('origin') || undefined
      const uaParam = reqUrl.searchParams.get('ua') || undefined
      const useProxy = reqUrl.searchParams.get('useProxy') === '1'
      const fastMode = reqUrl.searchParams.get('fast') === '1'
      const forceBypass = reqUrl.searchParams.has('_r')
      const cacheKey = `${useProxy ? 'P' : 'D'}::${refParam || ''}::${imgUrl}`
      if (!forceBypass) {
        const hit = this.getComicImageFromCache(cacheKey)
        if (hit) {
          res.writeHead(200, {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': hit.entry.contentType,
            'Content-Length': String(hit.entry.data.length),
            'Cache-Control': 'public, max-age=604800',
            'X-CineBox-Comic-Cache': hit.tier
          })
          res.end(hit.entry.data)
          return
        }
      }

      const fetched = await this.fetchComicImageCoalesced({
        imgUrl,
        referer: refParam,
        origin: originParam,
        ua: uaParam,
        useProxy,
        fast: fastMode
      })
      if (!fetched) {
        res.writeHead(502, { 'Content-Type': 'text/plain' })
        res.end('Comic image fetch failed')
        return
      }
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': fetched.contentType,
        'Content-Length': String(fetched.data.length),
        'Cache-Control': 'public, max-age=604800',
        'X-CineBox-Comic-Cache': 'MISS'
      })
      res.end(fetched.data)
      return
    }

    if (pathname === '/proxy/image') {
      const imgUrl = reqUrl.searchParams.get('url') || ''
      if (!imgUrl) {
        res.writeHead(400, { 'Content-Type': 'text/plain' })
        res.end('Missing url parameter')
        return
      }
      const refParam = reqUrl.searchParams.get('referer') || undefined
      const forceBypass = reqUrl.searchParams.has('_r')
      const result = await this.fetchCoverImageCoalesced(imgUrl, refParam, forceBypass)
      if (!result) {
        res.writeHead(502, {
          'Access-Control-Allow-Origin': '*',
          'Content-Type': 'text/plain'
        })
        res.end('Cover image fetch failed')
        return
      }
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': result.entry.contentType,
        'Content-Length': String(result.entry.data.length),
        'Cache-Control': 'public, max-age=604800',
        'X-CineBox-Cover-Cache': result.tier
      })
      res.end(result.entry.data)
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
          this.prefetchMediaChunk(targetUrl, referer, reqStart + MP4_CHUNK_BYTES * 2)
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
          this.prefetchMediaChunk(targetUrl, referer, nextStart + MP4_CHUNK_BYTES)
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

  private handleOfflineStaticRequest(
    pathname: string,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void {
    if (!this.offlineRootDir) {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
      res.end('Offline storage not configured')
      return
    }
    let relPath = ''
    try {
      relPath = decodeURIComponent(pathname.slice('/offline/'.length))
    } catch {
      res.writeHead(400, { 'Access-Control-Allow-Origin': '*' })
      res.end('Bad offline path')
      return
    }
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!normalized || normalized.includes('..')) {
      res.writeHead(403, { 'Access-Control-Allow-Origin': '*' })
      res.end('Forbidden path')
      return
    }
    const absPath = path.resolve(this.offlineRootDir, normalized)
    if (!absPath.startsWith(this.offlineRootDir + path.sep) && absPath !== this.offlineRootDir) {
      res.writeHead(403, { 'Access-Control-Allow-Origin': '*' })
      res.end('Forbidden path')
      return
    }
    let stat: fs.Stats
    try {
      stat = fs.statSync(absPath)
      if (!stat.isFile()) {
        res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
        res.end('Not found')
        return
      }
    } catch {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
      res.end('Not found')
      return
    }

    const ext = path.extname(absPath).toLowerCase()
    const mimeMap: Record<string, string> = {
      '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
      '.ts': 'video/mp2t',
      '.mp4': 'video/mp4',
      '.key': 'application/octet-stream',
      '.json': 'application/json; charset=utf-8',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.avif': 'image/avif'
    }
    const contentType = mimeMap[ext] || 'application/octet-stream'
    const totalSize = stat.size
    const rangeHeader = req.headers.range

    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
      const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i)
      const start = m && m[1] ? Number(m[1]) : 0
      const end = m && m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1
      if (start >= totalSize || start > end) {
        res.writeHead(416, {
          'Access-Control-Allow-Origin': '*',
          'Content-Range': `bytes */${totalSize}`
        })
        res.end()
        return
      }
      res.writeHead(206, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Content-Length': String(end - start + 1),
        'Cache-Control': 'no-cache'
      })
      const stream = fs.createReadStream(absPath, { start, end })
      stream.pipe(res)
      req.on('close', () => stream.destroy())
      return
    }

    res.writeHead(200, {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(totalSize),
      'Cache-Control': ext === '.m3u8' ? 'no-cache' : 'public, max-age=604800'
    })
    const stream = fs.createReadStream(absPath)
    stream.pipe(res)
    req.on('close', () => stream.destroy())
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

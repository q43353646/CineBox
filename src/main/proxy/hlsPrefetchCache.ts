import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export interface CachedSegment {
  data: Buffer
  contentType: string
  status: number
  byteLength: number
}

export interface PrefetchFetchError extends Error {
  statusCode?: number
}

export type SegmentFetcher = (url: string, referer: string) => Promise<CachedSegment>

export interface HlsPrefetchOptions {
  maxBytes?: number
  diskCacheDir?: string
  maxDiskBytes?: number
  prefetchAhead?: number
  maxConcurrency?: number
  pauseBurstMaxAhead?: number
  pauseBurstConcurrency?: number
  cooldownMs?: number
  maxSingleSegmentBytes?: number
}

interface QueuedPrefetch {
  url: string
  referer: string
  sessionId: number
  isPauseSteal: boolean
  fetcher: SegmentFetcher
}

interface DiskRingEntry {
  filePath: string
  contentType: string
  status: number
  byteLength: number
}

/**
 * 纯直连 HLS 切片智能并发预取 + 内存 LRU + 自洁磁盘环形缓存 + 前台暂停偷缓冲管理器：
 * - 常规播放：请求第 N 片时后台自动并发预取后续切片；
 * - 内存 + 磁盘二级缓存：内存保存最近热片，磁盘环（默认 180 MB）兜底支撑暂停攒缓冲与拖拽免重下；
 * - 前台暂停偷缓冲：仅在暂停且未触达上限时，以 2 路低并发继续预拉未来最多 24 片，连错 3 次自动休眠；
 * - 自洁防泄漏：冷启动清空历史残留，切集/换源/退出播放立即作废旧任务并回收磁盘。
 */
export class HlsPrefetchManager {
  private readonly maxBytes: number
  private readonly prefetchAhead: number
  private readonly maxConcurrency: number
  private readonly pauseBurstMaxAhead: number
  private readonly pauseBurstConcurrency: number
  private readonly cooldownMs: number
  private readonly maxSingleSegmentBytes: number

  private diskCacheDir = ''
  private maxDiskBytes = 0
  private diskIndex = new Map<string, DiskRingEntry>()
  private diskTotalBytes = 0

  private cache = new Map<string, CachedSegment>()
  private totalBytes = 0
  private inflight = new Map<string, Promise<CachedSegment>>()
  private playlistSegments: string[] = []
  private urlToIndex = new Map<string, number>()
  private lastAccessedIndex = 0
  private lastReferer = ''
  private lastFetcher: SegmentFetcher | null = null
  private sessionId = 0

  private pausedStealActive = false
  private pauseStealErrorStreak = 0
  private pauseStealFetchedCount = 0

  private prefetchQueue: QueuedPrefetch[] = []
  private queuedUrls = new Set<string>()
  private activePrefetches = 0

  private hostBackoffUntil = new Map<string, number>()
  private hostConsecutiveErrors = new Map<string, number>()

  constructor(options: HlsPrefetchOptions = {}) {
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024
    this.prefetchAhead = options.prefetchAhead ?? 6
    this.maxConcurrency = options.maxConcurrency ?? 4
    this.pauseBurstMaxAhead = options.pauseBurstMaxAhead ?? 24
    this.pauseBurstConcurrency = options.pauseBurstConcurrency ?? 2
    this.cooldownMs = options.cooldownMs ?? 120_000
    this.maxSingleSegmentBytes = options.maxSingleSegmentBytes ?? 24 * 1024 * 1024
    if (options.diskCacheDir) {
      this.configureDiskCache(options.diskCacheDir, options.maxDiskBytes ?? 180 * 1024 * 1024)
    }
  }

  configureDiskCache(dir: string, maxDiskBytes: number): void {
    this.clearDiskFiles()
    this.diskCacheDir = dir
    this.maxDiskBytes = Math.max(0, maxDiskBytes)
    if (this.diskCacheDir && this.maxDiskBytes > 0) {
      try {
        fs.mkdirSync(this.diskCacheDir, { recursive: true })
        // 冷启动彻底清扫上次异常退出/强杀遗留的临时分片文件
        for (const entry of fs.readdirSync(this.diskCacheDir)) {
          if (entry.endsWith('.seg')) {
            try {
              fs.unlinkSync(path.join(this.diskCacheDir, entry))
            } catch {
              // ignore unlink error
            }
          }
        }
      } catch {
        this.diskCacheDir = ''
        this.maxDiskBytes = 0
      }
    }
  }

  private clearDiskFiles(): void {
    for (const entry of this.diskIndex.values()) {
      try {
        fs.unlinkSync(entry.filePath)
      } catch {
        // ignore
      }
    }
    this.diskIndex.clear()
    this.diskTotalBytes = 0
    if (this.diskCacheDir && fs.existsSync(this.diskCacheDir)) {
      try {
        for (const name of fs.readdirSync(this.diskCacheDir)) {
          if (name.endsWith('.seg')) {
            try {
              fs.unlinkSync(path.join(this.diskCacheDir, name))
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }

  private getHost(url: string): string {
    try {
      return new URL(url).host.toLowerCase()
    } catch {
      return ''
    }
  }

  registerPlaylist(segmentUrls: string[]): void {
    if (segmentUrls.length === 0) return
    const firstSame =
      this.playlistSegments.length === segmentUrls.length &&
      this.playlistSegments[0] === segmentUrls[0] &&
      this.playlistSegments[this.playlistSegments.length - 1] ===
        segmentUrls[segmentUrls.length - 1]
    if (firstSame) return

    // 切集/换源：递增会话号，立即作废旧预取与暂停偷缓冲任务并清理磁盘旧片
    this.sessionId++
    this.pausedStealActive = false
    this.pauseStealErrorStreak = 0
    this.pauseStealFetchedCount = 0
    this.prefetchQueue = []
    this.queuedUrls.clear()
    this.clearDiskFiles()
    this.playlistSegments = [...segmentUrls]
    this.urlToIndex.clear()
    this.lastAccessedIndex = 0
    for (let i = 0; i < segmentUrls.length; i++) {
      this.urlToIndex.set(segmentUrls[i], i)
    }
  }

  setPausedStealMode(paused: boolean, referer?: string, fetcher?: SegmentFetcher): void {
    if (referer !== undefined) this.lastReferer = referer
    if (fetcher) this.lastFetcher = fetcher
    if (!paused) {
      this.pausedStealActive = false
      // 移除尚未执行的暂停偷缓冲队列项，避免恢复播放时抢占带宽
      const kept: QueuedPrefetch[] = []
      for (const item of this.prefetchQueue) {
        if (item.isPauseSteal) {
          this.queuedUrls.delete(item.url)
        } else {
          kept.push(item)
        }
      }
      this.prefetchQueue = kept
      return
    }
    if (this.playlistSegments.length === 0 || !this.lastFetcher) return
    this.pausedStealActive = true
    this.pauseStealErrorStreak = 0
    this.pauseStealFetchedCount = 0
    this.enqueuePauseStealSegments()
  }

  private enqueuePauseStealSegments(): void {
    if (!this.pausedStealActive || !this.lastFetcher || this.playlistSegments.length === 0) return
    if (this.pauseStealErrorStreak >= 3) {
      this.pausedStealActive = false
      return
    }
    const maxDiskReach = this.maxDiskBytes > 0 && this.diskTotalBytes >= this.maxDiskBytes * 0.92
    if (maxDiskReach || this.pauseStealFetchedCount >= this.pauseBurstMaxAhead) {
      this.pausedStealActive = false
      return
    }
    const mySession = this.sessionId
    const startIdx = Math.max(0, this.lastAccessedIndex)
    const endIdx = Math.min(this.playlistSegments.length - 1, startIdx + this.pauseBurstMaxAhead)
    for (let i = startIdx + 1; i <= endIdx; i++) {
      const nextUrl = this.playlistSegments[i]
      if (!nextUrl) break
      if (this.hasCached(nextUrl) || this.inflight.has(nextUrl) || this.queuedUrls.has(nextUrl)) {
        continue
      }
      this.queuedUrls.add(nextUrl)
      this.prefetchQueue.push({
        url: nextUrl,
        referer: this.lastReferer,
        sessionId: mySession,
        isPauseSteal: true,
        fetcher: this.lastFetcher
      })
    }
    this.drainPrefetchQueue()
  }

  getHostEffectiveConcurrency(url: string): number {
    const host = this.getHost(url)
    if (!host) return this.maxConcurrency
    const until = this.hostBackoffUntil.get(host) || 0
    if (Date.now() < until) return 1
    return this.maxConcurrency
  }

  reportHostThrottle(url: string): void {
    const host = this.getHost(url)
    if (!host) return
    this.hostBackoffUntil.set(host, Date.now() + this.cooldownMs)
  }

  private recordFetchOutcome(url: string, ok: boolean, statusCode?: number): void {
    const host = this.getHost(url)
    if (!host) return
    if (ok) {
      this.hostConsecutiveErrors.set(host, 0)
      return
    }
    if (statusCode === 429 || statusCode === 503) {
      this.reportHostThrottle(url)
      return
    }
    const next = (this.hostConsecutiveErrors.get(host) || 0) + 1
    this.hostConsecutiveErrors.set(host, next)
    if (next >= 3) {
      this.reportHostThrottle(url)
      this.hostConsecutiveErrors.set(host, 0)
    }
  }

  private putDiskSegment(url: string, seg: CachedSegment): void {
    if (!this.diskCacheDir || this.maxDiskBytes <= 0) return
    if (seg.byteLength <= 0 || seg.byteLength > this.maxSingleSegmentBytes) return
    const existing = this.diskIndex.get(url)
    if (existing) {
      this.diskTotalBytes -= existing.byteLength
      this.diskIndex.delete(url)
      try {
        fs.unlinkSync(existing.filePath)
      } catch {
        // ignore
      }
    }
    const hash = crypto.createHash('sha1').update(url).digest('hex')
    const filePath = path.join(this.diskCacheDir, `${hash}.seg`)
    try {
      fs.writeFileSync(filePath, seg.data)
      this.diskIndex.set(url, {
        filePath,
        contentType: seg.contentType,
        status: seg.status,
        byteLength: seg.byteLength
      })
      this.diskTotalBytes += seg.byteLength
      while (this.diskTotalBytes > this.maxDiskBytes && this.diskIndex.size > 1) {
        const oldestKey = this.diskIndex.keys().next().value
        if (!oldestKey) break
        const old = this.diskIndex.get(oldestKey)
        this.diskIndex.delete(oldestKey)
        if (old) {
          this.diskTotalBytes -= old.byteLength
          try {
            fs.unlinkSync(old.filePath)
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore disk I/O errors, fallback to RAM LRU
    }
  }

  private putCache(url: string, seg: CachedSegment): void {
    if (seg.byteLength <= 0 || seg.byteLength > this.maxSingleSegmentBytes) return
    // 同时落磁盘环形缓存，保证暂停多攒的 24 片及拖拽定位可零重下命中
    this.putDiskSegment(url, seg)

    const existing = this.cache.get(url)
    if (existing) {
      this.totalBytes -= existing.byteLength
      this.cache.delete(url)
    }
    this.cache.set(url, seg)
    this.totalBytes += seg.byteLength
    this.evictIfNeeded()
  }

  private evictIfNeeded(): void {
    while (this.totalBytes > this.maxBytes && this.cache.size > 1) {
      const oldestKey = this.cache.keys().next().value
      if (!oldestKey) break
      const seg = this.cache.get(oldestKey)
      this.cache.delete(oldestKey)
      if (seg) this.totalBytes -= seg.byteLength
    }
  }

  private hasCached(url: string): boolean {
    return this.cache.has(url) || this.diskIndex.has(url)
  }

  getCached(url: string): CachedSegment | null {
    const hit = this.cache.get(url)
    if (hit) {
      this.cache.delete(url)
      this.cache.set(url, hit)
      return hit
    }
    const diskHit = this.diskIndex.get(url)
    if (diskHit) {
      try {
        const data = fs.readFileSync(diskHit.filePath)
        // 刷新磁盘 LRU 顺序
        this.diskIndex.delete(url)
        this.diskIndex.set(url, diskHit)
        return {
          data,
          contentType: diskHit.contentType,
          status: diskHit.status,
          byteLength: data.length
        }
      } catch {
        this.diskIndex.delete(url)
        this.diskTotalBytes = Math.max(0, this.diskTotalBytes - diskHit.byteLength)
      }
    }
    return null
  }

  hasCachedOrInflight(url: string): boolean {
    return this.hasCached(url) || this.inflight.has(url)
  }

  putExternalSegment(url: string, seg: CachedSegment): void {
    const idx = this.urlToIndex.get(url)
    if (idx !== undefined) this.lastAccessedIndex = idx
    this.recordFetchOutcome(url, true, seg.status)
    this.putCache(url, seg)
  }

  async getOrFetchSegment(
    url: string,
    referer: string,
    fetcher: SegmentFetcher
  ): Promise<{ segment: CachedSegment; fromCache: boolean }> {
    const idx = this.urlToIndex.get(url)
    if (idx !== undefined) this.lastAccessedIndex = idx
    this.lastReferer = referer
    this.lastFetcher = fetcher

    const cached = this.getCached(url)
    if (cached) {
      this.schedulePrefetchAfter(url, referer, fetcher)
      return { segment: cached, fromCache: true }
    }

    const existingPromise = this.inflight.get(url)
    if (existingPromise) {
      this.schedulePrefetchAfter(url, referer, fetcher)
      const seg = await existingPromise
      return { segment: seg, fromCache: true }
    }

    const mySession = this.sessionId
    const p = this.runTrackedFetch(url, referer, fetcher, mySession, false)
    this.schedulePrefetchAfter(url, referer, fetcher)
    const seg = await p
    return { segment: seg, fromCache: false }
  }

  private runTrackedFetch(
    url: string,
    referer: string,
    fetcher: SegmentFetcher,
    targetSessionId: number,
    isPauseSteal: boolean
  ): Promise<CachedSegment> {
    const p = fetcher(url, referer)
      .then((seg) => {
        this.recordFetchOutcome(url, true, seg.status)
        if (targetSessionId === this.sessionId) {
          this.putCache(url, seg)
          if (isPauseSteal) {
            this.pauseStealErrorStreak = 0
            this.pauseStealFetchedCount++
          }
        }
        return seg
      })
      .catch((err: PrefetchFetchError) => {
        this.recordFetchOutcome(url, false, err?.statusCode)
        if (isPauseSteal && targetSessionId === this.sessionId) {
          this.pauseStealErrorStreak++
          if (this.pauseStealErrorStreak >= 3) {
            this.pausedStealActive = false
          }
        }
        throw err
      })
      .finally(() => {
        if (this.inflight.get(url) === p) {
          this.inflight.delete(url)
        }
      })

    this.inflight.set(url, p)
    return p
  }

  schedulePrefetchAfter(currentUrl: string, referer: string, fetcher: SegmentFetcher): void {
    const idx = this.urlToIndex.get(currentUrl)
    if (idx === undefined) return
    this.lastAccessedIndex = idx
    this.lastReferer = referer
    this.lastFetcher = fetcher

    const effectiveConc = this.getHostEffectiveConcurrency(currentUrl)
    const aheadCount = effectiveConc <= 1 ? Math.min(2, this.prefetchAhead) : this.prefetchAhead
    const mySession = this.sessionId

    for (let step = 1; step <= aheadCount; step++) {
      const nextUrl = this.playlistSegments[idx + step]
      if (!nextUrl) break
      if (this.hasCached(nextUrl) || this.inflight.has(nextUrl) || this.queuedUrls.has(nextUrl)) {
        continue
      }
      this.queuedUrls.add(nextUrl)
      this.prefetchQueue.push({
        url: nextUrl,
        referer,
        sessionId: mySession,
        isPauseSteal: false,
        fetcher
      })
    }

    this.drainPrefetchQueue()
  }

  private drainPrefetchQueue(): void {
    while (this.prefetchQueue.length > 0) {
      const next = this.prefetchQueue[0]
      if (next.sessionId !== this.sessionId || (next.isPauseSteal && !this.pausedStealActive)) {
        this.prefetchQueue.shift()
        this.queuedUrls.delete(next.url)
        continue
      }
      if (
        next.isPauseSteal &&
        (this.pauseStealErrorStreak >= 3 ||
          this.pauseStealFetchedCount >= this.pauseBurstMaxAhead ||
          (this.maxDiskBytes > 0 && this.diskTotalBytes >= this.maxDiskBytes * 0.92))
      ) {
        this.pausedStealActive = false
        this.prefetchQueue.shift()
        this.queuedUrls.delete(next.url)
        continue
      }
      const hostLimit = this.getHostEffectiveConcurrency(next.url)
      const limit = next.isPauseSteal ? Math.min(hostLimit, this.pauseBurstConcurrency) : hostLimit
      if (this.activePrefetches >= limit) break

      this.prefetchQueue.shift()
      this.queuedUrls.delete(next.url)
      if (this.hasCached(next.url) || this.inflight.has(next.url)) continue

      this.activePrefetches++
      this.runTrackedFetch(next.url, next.referer, next.fetcher, next.sessionId, next.isPauseSteal)
        .catch(() => {
          // 后台预取失败静默忽略，不影响前台播放
        })
        .finally(() => {
          this.activePrefetches = Math.max(0, this.activePrefetches - 1)
          this.drainPrefetchQueue()
        })
    }
  }

  getStats(): {
    cachedSegments: number
    totalBytes: number
    diskSegments: number
    diskBytes: number
    pausedStealActive: boolean
    inflightCount: number
  } {
    return {
      cachedSegments: this.cache.size,
      totalBytes: this.totalBytes,
      diskSegments: this.diskIndex.size,
      diskBytes: this.diskTotalBytes,
      pausedStealActive: this.pausedStealActive,
      inflightCount: this.inflight.size
    }
  }

  clear(): void {
    this.sessionId++
    this.pausedStealActive = false
    this.pauseStealErrorStreak = 0
    this.pauseStealFetchedCount = 0
    this.prefetchQueue = []
    this.queuedUrls.clear()
    this.cache.clear()
    this.totalBytes = 0
    this.clearDiskFiles()
    this.playlistSegments = []
    this.urlToIndex.clear()
    this.lastAccessedIndex = 0
  }
}

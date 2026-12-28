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
  prefetchAhead?: number
  maxConcurrency?: number
  cooldownMs?: number
  maxSingleSegmentBytes?: number
}

interface QueuedPrefetch {
  url: string
  referer: string
  sessionId: number
  fetcher: SegmentFetcher
}

/**
 * 纯直连 HLS 切片智能并发预取与内存 LRU 缓存管理器：
 * - 播放器请求第 N 片时，后台自动用最多 3 路 Keep-Alive 连接并发预取 N+1 ~ N+4 片；
 * - 同一切片请求自动合流复用在途下载，零重复请求；
 * - 遇 429/503 或连续并发受限时按域名自动退避为 1 路温和预取；
 * - 严格按内存总字节上限做 LRU 淘汰，切集/换源自动废止旧队列不占内存。
 */
export class HlsPrefetchManager {
  private readonly maxBytes: number
  private readonly prefetchAhead: number
  private readonly maxConcurrency: number
  private readonly cooldownMs: number
  private readonly maxSingleSegmentBytes: number

  private cache = new Map<string, CachedSegment>()
  private totalBytes = 0
  private inflight = new Map<string, Promise<CachedSegment>>()
  private playlistSegments: string[] = []
  private urlToIndex = new Map<string, number>()
  private sessionId = 0

  private prefetchQueue: QueuedPrefetch[] = []
  private queuedUrls = new Set<string>()
  private activePrefetches = 0

  private hostBackoffUntil = new Map<string, number>()
  private hostConsecutiveErrors = new Map<string, number>()

  constructor(options: HlsPrefetchOptions = {}) {
    this.maxBytes = options.maxBytes ?? 80 * 1024 * 1024
    this.prefetchAhead = options.prefetchAhead ?? 4
    this.maxConcurrency = options.maxConcurrency ?? 3
    this.cooldownMs = options.cooldownMs ?? 120_000
    this.maxSingleSegmentBytes = options.maxSingleSegmentBytes ?? 24 * 1024 * 1024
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

    // 切换了新集/新线路：递增会话号，作废旧预取队列，避免无谓消耗带宽
    this.sessionId++
    this.prefetchQueue = []
    this.queuedUrls.clear()
    this.playlistSegments = [...segmentUrls]
    this.urlToIndex.clear()
    for (let i = 0; i < segmentUrls.length; i++) {
      this.urlToIndex.set(segmentUrls[i], i)
    }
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

  private putCache(url: string, seg: CachedSegment): void {
    if (seg.byteLength <= 0 || seg.byteLength > this.maxSingleSegmentBytes) return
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

  getCached(url: string): CachedSegment | null {
    const hit = this.cache.get(url)
    if (!hit) return null
    // 刷新 LRU 热度顺序
    this.cache.delete(url)
    this.cache.set(url, hit)
    return hit
  }

  hasCachedOrInflight(url: string): boolean {
    return this.cache.has(url) || this.inflight.has(url)
  }

  putExternalSegment(url: string, seg: CachedSegment): void {
    this.recordFetchOutcome(url, true, seg.status)
    this.putCache(url, seg)
  }

  async getOrFetchSegment(
    url: string,
    referer: string,
    fetcher: SegmentFetcher
  ): Promise<{ segment: CachedSegment; fromCache: boolean }> {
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
    const p = this.runTrackedFetch(url, referer, fetcher, mySession)
    this.schedulePrefetchAfter(url, referer, fetcher)
    const seg = await p
    return { segment: seg, fromCache: false }
  }

  private runTrackedFetch(
    url: string,
    referer: string,
    fetcher: SegmentFetcher,
    targetSessionId: number
  ): Promise<CachedSegment> {
    const p = fetcher(url, referer)
      .then((seg) => {
        this.recordFetchOutcome(url, true, seg.status)
        // 仅当未切换新播放列表时写入缓存
        if (targetSessionId === this.sessionId) {
          this.putCache(url, seg)
        }
        return seg
      })
      .catch((err: PrefetchFetchError) => {
        this.recordFetchOutcome(url, false, err?.statusCode)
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

    const effectiveConc = this.getHostEffectiveConcurrency(currentUrl)
    const aheadCount = effectiveConc <= 1 ? Math.min(2, this.prefetchAhead) : this.prefetchAhead
    const mySession = this.sessionId

    for (let step = 1; step <= aheadCount; step++) {
      const nextUrl = this.playlistSegments[idx + step]
      if (!nextUrl) break
      if (this.cache.has(nextUrl) || this.inflight.has(nextUrl) || this.queuedUrls.has(nextUrl)) {
        continue
      }
      this.queuedUrls.add(nextUrl)
      this.prefetchQueue.push({ url: nextUrl, referer, sessionId: mySession, fetcher })
    }

    this.drainPrefetchQueue()
  }

  private drainPrefetchQueue(): void {
    while (this.prefetchQueue.length > 0) {
      const next = this.prefetchQueue[0]
      if (next.sessionId !== this.sessionId) {
        this.prefetchQueue.shift()
        this.queuedUrls.delete(next.url)
        continue
      }
      const limit = this.getHostEffectiveConcurrency(next.url)
      if (this.activePrefetches >= limit) break

      this.prefetchQueue.shift()
      this.queuedUrls.delete(next.url)
      if (this.cache.has(next.url) || this.inflight.has(next.url)) continue

      this.activePrefetches++
      this.runTrackedFetch(next.url, next.referer, next.fetcher, next.sessionId)
        .catch(() => {
          // 后台预取失败静默忽略，不影响前台播放
        })
        .finally(() => {
          this.activePrefetches = Math.max(0, this.activePrefetches - 1)
          this.drainPrefetchQueue()
        })
    }
  }

  getStats(): { cachedSegments: number; totalBytes: number; inflightCount: number } {
    return {
      cachedSegments: this.cache.size,
      totalBytes: this.totalBytes,
      inflightCount: this.inflight.size
    }
  }

  clear(): void {
    this.sessionId++
    this.prefetchQueue = []
    this.queuedUrls.clear()
    this.cache.clear()
    this.totalBytes = 0
    this.playlistSegments = []
    this.urlToIndex.clear()
  }
}

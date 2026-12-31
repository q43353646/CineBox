import { defineStore } from 'pinia'
import type {
  AppMediaMode,
  ComicAggregatedDiscoverItem,
  ComicAggregatedDiscoverUpdate,
  ComicAggregatedResult,
  ComicBookshelfItem,
  ComicDetail,
  ComicDiscoverQuery,
  ComicDiscoverResponse,
  ComicHistoryItem,
  ComicImagePage,
  ComicReaderPrefs,
  ComicRegionChannel,
  ComicSourceMeta,
  ComicSourceUserPref,
  ComicSummary
} from '@shared/types'
import { normalizeComicTitle } from '@shared/comicChapterMatch'
import {
  ComicService,
  buildComicImageProxyUrl,
  mergeComicSourcesWithPrefs
} from '@core/comic/comicService'
import type { ComicRuntimeTransport } from '@core/comic/veneraRuntime'
import { useAppStore } from './appStore'

const MODE_STORAGE_KEY = 'cinebox_media_mode'

const DEFAULT_READER_PREFS: ComicReaderPrefs = {
  mode: 'vertical',
  bg: 'dark',
  brightness: 1,
  pageWidthPercent: 78,
  preloadCount: 12,
  reverseChapterOrder: false,
  autoNextChapterVertical: false,
  defaultRegionSources: {
    recommend: 'baozimh',
    cn: 'baozimh',
    jp: 'zaimanhua',
    kr: 'hipmh'
  }
}

export interface ComicDiscoverCacheSlot {
  items: ComicAggregatedDiscoverItem[]
  page: number
  hasMore: boolean
  doneSources: number
  totalSources: number
  updatedAt: number
}

let cachedService: ComicService | null = null

function getComicService(): ComicService {
  if (!cachedService) {
    const transport: ComicRuntimeTransport = {
      httpRequest: (payload) => window.cinebox.comicHttpRequest(payload),
      getCookies: (url) => window.cinebox.comicGetCookies(url),
      setCookies: async (url, cookies) => {
        await window.cinebox.comicSetCookies({ url, cookies })
      },
      deleteCookies: async (url) => {
        await window.cinebox.comicDeleteCookies(url)
      }
    }
    cachedService = new ComicService(transport)
  }
  return cachedService
}

export const useComicStore = defineStore('comic', {
  state: () => ({
    initialized: false,
    mediaMode: ((typeof localStorage !== 'undefined' && localStorage.getItem(MODE_STORAGE_KEY)) === 'comic'
      ? 'comic'
      : 'video') as AppMediaMode,
    discoverChannel: 'recommend' as ComicRegionChannel,
    sources: mergeComicSourcesWithPrefs([]) as ComicSourceMeta[],
    bookshelf: [] as ComicBookshelfItem[],
    history: [] as ComicHistoryItem[],
    readerPrefs: { ...DEFAULT_READER_PREFS } as ComicReaderPrefs,

    // 搜索后台持久态（点进漫画详情返回不丢失）
    searchKeyword: '',
    searchResults: [] as ComicAggregatedResult[],
    searching: false,
    searchDone: 0,
    searchTotal: 0,

    // 详情页短期内存缓存（用于详情 -> 阅读器秒开及快速切章）
    detailCache: {} as Record<string, ComicDetail>,
    // 章节图片清单短期内存缓存（用于详情预热 & 跨话预取秒开）
    chapterPagesCache: {} as Record<string, ComicImagePage[]>,
    // 漫库各频道/筛选 SWR 缓存（左右滑切分类 0ms 秒切）
    discoverCache: {} as Record<string, ComicDiscoverCacheSlot>,
    // 从全源聚合漫库/搜索带入的已知候选源（进详情秒换源，无需苦等重搜）
    knownHitsByKey: {} as Record<string, ComicSummary[]>
  }),

  getters: {
    enabledSources(state): ComicSourceMeta[] {
      return state.sources.filter((s) => s.enabled)
    },
    directSources(state): ComicSourceMeta[] {
      return state.sources.filter((s) => !s.requiresProxy)
    },
    proxySources(state): ComicSourceMeta[] {
      return state.sources.filter((s) => s.requiresProxy)
    }
  },

  actions: {
    setMediaMode(mode: AppMediaMode) {
      this.mediaMode = mode
      try {
        localStorage.setItem(MODE_STORAGE_KEY, mode)
      } catch {
        // ignore storage error
      }
    },

    setDiscoverChannel(ch: ComicRegionChannel) {
      this.discoverChannel = ch
    },

    async init(force = false) {
      if (this.initialized && !force) return
      try {
        const [prefs, shelf, hist, readerPrefs] = await Promise.all([
          window.cinebox.comicGetSourcePrefs(),
          window.cinebox.comicGetBookshelf(),
          window.cinebox.comicGetHistory(),
          window.cinebox.comicGetReaderPrefs()
        ])
        this.sources = mergeComicSourcesWithPrefs(prefs || [])
        this.bookshelf = shelf || []
        this.history = hist || []
        this.readerPrefs = {
          ...DEFAULT_READER_PREFS,
          ...(readerPrefs || {}),
          defaultRegionSources: {
            ...DEFAULT_READER_PREFS.defaultRegionSources,
            ...(readerPrefs?.defaultRegionSources || {})
          }
        }
        this.initialized = true
      } catch {
        this.sources = mergeComicSourcesWithPrefs([])
      }
    },

    async reloadAfterSync() {
      await this.init(true)
    },

    getSourceById(sourceId: string): ComicSourceMeta | undefined {
      return this.sources.find((s) => s.id === sourceId)
    },

    resolveCoverUrl(cover: string, sourceId?: string, coverReferer?: string): string {
      if (!cover) return ''
      const appStore = useAppStore()
      const src = sourceId ? this.getSourceById(sourceId) : undefined
      const manualProxy =
        appStore.settings?.proxyMode === 'manual' ? appStore.settings.manualProxyUrl : undefined
      return buildComicImageProxyUrl(cover, appStore.proxyBaseUrl, {
        referer: coverReferer || (src ? src.customBaseUrl || src.defaultBaseUrl : undefined),
        requiresProxy: Boolean(src?.requiresProxy),
        manualProxyUrl: manualProxy,
        fast: true
      })
    },

    resolvePageProxyUrl(page: ComicImagePage, sourceId: string): string {
      const appStore = useAppStore()
      const src = this.getSourceById(sourceId)
      const manualProxy =
        appStore.settings?.proxyMode === 'manual' ? appStore.settings.manualProxyUrl : undefined
      const headers = page.headers || {}
      return buildComicImageProxyUrl(page.url, appStore.proxyBaseUrl, {
        referer: headers['Referer'] || headers['referer'] || (src ? src.customBaseUrl || src.defaultBaseUrl : undefined),
        origin: headers['Origin'] || headers['origin'],
        ua: headers['User-Agent'] || headers['user-agent'],
        requiresProxy: Boolean(src?.requiresProxy),
        manualProxyUrl: manualProxy
      })
    },

    async discover(query: ComicDiscoverQuery): Promise<ComicDiscoverResponse> {
      await this.init()
      return getComicService().discover(query, this.sources, this.readerPrefs)
    },

    rememberAggregatedHits(title: string, hits: ComicSummary[]) {
      const key = normalizeComicTitle(title)
      if (!key || !hits || hits.length === 0) return
      const prev = this.knownHitsByKey[key] || []
      const map = new Map<string, ComicSummary>()
      for (const h of [...prev, ...hits]) {
        map.set(`${h.sourceId}:${h.id}`, h)
      }
      this.knownHitsByKey[key] = Array.from(map.values())
    },

    getKnownAlternatives(title: string, currentSourceId: string): ComicSummary[] {
      const key = normalizeComicTitle(title)
      if (!key) return []
      return (this.knownHitsByKey[key] || []).filter((h) => h.sourceId !== currentSourceId)
    },

    async discoverAggregated(
      query: Omit<ComicDiscoverQuery, 'sourceId' | 'categoryId'>,
      onUpdate: (update: ComicAggregatedDiscoverUpdate) => void,
      existingItems: ComicAggregatedDiscoverItem[] = []
    ): Promise<ComicAggregatedDiscoverUpdate> {
      await this.init()
      const res = await getComicService().discoverAggregatedStream(
        query,
        this.sources,
        (u) => {
          onUpdate(u)
        },
        existingItems
      )
      for (const it of res.items) {
        if (it.hits.length > 1) {
          this.rememberAggregatedHits(it.title, it.hits)
        }
      }
      return res
    },

    setDiscoverCacheSlot(cacheKey: string, slot: ComicDiscoverCacheSlot) {
      this.discoverCache[cacheKey] = slot
    },

    getDiscoverCacheSlot(cacheKey: string): ComicDiscoverCacheSlot | undefined {
      return this.discoverCache[cacheKey]
    },

    clearDiscoverCache() {
      this.discoverCache = {}
    },

    async runSearch(keyword: string): Promise<ComicAggregatedResult[]> {
      await this.init()
      const clean = keyword.trim()
      this.searchKeyword = clean
      if (!clean) {
        this.searchResults = []
        this.searching = false
        this.searchDone = 0
        this.searchTotal = 0
        return []
      }
      this.searching = true
      this.searchResults = []
      this.searchDone = 0
      this.searchTotal = this.enabledSources.length || Math.min(4, this.sources.length)
      try {
        const final = await getComicService().searchStream(clean, this.sources, (list, done, total) => {
          if (this.searchKeyword !== clean) return
          this.searchResults = list
          this.searchDone = done
          this.searchTotal = total
        })
        if (this.searchKeyword === clean) {
          this.searchResults = final
        }
        return final
      } finally {
        if (this.searchKeyword === clean) {
          this.searching = false
        }
      }
    },

    async loadDetail(sourceId: string, comicId: string, force = false): Promise<ComicDetail> {
      await this.init()
      const cacheKey = `${sourceId}::${comicId}`
      if (!force && this.detailCache[cacheKey]) {
        return this.detailCache[cacheKey]
      }
      const src = this.getSourceById(sourceId)
      if (!src) throw new Error(`图源不存在: ${sourceId}`)
      const detail = await getComicService().loadDetail(src, comicId)
      this.detailCache[cacheKey] = detail
      return detail
    },

    async loadChapterImages(
      sourceId: string,
      comicId: string,
      chapterId: string,
      extra?: Record<string, string>,
      force = false
    ): Promise<ComicImagePage[]> {
      await this.init()
      const cacheKey = `${sourceId}::${comicId}::${chapterId}`
      if (!force && this.chapterPagesCache[cacheKey]) {
        return this.chapterPagesCache[cacheKey]
      }
      const src = this.getSourceById(sourceId)
      if (!src) throw new Error(`图源不存在: ${sourceId}`)
      const list = await getComicService().loadChapterImages(src, comicId, chapterId, extra)
      if (list.length > 0) {
        this.chapterPagesCache[cacheKey] = list
      }
      return list
    },

    /**
     * 调用本地代理原生高并发预拉（绕过浏览器/WebView 同源 6 连接上限）
     */
    triggerProxyPrefetch(pages: ComicImagePage[], sourceId: string, token: string): void {
      const appStore = useAppStore()
      if (!appStore.proxyBaseUrl || !pages.length) return
      const src = this.getSourceById(sourceId)
      const manualProxy =
        appStore.settings?.proxyMode === 'manual' ? appStore.settings.manualProxyUrl : undefined
      const items = pages
        .filter((p) => p?.url && /^https?:\/\//i.test(p.url))
        .map((p) => {
          const h = p.headers || {}
          return {
            url: p.url,
            referer: h['Referer'] || h['referer'] || (src ? src.customBaseUrl || src.defaultBaseUrl : ''),
            origin: h['Origin'] || h['origin'] || '',
            ua: h['User-Agent'] || h['user-agent'] || '',
            useProxy: Boolean(src?.requiresProxy),
            proxy: src?.requiresProxy && manualProxy ? manualProxy : ''
          }
        })
      if (items.length === 0) return
      fetch(`${appStore.proxyBaseUrl}/proxy/comic-prefetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, items })
      }).catch(() => {})
    },

    /**
     * 首页漫画封面高速并发预热（绕过浏览器/WebView 6 连接上限，使用 fast 短超时不堵连接槽）
     */
    triggerCoverPrefetch(
      list: Array<{ cover: string; sourceId: string; coverReferer?: string }>,
      token: string
    ): void {
      const appStore = useAppStore()
      if (!appStore.proxyBaseUrl || !list.length) return
      const manualProxy =
        appStore.settings?.proxyMode === 'manual' ? appStore.settings.manualProxyUrl : undefined
      const items = list
        .slice(0, 20)
        .filter((it) => it?.cover && /^https?:\/\//i.test(it.cover))
        .map((it) => {
          const src = this.getSourceById(it.sourceId)
          return {
            url: it.cover,
            referer: it.coverReferer || (src ? src.customBaseUrl || src.defaultBaseUrl : ''),
            useProxy: Boolean(src?.requiresProxy),
            proxy: src?.requiresProxy && manualProxy ? manualProxy : '',
            fast: true
          }
        })
      if (items.length === 0) return
      fetch(`${appStore.proxyBaseUrl}/proxy/comic-prefetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, items })
      }).catch(() => {})
    },

    /**
     * 预热指定章节（详情页黄金 2 秒预热 / 阅读 60% 进度跨话预拉下一话前 5 页）
     */
    async prefetchChapter(
      sourceId: string,
      comicId: string,
      chapterId: string,
      extra: Record<string, string> | undefined,
      maxImages: number,
      token: string
    ): Promise<void> {
      try {
        const list = await this.loadChapterImages(sourceId, comicId, chapterId, extra)
        if (list.length > 0) {
          this.triggerProxyPrefetch(list.slice(0, maxImages), sourceId, token)
        }
      } catch {
        // 静默预热失败不影响主流程
      }
    },

    async clearComicImageCache(): Promise<number> {
      const appStore = useAppStore()
      this.chapterPagesCache = {}
      this.discoverCache = {}
      if (!appStore.proxyBaseUrl) return 0
      try {
        const resp = await fetch(`${appStore.proxyBaseUrl}/proxy/comic-cache-clear`)
        const data = (await resp.json()) as { clearedBytes?: number }
        return data.clearedBytes || 0
      } catch {
        return 0
      }
    },

    async findAlternatives(title: string, currentSourceId: string): Promise<ComicSummary[]> {
      await this.init()
      const known = this.getKnownAlternatives(title, currentSourceId)
      const remote = await getComicService().findAlternatives(title, currentSourceId, this.sources)
      const merged = new Map<string, ComicSummary>()
      for (const item of [...known, ...remote]) {
        if (item.sourceId === currentSourceId) continue
        if (!merged.has(item.sourceId)) merged.set(item.sourceId, item)
      }
      const list = Array.from(merged.values())
      if (list.length > 0) this.rememberAggregatedHits(title, list)
      return list
    },

    async saveSourcePrefs(): Promise<void> {
      const prefs: ComicSourceUserPref[] = this.sources.map((s, idx) => ({
        id: s.id,
        enabled: s.enabled,
        order: idx,
        ...(s.customBaseUrl ? { customBaseUrl: s.customBaseUrl } : {})
      }))
      await window.cinebox.comicSaveSourcePrefs(prefs)
    },

    async toggleSourceEnabled(sourceId: string, enabled: boolean) {
      const target = this.sources.find((s) => s.id === sourceId)
      if (!target) return
      target.enabled = enabled
      this.clearDiscoverCache()
      await this.saveSourcePrefs()
    },

    async setSourceCustomDomain(sourceId: string, domain: string) {
      const target = this.sources.find((s) => s.id === sourceId)
      if (!target) return
      const clean = domain.trim().replace(/\/+$/, '')
      target.customBaseUrl = clean && clean !== target.defaultBaseUrl ? clean : undefined
      await this.saveSourcePrefs()
    },

    async testOneSource(sourceId: string): Promise<ComicSourceMeta | null> {
      const idx = this.sources.findIndex((s) => s.id === sourceId)
      if (idx < 0) return null
      const tested = await getComicService().testSource(this.sources[idx])
      this.sources[idx] = tested
      return tested
    },

    async testAllSources(onlyProxy?: boolean) {
      const targets = this.sources.filter((s) =>
        onlyProxy === undefined ? true : s.requiresProxy === onlyProxy
      )
      let cursor = 0
      const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
        while (cursor < targets.length) {
          const item = targets[cursor++]
          await this.testOneSource(item.id)
        }
      })
      await Promise.all(workers)
    },

    async openBypassForUrl(url: string) {
      const appStore = useAppStore()
      const res = await window.cinebox.comicOpenBypass(url)
      if (res.ok) {
        appStore.showToast('验证 Cookie 已同步，请刷新重试', 'success')
      } else {
        appStore.showToast(res.error || '过盾未完成', 'error')
      }
      return res
    },

    isInBookshelf(key: string): boolean {
      return this.bookshelf.some((b) => b.key === key)
    },

    async toggleBookshelf(item: Omit<ComicBookshelfItem, 'addedAt' | 'updatedAt'>) {
      const appStore = useAppStore()
      const res = await window.cinebox.comicToggleBookshelf(item)
      this.bookshelf = res.list
      appStore.showToast(res.saved ? '已加入漫画书架' : '已移出漫画书架', 'success')
      return res.saved
    },

    async upsertHistory(item: ComicHistoryItem) {
      const appStore = useAppStore()
      if (appStore.settings?.incognitoMode) return
      this.history = await window.cinebox.comicUpsertHistory(item)
    },

    async removeHistory(key: string) {
      this.history = await window.cinebox.comicRemoveHistory(key)
    },

    async clearHistory() {
      this.history = await window.cinebox.comicClearHistory()
    },

    async updateReaderPrefs(patch: Partial<ComicReaderPrefs>) {
      this.readerPrefs = await window.cinebox.comicUpdateReaderPrefs(patch)
    }
  }
})

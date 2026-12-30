import { defineStore } from 'pinia'
import type {
  AppMediaMode,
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
  preloadCount: 4,
  reverseChapterOrder: false,
  defaultRegionSources: {
    recommend: 'baozimh',
    cn: 'baozimh',
    jp: 'zaimanhua',
    kr: 'hipmh'
  }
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
    detailCache: {} as Record<string, ComicDetail>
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
        manualProxyUrl: manualProxy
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
      extra?: Record<string, string>
    ): Promise<ComicImagePage[]> {
      await this.init()
      const src = this.getSourceById(sourceId)
      if (!src) throw new Error(`图源不存在: ${sourceId}`)
      return getComicService().loadChapterImages(src, comicId, chapterId, extra)
    },

    async findAlternatives(title: string, currentSourceId: string): Promise<ComicSummary[]> {
      await this.init()
      return getComicService().findAlternatives(title, currentSourceId, this.sources)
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

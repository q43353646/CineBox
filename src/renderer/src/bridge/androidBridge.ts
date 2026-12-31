import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import type {
  AggregatedSearchResult,
  AppSettings,
  CatalogQuery,
  CatalogResponse,
  ComicBookshelfItem,
  ComicBypassResult,
  ComicHistoryItem,
  ComicHttpRequestPayload,
  ComicHttpResponsePayload,
  ComicReaderPrefs,
  ComicSourceUserPref,
  DanmakuCandidate,
  DanmakuItem,
  DanmakuResult,
  DanmakuStreamEvent,
  FavoriteItem,
  LinesChunkEvent,
  MediaDetail,
  MediaReviewItem,
  MediaSummary,
  NativePlayerOpenPayload,
  NativePlayerResult,
  NetworkStatusInfo,
  OfflineComicDownloadRequest,
  OfflinePauseReason,
  OfflineStateSnapshot,
  OfflineVideoDownloadRequest,
  SearchChunkEvent,
  SearchProgressEvent,
  SkipConfig,
  SourceLine,
  UpdateState,
  VideoSource,
  WatchHistoryItem,
  WebDavConfig,
  WebDavSyncResult,
  WebDavTestResult,
  WebRuleProbeResult,
  WebSiteRule
} from '@shared/types'
import { buildUrlWithParams, type HttpTransport } from '@core/httpClient'
import { resolveRenderablePosterUrl, stripLocalImageProxyUrl } from '@shared/posterUrl'
import { rankLinesFluencyFirst, sharedLineHealth } from '@shared/lineHealth'
import { pickMobileApkAsset } from '@shared/releaseAssets'
import { MobileDanmakuEngine, parseBilibiliXmlDanmaku } from '@core/mobileDanmakuCore'
import {
  MobileMediaEngine,
  mergeDefaultWebRules,
  normalizeTitle,
  parseImportedWebRulesForMobile,
  parseMacCmsResponse,
  scoreTitleRelevance
} from '@core/mobileSourceCore'
import {
  performWebDavSync,
  testWebDavConnection,
  type WebDavSyncScope
} from '@core/webdavSync'
import defaultSourcesJson from '../../../../resources/default-sources.json'
import defaultWebRulesJson from '../../../../resources/default-web-rules.json'

// ---- Native Capacitor Plugin Declarations ----
interface CineHttpPlugin {
  request(options: {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
    responseType?: 'text' | 'base64'
    timeoutMs?: number
    requiresProxy?: boolean
    manualProxyUrl?: string
    useComicCookies?: boolean
  }): Promise<{
    status: number
    headers: Record<string, string>
    text?: string
    base64?: string
    finalUrl?: string
  }>
  getComicCookies(options: { url: string }): Promise<{ cookies: string; userAgent: string }>
  setComicCookies(options: {
    url: string
    cookies: Array<{ name: string; value: string; domain?: string }>
  }): Promise<{ ok: boolean }>
  deleteComicCookies(options: { url: string }): Promise<{ ok: boolean }>
}

interface CineWebBypassPlugin {
  openBypass(options: { url: string }): Promise<ComicBypassResult>
}

interface CineProxyPlugin {
  start(): Promise<{ port: number; baseUrl: string }>
  getBaseUrl(): Promise<{ port: number; baseUrl: string }>
  getAdStats(options: { url: string }): Promise<{
    removedSegments: number
    totalSegments: number
    removedDurationSec: number
  } | null>
}

interface CineSnifferPlugin {
  sniff(options: {
    url: string
    referer?: string
    timeoutMs?: number
  }): Promise<{ streamUrl: string; referer: string }>
}

interface CineUpdaterPlugin {
  downloadAndInstall(options: { url: string; fileName?: string }): Promise<{ ok: boolean; error?: string }>
  openUrl(options: { url: string }): Promise<void>
  addListener(
    eventName: 'downloadProgress',
    cb: (ev: { percent: number; transferred: number; total: number; bytesPerSecond: number }) => void
  ): Promise<PluginListenerHandle>
}

interface CinePlayerPlugin {
  openPlayer(options: { payloadJson: string }): Promise<{ resultJson: string }>
  pushDanmaku(options: { itemsJson: string }): Promise<void>
  pushLines(options: { payloadJson: string }): Promise<void>
  pushDetail(options: { detailJson: string }): Promise<void>
  addListener(
    eventName: 'episodeChanged',
    cb: (ev: { lineIndex: number; episodeIndex: number; episodeName: string }) => void
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'danmakuSettingsChanged',
    cb: (ev: Partial<AppSettings>) => void
  ): Promise<PluginListenerHandle>
}

interface CineDownloadPlugin {
  getState(): Promise<OfflineStateSnapshot>
  getNetworkStatus(): Promise<NetworkStatusInfo>
  setAllowCellular(options: { allow: boolean }): Promise<{ ok: boolean }>
  enqueueVideos(options: { requests: OfflineVideoDownloadRequest[] }): Promise<OfflineStateSnapshot>
  enqueueComics(options: { requests: OfflineComicDownloadRequest[] }): Promise<OfflineStateSnapshot>
  saveVideoDanmaku(options: { taskId: string; danmakuJson: string }): Promise<{ ok: boolean }>
  pauseTask(options: { taskId: string; reason?: OfflinePauseReason }): Promise<OfflineStateSnapshot>
  pauseAll(options: { reason?: OfflinePauseReason }): Promise<OfflineStateSnapshot>
  resumeTask(options: { taskId: string; allowCellular?: boolean }): Promise<OfflineStateSnapshot>
  resumeAll(options: { allowCellular?: boolean }): Promise<OfflineStateSnapshot>
  removeTask(options: { taskId: string }): Promise<OfflineStateSnapshot>
  removeGroup(options: { kind: 'video' | 'comic'; groupKey: string }): Promise<OfflineStateSnapshot>
  clearAll(options: { kind?: 'video' | 'comic' }): Promise<OfflineStateSnapshot>
  switchVideoSources(options: { requests: import('@shared/types').OfflineSwitchVideoSourceRequest[] }): Promise<OfflineStateSnapshot>
  addListener(
    eventName: 'offlineState',
    cb: (snapshot: OfflineStateSnapshot) => void
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'networkChange',
    cb: (ev: { network: NetworkStatusInfo; pausedByCellular?: boolean }) => void
  ): Promise<PluginListenerHandle>
}

const CineHttp = registerPlugin<CineHttpPlugin>('CineHttp')
const CineProxy = registerPlugin<CineProxyPlugin>('CineProxy')
const CineSniffer = registerPlugin<CineSnifferPlugin>('CineSniffer')
const CineUpdater = registerPlugin<CineUpdaterPlugin>('CineUpdater')
const CinePlayer = registerPlugin<CinePlayerPlugin>('CinePlayer')
const CineWebBypass = registerPlugin<CineWebBypassPlugin>('CineWebBypass')
const CineDownload = registerPlugin<CineDownloadPlugin>('CineDownload')

const DEFAULT_COMIC_READER_PREFS: ComicReaderPrefs = {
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

const APP_VERSION = '2.0.0'
const REPO_OWNER = 'q43353646'
const REPO_NAME = 'CineBox'
const RELEASES_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`
const RELEASES_PAGE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`

const DEFAULT_SETTINGS: AppSettings = {
  themeMode: 'light',
  showProxySources: false,
  proxyMode: 'auto',
  manualProxyUrl: '',
  pureFilter: true,
  blockedKeywords: [
    '伦理',
    '福利',
    '写真',
    '美女',
    '里番',
    '三级',
    '成人',
    '午夜',
    '情色',
    '色情',
    '日韩伦理',
    '港台伦理',
    '西方伦理',
    '解说',
    '预告'
  ],
  adFilterEnabled: true,
  autoResume: true,
  autoNextEpisode: true,
  autoSwitchOnError: true,
  incognitoMode: false,
  disableAnimations: false,
  defaultSpeed: 1,
  longPressSpeed: 2,
  seekStepSec: 15,
  defaultSkipIntroSec: 0,
  controlHideSec: 4,
  defaultAspectRatio: 'default',
  danmakuEnabled: true,
  danmakuSources: {
    bilibili: true,
    qq: true,
    iqiyi: true,
    youku: true,
    mgtv: true,
    renren: false,
    sohu: false,
    migu: false,
    leshi: false,
    xigua: false,
    maiduidui: false,
    hanjutv: false,
    dongmanguo: false,
    jcy: false,
    bahamut: false,
    custom: false
  },
  danmakuOpacity: 0.85,
  danmakuFontSize: 20,
  danmakuFontWeight: 600,
  danmakuSpeed: 7.5,
  danmakuDurationSec: 8,
  danmakuAreaPercent: 75,
  danmakuLineHeight: 1.4,
  danmakuMarginBottom: '25%',
  danmakuAntiOverlap: true,
  danmakuMassiveMode: false,
  danmakuFollowSpeed: true,
  danmakuShowTop: true,
  danmakuShowBottom: true,
  danmakuShowScroll: true,
  danmakuDedup: true,
  danmakuStroke: true,
  danmakuStrokeWidth: 1.5,
  danmakuColorEnabled: true,
  danmakuConvertMode: 'none',
  danmakuBlockWords: [],
  customDanmakuApi: '',
  customDanmakuToken: '',
  subscriptionUrl: '',
  externalPlayerPath: '',
  githubProxyPrefix: '',
  autoCheckUpdate: true,
  ignoredUpdateVersion: '',
  alwaysOnTop: false,
  allowCellularDownload: false,
  webdav: {
    enabled: false,
    serverUrl: '',
    username: '',
    password: '',
    syncHistory: true,
    syncFavorites: true,
    syncDanmakuBlockWords: true,
    syncSources: false
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] || 0
    const db = pb[i] || 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

async function prefGet<T>(key: string, fallback: T): Promise<T> {
  try {
    const { value } = await Preferences.get({ key: `cb_${key}` })
    if (!value) return fallback
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

async function prefSet(key: string, data: unknown): Promise<void> {
  try {
    await Preferences.set({ key: `cb_${key}`, value: JSON.stringify(data) })
  } catch {
    // ignore storage quota errors
  }
}

export function createAndroidCineBoxApi(): Window['cinebox'] {
  let proxyBaseUrl = ''
  let proxyReadyPromise: Promise<string> | null = null

  // In-memory state mirrors synced with @capacitor/preferences
  let settingsCache: AppSettings = { ...DEFAULT_SETTINGS }
  let sourcesCache: VideoSource[] | null = null
  let webRulesCache: WebSiteRule[] | null = null
  let historyCache: WatchHistoryItem[] | null = null
  let searchHistoryCache: string[] | null = null
  let favoritesCache: FavoriteItem[] | null = null
  let comicBookshelfCache: ComicBookshelfItem[] | null = null
  let comicHistoryCache: ComicHistoryItem[] | null = null
  let comicSourcePrefsCache: ComicSourceUserPref[] | null = null
  let comicReaderPrefsCache: ComicReaderPrefs | null = null

  async function loadComicBookshelf(): Promise<ComicBookshelfItem[]> {
    if (!comicBookshelfCache) {
      comicBookshelfCache = await prefGet<ComicBookshelfItem[]>('comicBookshelf', [])
    }
    return [...comicBookshelfCache]
  }

  async function loadComicHistory(): Promise<ComicHistoryItem[]> {
    if (!comicHistoryCache) {
      comicHistoryCache = await prefGet<ComicHistoryItem[]>('comicHistory', [])
    }
    return [...comicHistoryCache]
  }

  async function loadComicSourcePrefs(): Promise<ComicSourceUserPref[]> {
    if (!comicSourcePrefsCache) {
      comicSourcePrefsCache = await prefGet<ComicSourceUserPref[]>('comicSourcePrefs', [])
    }
    return [...comicSourcePrefsCache]
  }

  async function loadComicReaderPrefs(): Promise<ComicReaderPrefs> {
    if (!comicReaderPrefsCache) {
      const saved = await prefGet<Partial<ComicReaderPrefs>>('comicReaderPrefs', {})
      comicReaderPrefsCache = {
        ...DEFAULT_COMIC_READER_PREFS,
        ...saved,
        defaultRegionSources: {
          ...DEFAULT_COMIC_READER_PREFS.defaultRegionSources,
          ...(saved.defaultRegionSources || {})
        }
      }
    }
    return {
      ...comicReaderPrefsCache,
      defaultRegionSources: { ...comicReaderPrefsCache.defaultRegionSources }
    }
  }
  let skipConfigsCache: Record<string, SkipConfig> | null = null
  let localDanmakuCache: Record<string, DanmakuItem[]> | null = null
  let localReviewsCache: Record<string, MediaReviewItem[]> | null = null
  const lineCache = new Map<string, { at: number; lines: SourceLine[]; meta?: Partial<AggregatedSearchResult> }>()
  let activeSearchToken = 0
  const cancelActiveSearch = () => {
    activeSearchToken++
  }

  // Event listeners
  const linesChunkListeners = new Set<(ev: LinesChunkEvent) => void>()
  const searchProgressListeners = new Set<(ev: SearchProgressEvent) => void>()
  const searchChunkListeners = new Set<(ev: SearchChunkEvent) => void>()
  const danmakuStreamListeners = new Set<(ev: DanmakuStreamEvent) => void>()
  const updateStateListeners = new Set<(st: UpdateState) => void>()

  let updateState: UpdateState = {
    status: 'idle',
    currentVersion: APP_VERSION,
    releaseUrl: RELEASES_PAGE,
    isPortable: false
  }

  const emitUpdateState = (patch: Partial<UpdateState>) => {
    updateState = { ...updateState, ...patch }
    updateStateListeners.forEach((cb) => cb({ ...updateState }))
  }

  const ensureProxyStarted = async (): Promise<string> => {
    if (proxyBaseUrl) return proxyBaseUrl
    if (!Capacitor.isNativePlatform()) return ''
    if (!proxyReadyPromise) {
      proxyReadyPromise = CineProxy.start()
        .then((res) => {
          proxyBaseUrl = res.baseUrl || ''
          return proxyBaseUrl
        })
        .catch(() => '')
    }
    return proxyReadyPromise
  }

  const wrapImage = (url: string): string => {
    return resolveRenderablePosterUrl(url, proxyBaseUrl)
  }

  // Native OkHttp transport (falls back to fetch when previewing in browser)
  const transport: HttpTransport = {
    async request(req) {
      const fullUrl = buildUrlWithParams(req.url, req.params)
      if (Capacitor.isNativePlatform()) {
        const res = await CineHttp.request({
          url: fullUrl,
          method: req.method || 'GET',
          headers: req.headers,
          body: req.body,
          responseType: req.responseType === 'base64' ? 'base64' : 'text',
          timeoutMs: req.timeoutMs || 10000,
          requiresProxy: req.requiresProxy,
          manualProxyUrl:
            settingsCache.proxyMode === 'manual' ? settingsCache.manualProxyUrl : undefined
        })
        return {
          status: res.status,
          headers: res.headers || {},
          text: res.text || '',
          base64: res.base64
        }
      }
      // Browser dev fallback
      const resp = await fetch(fullUrl, {
        method: req.method || 'GET',
        headers: req.headers,
        body: req.body
      })
      const text = await resp.text()
      const headers: Record<string, string> = {}
      resp.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v
      })
      return { status: resp.status, headers, text }
    }
  }

  const mediaEngine = new MobileMediaEngine(transport)
  const danmakuEngine = new MobileDanmakuEngine(transport, () => settingsCache)

  // Listen to native APK download progress events
  if (Capacitor.isNativePlatform()) {
    CineUpdater.addListener('downloadProgress', (ev) => {
      emitUpdateState({
        status: 'downloading',
        percent: Math.round(ev.percent * 10) / 10,
        transferred: ev.transferred,
        total: ev.total,
        bytesPerSecond: ev.bytesPerSecond
      })
    }).catch(() => {})
  }

  const loadSettings = async (): Promise<AppSettings> => {
    const saved = await prefGet<Partial<AppSettings>>('settings', {})
    settingsCache = {
      ...DEFAULT_SETTINGS,
      ...saved,
      danmakuSources: {
        ...DEFAULT_SETTINGS.danmakuSources,
        ...(saved.danmakuSources || {})
      },
      webdav: {
        ...DEFAULT_SETTINGS.webdav,
        ...(saved.webdav || {})
      }
    }
    return { ...settingsCache }
  }

  const loadSources = async (): Promise<VideoSource[]> => {
    if (sourcesCache) return sourcesCache
    const saved = await prefGet<VideoSource[] | null>('sources', null)
    if (saved && saved.length > 0) {
      sourcesCache = saved
    } else {
      sourcesCache = (defaultSourcesJson as unknown as VideoSource[]).map((s) => ({ ...s }))
      await prefSet('sources', sourcesCache)
    }
    return sourcesCache
  }

  const loadWebRules = async (): Promise<WebSiteRule[]> => {
    if (webRulesCache) return webRulesCache
    const saved = await prefGet<WebSiteRule[] | null>('webRules', null)
    const defaults = defaultWebRulesJson as unknown as WebSiteRule[]
    const { rules, changed } = mergeDefaultWebRules(saved, defaults)
    webRulesCache = rules
    if (changed) {
      await prefSet('webRules', webRulesCache)
    }
    return webRulesCache
  }

  const loadHistory = async (): Promise<WatchHistoryItem[]> => {
    await ensureProxyStarted()
    if (!historyCache) historyCache = await prefGet<WatchHistoryItem[]>('history', [])
    return [...historyCache]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((item) => ({
        ...item,
        poster: wrapImage(item.poster)
      }))
  }

  const loadFavorites = async (): Promise<FavoriteItem[]> => {
    await ensureProxyStarted()
    if (!favoritesCache) favoritesCache = await prefGet<FavoriteItem[]>('favorites', [])
    return [...favoritesCache]
      .sort((a, b) => b.addedAt - a.addedAt)
      .map((item) => ({
        ...item,
        poster: wrapImage(item.poster)
      }))
  }

  const loadSearchHistory = async (): Promise<string[]> => {
    if (!searchHistoryCache) searchHistoryCache = await prefGet<string[]>('searchHistory', [])
    return [...searchHistoryCache]
  }

  const loadSkipConfigs = async (): Promise<Record<string, SkipConfig>> => {
    if (!skipConfigsCache) skipConfigsCache = await prefGet<Record<string, SkipConfig>>('skipConfigs', {})
    return skipConfigsCache
  }

  const loadLocalDanmaku = async (): Promise<Record<string, DanmakuItem[]>> => {
    if (!localDanmakuCache) localDanmakuCache = await prefGet<Record<string, DanmakuItem[]>>('localDanmaku', {})
    return localDanmakuCache
  }

  const loadLocalReviews = async (): Promise<Record<string, MediaReviewItem[]>> => {
    if (!localReviewsCache) localReviewsCache = await prefGet<Record<string, MediaReviewItem[]>>('localReviews', {})
    return localReviewsCache
  }

  const rankLines = (list: SourceLine[]): SourceLine[] => {
    return rankLinesFluencyFirst(list, sharedLineHealth)
  }

  const applyProxyPrefix = (url: string): string => {
    const prefix = (settingsCache.githubProxyPrefix || '').trim()
    if (!prefix) return url
    return `${prefix.endsWith('/') ? prefix : `${prefix}/`}${url}`
  }

  const api: Window['cinebox'] = {
    // ---- Window Controls (no-op on Android) ----
    windowMinimize: async () => {},
    windowToggleMaximize: async () => false,
    windowClose: async () => {},
    windowSetAlwaysOnTop: async () => {},
    openExternal: async (url: string) => {
      if (Capacitor.isNativePlatform()) {
        await CineUpdater.openUrl({ url }).catch(() => window.open(url, '_blank'))
      } else {
        window.open(url, '_blank')
      }
    },
    getAppInfo: async () => {
      await loadSettings()
      const base = await ensureProxyStarted()
      // 延迟 3 秒静默检查 GitHub Releases 更新
      if (settingsCache.autoCheckUpdate) {
        setTimeout(() => {
          api.checkForUpdates(true).catch(() => {})
        }, 3000)
      }
      return {
        version: APP_VERSION,
        proxyBaseUrl: base,
        dataDir: 'Android/data/com.q43353646.cinebox',
        isPortable: false
      }
    },

    // ---- Catalog, Detail & Reviews ----
    getCatalog: async (query: CatalogQuery): Promise<CatalogResponse> => {
      await ensureProxyStarted()
      const s = await loadSettings()
      if (query.mode === 'source') {
        const sources = await loadSources()
        const target =
          sources.find((src) => src.id === query.sourceId && src.enabled) ||
          sources.find((src) => src.enabled) ||
          sources[0]
        if (!target) return { items: [], hasMore: false, warning: '暂无可用采集源' }
        const res = await mediaEngine.browseSource(target, {
          typeId: query.typeId,
          page: query.page,
          pureFilter: s.pureFilter,
          blockedKeywords: s.blockedKeywords
        })
        return { items: res.items, categories: res.categories, hasMore: res.hasMore }
      }
      return mediaEngine.fetchDoubanCatalog(query, wrapImage)
    },

    getMediaDetail: async (summary: MediaSummary): Promise<MediaDetail> => {
      await ensureProxyStarted()
      return mediaEngine.fetchMediaDetail(summary, wrapImage)
    },

    getMoreReviews: async (payload) => {
      await ensureProxyStarted()
      return mediaEngine.fetchMoreReviews(
        payload.doubanId,
        payload.mediaKind,
        payload.start,
        payload.count || 15,
        wrapImage
      )
    },

    getLocalReviews: async (mediaKey: string) => {
      const map = await loadLocalReviews()
      return map[mediaKey] || []
    },

    addLocalReview: async ({ mediaKey, comment, rating }) => {
      const map = await loadLocalReviews()
      const list = map[mediaKey] || []
      list.unshift({
        id: `local_${Date.now()}`,
        author: '我（本地短评）',
        avatar: '',
        rating: Math.max(1, Math.min(5, Math.round(rating))),
        createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
        comment: comment.trim(),
        voteCount: 0,
        isLocal: true
      })
      map[mediaKey] = list
      await prefSet('localReviews', map)
      return list
    },

    // ---- Proxy Status & Search ----
    getProxyStatus: async () => {
      const s = await loadSettings()
      const manual = s.proxyMode === 'manual' && Boolean(s.manualProxyUrl)
      return {
        enabled: manual,
        proxyUrl: manual ? s.manualProxyUrl : '',
        source: manual ? 'manual' : 'system',
        systemProxyUrl: '',
        mode: s.proxyMode,
        showProxySources: s.showProxySources
      }
    },

    searchAll: async (query: string) => {
      const cleanQuery = String(query || '').trim()
      if (!cleanQuery) return []

      const myToken = ++activeSearchToken
      const isCancelled = () => myToken !== activeSearchToken

      await ensureProxyStarted()
      const [s, sources, webRules] = await Promise.all([loadSettings(), loadSources(), loadWebRules()])
      if (isCancelled()) return []

      const activeMacCount = sources.filter((src) => src.enabled).length
      const activeWebCount = webRules.filter(
        (r) => r.enabled && (!r.requiresProxy || s.showProxySources)
      ).length
      const totalSources = activeMacCount + activeWebCount
      let macDone = 0
      let webDone = 0

      const merged = new Map<string, AggregatedSearchResult>()
      const lineKeyOf = (l: SourceLine) => `${l.sourceId}:${l.vodId}:${l.playFrom}`

      const emitProgress = () => {
        if (isCancelled()) return
        searchProgressListeners.forEach((cb) =>
          cb({ query: cleanQuery, doneSources: macDone + webDone, totalSources })
        )
      }

      const buildSortedList = (): AggregatedSearchResult[] => {
        const list = Array.from(merged.values()).map((item) => ({
          ...item,
          poster: item.poster ? wrapImage(item.poster) : '',
          lines: rankLines(item.lines)
        }))
        list.sort((a, b) => {
          const relDiff = scoreTitleRelevance(b.title, cleanQuery) - scoreTitleRelevance(a.title, cleanQuery)
          if (relDiff !== 0) return relDiff
          return b.lines.length - a.lines.length
        })
        return list
      }

      let lastEmitAt = 0
      const emitChunk = (done: boolean, force = false) => {
        if (isCancelled()) return
        const now = Date.now()
        if (!force && !done && now - lastEmitAt < 180) return
        lastEmitAt = now
        const results = buildSortedList()
        searchChunkListeners.forEach((cb) => cb({ query: cleanQuery, results, done }))
      }

      const mergeItem = (incoming: AggregatedSearchResult) => {
        const normKey = normalizeTitle(incoming.title) || incoming.key
        const existing = merged.get(normKey)
        if (!existing) {
          merged.set(normKey, {
            ...incoming,
            key: normKey,
            lines: [...incoming.lines]
          })
          return
        }
        if (!existing.poster && incoming.poster) existing.poster = incoming.poster
        if (!existing.description && incoming.description) existing.description = incoming.description
        if (!existing.actors && incoming.actors) existing.actors = incoming.actors
        if (!existing.year && incoming.year) existing.year = incoming.year
        if (!existing.area && incoming.area) existing.area = incoming.area
        if (!existing.typeName && incoming.typeName) existing.typeName = incoming.typeName
        if (!existing.remarks && incoming.remarks) existing.remarks = incoming.remarks
        const seenKeys = new Set(existing.lines.map(lineKeyOf))
        for (const l of incoming.lines) {
          const k = lineKeyOf(l)
          if (!seenKeys.has(k)) {
            seenKeys.add(k)
            existing.lines.push(l)
          }
        }
      }

      emitProgress()

      const macTask = mediaEngine
        .searchMacSources(cleanQuery, sources, {
          pureFilter: s.pureFilter,
          blockedKeywords: s.blockedKeywords,
          onProgress: (done) => {
            macDone = done
            emitProgress()
          }
        })
        .then((macResults) => {
          if (isCancelled()) return
          for (const r of macResults) mergeItem(r)
          emitChunk(false, true)
        })
        .catch(() => {
          macDone = activeMacCount
          emitProgress()
        })

      const webTask = mediaEngine
        .searchAllWebRules(cleanQuery, webRules, {
          showProxySources: s.showProxySources,
          maxConcurrency: 5,
          isCancelled,
          onProgress: (done) => {
            webDone = done
            emitProgress()
          },
          onHit: (hit) => {
            if (isCancelled()) return
            const key = normalizeTitle(hit.title) || hit.title
            mergeItem({
              key,
              title: hit.title,
              poster: hit.poster,
              remarks: hit.remarks,
              typeName: hit.typeName,
              lines: hit.lines
            })
            emitChunk(false)
          }
        })
        .catch(() => {
          webDone = activeWebCount
          emitProgress()
        })

      await Promise.all([macTask, webTask])
      if (isCancelled()) return buildSortedList()
      const finalList = buildSortedList()
      emitChunk(true, true)
      return finalList
    },

    resolveMacLines: async ({ title }) => {
      const s = await loadSettings()
      const sources = await loadSources()
      const agg = await mediaEngine.searchMacSources(title, sources, {
        pureFilter: s.pureFilter,
        blockedKeywords: s.blockedKeywords,
        exactTitle: title
      })
      const norm = normalizeTitle(title)
      const hit = agg.find((r) => r.key === norm) || agg.find((r) => r.key.includes(norm)) || agg[0]
      return { lines: hit?.lines || [], meta: hit }
    },

    resolveWebLines: async ({ title, typeName, area }) => {
      const s = await loadSettings()
      const rules = await loadWebRules()
      return mediaEngine.resolveWebLinesForTitle(title, rules, {
        showProxySources: s.showProxySources,
        typeName,
        area
      })
    },

    resolveLinesForTitle: async ({ title, typeName, area }) => {
      const [mac, web] = await Promise.all([
        api.resolveMacLines({ title }),
        api.resolveWebLines({ title, typeName, area })
      ])
      return { lines: rankLines([...mac.lines, ...web]), meta: mac.meta }
    },

    resolveLinesStream: async ({ requestId, title, typeName, area, forceRefresh }) => {
      const cacheKey = normalizeTitle(title)
      if (!forceRefresh) {
        const hit = lineCache.get(cacheKey)
        if (hit && Date.now() - hit.at < 20 * 60 * 1000) {
          const ev: LinesChunkEvent = {
            requestId,
            lines: hit.lines,
            meta: hit.meta,
            done: true,
            fromCache: true,
            bestLineKey: hit.lines[0]
              ? `${hit.lines[0].sourceId}:${hit.lines[0].vodId}:${hit.lines[0].playFrom}`
              : undefined
          }
          linesChunkListeners.forEach((cb) => cb(ev))
          return { lines: hit.lines, meta: hit.meta, fromCache: true }
        }
      }

      const s = await loadSettings()
      const [sources, rules] = await Promise.all([loadSources(), loadWebRules()])
      const collected: SourceLine[] = []
      const seen = new Set<string>()
      let meta: Partial<AggregatedSearchResult> | undefined

      const pushLines = (incoming: SourceLine[], m?: Partial<AggregatedSearchResult>) => {
        if (m && !meta) meta = m
        const fresh: SourceLine[] = []
        for (const l of incoming) {
          const k = `${l.sourceId}:${l.vodId}:${l.playFrom}`
          if (seen.has(k)) continue
          seen.add(k)
          collected.push(l)
          fresh.push(l)
        }
        if (fresh.length > 0) {
          linesChunkListeners.forEach((cb) =>
            cb({ requestId, lines: fresh, meta, done: false })
          )
        }
      }

      await Promise.all([
        mediaEngine.searchMacSources(title, sources, {
          pureFilter: s.pureFilter,
          blockedKeywords: s.blockedKeywords,
          exactTitle: title,
          onMatchedLines: (lines, m) => pushLines(lines, m)
        }),
        mediaEngine.resolveWebLinesForTitle(title, rules, {
          showProxySources: s.showProxySources,
          typeName,
          area,
          onChunk: (lines) => pushLines(lines)
        })
      ])

      const ranked = rankLines(collected)
      if (ranked.length > 0) lineCache.set(cacheKey, { at: Date.now(), lines: ranked, meta })
      const bestLineKey = ranked[0]
        ? `${ranked[0].sourceId}:${ranked[0].vodId}:${ranked[0].playFrom}`
        : undefined
      linesChunkListeners.forEach((cb) =>
        cb({ requestId, lines: ranked, meta, done: true, bestLineKey })
      )
      return { lines: ranked, meta }
    },

    onLinesChunk: (cb) => {
      linesChunkListeners.add(cb)
      return () => {
        linesChunkListeners.delete(cb)
      }
    },
    onSearchProgress: (cb) => {
      searchProgressListeners.add(cb)
      return () => {
        searchProgressListeners.delete(cb)
      }
    },
    onSearchChunk: (cb) => {
      searchChunkListeners.add(cb)
      return () => {
        searchChunkListeners.delete(cb)
      }
    },

    // ---- Stream Proxy & Sniffer ----
    getPlayableUrl: async ({ url, adFilter, referer, needsSniff }) => {
      let targetUrl = String(url || '').trim()
      let finalRef = referer || ''
      if (needsSniff && Capacitor.isNativePlatform()) {
        const sniffed = await CineSniffer.sniff({ url: targetUrl, referer: finalRef, timeoutMs: 13000 })
        targetUrl = sniffed.streamUrl || targetUrl
        finalRef = sniffed.referer || finalRef
      }
      const isHls = /\.m3u8(\?|$)/i.test(targetUrl) || targetUrl.toLowerCase().includes('m3u8')
      const base = await ensureProxyStarted()
      if (isHls && base) {
        const params = new URLSearchParams({ url: targetUrl, adFilter: adFilter ? '1' : '0' })
        if (finalRef) params.set('referer', finalRef)
        return {
          playableUrl: `${base}/proxy/index.m3u8?${params.toString()}`,
          resolvedRawUrl: targetUrl,
          isHls: true
        }
      }
      if (base && /^https?:\/\//i.test(targetUrl)) {
        const params = new URLSearchParams({ url: targetUrl })
        if (finalRef) params.set('referer', finalRef)
        return {
          playableUrl: `${base}/proxy/media?${params.toString()}`,
          resolvedRawUrl: targetUrl,
          isHls: false
        }
      }
      return { playableUrl: targetUrl, resolvedRawUrl: targetUrl, isHls }
    },

    getAdStats: async (targetUrl: string) => {
      if (!Capacitor.isNativePlatform()) return null
      return CineProxy.getAdStats({ url: targetUrl }).catch(() => null)
    },

    probeStreamLines: async () => [],
    getStreamStats: async () => ({ recentKbps: 0, lastHost: '', lastUpdatedAt: 0, sampleSeq: 0 }),
    reportSlowLine: async ({ sourceId, url }) => {
      sharedLineHealth.reportSlow(sourceId || '', url)
      return true
    },
    recordLineSpeed: async ({ sourceId, url, kbps }) => {
      sharedLineHealth.recordMeasuredSpeed(sourceId || '', url, kbps)
      return true
    },

    launchExternalPlayer: async ({ url }) => {
      await api.openExternal(url)
      return { ok: true }
    },
    pickExternalPlayerExe: async () => null,

    // ---- Danmaku (5 Major Platforms + Custom + Local XML) ----
    fetchDanmaku: async ({ title, episode, episodeName }) => {
      return danmakuEngine.fetchAutoStream(title, episode, episodeName)
    },

    fetchDanmakuStream: async ({ requestId, title, episode, episodeName }) => {
      return danmakuEngine.fetchAutoStream(title, episode, episodeName, (update) => {
        danmakuStreamListeners.forEach((cb) => cb({ requestId, ...update }))
      })
    },

    onDanmakuStreamUpdate: (cb) => {
      danmakuStreamListeners.add(cb)
      return () => {
        danmakuStreamListeners.delete(cb)
      }
    },

    clearDanmakuCache: async () => {
      danmakuEngine.clearCache()
      return true
    },

    clearLineCache: async () => {
      lineCache.clear()
      return true
    },

    openDataDir: async () => false,

    searchDanmakuCandidates: async (keyword: string): Promise<DanmakuCandidate[]> => {
      return danmakuEngine.searchCandidates(keyword)
    },

    fetchDanmakuByCandidate: async ({ candidate, episode }): Promise<DanmakuResult> => {
      return danmakuEngine.fetchByCandidate(candidate, episode)
    },

    fetchDanmakuByUrl: async (officialUrl: string): Promise<DanmakuResult> => {
      return danmakuEngine.fetchByUrl(officialUrl)
    },

    importDanmakuXmlFile: async () => {
      return new Promise((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = '.xml,text/xml'
        input.onchange = async () => {
          const file = input.files?.[0]
          if (!file) return resolve(null)
          const xml = await file.text()
          resolve({ items: parseBilibiliXmlDanmaku(xml, 'xml'), fileName: file.name })
        }
        input.click()
      })
    },

    getLocalDanmaku: async (episodeKey: string) => {
      const map = await loadLocalDanmaku()
      return map[episodeKey] || []
    },

    addLocalDanmaku: async ({ episodeKey, item }) => {
      const map = await loadLocalDanmaku()
      const list = map[episodeKey] || []
      list.push({ ...item, source: 'local' })
      map[episodeKey] = list
      await prefSet('localDanmaku', map)
      return list
    },

    // ---- MacCMS Sources ----
    getSources: loadSources,
    saveSources: async (sources: VideoSource[]) => {
      sourcesCache = sources
      await prefSet('sources', sources)
      return sources
    },
    resetDefaultSources: async () => {
      sourcesCache = (defaultSourcesJson as unknown as VideoSource[]).map((s) => ({ ...s }))
      await prefSet('sources', sourcesCache)
      return sourcesCache
    },
    testSource: async (source: VideoSource) => {
      const checked = await mediaEngine.testSource(source)
      const list = await loadSources()
      sourcesCache = list.map((s) => (s.id === checked.id ? checked : s))
      await prefSet('sources', sourcesCache)
      return checked
    },
    testAllSources: async () => {
      const list = await loadSources()
      const checked = await Promise.all(list.map((s) => mediaEngine.testSource(s)))
      sourcesCache = checked
      await prefSet('sources', checked)
      return checked
    },
    importSourcesJson: async (rawText: string) => {
      const parsed = JSON.parse(rawText)
      const incoming: VideoSource[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.sites)
          ? parsed.sites
          : []
      const existing = await loadSources()
      const seen = new Set(existing.map((s) => s.api))
      const toAdd = incoming
        .filter((x) => x?.api && /^https?:\/\//i.test(x.api) && !seen.has(x.api))
        .map((x, idx) => ({
          id: x.id || `imp_${Date.now()}_${idx}`,
          name: x.name || '导入源',
          api: x.api.trim(),
          format: 'auto' as const,
          enabled: x.enabled !== false
        }))
      sourcesCache = [...existing, ...toAdd]
      await prefSet('sources', sourcesCache)
      return { added: toAdd.length, total: sourcesCache.length, sources: sourcesCache }
    },
    syncSubscription: async (url: string) => {
      const res = await transport.request({ url, method: 'GET', timeoutMs: 12000 })
      return api.importSourcesJson(res.text)
    },

    // ---- Web Rules ----
    getWebRules: loadWebRules,
    saveWebRules: async (rules: WebSiteRule[]) => {
      webRulesCache = rules
      await prefSet('webRules', rules)
      return rules
    },
    resetDefaultWebRules: async () => {
      webRulesCache = (defaultWebRulesJson as unknown as WebSiteRule[]).map((r) => ({ ...r }))
      await prefSet('webRules', webRulesCache)
      return webRulesCache
    },
    testWebRule: async (rule: WebSiteRule) => {
      const checked = await mediaEngine.testWebRule(rule)
      const all = await loadWebRules()
      webRulesCache = all.map((r) => (r.id === checked.id ? checked : r))
      await prefSet('webRules', webRulesCache)
      return checked
    },
    testAllWebRules: async (onlyCategory?: string) => {
      const all = await loadWebRules()
      const targets = all.filter((r) => {
        if (!onlyCategory || onlyCategory === 'all') return !r.requiresProxy
        if (onlyCategory === 'proxy') return Boolean(r.requiresProxy)
        return !r.requiresProxy && (r.category || 'cinema') === onlyCategory
      })
      const checkedMap = new Map<string, WebSiteRule>()
      let cursor = 0
      const worker = async () => {
        while (cursor < targets.length) {
          const rule = targets[cursor++]
          const res = await mediaEngine.testWebRule(rule)
          checkedMap.set(res.id, res)
        }
      }
      await Promise.all(Array.from({ length: Math.min(5, targets.length) }, () => worker()))
      webRulesCache = all.map((r) => checkedMap.get(r.id) || r)
      await prefSet('webRules', webRulesCache)
      return webRulesCache
    },
    importWebRulesJson: async (rawText: string) => {
      const parsed = JSON.parse(rawText)
      const incoming = parseImportedWebRulesForMobile(parsed)
      const existing = await loadWebRules()
      const seen = new Set(existing.map((r) => r.baseUrl.toLowerCase()))
      const toAdd = incoming.filter((r) => r.baseUrl && !seen.has(r.baseUrl.toLowerCase()))
      webRulesCache = [...existing, ...toAdd]
      await prefSet('webRules', webRulesCache)
      return { added: toAdd.length, total: webRulesCache.length, rules: webRulesCache }
    },
    probeAndAddWebRules: async (): Promise<{
      added: number
      total: number
      results: WebRuleProbeResult[]
      rules: WebSiteRule[]
    }> => {
      const rules = await loadWebRules()
      return { added: 0, total: rules.length, results: [], rules }
    },

    // ---- History, Search History, Favorites, Skip & Settings ----
    getHistory: loadHistory,
    upsertHistory: async (item: WatchHistoryItem) => {
      if (!historyCache) historyCache = await prefGet<WatchHistoryItem[]>('history', [])
      const cleanItem: WatchHistoryItem = {
        ...item,
        poster: stripLocalImageProxyUrl(item.poster)
      }
      const list = [...historyCache]
      const idx = list.findIndex((h) => h.key === cleanItem.key)
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          ...cleanItem,
          poster: cleanItem.poster || stripLocalImageProxyUrl(list[idx].poster),
          updatedAt: Date.now()
        }
      } else {
        list.unshift({ ...cleanItem, updatedAt: Date.now() })
      }
      historyCache = list.slice(0, 300)
      await prefSet('history', historyCache)
      return loadHistory()
    },
    removeHistory: async (key: string) => {
      if (!historyCache) historyCache = await prefGet<WatchHistoryItem[]>('history', [])
      historyCache = historyCache.filter((h) => h.key !== key)
      await prefSet('history', historyCache)
      return loadHistory()
    },
    clearHistory: async () => {
      historyCache = []
      await prefSet('history', [])
      return []
    },

    getSearchHistory: loadSearchHistory,
    addSearchHistory: async (keyword: string) => {
      const clean = String(keyword || '').trim()
      const list = await loadSearchHistory()
      if (!clean || settingsCache.incognitoMode) return list
      searchHistoryCache = [clean, ...list.filter((k) => k !== clean)].slice(0, 15)
      await prefSet('searchHistory', searchHistoryCache)
      return [...searchHistoryCache]
    },
    removeSearchHistory: async (keyword: string) => {
      const list = await loadSearchHistory()
      searchHistoryCache = list.filter((k) => k !== keyword)
      await prefSet('searchHistory', searchHistoryCache)
      return [...searchHistoryCache]
    },
    clearSearchHistory: async () => {
      searchHistoryCache = []
      await prefSet('searchHistory', [])
      return []
    },

    getFavorites: loadFavorites,
    toggleFavorite: async (item: Omit<FavoriteItem, 'addedAt'>) => {
      if (!favoritesCache) favoritesCache = await prefGet<FavoriteItem[]>('favorites', [])
      const exists = favoritesCache.some((f) => f.key === item.key)
      if (exists) {
        favoritesCache = favoritesCache.filter((f) => f.key !== item.key)
        await prefSet('favorites', favoritesCache)
        return { favorited: false, list: await loadFavorites() }
      }
      const cleanItem: FavoriteItem = {
        ...item,
        poster: stripLocalImageProxyUrl(item.poster),
        addedAt: Date.now()
      }
      favoritesCache = [cleanItem, ...favoritesCache]
      await prefSet('favorites', favoritesCache)
      return { favorited: true, list: await loadFavorites() }
    },

    getSkipConfig: async (mediaKey: string) => {
      const map = await loadSkipConfigs()
      return map[mediaKey] || { introSec: 0, outroSec: 0 }
    },
    saveSkipConfig: async ({ mediaKey, config }) => {
      const map = await loadSkipConfigs()
      map[mediaKey] = {
        introSec: Math.max(0, Math.round(config.introSec)),
        outroSec: Math.max(0, Math.round(config.outroSec))
      }
      await prefSet('skipConfigs', map)
      return map[mediaKey]
    },

    getSettings: loadSettings,
    updateSettings: async (patch: Partial<AppSettings>) => {
      await loadSettings()
      settingsCache = {
        ...settingsCache,
        ...patch,
        danmakuSources: {
          ...DEFAULT_SETTINGS.danmakuSources,
          ...settingsCache.danmakuSources,
          ...(patch.danmakuSources || {})
        },
        webdav: {
          ...DEFAULT_SETTINGS.webdav,
          ...settingsCache.webdav,
          ...(patch.webdav || {})
        }
      }
      await prefSet('settings', settingsCache)
      return { ...settingsCache }
    },

    // ---- WebDAV Multi-Device Sync ----
    testWebDav: async (
      cfg: Pick<WebDavConfig, 'serverUrl' | 'username' | 'password'>
    ): Promise<WebDavTestResult> => {
      return testWebDavConnection(cfg, transport)
    },

    syncWebDav: async (scope: WebDavSyncScope = 'all'): Promise<WebDavSyncResult> => {
      const s = await loadSettings()
      const [history, favorites, sources, webRules, comicBookshelf, comicHistory, comicSourcePrefs, comicReaderPrefs] =
        await Promise.all([
          loadHistory(),
          loadFavorites(),
          loadSources(),
          loadWebRules(),
          loadComicBookshelf(),
          loadComicHistory(),
          loadComicSourcePrefs(),
          loadComicReaderPrefs()
        ])
      const { result, merged } = await performWebDavSync(
        s.webdav,
        {
          history,
          favorites,
          danmakuBlockWords: s.danmakuBlockWords || [],
          sources,
          webRules,
          comicBookshelf,
          comicHistory,
          comicSourcePrefs,
          comicReaderPrefs
        },
        scope,
        transport
      )
      if (result.ok) {
        const wantWatch = scope === 'all' || scope === 'watch'
        const wantRules = scope === 'all' || scope === 'rules'
        if (wantWatch && s.webdav.syncHistory) {
          historyCache = merged.history.map((h) => ({
            ...h,
            poster: stripLocalImageProxyUrl(h.poster)
          }))
          await prefSet('history', historyCache)
          if (Array.isArray(merged.comicHistory)) {
            comicHistoryCache = merged.comicHistory.map((h) => ({
              ...h,
              cover: stripLocalImageProxyUrl(h.cover)
            }))
            await prefSet('comicHistory', comicHistoryCache)
          }
        }
        if (wantWatch && s.webdav.syncFavorites) {
          favoritesCache = merged.favorites.map((f) => ({
            ...f,
            poster: stripLocalImageProxyUrl(f.poster)
          }))
          await prefSet('favorites', favoritesCache)
          if (Array.isArray(merged.comicBookshelf)) {
            comicBookshelfCache = merged.comicBookshelf.map((b) => ({
              ...b,
              cover: stripLocalImageProxyUrl(b.cover)
            }))
            await prefSet('comicBookshelf', comicBookshelfCache)
          }
        }
        if (wantRules && s.webdav.syncSources) {
          sourcesCache = merged.sources
          webRulesCache = merged.webRules
          await prefSet('sources', sourcesCache)
          await prefSet('webRules', webRulesCache)
          if (Array.isArray(merged.comicSourcePrefs)) {
            comicSourcePrefsCache = merged.comicSourcePrefs
            await prefSet('comicSourcePrefs', comicSourcePrefsCache)
          }
        }
        if (merged.comicReaderPrefs) {
          comicReaderPrefsCache = {
            ...DEFAULT_COMIC_READER_PREFS,
            ...merged.comicReaderPrefs,
            defaultRegionSources: {
              ...DEFAULT_COMIC_READER_PREFS.defaultRegionSources,
              ...(merged.comicReaderPrefs.defaultRegionSources || {})
            }
          }
          await prefSet('comicReaderPrefs', comicReaderPrefsCache)
        }
        await api.updateSettings({
          ...(wantRules && s.webdav.syncDanmakuBlockWords
            ? { danmakuBlockWords: merged.danmakuBlockWords }
            : {}),
          webdav: { ...s.webdav, lastSyncedAt: result.syncedAt }
        })
      }
      return result
    },

    // ---- Android Native Media3 ExoPlayer Activity ----
    openNativePlayer: async (payload: NativePlayerOpenPayload): Promise<NativePlayerResult | null> => {
      if (!Capacitor.isNativePlatform()) return null
      // 保留后台搜索持续归并剩余源，不再粗暴中断导致退回搜索页漏源
      const base = await ensureProxyStarted()
      const fullPayload: NativePlayerOpenPayload = {
        ...payload,
        proxyBaseUrl: payload.proxyBaseUrl || base
      }
      const res = await CinePlayer.openPlayer({ payloadJson: JSON.stringify(fullPayload) })
      if (!res?.resultJson) return null
      try {
        return JSON.parse(res.resultJson) as NativePlayerResult
      } catch {
        return null
      }
    },

    pushNativeDanmaku: async (items: DanmakuItem[]): Promise<void> => {
      if (!Capacitor.isNativePlatform() || items.length === 0) return
      await CinePlayer.pushDanmaku({ itemsJson: JSON.stringify(items.slice(0, 4000)) }).catch(
        () => {}
      )
    },

    pushNativeLines: async (payload: {
      lines: SourceLine[]
      done: boolean
      bestLineKey?: string
    }): Promise<void> => {
      if (!Capacitor.isNativePlatform()) return
      await CinePlayer.pushLines({ payloadJson: JSON.stringify(payload) }).catch(() => {})
    },

    pushNativeDetail: async (detail: MediaDetail): Promise<void> => {
      if (!Capacitor.isNativePlatform()) return
      await CinePlayer.pushDetail({ detailJson: JSON.stringify(detail) }).catch(() => {})
    },

    onNativePlayerEpisodeChange: (
      cb: (ev: { lineIndex: number; episodeIndex: number; episodeName: string }) => void
    ): (() => void) => {
      if (!Capacitor.isNativePlatform()) return () => {}
      let handle: PluginListenerHandle | null = null
      let disposed = false
      CinePlayer.addListener('episodeChanged', (ev) => {
        if (!disposed) cb(ev)
      })
        .then((h) => {
          if (disposed) h.remove().catch(() => {})
          else handle = h
        })
        .catch(() => {})
      return () => {
        disposed = true
        handle?.remove().catch(() => {})
      }
    },

    onNativePlayerDanmakuSettingsChange: (
      cb: (patch: Partial<AppSettings>) => void
    ): (() => void) => {
      if (!Capacitor.isNativePlatform()) return () => {}
      let handle: PluginListenerHandle | null = null
      let disposed = false
      CinePlayer.addListener('danmakuSettingsChanged', (ev) => {
        if (!disposed && ev && typeof ev === 'object') cb(ev as Partial<AppSettings>)
      })
        .then((h) => {
          if (disposed) h.remove().catch(() => {})
          else handle = h
        })
        .catch(() => {})
      return () => {
        disposed = true
        handle?.remove().catch(() => {})
      }
    },

    // ---- Comic Module (Android Capacitor HTTP + Shared CookieStore + Bypass + Persistence) ----
    comicHttpRequest: async (payload: ComicHttpRequestPayload): Promise<ComicHttpResponsePayload> => {
      const s = await loadSettings()
      const manualProxyUrl =
        payload.requiresProxy && s.proxyMode === 'manual' ? s.manualProxyUrl : undefined
      if (Capacitor.isNativePlatform()) {
        const res = await CineHttp.request({
          url: payload.url,
          method: payload.method || 'GET',
          headers: payload.headers,
          body: payload.body,
          responseType: payload.responseType || 'text',
          timeoutMs: payload.timeoutMs || 12000,
          requiresProxy: Boolean(payload.requiresProxy),
          manualProxyUrl,
          useComicCookies: true
        })
        return {
          status: res.status,
          headers: res.headers || {},
          text: res.text || '',
          base64: res.base64,
          finalUrl: res.finalUrl || payload.url
        }
      }
      const resp = await fetch(payload.url, {
        method: payload.method || 'GET',
        headers: payload.headers,
        body: payload.body
      })
      const text = payload.responseType === 'base64' ? '' : await resp.text()
      return { status: resp.status, headers: {}, text, finalUrl: resp.url || payload.url }
    },

    comicGetCookies: async (url: string) => {
      if (!Capacitor.isNativePlatform()) return []
      const res = await CineHttp.getComicCookies({ url }).catch(() => ({ cookies: '', userAgent: '' }))
      const host = (() => {
        try {
          return new URL(url).hostname
        } catch {
          return ''
        }
      })()
      return (res.cookies || '')
        .split(';')
        .map((p) => {
          const eq = p.indexOf('=')
          if (eq <= 0) return null
          return { name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim(), domain: host }
        })
        .filter((x): x is { name: string; value: string; domain: string } => Boolean(x))
    },

    comicSetCookies: async (payload: {
      url: string
      cookies: Array<{ name: string; value: string; domain?: string }>
    }) => {
      if (Capacitor.isNativePlatform()) {
        await CineHttp.setComicCookies(payload).catch(() => {})
      }
      return true
    },

    comicDeleteCookies: async (url: string) => {
      if (Capacitor.isNativePlatform()) {
        await CineHttp.deleteComicCookies({ url }).catch(() => {})
      }
      return true
    },

    comicOpenBypass: async (url: string): Promise<ComicBypassResult> => {
      if (!Capacitor.isNativePlatform()) {
        return { ok: false, cookies: '', userAgent: navigator.userAgent, error: '仅原生客户端支持内置过盾' }
      }
      return CineWebBypass.openBypass({ url })
    },

    comicGetBookshelf: async () => loadComicBookshelf(),

    comicToggleBookshelf: async (item: Omit<ComicBookshelfItem, 'addedAt' | 'updatedAt'>) => {
      const list = await loadComicBookshelf()
      const exists = list.some((b) => b.key === item.key)
      let next: ComicBookshelfItem[]
      let saved: boolean
      if (exists) {
        next = list.filter((b) => b.key !== item.key)
        saved = false
      } else {
        const now = Date.now()
        next = [
          {
            ...item,
            cover: stripLocalImageProxyUrl(item.cover),
            addedAt: now,
            updatedAt: now
          },
          ...list
        ]
        saved = true
      }
      comicBookshelfCache = next
      await prefSet('comicBookshelf', next)
      return { saved, list: [...next] }
    },

    comicGetHistory: async () => loadComicHistory(),

    comicUpsertHistory: async (item: ComicHistoryItem) => {
      const s = await loadSettings()
      if (s.incognitoMode) return loadComicHistory()
      const list = await loadComicHistory()
      const clean: ComicHistoryItem = {
        ...item,
        cover: stripLocalImageProxyUrl(item.cover),
        updatedAt: item.updatedAt || Date.now()
      }
      const next = [clean, ...list.filter((h) => h.key !== clean.key)].slice(0, 300)
      comicHistoryCache = next
      await prefSet('comicHistory', next)
      return [...next]
    },

    comicRemoveHistory: async (key: string) => {
      const list = await loadComicHistory()
      const next = list.filter((h) => h.key !== key)
      comicHistoryCache = next
      await prefSet('comicHistory', next)
      return [...next]
    },

    comicClearHistory: async () => {
      comicHistoryCache = []
      await prefSet('comicHistory', [])
      return []
    },

    comicGetSourcePrefs: async () => loadComicSourcePrefs(),

    comicSaveSourcePrefs: async (prefs: ComicSourceUserPref[]) => {
      const next = (prefs || []).map((p, i) => ({
        id: p.id,
        enabled: Boolean(p.enabled),
        order: typeof p.order === 'number' ? p.order : i,
        ...(p.customBaseUrl ? { customBaseUrl: p.customBaseUrl.trim().replace(/\/+$/, '') } : {})
      }))
      comicSourcePrefsCache = next
      await prefSet('comicSourcePrefs', next)
      return [...next]
    },

    comicGetReaderPrefs: async () => loadComicReaderPrefs(),

    comicUpdateReaderPrefs: async (patch: Partial<ComicReaderPrefs>) => {
      const cur = await loadComicReaderPrefs()
      const next: ComicReaderPrefs = {
        ...cur,
        ...patch,
        defaultRegionSources: {
          ...cur.defaultRegionSources,
          ...(patch.defaultRegionSources || {})
        }
      }
      comicReaderPrefsCache = next
      await prefSet('comicReaderPrefs', next)
      return { ...next, defaultRegionSources: { ...next.defaultRegionSources } }
    },

    // ---- Android In-App GitHub Releases Auto Updater ----
    getUpdateState: async () => ({ ...updateState }),

    checkForUpdates: async (silent = false) => {
      emitUpdateState({ status: 'checking', error: undefined })
      try {
        const res = await transport.request({
          url: RELEASES_API,
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `CineBox-Android/${APP_VERSION}`
          },
          timeoutMs: 10000
        })
        if (res.status === 404) {
          emitUpdateState({ status: silent ? 'idle' : 'not-available', latestVersion: APP_VERSION })
          return { ...updateState }
        }
        const data = JSON.parse(res.text || '{}') as Record<string, unknown>
        const tagName = String(data.tag_name || '')
        const latest = tagName.replace(/^v/i, '')
        const notes = String(data.body || '').trim()
        const htmlUrl = String(data.html_url || RELEASES_PAGE)
        const assets = Array.isArray(data.assets) ? (data.assets as Array<Record<string, unknown>>) : []
        const apkAsset = pickMobileApkAsset(assets)
        const rawApkUrl = String(apkAsset?.browser_download_url || htmlUrl)

        if (latest && compareSemver(latest, APP_VERSION) > 0) {
          if (silent && settingsCache.ignoredUpdateVersion === latest) {
            emitUpdateState({ status: 'idle', latestVersion: latest })
            return { ...updateState }
          }
          emitUpdateState({
            status: 'available',
            latestVersion: latest,
            releaseNotes: notes || '检测到新版本 APK，点击即可自动下载并覆盖安装。',
            releaseUrl: htmlUrl,
            downloadUrl: applyProxyPrefix(rawApkUrl)
          })
          return { ...updateState }
        }

        emitUpdateState({
          status: silent ? 'idle' : 'not-available',
          latestVersion: latest || APP_VERSION,
          releaseUrl: htmlUrl
        })
        return { ...updateState }
      } catch (err) {
        emitUpdateState({
          status: silent ? 'idle' : 'error',
          error: silent
            ? undefined
            : `检查更新失败（${(err as Error).message}），可在设置中配置 GitHub 加速前缀`
        })
        return { ...updateState }
      }
    },

    downloadUpdate: async () => {
      const url = updateState.downloadUrl || updateState.releaseUrl
      if (!url) return
      if (!Capacitor.isNativePlatform() || !url.toLowerCase().includes('.apk')) {
        await api.openExternal(url)
        return
      }
      emitUpdateState({ status: 'downloading', percent: 0, error: undefined })
      try {
        const res = await CineUpdater.downloadAndInstall({
          url,
          fileName: `CineBox-${updateState.latestVersion || 'latest'}.apk`
        })
        if (res.ok) {
          emitUpdateState({ status: 'downloaded', percent: 100 })
        } else {
          emitUpdateState({ status: 'error', error: res.error || 'APK 下载或调起安装失败' })
        }
      } catch (err) {
        emitUpdateState({ status: 'error', error: `下载失败：${(err as Error).message}` })
      }
    },

    quitAndInstall: async () => {
      if (updateState.downloadUrl && Capacitor.isNativePlatform()) {
        await CineUpdater.downloadAndInstall({
          url: updateState.downloadUrl,
          fileName: `CineBox-${updateState.latestVersion || 'latest'}.apk`
        }).catch(() => {})
      }
    },

    ignoreUpdateVersion: async (version: string) => {
      await api.updateSettings({ ignoredUpdateVersion: version })
      emitUpdateState({ status: 'idle' })
    },

    onUpdateState: (cb) => {
      updateStateListeners.add(cb)
      return () => {
        updateStateListeners.delete(cb)
      }
    },

    // ---- Android Native Offline Cache & Downloads ----
    offlineGetState: async (): Promise<OfflineStateSnapshot> => {
      if (!Capacitor.isNativePlatform()) {
        return {
          tasks: [],
          stats: {
            totalUsedBytes: 0,
            videoUsedBytes: 0,
            comicUsedBytes: 0,
            freeDiskBytes: 0,
            lowDiskThresholdBytes: 500 * 1024 * 1024,
            offlineRootDir: ''
          },
          network: { type: 'wifi', isWifi: true, isMetered: false }
        }
      }
      return CineDownload.getState()
    },

    offlineGetNetworkStatus: async (): Promise<NetworkStatusInfo> => {
      if (!Capacitor.isNativePlatform()) {
        return { type: 'wifi', isWifi: true, isMetered: false }
      }
      return CineDownload.getNetworkStatus()
    },

    offlineSetAllowCellular: async (allow: boolean): Promise<boolean> => {
      if (Capacitor.isNativePlatform()) {
        await CineDownload.setAllowCellular({ allow: Boolean(allow) }).catch(() => {})
      }
      return true
    },

    offlineEnqueueVideos: async (requests: OfflineVideoDownloadRequest[]): Promise<OfflineStateSnapshot> => {
      if (!Capacitor.isNativePlatform()) {
        return api.offlineGetState()
      }
      const snap = await CineDownload.enqueueVideos({ requests })
      // 后台静默抓取各集弹幕并同步落盘到对应离线任务目录，实现断网照看弹幕
      for (const req of requests) {
        const taskId = `video:${req.mediaKey}:${req.episodeIndex}`
        const epNum = req.episodeNumber || req.episodeIndex + 1
        void danmakuEngine
          .fetchAutoStream(req.title, epNum, req.episodeName)
          .then((dm) => {
            if (dm.items && dm.items.length > 0) {
              return CineDownload.saveVideoDanmaku({
                taskId,
                danmakuJson: JSON.stringify(dm.items)
              })
            }
            return null
          })
          .catch(() => {})
      }
      return snap
    },

    offlineEnqueueComics: async (requests: OfflineComicDownloadRequest[]): Promise<OfflineStateSnapshot> => {
      if (!Capacitor.isNativePlatform()) {
        return api.offlineGetState()
      }
      return CineDownload.enqueueComics({ requests })
    },

    offlinePauseTask: async (taskId: string, reason?: OfflinePauseReason) =>
      Capacitor.isNativePlatform()
        ? CineDownload.pauseTask({ taskId, reason })
        : api.offlineGetState(),

    offlinePauseAll: async (reason?: OfflinePauseReason) =>
      Capacitor.isNativePlatform() ? CineDownload.pauseAll({ reason }) : api.offlineGetState(),

    offlineResumeTask: async (taskId: string, allowCellular = false) =>
      Capacitor.isNativePlatform()
        ? CineDownload.resumeTask({ taskId, allowCellular })
        : api.offlineGetState(),

    offlineResumeAll: async (allowCellular = false) =>
      Capacitor.isNativePlatform()
        ? CineDownload.resumeAll({ allowCellular })
        : api.offlineGetState(),

    offlineRemoveTask: async (taskId: string) =>
      Capacitor.isNativePlatform() ? CineDownload.removeTask({ taskId }) : api.offlineGetState(),

    offlineRemoveGroup: async (kind: 'video' | 'comic', groupKey: string) =>
      Capacitor.isNativePlatform()
        ? CineDownload.removeGroup({ kind, groupKey })
        : api.offlineGetState(),

    offlineClearAll: async (kind?: 'video' | 'comic') =>
      Capacitor.isNativePlatform() ? CineDownload.clearAll({ kind }) : api.offlineGetState(),

    offlineSwitchVideoSources: async (
      requests: import('@shared/types').OfflineSwitchVideoSourceRequest[]
    ) =>
      Capacitor.isNativePlatform()
        ? CineDownload.switchVideoSources({ requests })
        : api.offlineGetState(),

    offlinePickAndChangeDir: async () => ({
      ok: false,
      error: '移动端使用应用私有沙盒目录存储'
    }),

    offlineOpenDir: async () => false,

    onOfflineStateChange: (cb) => {
      if (!Capacitor.isNativePlatform()) return () => {}
      let handle: PluginListenerHandle | null = null
      let disposed = false
      void CineDownload.addListener('offlineState', (snap) => {
        if (!disposed) cb(snap)
      }).then((h) => {
        if (disposed) void h.remove()
        else handle = h
      })
      return () => {
        disposed = true
        if (handle) void handle.remove()
      }
    },

    onNetworkStatusChange: (cb) => {
      if (!Capacitor.isNativePlatform()) return () => {}
      let handle: PluginListenerHandle | null = null
      let disposed = false
      void CineDownload.addListener('networkChange', (ev) => {
        if (!disposed) cb(ev)
      }).then((h) => {
        if (disposed) void h.remove()
        else handle = h
      })
      return () => {
        disposed = true
        if (handle) void handle.remove()
      }
    }
  }

  // Silence unused import warning while ensuring parseMacCmsResponse stays tree-shaken cleanly
  void parseMacCmsResponse

  return api
}

import { contextBridge, ipcRenderer } from 'electron'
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
  OfflineChangeDirResult,
  OfflineComicDownloadRequest,
  OfflinePauseReason,
  OfflineStateSnapshot,
  OfflineSwitchVideoSourceRequest,
  OfflineVideoDownloadRequest,
  SearchChunkEvent,
  SearchProgressEvent,
  SkipConfig,
  SourceLine,
  StreamProbeCandidate,
  StreamProbeResult,
  StreamRuntimeStats,
  UpdateState,
  VideoSource,
  WatchHistoryItem,
  WebDavConfig,
  WebDavSyncResult,
  WebDavTestResult,
  WebRuleProbeResult,
  WebSiteRule
} from '../shared/types'

const api = {
  // ---- Window Controls ----
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize') as Promise<boolean>,
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowSetAlwaysOnTop: (flag: boolean) => ipcRenderer.invoke('window:setAlwaysOnTop', flag),
  openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
  getAppInfo: () =>
    ipcRenderer.invoke('app:info') as Promise<{
      version: string
      proxyBaseUrl: string
      dataDir: string
      isPortable: boolean
    }>,

  // ---- Catalog, Detail & Reviews ----
  getCatalog: (query: CatalogQuery) =>
    ipcRenderer.invoke('catalog:fetch', query) as Promise<CatalogResponse>,
  getMediaDetail: (summary: MediaSummary) =>
    ipcRenderer.invoke('detail:fetch', summary) as Promise<MediaDetail>,
  getMoreReviews: (payload: {
    doubanId: string
    mediaKind: 'tv' | 'movie'
    start: number
    count?: number
  }) =>
    ipcRenderer.invoke('detail:moreReviews', payload) as Promise<{
      reviews: MediaReviewItem[]
      total: number
    }>,
  getLocalReviews: (mediaKey: string) =>
    ipcRenderer.invoke('reviews:getLocal', mediaKey) as Promise<MediaReviewItem[]>,
  addLocalReview: (payload: { mediaKey: string; comment: string; rating: number }) =>
    ipcRenderer.invoke('reviews:addLocal', payload) as Promise<MediaReviewItem[]>,

  // ---- Search & Proxy Status ----
  getProxyStatus: () =>
    ipcRenderer.invoke('proxy:status') as Promise<{
      enabled: boolean
      proxyUrl: string
      source: string
      systemProxyUrl: string
      mode: string
      showProxySources: boolean
    }>,
  searchAll: (query: string) =>
    ipcRenderer.invoke('search:all', query) as Promise<AggregatedSearchResult[]>,
  resolveMacLines: (payload: { title: string; year?: string }) =>
    ipcRenderer.invoke('search:resolveMacLines', payload) as Promise<{
      lines: SourceLine[]
      meta?: Partial<AggregatedSearchResult>
    }>,
  resolveWebLines: (payload: { title: string; typeName?: string; area?: string }) =>
    ipcRenderer.invoke('search:resolveWebLines', payload) as Promise<SourceLine[]>,
  resolveLinesForTitle: (payload: {
    title: string
    year?: string
    typeName?: string
    area?: string
  }) =>
    ipcRenderer.invoke('search:resolveTitle', payload) as Promise<{
      lines: SourceLine[]
      meta?: Partial<AggregatedSearchResult>
    }>,
  resolveLinesStream: (payload: {
    requestId: string
    title: string
    year?: string
    typeName?: string
    area?: string
    forceRefresh?: boolean
  }) =>
    ipcRenderer.invoke('search:resolveStream', payload) as Promise<{
      lines: SourceLine[]
      meta?: Partial<AggregatedSearchResult>
      fromCache?: boolean
    }>,
  onLinesChunk: (cb: (ev: LinesChunkEvent) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: LinesChunkEvent) => cb(data)
    ipcRenderer.on('search:linesChunk', listener)
    return () => {
      ipcRenderer.removeListener('search:linesChunk', listener)
    }
  },
  onSearchProgress: (cb: (ev: SearchProgressEvent) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: SearchProgressEvent) => cb(data)
    ipcRenderer.on('search:progress', listener)
    return () => {
      ipcRenderer.removeListener('search:progress', listener)
    }
  },
  onSearchChunk: (cb: (ev: SearchChunkEvent) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: SearchChunkEvent) => cb(data)
    ipcRenderer.on('search:chunk', listener)
    return () => {
      ipcRenderer.removeListener('search:chunk', listener)
    }
  },

  // ---- Stream Proxy, Sniffer & External Player ----
  getPlayableUrl: (payload: {
    url: string
    adFilter: boolean
    referer?: string
    needsSniff?: boolean
    requiresProxy?: boolean
  }) =>
    ipcRenderer.invoke('proxy:buildPlayableUrl', payload) as Promise<{
      playableUrl: string
      resolvedRawUrl: string
      isHls: boolean
    }>,
  getAdStats: (targetUrl: string) =>
    ipcRenderer.invoke('proxy:adStats', targetUrl) as Promise<{
      removedSegments: number
      totalSegments: number
      removedDurationSec: number
    } | null>,
  probeStreamLines: (candidates: StreamProbeCandidate[]) =>
    ipcRenderer.invoke('proxy:probeLines', candidates) as Promise<StreamProbeResult[]>,
  getStreamStats: () =>
    ipcRenderer.invoke('proxy:streamStats') as Promise<StreamRuntimeStats>,
  reportSlowLine: (payload: { sourceId: string; url?: string }) =>
    ipcRenderer.invoke('proxy:reportSlowLine', payload) as Promise<boolean>,
  recordLineSpeed: (payload: { sourceId: string; url?: string; kbps: number }) =>
    ipcRenderer.invoke('proxy:recordLineSpeed', payload) as Promise<boolean>,
  launchExternalPlayer: (payload: { url: string; title?: string }) =>
    ipcRenderer.invoke('player:launchExternal', payload) as Promise<{ ok: boolean; error?: string }>,
  pickExternalPlayerExe: () => ipcRenderer.invoke('dialog:pickExe') as Promise<string | null>,

  // ---- Danmaku & Cache ----
  fetchDanmaku: (payload: { title: string; episode: number; episodeName?: string }) =>
    ipcRenderer.invoke('danmaku:fetch', payload) as Promise<DanmakuResult>,
  fetchDanmakuStream: (payload: { requestId: string; title: string; episode: number; episodeName?: string }) =>
    ipcRenderer.invoke('danmaku:fetchStream', payload) as Promise<DanmakuResult>,
  onDanmakuStreamUpdate: (cb: (ev: DanmakuStreamEvent) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: DanmakuStreamEvent) => cb(data)
    ipcRenderer.on('danmaku:streamUpdate', listener)
    return () => {
      ipcRenderer.removeListener('danmaku:streamUpdate', listener)
    }
  },
  clearDanmakuCache: () => ipcRenderer.invoke('danmaku:clearCache') as Promise<boolean>,
  clearLineCache: () => ipcRenderer.invoke('cache:clearLines') as Promise<boolean>,
  openDataDir: () => ipcRenderer.invoke('app:openDataDir') as Promise<boolean>,
  searchDanmakuCandidates: (keyword: string) =>
    ipcRenderer.invoke('danmaku:search', keyword) as Promise<DanmakuCandidate[]>,
  fetchDanmakuByCandidate: (payload: { candidate: DanmakuCandidate; episode: number }) =>
    ipcRenderer.invoke('danmaku:fetchByCandidate', payload) as Promise<DanmakuResult>,
  fetchDanmakuByUrl: (officialUrl: string) =>
    ipcRenderer.invoke('danmaku:fetchByUrl', officialUrl) as Promise<DanmakuResult>,
  importDanmakuXmlFile: () =>
    ipcRenderer.invoke('danmaku:importXml') as Promise<{ items: DanmakuItem[]; fileName: string } | null>,
  getLocalDanmaku: (episodeKey: string) =>
    ipcRenderer.invoke('danmaku:getLocal', episodeKey) as Promise<DanmakuItem[]>,
  addLocalDanmaku: (payload: { episodeKey: string; item: DanmakuItem }) =>
    ipcRenderer.invoke('danmaku:addLocal', payload) as Promise<DanmakuItem[]>,

  // ---- MacCMS Sources ----
  getSources: () => ipcRenderer.invoke('sources:get') as Promise<VideoSource[]>,
  saveSources: (sources: VideoSource[]) =>
    ipcRenderer.invoke('sources:save', sources) as Promise<VideoSource[]>,
  resetDefaultSources: () => ipcRenderer.invoke('sources:reset') as Promise<VideoSource[]>,
  testSource: (source: VideoSource) =>
    ipcRenderer.invoke('sources:testOne', source) as Promise<VideoSource>,
  testAllSources: () => ipcRenderer.invoke('sources:testAll') as Promise<VideoSource[]>,
  importSourcesJson: (rawText: string) =>
    ipcRenderer.invoke('sources:importJson', rawText) as Promise<{
      added: number
      total: number
      sources: VideoSource[]
    }>,
  syncSubscription: (url: string) =>
    ipcRenderer.invoke('sources:syncSubscription', url) as Promise<{
      added: number
      total: number
      sources: VideoSource[]
    }>,

  // ---- Web Rules ----
  getWebRules: () => ipcRenderer.invoke('webRules:get') as Promise<WebSiteRule[]>,
  saveWebRules: (rules: WebSiteRule[]) =>
    ipcRenderer.invoke('webRules:save', rules) as Promise<WebSiteRule[]>,
  resetDefaultWebRules: () => ipcRenderer.invoke('webRules:reset') as Promise<WebSiteRule[]>,
  testWebRule: (rule: WebSiteRule) =>
    ipcRenderer.invoke('webRules:testOne', rule) as Promise<WebSiteRule>,
  testAllWebRules: (onlyCategory?: string) =>
    ipcRenderer.invoke('webRules:testAll', onlyCategory) as Promise<WebSiteRule[]>,
  importWebRulesJson: (rawText: string) =>
    ipcRenderer.invoke('webRules:importJson', rawText) as Promise<{
      added: number
      total: number
      rules: WebSiteRule[]
    }>,
  probeAndAddWebRules: (payload: {
    rawText: string
    category?: 'cinema' | 'featured' | 'anime' | 'proxy'
  }) =>
    ipcRenderer.invoke('webRules:probeAndAdd', payload) as Promise<{
      added: number
      total: number
      results: WebRuleProbeResult[]
      rules: WebSiteRule[]
    }>,

  // ---- History, Search History, Favorites, Skip & Settings ----
  getHistory: () => ipcRenderer.invoke('history:get') as Promise<WatchHistoryItem[]>,
  upsertHistory: (item: WatchHistoryItem) =>
    ipcRenderer.invoke('history:upsert', item) as Promise<WatchHistoryItem[]>,
  removeHistory: (key: string) => ipcRenderer.invoke('history:remove', key) as Promise<WatchHistoryItem[]>,
  clearHistory: () => ipcRenderer.invoke('history:clear') as Promise<WatchHistoryItem[]>,

  getSearchHistory: () => ipcRenderer.invoke('searchHistory:get') as Promise<string[]>,
  addSearchHistory: (keyword: string) =>
    ipcRenderer.invoke('searchHistory:add', keyword) as Promise<string[]>,
  removeSearchHistory: (keyword: string) =>
    ipcRenderer.invoke('searchHistory:remove', keyword) as Promise<string[]>,
  clearSearchHistory: () => ipcRenderer.invoke('searchHistory:clear') as Promise<string[]>,

  getFavorites: () => ipcRenderer.invoke('favorites:get') as Promise<FavoriteItem[]>,
  toggleFavorite: (item: Omit<FavoriteItem, 'addedAt'>) =>
    ipcRenderer.invoke('favorites:toggle', item) as Promise<{
      favorited: boolean
      list: FavoriteItem[]
    }>,

  getSkipConfig: (mediaKey: string) => ipcRenderer.invoke('skip:get', mediaKey) as Promise<SkipConfig>,
  saveSkipConfig: (payload: { mediaKey: string; config: SkipConfig }) =>
    ipcRenderer.invoke('skip:save', payload) as Promise<SkipConfig>,

  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<AppSettings>,
  updateSettings: (patch: Partial<AppSettings>) =>
    ipcRenderer.invoke('settings:update', patch) as Promise<AppSettings>,

  // ---- WebDAV Multi-Device Sync ----
  testWebDav: (cfg: Pick<WebDavConfig, 'serverUrl' | 'username' | 'password'>) =>
    ipcRenderer.invoke('webdav:test', cfg) as Promise<WebDavTestResult>,
  syncWebDav: (scope?: 'all' | 'watch' | 'rules') =>
    ipcRenderer.invoke('webdav:sync', scope || 'all') as Promise<WebDavSyncResult>,

  // ---- Mobile Native Player Hook (Android ExoPlayer) ----
  openNativePlayer: async (_payload: NativePlayerOpenPayload): Promise<NativePlayerResult | null> =>
    null,
  pushNativeDanmaku: async (_items: DanmakuItem[]): Promise<void> => {},
  pushNativeLines: async (_payload: {
    lines: SourceLine[]
    done: boolean
    bestLineKey?: string
  }): Promise<void> => {},
  pushNativeDetail: async (_detail: MediaDetail): Promise<void> => {},
  onNativePlayerEpisodeChange: (
    _cb: (ev: { lineIndex: number; episodeIndex: number; episodeName: string }) => void
  ): (() => void) => () => {},
  onNativePlayerDanmakuSettingsChange: (
    _cb: (patch: Partial<AppSettings>) => void
  ): (() => void) => () => {},

  // ---- Comic Module (HTTP + Cookies + Bypass + Persistence) ----
  comicHttpRequest: (payload: ComicHttpRequestPayload) =>
    ipcRenderer.invoke('comic:httpRequest', payload) as Promise<ComicHttpResponsePayload>,
  comicGetCookies: (url: string) =>
    ipcRenderer.invoke('comic:getCookies', url) as Promise<Array<{ name: string; value: string; domain: string }>>,
  comicSetCookies: (payload: { url: string; cookies: Array<{ name: string; value: string; domain?: string }> }) =>
    ipcRenderer.invoke('comic:setCookies', payload) as Promise<boolean>,
  comicDeleteCookies: (url: string) =>
    ipcRenderer.invoke('comic:deleteCookies', url) as Promise<boolean>,
  comicOpenBypass: (url: string) =>
    ipcRenderer.invoke('comic:openBypass', url) as Promise<ComicBypassResult>,
  comicGetBookshelf: () => ipcRenderer.invoke('comic:getBookshelf') as Promise<ComicBookshelfItem[]>,
  comicToggleBookshelf: (item: Omit<ComicBookshelfItem, 'addedAt' | 'updatedAt'>) =>
    ipcRenderer.invoke('comic:toggleBookshelf', item) as Promise<{
      saved: boolean
      list: ComicBookshelfItem[]
    }>,
  comicGetHistory: () => ipcRenderer.invoke('comic:getHistory') as Promise<ComicHistoryItem[]>,
  comicUpsertHistory: (item: ComicHistoryItem) =>
    ipcRenderer.invoke('comic:upsertHistory', item) as Promise<ComicHistoryItem[]>,
  comicRemoveHistory: (key: string) =>
    ipcRenderer.invoke('comic:removeHistory', key) as Promise<ComicHistoryItem[]>,
  comicClearHistory: () => ipcRenderer.invoke('comic:clearHistory') as Promise<ComicHistoryItem[]>,
  comicGetSourcePrefs: () =>
    ipcRenderer.invoke('comic:getSourcePrefs') as Promise<ComicSourceUserPref[]>,
  comicSaveSourcePrefs: (prefs: ComicSourceUserPref[]) =>
    ipcRenderer.invoke('comic:saveSourcePrefs', prefs) as Promise<ComicSourceUserPref[]>,
  comicGetReaderPrefs: () =>
    ipcRenderer.invoke('comic:getReaderPrefs') as Promise<ComicReaderPrefs>,
  comicUpdateReaderPrefs: (patch: Partial<ComicReaderPrefs>) =>
    ipcRenderer.invoke('comic:updateReaderPrefs', patch) as Promise<ComicReaderPrefs>,

  // ---- Auto Updater ----
  getUpdateState: () => ipcRenderer.invoke('updater:getState') as Promise<UpdateState>,
  checkForUpdates: (silent?: boolean) =>
    ipcRenderer.invoke('updater:check', silent) as Promise<UpdateState>,
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  quitAndInstall: () => ipcRenderer.invoke('updater:install'),
  ignoreUpdateVersion: (version: string) => ipcRenderer.invoke('updater:ignore', version),
  onUpdateState: (cb: (state: UpdateState) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: UpdateState) => cb(state)
    ipcRenderer.on('updater:state', listener)
    return () => {
      ipcRenderer.removeListener('updater:state', listener)
    }
  },

  // ---- Offline Cache & Downloads ----
  offlineGetState: () => ipcRenderer.invoke('offline:getState') as Promise<OfflineStateSnapshot>,
  offlineGetNetworkStatus: () =>
    ipcRenderer.invoke('offline:getNetworkStatus') as Promise<NetworkStatusInfo>,
  offlineEnqueueVideos: (requests: OfflineVideoDownloadRequest[]) =>
    ipcRenderer.invoke('offline:enqueueVideos', requests) as Promise<OfflineStateSnapshot>,
  offlineEnqueueComics: (requests: OfflineComicDownloadRequest[]) =>
    ipcRenderer.invoke('offline:enqueueComics', requests) as Promise<OfflineStateSnapshot>,
  offlinePauseTask: (taskId: string, reason?: OfflinePauseReason) =>
    ipcRenderer.invoke('offline:pauseTask', { taskId, reason }) as Promise<OfflineStateSnapshot>,
  offlinePauseAll: (reason?: OfflinePauseReason) =>
    ipcRenderer.invoke('offline:pauseAll', reason) as Promise<OfflineStateSnapshot>,
  offlineResumeTask: (taskId: string, _allowCellular?: boolean) =>
    ipcRenderer.invoke('offline:resumeTask', taskId) as Promise<OfflineStateSnapshot>,
  offlineResumeAll: (_allowCellular?: boolean) =>
    ipcRenderer.invoke('offline:resumeAll') as Promise<OfflineStateSnapshot>,
  offlineRemoveTask: (taskId: string) =>
    ipcRenderer.invoke('offline:removeTask', taskId) as Promise<OfflineStateSnapshot>,
  offlineRemoveGroup: (kind: 'video' | 'comic', groupKey: string) =>
    ipcRenderer.invoke('offline:removeGroup', { kind, groupKey }) as Promise<OfflineStateSnapshot>,
  offlineClearAll: (kind?: 'video' | 'comic') =>
    ipcRenderer.invoke('offline:clearAll', kind) as Promise<OfflineStateSnapshot>,
  offlineOpenDir: () => ipcRenderer.invoke('offline:openDir') as Promise<boolean>,
  offlineSwitchVideoSources: (requests: OfflineSwitchVideoSourceRequest[]) =>
    ipcRenderer.invoke('offline:switchVideoSources', requests) as Promise<OfflineStateSnapshot>,
  offlinePickAndChangeDir: () =>
    ipcRenderer.invoke('offline:pickAndChangeDir') as Promise<OfflineChangeDirResult>,
  offlineSetAllowCellular: async (_allow: boolean): Promise<boolean> => true,
  onOfflineStateChange: (cb: (snapshot: OfflineStateSnapshot) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, snap: OfflineStateSnapshot) => cb(snap)
    ipcRenderer.on('offline:state', listener)
    return () => {
      ipcRenderer.removeListener('offline:state', listener)
    }
  },
  onNetworkStatusChange: (
    _cb: (ev: { network: NetworkStatusInfo; pausedByCellular?: boolean }) => void
  ): (() => void) => () => {}
}

export type CineBoxApi = typeof api

contextBridge.exposeInMainWorld('cinebox', api)

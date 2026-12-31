export type ThemeMode = 'light' | 'dark'
export type ProxyMode = 'auto' | 'manual' | 'off'
export type WebRuleCategory = 'cinema' | 'featured' | 'anime' | 'proxy'

export interface VideoSource {
  id: string
  name: string
  api: string
  format?: 'json' | 'xml' | 'auto'
  enabled: boolean
  isAdult?: boolean
  latencyMs?: number
  status?: 'unknown' | 'ok' | 'error'
  lastCheckedAt?: number
  headers?: Record<string, string>
}

export interface KazumiApiRequestConfig {
  method?: string
  url: string
  headers?: Record<string, string>
  query?: Record<string, unknown>
  bodyType?: string
  body?: unknown
}

export interface KazumiSearchApiConfig {
  request: KazumiApiRequestConfig
  listPath: string
  namePath: string
  sourcePath: string
}

export interface KazumiChapterApiConfig {
  request: KazumiApiRequestConfig
  format?: string
  roadsPath: string
  roadNamePath?: string
  episodesPath: string
  episodeNamePath: string
  episodeUrlPath: string
  episodePage?: {
    url: string
    query?: Record<string, unknown>
  }
}

export interface WebSiteRule {
  id: string
  name: string
  category?: WebRuleCategory
  requiresProxy?: boolean
  baseUrl: string
  enabled: boolean
  ruleFormat?: 'css' | 'kazumi'
  searchMode?: 'css' | 'xpath' | 'api'
  chapterMode?: 'css' | 'xpath' | 'api'
  usePost?: boolean
  referer?: string
  userAgent?: string
  searchUrl: string // 支持 {keyword} 或 @keyword 占位符
  searchItemSelector: string
  searchTitleSelector: string
  searchLinkSelector: string
  searchPosterSelector?: string
  searchRemarksSelector?: string
  episodeGroupSelector?: string
  episodeGroupNameSelector?: string
  episodeItemSelector: string
  searchApiConfig?: KazumiSearchApiConfig
  chapterApiConfig?: KazumiChapterApiConfig
  needsSniff: boolean
  qualityHint?: string
  headers?: Record<string, string>
  latencyMs?: number
  status?: 'unknown' | 'ok' | 'error'
  lastCheckedAt?: number
}

export interface WebRuleProbeResult {
  name: string
  inputUrl: string
  finalUrl?: string
  ok: boolean
  status: 'ok' | 'captcha' | 'cloudflare' | 'unreachable' | 'no_match' | 'no_episodes' | 'duplicate'
  reason: string
  latencyMs: number
  hitCount?: number
  episodeCount?: number
  rule?: WebSiteRule
}

export interface EpisodeItem {
  name: string
  url: string
  index: number
  needsSniff?: boolean
  referer?: string
}

export interface SourceLine {
  sourceId: string
  sourceName: string
  vodId: string
  playFrom: string
  episodes: EpisodeItem[]
  latencyMs?: number
  measuredKbps?: number
  detectedHeight?: number
  remarks?: string
  kind?: 'maccms' | 'web'
  category?: WebRuleCategory
  qualityLabel?: string
  needsSniff?: boolean
  requiresProxy?: boolean
  referer?: string
}

export interface StreamProbeCandidate {
  lineKey: string
  sourceId: string
  url: string
  referer?: string
}

export interface StreamProbeResult {
  lineKey: string
  sourceId: string
  ok: boolean
  ttfbMs: number
  kbps: number
  sampleHost?: string
  videoHeight?: number
}

export interface StreamRuntimeStats {
  recentKbps: number
  lastHost: string
  lastUpdatedAt: number
  sampleSeq: number
}

export interface MediaSummary {
  id: string
  title: string
  poster: string
  rating?: string
  year?: string
  area?: string
  typeName?: string
  remarks?: string
  actors?: string
  director?: string
  description?: string
  doubanId?: string
  doubanUrl?: string
  sourceId?: string
  sourceName?: string
  sourceCount?: number
  matchedLines?: SourceLine[]
}

export interface MediaReviewItem {
  id: string
  author: string
  avatar: string
  rating: number // 0..5
  createdAt: string
  comment: string
  voteCount: number
  isLocal?: boolean
}

export interface MediaCreditItem {
  id: string
  name: string
  latinName?: string
  avatar: string
  role: string
  category: 'director' | 'actor' | 'writer' | 'staff'
}

export interface MediaDetail {
  id: string
  doubanId?: string
  doubanUrl?: string
  mediaKind: 'tv' | 'movie'
  title: string
  originalTitle?: string
  aka?: string[]
  poster: string
  backdrop?: string
  pubdate?: string
  year?: string
  rating: number
  ratingCount: number
  ratingStats: number[] // 5 items: 1-star to 5-star ratios (0..1)
  doingCount?: number
  doneCount?: number
  honorText?: string
  countries: string[]
  languages: string[]
  genres: string[]
  tags: Array<{ name: string; count?: number }>
  episodesCount?: number
  durations: string[]
  intro: string
  reviews: MediaReviewItem[]
  reviewsTotal: number
  credits: MediaCreditItem[]
  recommendations: MediaSummary[]
}

export interface CatalogCategory {
  id: string
  name: string
}

export interface CatalogQuery {
  mode: 'douban' | 'source'
  mediaType?: 'tv' | 'movie' | 'show' | 'anime'
  tag?: string
  genre?: string
  region?: string
  year?: string
  sort?: 'U' | 'T' | 'S' | 'R'
  sourceId?: string
  typeId?: string
  page: number
  pageSize?: number
}

export interface CatalogResponse {
  items: MediaSummary[]
  hasMore: boolean
  categories?: CatalogCategory[]
  warning?: string
}

export interface AggregatedSearchResult {
  key: string
  title: string
  poster: string
  year?: string
  area?: string
  typeName?: string
  remarks?: string
  actors?: string
  director?: string
  description?: string
  lines: SourceLine[]
}

export interface SearchProgressEvent {
  query: string
  doneSources: number
  totalSources: number
}

export interface SearchChunkEvent {
  query: string
  results: AggregatedSearchResult[]
  done: boolean
}

export interface LinesChunkEvent {
  requestId: string
  lines: SourceLine[]
  meta?: Partial<AggregatedSearchResult>
  done: boolean
  fromCache?: boolean
  bestLineKey?: string
}

export interface DanmakuItem {
  time: number
  text: string
  mode: 0 | 1 | 2
  color: string
  source?: string
}

export type DanmakuProviderId =
  | 'bilibili'
  | 'qq'
  | 'iqiyi'
  | 'youku'
  | 'mgtv'
  | 'renren'
  | 'sohu'
  | 'migu'
  | 'leshi'
  | 'xigua'
  | 'maiduidui'
  | 'hanjutv'
  | 'dongmanguo'
  | 'jcy'
  | 'bahamut'
  | 'custom'

export interface DanmakuCandidate {
  id: string
  provider: DanmakuProviderId
  providerName: string
  title: string
  year?: string
  episodeCount?: number
  count?: number
  extra: Record<string, string>
}

export interface DanmakuChannelBrief {
  candidate: DanmakuCandidate
  count: number
  episodeNumber: number
}

export interface DanmakuResult {
  items: DanmakuItem[]
  provider: string
  providerName: string
  matchedTitle: string
  episodeNumber: number
  candidates: DanmakuCandidate[]
  channels?: DanmakuChannelBrief[]
}

export interface DanmakuStreamEvent {
  requestId: string
  done: boolean
  activeResult?: DanmakuResult
  channels: DanmakuChannelBrief[]
  upgraded?: boolean
}

export interface WatchHistoryItem {
  key: string
  title: string
  poster: string
  year?: string
  typeName?: string
  sourceId: string
  sourceName: string
  vodId: string
  episodeIndex: number
  episodeName: string
  positionSec: number
  durationSec: number
  updatedAt: number
  doubanId?: string
}

export interface FavoriteItem {
  key: string
  title: string
  poster: string
  year?: string
  rating?: string
  typeName?: string
  remarks?: string
  sourceId?: string
  vodId?: string
  doubanId?: string
  addedAt: number
}

export interface SkipConfig {
  introSec: number
  outroSec: number
}

export interface WebDavConfig {
  enabled: boolean
  serverUrl: string
  username: string
  password: string
  syncHistory: boolean
  syncFavorites: boolean
  syncDanmakuBlockWords: boolean
  syncSources: boolean
  lastSyncedAt?: number
}

export interface WebDavTestResult {
  ok: boolean
  message: string
  status?: number
}

export interface WebDavSyncResult {
  ok: boolean
  message: string
  syncedAt: number
  counts?: {
    history: number
    favorites: number
    danmakuBlockWords: number
    sources: number
    webRules: number
  }
}

export interface NativePlayerOpenPayload {
  mediaKey: string
  title: string
  poster?: string
  mode?: 'portrait-detail' | 'landscape-fullscreen'
  darkMode?: boolean
  year?: string
  area?: string
  rating?: string
  typeName?: string
  description?: string
  actors?: string
  director?: string
  tags?: string[]
  reviews?: MediaReviewItem[]
  isFavorited?: boolean
  loadingLines?: boolean
  targetEpisodeName?: string
  autoSwitchOnError?: boolean
  lines: SourceLine[]
  lineIndex: number
  episodeIndex: number
  positionSec: number
  speed: number
  longPressSpeed: number
  seekStepSec: number
  adFilter: boolean
  autoNextEpisode: boolean
  skipConfig: SkipConfig
  danmakuEnabled: boolean
  danmakuOpacity: number
  danmakuFontSize: number
  danmakuAreaPercent?: number
  danmakuLineHeight?: number
  danmakuSpeed?: number
  danmakuShowTop?: boolean
  danmakuShowBottom?: boolean
  danmakuShowScroll?: boolean
  danmakuColorEnabled?: boolean
  danmakuOffsetSec: number
  danmakuItems: DanmakuItem[]
  playableUrl: string
  referer?: string
  isHls: boolean
  proxyBaseUrl?: string
  githubProxyPrefix?: string
}

export interface NativePlayerResult {
  lineIndex: number
  episodeIndex: number
  sourceId?: string
  sourceName?: string
  vodId?: string
  playFrom?: string
  episodeName?: string
  positionSec: number
  durationSec: number
  speed: number
  adFilter: boolean
  skipConfig: SkipConfig
  danmakuEnabled: boolean
  danmakuOffsetSec: number
  danmakuOpacity?: number
  danmakuFontSize?: number
  danmakuAreaPercent?: number
  danmakuLineHeight?: number
  danmakuSpeed?: number
  danmakuShowTop?: boolean
  danmakuShowBottom?: boolean
  danmakuShowScroll?: boolean
  danmakuColorEnabled?: boolean
  isFavorited?: boolean
  openRoute?: string
}

export interface AppSettings {
  themeMode: ThemeMode
  showProxySources: boolean
  proxyMode: ProxyMode
  manualProxyUrl: string
  pureFilter: boolean
  blockedKeywords: string[]
  adFilterEnabled: boolean
  autoResume: boolean
  autoNextEpisode: boolean
  autoSwitchOnError: boolean
  incognitoMode: boolean
  disableAnimations: boolean
  defaultSpeed: number
  longPressSpeed: number
  seekStepSec: number
  defaultSkipIntroSec: number
  controlHideSec: number
  defaultAspectRatio: 'default' | '16:9' | '4:3' | 'fill'
  danmakuEnabled: boolean
  danmakuSources: Record<DanmakuProviderId, boolean>
  danmakuOpacity: number
  danmakuFontSize: number
  danmakuFontWeight: number
  danmakuSpeed: number
  danmakuDurationSec: number
  danmakuAreaPercent: number
  danmakuLineHeight: number
  danmakuMarginBottom: string
  danmakuAntiOverlap: boolean
  danmakuMassiveMode: boolean
  danmakuFollowSpeed: boolean
  danmakuShowTop: boolean
  danmakuShowBottom: boolean
  danmakuShowScroll: boolean
  danmakuDedup: boolean
  danmakuStroke: boolean
  danmakuStrokeWidth: number
  danmakuColorEnabled: boolean
  danmakuConvertMode: 'none' | 't2s' | 's2t'
  danmakuBlockWords: string[]
  customDanmakuApi: string
  customDanmakuToken: string
  subscriptionUrl: string
  externalPlayerPath: string
  githubProxyPrefix: string
  autoCheckUpdate: boolean
  ignoredUpdateVersion: string
  alwaysOnTop: boolean
  allowCellularDownload?: boolean
  offlineDownloadDir?: string
  webdav: WebDavConfig
}

export interface UpdateState {
  status:
    | 'idle'
    | 'checking'
    | 'available'
    | 'not-available'
    | 'downloading'
    | 'downloaded'
    | 'error'
  currentVersion: string
  latestVersion?: string
  releaseNotes?: string
  releaseUrl?: string
  downloadUrl?: string
  percent?: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
  error?: string
  isPortable?: boolean
}

// ============================================================
// Comic Module Types (Windows + Android Unified)
// ============================================================

export type AppMediaMode = 'video' | 'comic'
export type ComicRegionChannel = 'recommend' | 'cn' | 'jp' | 'kr' | 'source'
export type ComicReaderMode = 'vertical' | 'ltr' | 'rtl' | 'double'
export type ComicReaderBg = 'dark' | 'paper' | 'light'

export interface ComicSourceMeta {
  id: string
  name: string
  description: string
  defaultBaseUrl: string
  regions: Array<'cn' | 'jp' | 'kr' | 'other'>
  requiresProxy: boolean
  supportsBypass?: boolean
  defaultEnabled: boolean
  /** 覆盖域名（用户在图源管理页手动修改） */
  customBaseUrl?: string
  enabled: boolean
  order: number
  status?: 'unknown' | 'ok' | 'error' | 'cf'
  latencyMs?: number
  lastCheckedAt?: number
  lastError?: string
}

export interface ComicSourceUserPref {
  id: string
  enabled: boolean
  order: number
  customBaseUrl?: string
}

export interface ComicCategoryTab {
  id: string
  name: string
  param?: string
}

export interface ComicSummary {
  id: string
  sourceId: string
  sourceName: string
  title: string
  cover: string
  coverReferer?: string
  author?: string
  latestChapter?: string
  status?: string
  tags?: string[]
  updatedAt?: string
}

export interface ComicChapter {
  id: string
  title: string
  index: number
  order?: number
}

export interface ComicDetail extends ComicSummary {
  description: string
  chapters: ComicChapter[]
  /** 供源在加载章节图片时携带的额外上下文（如 mid/ccz 等） */
  extra?: Record<string, string>
}

export interface ComicImagePage {
  url: string
  headers?: Record<string, string>
  /** 若源需要像素块重排，提供 Venera modifyImage 脚本源码 */
  modifyImageScript?: string
}

export interface ComicDiscoverQuery {
  channel: ComicRegionChannel
  genre?: string
  status?: 'all' | 'serial' | 'completed'
  sort?: 'hot' | 'latest'
  sourceId?: string
  categoryId?: string
  page: number
}

export interface ComicDiscoverResponse {
  items: ComicSummary[]
  hasMore: boolean
  activeSourceId: string
  activeSourceName: string
  categories?: ComicCategoryTab[]
  warning?: string
  needsBypassUrl?: string
}

export interface ComicAggregatedResult {
  key: string
  title: string
  cover: string
  coverReferer?: string
  author?: string
  latestChapter?: string
  hits: ComicSummary[]
}

export interface ComicAggregatedDiscoverItem extends ComicSummary {
  /** 简繁统一去重键 */
  key: string
  /** 聚合命中的全部来源（首项为主展示源，其余用于详情页秒换源） */
  hits: ComicSummary[]
}

export interface ComicAggregatedDiscoverUpdate {
  items: ComicAggregatedDiscoverItem[]
  hasMore: boolean
  doneSources: number
  totalSources: number
  warning?: string
  needsBypassUrl?: string
}

export interface ComicBookshelfItem {
  /** 统一规范化书名 key（用于跨源去重） */
  key: string
  sourceId: string
  sourceName: string
  comicId: string
  title: string
  /** 始终落盘原始封面 URL，严禁落盘 127.0.0.1:<随机端口> */
  cover: string
  coverReferer?: string
  author?: string
  latestChapter?: string
  addedAt: number
  updatedAt: number
}

export interface ComicHistoryItem {
  key: string
  sourceId: string
  sourceName: string
  comicId: string
  title: string
  /** 始终落盘原始封面 URL */
  cover: string
  coverReferer?: string
  chapterId: string
  chapterTitle: string
  chapterIndex: number
  totalChapters?: number
  pageIndex: number
  totalPages?: number
  updatedAt: number
}

export interface ComicReaderPrefs {
  mode: ComicReaderMode
  bg: ComicReaderBg
  brightness: number // 0.3 ~ 1.0
  pageWidthPercent: number // 50 ~ 100 (desktop)
  preloadCount: number // 3 ~ 12
  reverseChapterOrder: boolean
  /** 条漫模式滑至章尾是否自动无缝切下一话（默认关闭） */
  autoNextChapterVertical?: boolean
  defaultRegionSources: {
    recommend?: string
    cn?: string
    jp?: string
    kr?: string
  }
}

export interface ComicHttpRequestPayload {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  responseType?: 'text' | 'base64'
  timeoutMs?: number
  requiresProxy?: boolean
}

export interface ComicHttpResponsePayload {
  status: number
  headers: Record<string, string>
  text: string
  base64?: string
  finalUrl?: string
}

export interface ComicBypassResult {
  ok: boolean
  cookies: string
  userAgent: string
  error?: string
}

// ============================================================
// Offline Cache & Download Types (Windows + Android Unified)
// ============================================================

export type NetworkKind = 'wifi' | 'cellular' | 'none' | 'unknown'

export interface NetworkStatusInfo {
  type: NetworkKind
  isWifi: boolean
  isMetered: boolean
}

export type OfflineTaskKind = 'video' | 'comic'
export type OfflineTaskStatus = 'queued' | 'resolving' | 'downloading' | 'paused' | 'completed' | 'error'
export type OfflinePauseReason = 'user' | 'cellular' | 'low-disk'

export interface OfflineVideoFallbackSource {
  sourceId: string
  sourceName: string
  sourceType: 'api' | 'web'
  episodeIndex: number
  episodeName: string
  episodeUrl: string
  needsSniff?: boolean
  requiresProxy?: boolean
  referer?: string
  matchQuality?: 'exact' | 'token' | 'fallback'
}

export interface OfflineSwitchVideoSourceRequest {
  taskId: string
  sourceId: string
  sourceName: string
  sourceType: 'api' | 'web'
  episodeName: string
  episodeUrl: string
  needsSniff?: boolean
  requiresProxy?: boolean
  referer?: string
  allowCellular?: boolean
}

export interface OfflineChangeDirResult {
  ok: boolean
  cancelled?: boolean
  newRootDir?: string
  migratedCount?: number
  mergedCount?: number
  warning?: string
  error?: string
  snapshot?: OfflineStateSnapshot
}

export interface OfflineVideoDownloadRequest {
  mediaKey: string
  title: string
  poster?: string
  sourceId: string
  sourceName: string
  sourceType: 'api' | 'web'
  episodeIndex: number
  episodeName: string
  episodeUrl: string
  needsSniff?: boolean
  requiresProxy?: boolean
  referer?: string
  adFilter?: boolean
  episodeNumber?: number
  allowCellular?: boolean
  fallbackSources?: OfflineVideoFallbackSource[]
}

export interface OfflineComicDownloadRequest {
  comicKey: string
  sourceId: string
  sourceName: string
  comicId: string
  title: string
  cover: string
  coverReferer?: string
  chapterId: string
  chapterTitle: string
  chapterIndex: number
  totalChapters?: number
  extra?: Record<string, string>
  pages: ComicImagePage[]
  requiresProxy?: boolean
  manualProxyUrl?: string
  allowCellular?: boolean
}

export interface OfflineDownloadTask {
  id: string
  kind: OfflineTaskKind
  groupKey: string
  title: string
  subTitle: string
  cover: string
  coverReferer?: string
  sourceId: string
  sourceName: string
  sourceType?: 'api' | 'web'
  status: OfflineTaskStatus
  progress: number
  doneItems: number
  totalItems: number
  downloadedBytes: number
  speedBytesPerSec: number
  error?: string
  pausedReason?: OfflinePauseReason
  createdAt: number
  updatedAt: number
  completedAt?: number
  /** 相对于 offlineRootDir 的路径（用于 /offline/<relPath> 本地伺服） */
  localRelPath?: string
  danmakuRelPath?: string
  coverRelPath?: string
  isHls?: boolean
  meta: {
    mediaKey?: string
    episodeIndex?: number
    episodeName?: string
    episodeUrl?: string
    needsSniff?: boolean
    requiresProxy?: boolean
    referer?: string
    adFilter?: boolean
    episodeNumber?: number
    fallbackSources?: OfflineVideoFallbackSource[]
    comicKey?: string
    comicId?: string
    chapterId?: string
    chapterTitle?: string
    chapterIndex?: number
    totalChapters?: number
    extra?: Record<string, string>
    pageCount?: number
  }
}

export interface OfflineStorageStats {
  totalUsedBytes: number
  videoUsedBytes: number
  comicUsedBytes: number
  freeDiskBytes: number
  lowDiskThresholdBytes: number
  offlineRootDir: string
}

export interface OfflineStateSnapshot {
  tasks: OfflineDownloadTask[]
  stats: OfflineStorageStats
  network: NetworkStatusInfo
}

export interface OfflineComicManifest {
  comicKey: string
  sourceId: string
  sourceName: string
  comicId: string
  title: string
  chapterId: string
  chapterTitle: string
  chapterIndex: number
  pages: Array<{
    fileName: string
    originalUrl: string
    modifyImageScript?: string
  }>
}

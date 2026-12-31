import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { stripLocalImageProxyUrl } from '../../shared/posterUrl'
import type {
  AppSettings,
  ComicBookshelfItem,
  ComicHistoryItem,
  ComicReaderPrefs,
  ComicSourceUserPref,
  DanmakuItem,
  FavoriteItem,
  MediaReviewItem,
  SkipConfig,
  VideoSource,
  WatchHistoryItem,
  WebDavConfig,
  WebSiteRule
} from '../../shared/types'

export const DEFAULT_COMIC_READER_PREFS: ComicReaderPrefs = {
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

export const DEFAULT_WEBDAV_CONFIG: WebDavConfig = {
  enabled: false,
  serverUrl: '',
  username: '',
  password: '',
  syncHistory: true,
  syncFavorites: true,
  syncDanmakuBlockWords: true,
  syncSources: false
}

export const DEFAULT_DANMAKU_SOURCES: AppSettings['danmakuSources'] = {
  bilibili: true,
  qq: true,
  iqiyi: true,
  youku: true,
  mgtv: true,
  renren: true,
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
}

export const DEFAULT_SETTINGS: AppSettings = {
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
  seekStepSec: 10,
  defaultSkipIntroSec: 0,
  controlHideSec: 4,
  defaultAspectRatio: 'default',
  danmakuEnabled: true,
  danmakuSources: { ...DEFAULT_DANMAKU_SOURCES },
  danmakuOpacity: 0.85,
  danmakuFontSize: 22,
  danmakuFontWeight: 600,
  danmakuSpeed: 7.5,
  danmakuDurationSec: 8,
  danmakuAreaPercent: 80,
  danmakuLineHeight: 1.4,
  danmakuMarginBottom: '20%',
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
  offlineDownloadDir: '',
  webdav: { ...DEFAULT_WEBDAV_CONFIG }
}

export class LocalStore {
  private readonly dataDir: string
  private sources: VideoSource[] = []
  private webRules: WebSiteRule[] = []
  private history: WatchHistoryItem[] = []
  private searchHistory: string[] = []
  private favorites: FavoriteItem[] = []
  private skipConfigs: Record<string, SkipConfig> = {}
  private settings: AppSettings = { ...DEFAULT_SETTINGS }
  private localDanmaku: Record<string, DanmakuItem[]> = {}
  private localReviews: Record<string, MediaReviewItem[]> = {}
  private comicBookshelf: ComicBookshelfItem[] = []
  private comicHistory: ComicHistoryItem[] = []
  private comicSourcePrefs: ComicSourceUserPref[] = []
  private comicReaderPrefs: ComicReaderPrefs = { ...DEFAULT_COMIC_READER_PREFS }

  constructor(customDataDir?: string) {
    this.dataDir = customDataDir || path.join(app.getPath('userData'), 'cinebox-data')
    fs.mkdirSync(this.dataDir, { recursive: true })
    this.loadAll()
  }

  getDataDir(): string {
    return this.dataDir
  }

  private filePath(name: string): string {
    return path.join(this.dataDir, `${name}.json`)
  }

  private readJson<T>(name: string, fallback: T): T {
    const fp = this.filePath(name)
    try {
      if (!fs.existsSync(fp)) return fallback
      const raw = fs.readFileSync(fp, 'utf8')
      return JSON.parse(raw) as T
    } catch {
      return fallback
    }
  }

  private writeJson(name: string, data: unknown): void {
    const fp = this.filePath(name)
    const tmp = `${fp}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(tmp, fp)
  }

  private loadResourceJson<T>(fileName: string, fallback: T): T {
    const candidates = [
      path.join(process.resourcesPath || '', fileName),
      path.join(app.getAppPath(), 'resources', fileName),
      path.join(process.cwd(), 'resources', fileName)
    ]
    for (const fp of candidates) {
      try {
        if (fp && fs.existsSync(fp)) {
          return JSON.parse(fs.readFileSync(fp, 'utf8')) as T
        }
      } catch {
        // try next
      }
    }
    return fallback
  }

  private loadAll(): void {
    const savedSources = this.readJson<VideoSource[] | null>('sources', null)
    if (!savedSources || savedSources.length === 0) {
      this.sources = this.loadResourceJson<VideoSource[]>('default-sources.json', [])
      if (this.sources.length > 0) this.writeJson('sources', this.sources)
    } else {
      this.sources = savedSources
    }

    const defaultRules = this.loadResourceJson<WebSiteRule[]>('default-web-rules.json', [])
    const savedRules = this.readJson<WebSiteRule[] | null>('web-rules', null)
    if (!savedRules || savedRules.length === 0) {
      this.webRules = defaultRules
      if (this.webRules.length > 0) this.writeJson('web-rules', this.webRules)
    } else {
      // 平滑升级 + 自愈修复：按 baseUrl 去重并修正旧版重复 id（如 web_aHR0cHM6Ly），自动补回被覆盖的预置规则
      const obsoleteIds = new Set(['web_ncat_tpl', 'web_libvio_tpl'])
      const seenUrl = new Set<string>()
      const seenId = new Set<string>()
      const cleanedSaved: WebSiteRule[] = []
      let changed = false

      for (const r of savedRules) {
        if (obsoleteIds.has(r.id)) {
          changed = true
          continue
        }
        const normUrl = String(r.baseUrl || '').trim().replace(/\/+$/, '')
        if (!normUrl || seenUrl.has(normUrl.toLowerCase())) {
          changed = true
          continue
        }
        seenUrl.add(normUrl.toLowerCase())
        let nextId = String(r.id || '').trim()
        if (!nextId || nextId === 'web_aHR0cHM6Ly' || seenId.has(nextId)) {
          const hash = crypto.createHash('sha1').update(`${r.ruleFormat || 'web'}:${r.name}:${normUrl}`).digest('hex').slice(0, 10)
          nextId = `web_${hash}`
          changed = true
        }
        seenId.add(nextId)
        let nextHint = r.qualityHint
        if (nextHint && /kazumi/i.test(nextHint)) {
          nextHint = /api/i.test(nextHint) ? '高速番剧源' : '高清番剧源'
          changed = true
        }
        if (normUrl !== r.baseUrl) changed = true
        cleanedSaved.push({ ...r, id: nextId, baseUrl: normUrl, qualityHint: nextHint })
      }

      const existingMap = new Map(cleanedSaved.map((r) => [r.baseUrl.toLowerCase(), r]))
      for (const def of defaultRules) {
        const normDefUrl = String(def.baseUrl || '').trim().replace(/\/+$/, '')
        const old = existingMap.get(normDefUrl.toLowerCase())
        if (!old) {
          cleanedSaved.push({ ...def, baseUrl: normDefUrl })
          existingMap.set(normDefUrl.toLowerCase(), def)
          changed = true
        } else if (!old.category || old.requiresProxy === undefined) {
          old.category = def.category
          old.requiresProxy = def.requiresProxy
          changed = true
        }
      }
      this.webRules = cleanedSaved
      if (changed) this.writeJson('web-rules', this.webRules)
    }

    this.history = this.readJson<WatchHistoryItem[]>('history', [])
    this.searchHistory = this.readJson<string[]>('search-history', [])
    this.favorites = this.readJson<FavoriteItem[]>('favorites', [])
    this.skipConfigs = this.readJson<Record<string, SkipConfig>>('skip-configs', {})
    const savedSettings = this.readJson<Partial<AppSettings>>('settings', {})
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...savedSettings,
      danmakuSources: {
        ...DEFAULT_DANMAKU_SOURCES,
        ...(savedSettings.danmakuSources || {})
      },
      showProxySources: savedSettings.showProxySources ?? false,
      proxyMode: savedSettings.proxyMode || 'auto',
      manualProxyUrl: savedSettings.manualProxyUrl || '',
      autoCheckUpdate: savedSettings.autoCheckUpdate ?? true,
      themeMode: savedSettings.themeMode || 'light',
      webdav: {
        ...DEFAULT_WEBDAV_CONFIG,
        ...(savedSettings.webdav || {})
      }
    }
    this.localDanmaku = this.readJson<Record<string, DanmakuItem[]>>('local-danmaku', {})
    this.localReviews = this.readJson<Record<string, MediaReviewItem[]>>('local-reviews', {})
    this.comicBookshelf = this.readJson<ComicBookshelfItem[]>('comic-bookshelf', [])
    this.comicHistory = this.readJson<ComicHistoryItem[]>('comic-history', [])
    this.comicSourcePrefs = this.readJson<ComicSourceUserPref[]>('comic-source-prefs', [])
    const savedReaderPrefs = this.readJson<Partial<ComicReaderPrefs>>('comic-reader-prefs', {})
    this.comicReaderPrefs = {
      ...DEFAULT_COMIC_READER_PREFS,
      ...savedReaderPrefs,
      defaultRegionSources: {
        ...DEFAULT_COMIC_READER_PREFS.defaultRegionSources,
        ...(savedReaderPrefs.defaultRegionSources || {})
      }
    }
  }

  // ---- Sources ----
  getSources(): VideoSource[] {
    return this.sources
  }

  saveSources(sources: VideoSource[]): VideoSource[] {
    this.sources = sources
    this.writeJson('sources', this.sources)
    return this.sources
  }

  resetDefaultSources(): VideoSource[] {
    this.sources = this.loadResourceJson<VideoSource[]>('default-sources.json', [])
    this.writeJson('sources', this.sources)
    return this.sources
  }

  // ---- Web Rules (549.tv / Kazumi-style Online Sites) ----
  getWebRules(): WebSiteRule[] {
    return this.webRules
  }

  saveWebRules(rules: WebSiteRule[]): WebSiteRule[] {
    this.webRules = rules
    this.writeJson('web-rules', this.webRules)
    return this.webRules
  }

  resetDefaultWebRules(): WebSiteRule[] {
    this.webRules = this.loadResourceJson<WebSiteRule[]>('default-web-rules.json', [])
    this.writeJson('web-rules', this.webRules)
    return this.webRules
  }

  // ---- History ----
  getHistory(): WatchHistoryItem[] {
    return [...this.history].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  upsertHistory(item: WatchHistoryItem): WatchHistoryItem[] {
    const cleanPoster = stripLocalImageProxyUrl(item.poster)
    const idx = this.history.findIndex((h) => h.key === item.key)
    if (idx >= 0) {
      this.history[idx] = {
        ...this.history[idx],
        ...item,
        poster: cleanPoster || stripLocalImageProxyUrl(this.history[idx].poster),
        updatedAt: Date.now()
      }
    } else {
      this.history.unshift({ ...item, poster: cleanPoster, updatedAt: Date.now() })
    }
    if (this.history.length > 300) {
      this.history = this.history.slice(0, 300)
    }
    this.writeJson('history', this.history)
    return this.getHistory()
  }

  removeHistory(key: string): WatchHistoryItem[] {
    this.history = this.history.filter((h) => h.key !== key)
    this.writeJson('history', this.history)
    return this.getHistory()
  }

  clearHistory(): WatchHistoryItem[] {
    this.history = []
    this.writeJson('history', this.history)
    return []
  }

  replaceHistory(list: WatchHistoryItem[]): WatchHistoryItem[] {
    this.history = [...list]
      .map((h) => ({ ...h, poster: stripLocalImageProxyUrl(h.poster) }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 300)
    this.writeJson('history', this.history)
    return this.getHistory()
  }

  // ---- Favorites ----
  getFavorites(): FavoriteItem[] {
    return [...this.favorites].sort((a, b) => b.addedAt - a.addedAt)
  }

  replaceFavorites(list: FavoriteItem[]): FavoriteItem[] {
    this.favorites = [...list]
      .map((f) => ({ ...f, poster: stripLocalImageProxyUrl(f.poster) }))
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    this.writeJson('favorites', this.favorites)
    return this.getFavorites()
  }

  toggleFavorite(item: Omit<FavoriteItem, 'addedAt'>): { favorited: boolean; list: FavoriteItem[] } {
    const exists = this.favorites.some((f) => f.key === item.key)
    if (exists) {
      this.favorites = this.favorites.filter((f) => f.key !== item.key)
      this.writeJson('favorites', this.favorites)
      return { favorited: false, list: this.getFavorites() }
    }
    this.favorites.unshift({ ...item, poster: stripLocalImageProxyUrl(item.poster), addedAt: Date.now() })
    this.writeJson('favorites', this.favorites)
    return { favorited: true, list: this.getFavorites() }
  }

  // ---- Skip Intro/Outro ----
  getSkipConfig(mediaKey: string): SkipConfig {
    return this.skipConfigs[mediaKey] || { introSec: 0, outroSec: 0 }
  }

  saveSkipConfig(mediaKey: string, cfg: SkipConfig): SkipConfig {
    this.skipConfigs[mediaKey] = {
      introSec: Math.max(0, Math.round(cfg.introSec)),
      outroSec: Math.max(0, Math.round(cfg.outroSec))
    }
    this.writeJson('skip-configs', this.skipConfigs)
    return this.skipConfigs[mediaKey]
  }

  // ---- Settings ----
  getSettings(): AppSettings {
    return { ...this.settings }
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      danmakuSources: {
        ...DEFAULT_DANMAKU_SOURCES,
        ...(this.settings.danmakuSources || {}),
        ...(patch.danmakuSources || {})
      },
      webdav: {
        ...DEFAULT_WEBDAV_CONFIG,
        ...(this.settings.webdav || {}),
        ...(patch.webdav || {})
      }
    }
    this.writeJson('settings', this.settings)
    return { ...this.settings }
  }

  // ---- Local Danmaku ----
  getLocalDanmaku(episodeKey: string): DanmakuItem[] {
    return this.localDanmaku[episodeKey] || []
  }

  addLocalDanmaku(episodeKey: string, item: DanmakuItem): DanmakuItem[] {
    const list = this.localDanmaku[episodeKey] || []
    list.push({ ...item, source: 'local' })
    this.localDanmaku[episodeKey] = list
    this.writeJson('local-danmaku', this.localDanmaku)
    return list
  }

  // ---- Local Reviews / Notes ----
  getLocalReviews(mediaKey: string): MediaReviewItem[] {
    return this.localReviews[mediaKey] || []
  }

  addLocalReview(mediaKey: string, comment: string, rating: number): MediaReviewItem[] {
    const list = this.localReviews[mediaKey] || []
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
    this.localReviews[mediaKey] = list
    this.writeJson('local-reviews', this.localReviews)
    return list
  }

  // ---- Search History ----
  getSearchHistory(): string[] {
    return [...this.searchHistory]
  }

  addSearchHistory(keyword: string): string[] {
    const clean = String(keyword || '').trim()
    if (!clean || this.settings.incognitoMode) return this.getSearchHistory()
    this.searchHistory = [clean, ...this.searchHistory.filter((k) => k !== clean)].slice(0, 15)
    this.writeJson('search-history', this.searchHistory)
    return this.getSearchHistory()
  }

  removeSearchHistory(keyword: string): string[] {
    const clean = String(keyword || '').trim()
    this.searchHistory = this.searchHistory.filter((k) => k !== clean)
    this.writeJson('search-history', this.searchHistory)
    return this.getSearchHistory()
  }

  clearSearchHistory(): string[] {
    this.searchHistory = []
    this.writeJson('search-history', this.searchHistory)
    return []
  }

  // ---- Comic Bookshelf, Reading History, Source Prefs & Reader Prefs ----
  getComicBookshelf(): ComicBookshelfItem[] {
    return [...this.comicBookshelf]
  }

  replaceComicBookshelf(items: ComicBookshelfItem[]): ComicBookshelfItem[] {
    this.comicBookshelf = (items || [])
      .map((i) => ({ ...i, cover: stripLocalImageProxyUrl(i.cover) }))
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    this.writeJson('comic-bookshelf', this.comicBookshelf)
    return this.getComicBookshelf()
  }

  toggleComicBookshelf(
    item: Omit<ComicBookshelfItem, 'addedAt' | 'updatedAt'>
  ): { saved: boolean; list: ComicBookshelfItem[] } {
    const exists = this.comicBookshelf.some((b) => b.key === item.key)
    if (exists) {
      this.comicBookshelf = this.comicBookshelf.filter((b) => b.key !== item.key)
      this.writeJson('comic-bookshelf', this.comicBookshelf)
      return { saved: false, list: this.getComicBookshelf() }
    }
    const now = Date.now()
    this.comicBookshelf.unshift({
      ...item,
      cover: stripLocalImageProxyUrl(item.cover),
      addedAt: now,
      updatedAt: now
    })
    this.writeJson('comic-bookshelf', this.comicBookshelf)
    return { saved: true, list: this.getComicBookshelf() }
  }

  getComicHistory(): ComicHistoryItem[] {
    return [...this.comicHistory]
  }

  replaceComicHistory(items: ComicHistoryItem[]): ComicHistoryItem[] {
    this.comicHistory = (items || [])
      .map((h) => ({ ...h, cover: stripLocalImageProxyUrl(h.cover) }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 300)
    this.writeJson('comic-history', this.comicHistory)
    return this.getComicHistory()
  }

  upsertComicHistory(item: ComicHistoryItem): ComicHistoryItem[] {
    if (this.settings.incognitoMode) return this.getComicHistory()
    const clean: ComicHistoryItem = {
      ...item,
      cover: stripLocalImageProxyUrl(item.cover),
      updatedAt: item.updatedAt || Date.now()
    }
    this.comicHistory = [clean, ...this.comicHistory.filter((h) => h.key !== clean.key)].slice(0, 300)
    this.writeJson('comic-history', this.comicHistory)
    return this.getComicHistory()
  }

  removeComicHistory(key: string): ComicHistoryItem[] {
    this.comicHistory = this.comicHistory.filter((h) => h.key !== key)
    this.writeJson('comic-history', this.comicHistory)
    return this.getComicHistory()
  }

  clearComicHistory(): ComicHistoryItem[] {
    this.comicHistory = []
    this.writeJson('comic-history', this.comicHistory)
    return []
  }

  getComicSourcePrefs(): ComicSourceUserPref[] {
    return [...this.comicSourcePrefs]
  }

  saveComicSourcePrefs(prefs: ComicSourceUserPref[]): ComicSourceUserPref[] {
    this.comicSourcePrefs = (prefs || []).map((p, i) => ({
      id: p.id,
      enabled: Boolean(p.enabled),
      order: typeof p.order === 'number' ? p.order : i,
      ...(p.customBaseUrl ? { customBaseUrl: p.customBaseUrl.trim().replace(/\/+$/, '') } : {})
    }))
    this.writeJson('comic-source-prefs', this.comicSourcePrefs)
    return this.getComicSourcePrefs()
  }

  getComicReaderPrefs(): ComicReaderPrefs {
    return {
      ...this.comicReaderPrefs,
      defaultRegionSources: { ...this.comicReaderPrefs.defaultRegionSources }
    }
  }

  updateComicReaderPrefs(patch: Partial<ComicReaderPrefs>): ComicReaderPrefs {
    this.comicReaderPrefs = {
      ...this.comicReaderPrefs,
      ...patch,
      defaultRegionSources: {
        ...this.comicReaderPrefs.defaultRegionSources,
        ...(patch.defaultRegionSources || {})
      }
    }
    this.writeJson('comic-reader-prefs', this.comicReaderPrefs)
    return this.getComicReaderPrefs()
  }
}

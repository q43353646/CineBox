import axios from 'axios'
import https from 'https'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type {
  AppSettings,
  CatalogQuery,
  ComicBookshelfItem,
  ComicHistoryItem,
  ComicHttpRequestPayload,
  ComicReaderPrefs,
  ComicSourceUserPref,
  DanmakuCandidate,
  DanmakuItem,
  FavoriteItem,
  MediaSummary,
  OfflineComicDownloadRequest,
  OfflinePauseReason,
  OfflineSwitchVideoSourceRequest,
  OfflineVideoDownloadRequest,
  SkipConfig,
  VideoSource,
  WatchHistoryItem,
  WebDavConfig,
  WebSiteRule
} from '../../shared/types'
import type { HttpTransport } from '../../core/httpClient'
import { resolveRenderablePosterUrl } from '../../shared/posterUrl'
import {
  performWebDavSync,
  testWebDavConnection,
  type WebDavSyncScope
} from '../../core/webdavSync'
import type { DanmakuManager } from '../danmaku/manager'
import type { LocalStreamProxy } from '../proxy/streamProxy'
import type { CatalogService } from '../services/catalogService'
import type { DetailService } from '../services/detailService'
import type { SystemProxyResolver } from '../services/proxyDetector'
import type { AggregatedSearchResult, SourceLine, StreamProbeCandidate } from '../../shared/types'
import { rankLinesFluencyFirst, sharedLineHealth } from '../../shared/lineHealth'
import {
  normalizeTitle,
  parseImportedSources,
  scoreTitleRelevance,
  type SourceEngine
} from '../services/sourceEngine'
import type { StreamSniffer } from '../services/streamSniffer'
import { parseImportedWebRules, type WebRuleEngine } from '../services/webRuleEngine'
import type { LocalStore } from '../store/localStore'
import type { AppUpdaterManager } from '../updater/autoUpdater'
import type { ComicHostBridge } from '../services/comicHostBridge'
import type { OfflineDownloadManager } from '../services/offlineDownloadManager'

export interface IpcContext {
  getWindow: () => BrowserWindow | null
  store: LocalStore
  proxy: LocalStreamProxy
  proxyResolver: SystemProxyResolver
  sourceEngine: SourceEngine
  webRuleEngine: WebRuleEngine
  streamSniffer: StreamSniffer
  catalogService: CatalogService
  detailService: DetailService
  danmakuManager: DanmakuManager
  updater: AppUpdaterManager
  comicBridge: ComicHostBridge
  offlineManager: OfflineDownloadManager
}

export function registerIpcHandlers(ctx: IpcContext): void {
  const {
    getWindow,
    store,
    proxy,
    proxyResolver,
    sourceEngine,
    webRuleEngine,
    streamSniffer,
    catalogService,
    detailService,
    danmakuManager,
    updater,
    comicBridge
  } = ctx

  // 30 分钟本地线路缓存（按规范化片名索引）
  const LINE_CACHE_TTL_MS = 30 * 60 * 1000
  const lineCache = new Map<
    string,
    { at: number; lines: SourceLine[]; meta?: Partial<AggregatedSearchResult> }
  >()

  const lineKeyOf = (l: SourceLine) => `${l.sourceId}:${l.vodId}:${l.playFrom}`

  // 流畅优先选源评分（优先实测吞吐与低延迟，慢源/卡顿域名自动降权沉底）
  const rankLines = (list: SourceLine[]): SourceLine[] => {
    return rankLinesFluencyFirst(list, sharedLineHealth)
  }

  const resolveProxyForSettings = async () => {
    const s = store.getSettings()
    return proxyResolver.resolve(s.proxyMode, s.manualProxyUrl)
  }

  // ---- Window & App ----
  ipcMain.handle('window:minimize', () => {
    getWindow()?.minimize()
  })

  ipcMain.handle('window:toggleMaximize', () => {
    const win = getWindow()
    if (!win) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })

  ipcMain.handle('window:close', () => {
    getWindow()?.close()
  })

  ipcMain.handle('window:setAlwaysOnTop', (_e, flag: boolean) => {
    const win = getWindow()
    if (win) win.setAlwaysOnTop(Boolean(flag))
    store.updateSettings({ alwaysOnTop: Boolean(flag) })
  })

  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url)
    }
  })

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    proxyBaseUrl: proxy.getBaseUrl(),
    dataDir: store.getDataDir(),
    isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR)
  }))

  // ---- Catalog & Detail ----
  ipcMain.handle('catalog:fetch', async (_e, query: CatalogQuery) => {
    const settings = store.getSettings()
    if (query.mode === 'source') {
      const sources = store.getSources()
      const target =
        sources.find((s) => s.id === query.sourceId) || sources.find((s) => s.enabled) || sources[0]
      if (!target) {
        return {
          items: [],
          hasMore: false,
          categories: [],
          warning: '暂无可用采集源，请先在片源管理中添加'
        }
      }
      const res = await sourceEngine.browseSource(target, {
        typeId: query.typeId,
        page: query.page,
        pureFilter: settings.pureFilter,
        blockedKeywords: settings.blockedKeywords
      })
      return {
        ...res,
        items: res.items.map((it) => ({
          ...it,
          poster: it.poster ? proxy.buildImageProxyUrl(it.poster) : ''
        }))
      }
    }

    return catalogService.fetchDoubanCatalog(query, (img) => proxy.buildImageProxyUrl(img))
  })

  ipcMain.handle('detail:fetch', async (_e, summary: MediaSummary) => {
    return detailService.fetchMediaDetail(summary, (img) => proxy.buildImageProxyUrl(img))
  })

  ipcMain.handle(
    'detail:moreReviews',
    async (
      _e,
      payload: { doubanId: string; mediaKind: 'tv' | 'movie'; start: number; count?: number }
    ) => {
      return detailService.fetchMoreReviews(
        payload.doubanId,
        payload.mediaKind,
        payload.start,
        payload.count || 15,
        (img) => proxy.buildImageProxyUrl(img)
      )
    }
  )

  ipcMain.handle('reviews:getLocal', (_e, mediaKey: string) => store.getLocalReviews(mediaKey))
  ipcMain.handle(
    'reviews:addLocal',
    (_e, payload: { mediaKey: string; comment: string; rating: number }) =>
      store.addLocalReview(payload.mediaKey, payload.comment, payload.rating)
  )

  // ---- Aggregated Search (MacCMS + Web Rules Dual-Track Streaming) ----
  ipcMain.handle('search:all', async (_e, query: string) => {
    const cleanQuery = String(query || '').trim()
    if (!cleanQuery) return []
    const settings = store.getSettings()
    const sources = store.getSources()
    const webRules = store.getWebRules()
    const proxyInfo = await resolveProxyForSettings()
    const win = getWindow()

    const activeMacCount = sources.filter((s) => s.enabled).length
    const activeWebCount = webRules.filter(
      (r) => r.enabled && (!r.requiresProxy || settings.showProxySources)
    ).length
    const totalCount = activeMacCount + activeWebCount
    let macDone = 0
    let webDone = 0

    const merged = new Map<string, AggregatedSearchResult>()

    const emitProgress = () => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('search:progress', {
          query: cleanQuery,
          doneSources: macDone + webDone,
          totalSources: totalCount
        })
      }
    }

    const buildSortedList = (): AggregatedSearchResult[] => {
      const list = Array.from(merged.values()).map((item) => ({
        ...item,
        poster: item.poster ? proxy.buildImageProxyUrl(item.poster) : '',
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
      const now = Date.now()
      if (!force && !done && now - lastEmitAt < 180) return
      lastEmitAt = now
      if (win && !win.isDestroyed()) {
        win.webContents.send('search:chunk', {
          query: cleanQuery,
          results: buildSortedList(),
          done
        })
      }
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

    const macTask = sourceEngine
      .searchAllSources(cleanQuery, sources, {
        pureFilter: settings.pureFilter,
        blockedKeywords: settings.blockedKeywords,
        onProgress: (done) => {
          macDone = done
          emitProgress()
        }
      })
      .then((macResults) => {
        for (const r of macResults) mergeItem(r)
        emitChunk(false, true)
      })
      .catch(() => {
        macDone = activeMacCount
        emitProgress()
      })

    const webTask = webRuleEngine
      .searchAllWebRules(cleanQuery, webRules, {
        showProxySources: settings.showProxySources,
        proxyUrl: proxyInfo.enabled ? proxyInfo.proxyUrl : undefined,
        proxyResolver,
        maxConcurrency: 6,
        onProgress: (done) => {
          webDone = done
          emitProgress()
        },
        onHit: (hit) => {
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
    const finalList = buildSortedList()
    emitChunk(true, true)
    return finalList
  })

  ipcMain.handle('proxy:status', async () => {
    const s = store.getSettings()
    const resolved = await proxyResolver.resolve(s.proxyMode, s.manualProxyUrl)
    const systemProxyUrl = await proxyResolver.detectSystemProxy(true)
    return {
      ...resolved,
      systemProxyUrl,
      mode: s.proxyMode,
      showProxySources: s.showProxySources
    }
  })

  // 第 1 段（高速）：先快速返回 MacCMS 采集站线路，秒级开播
  ipcMain.handle(
    'search:resolveMacLines',
    async (_e, payload: { title: string; year?: string }) => {
      const settings = store.getSettings()
      const sources = store.getSources()
      const macRes = await sourceEngine.resolveLinesForTitle(payload.title, sources, {
        pureFilter: settings.pureFilter,
        blockedKeywords: settings.blockedKeywords,
        year: payload.year
      })
      return {
        lines: macRes.lines,
        meta: macRes.meta
          ? {
              ...macRes.meta,
              poster: macRes.meta.poster ? proxy.buildImageProxyUrl(macRes.meta.poster) : ''
            }
          : undefined
      }
    }
  )

  // 第 2 段（后台渐进追加）：按影片类型智能路由并发抓取网页规则源（遵守需代理开关与分流代理）
  ipcMain.handle(
    'search:resolveWebLines',
    async (_e, payload: { title: string; typeName?: string; area?: string }) => {
      const settings = store.getSettings()
      const proxyInfo = await resolveProxyForSettings()
      const webRules = store.getWebRules()
      return webRuleEngine.resolveLinesForTitle(payload.title, webRules, {
        typeName: payload.typeName,
        area: payload.area,
        showProxySources: settings.showProxySources,
        proxyUrl: proxyInfo.enabled ? proxyInfo.proxyUrl : '',
        proxyResolver,
        maxConcurrency: 6
      })
    }
  )

  // 流式竞速解析入口：命中 30 分钟缓存秒回，未命中则首个可用源秒推送、后台动态追加、全量完毕给出最优源
  ipcMain.handle(
    'search:resolveStream',
    async (
      _e,
      payload: {
        requestId: string
        title: string
        year?: string
        typeName?: string
        area?: string
        forceRefresh?: boolean
      }
    ) => {
      const win = getWindow()
      const cacheKey = normalizeTitle(payload.title) || payload.title.trim()
      const sendChunk = (
        lines: SourceLine[],
        meta: Partial<AggregatedSearchResult> | undefined,
        done: boolean,
        extra?: { fromCache?: boolean; bestLineKey?: string }
      ) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('search:linesChunk', {
            requestId: payload.requestId,
            lines,
            meta,
            done,
            ...extra
          })
        }
      }

      const cached = lineCache.get(cacheKey)
      if (!payload.forceRefresh && cached && Date.now() - cached.at < LINE_CACHE_TTL_MS && cached.lines.length > 0) {
        const ranked = rankLines(cached.lines)
        sendChunk(ranked, cached.meta, true, {
          fromCache: true,
          bestLineKey: ranked[0] ? lineKeyOf(ranked[0]) : undefined
        })
        return { lines: ranked, meta: cached.meta, fromCache: true }
      }

      const settings = store.getSettings()
      const sources = store.getSources()
      const webRules = store.getWebRules()
      const proxyInfo = await resolveProxyForSettings()

      const seen = new Set<string>()
      const allCollected: SourceLine[] = []
      let latestMeta: Partial<AggregatedSearchResult> | undefined

      const pushBatch = (batch: SourceLine[], rawMeta?: Partial<AggregatedSearchResult>) => {
        if (rawMeta && !latestMeta) {
          latestMeta = {
            ...rawMeta,
            poster: rawMeta.poster ? proxy.buildImageProxyUrl(rawMeta.poster) : ''
          }
        }
        const fresh: SourceLine[] = []
        for (const l of batch) {
          const k = lineKeyOf(l)
          if (!seen.has(k) && l.episodes.length > 0) {
            seen.add(k)
            allCollected.push(l)
            fresh.push(l)
          }
        }
        if (fresh.length > 0) {
          sendChunk(fresh, latestMeta, false)
        }
      }

      const [macRes, webLines] = await Promise.all([
        sourceEngine
          .resolveLinesForTitle(payload.title, sources, {
            pureFilter: settings.pureFilter,
            blockedKeywords: settings.blockedKeywords,
            year: payload.year,
            onMatchedLines: (lines, meta) => pushBatch(lines, meta)
          })
          .catch(() => ({ lines: [] as SourceLine[], meta: undefined })),
        webRuleEngine
          .resolveLinesForTitle(payload.title, webRules, {
            typeName: payload.typeName,
            area: payload.area,
            showProxySources: settings.showProxySources,
            proxyUrl: proxyInfo.enabled ? proxyInfo.proxyUrl : '',
            proxyResolver,
            maxConcurrency: 6,
            onChunk: (lines) => pushBatch(lines)
          })
          .catch(() => [] as SourceLine[])
      ])

      pushBatch(macRes.lines, macRes.meta)
      pushBatch(webLines)

      const ranked = rankLines(allCollected)
      if (ranked.length > 0) {
        lineCache.set(cacheKey, { at: Date.now(), lines: ranked, meta: latestMeta })
      }
      sendChunk(ranked, latestMeta, true, {
        fromCache: false,
        bestLineKey: ranked[0] ? lineKeyOf(ranked[0]) : undefined
      })

      return { lines: ranked, meta: latestMeta, fromCache: false }
    }
  )

  // 兼容合并查询入口（优先复用 30 分钟缓存）
  ipcMain.handle(
    'search:resolveTitle',
    async (_e, payload: { title: string; year?: string; typeName?: string; area?: string }) => {
      const cacheKey = normalizeTitle(payload.title) || payload.title.trim()
      const cached = lineCache.get(cacheKey)
      if (cached && Date.now() - cached.at < LINE_CACHE_TTL_MS && cached.lines.length > 0) {
        return { lines: cached.lines, meta: cached.meta }
      }

      const settings = store.getSettings()
      const sources = store.getSources()
      const webRules = store.getWebRules()
      const proxyInfo = await resolveProxyForSettings()

      const [macRes, webLines] = await Promise.all([
        sourceEngine.resolveLinesForTitle(payload.title, sources, {
          pureFilter: settings.pureFilter,
          blockedKeywords: settings.blockedKeywords,
          year: payload.year
        }),
        webRuleEngine
          .resolveLinesForTitle(payload.title, webRules, {
            typeName: payload.typeName,
            area: payload.area,
            showProxySources: settings.showProxySources,
            proxyUrl: proxyInfo.enabled ? proxyInfo.proxyUrl : '',
            proxyResolver,
            maxConcurrency: 6
          })
          .catch(() => [])
      ])

      const ranked = rankLines([...macRes.lines, ...webLines])
      const meta = macRes.meta
        ? {
            ...macRes.meta,
            poster: macRes.meta.poster ? proxy.buildImageProxyUrl(macRes.meta.poster) : ''
          }
        : undefined
      if (ranked.length > 0) {
        lineCache.set(cacheKey, { at: Date.now(), lines: ranked, meta })
      }
      return { lines: ranked, meta }
    }
  )

  // ---- Stream Proxy, Web Sniffer & External Player ----
  ipcMain.handle(
    'proxy:buildPlayableUrl',
    async (
      _e,
      payload: {
        url: string
        adFilter: boolean
        referer?: string
        needsSniff?: boolean
        requiresProxy?: boolean
      }
    ) => {
      let targetUrl = String(payload.url || '').trim()
      let referer = payload.referer

      // 若是网页影视规则线路，走 Electron 隐藏窗口流嗅探器（仅 requiresProxy 线路挂载代理）
      if (payload.needsSniff) {
        let sniffProxy = ''
        if (payload.requiresProxy) {
          const proxyInfo = await resolveProxyForSettings()
          if (proxyInfo.enabled) sniffProxy = proxyInfo.proxyUrl
        }
        const sniffed = await streamSniffer.sniff(targetUrl, referer, 13000, sniffProxy)
        targetUrl = sniffed.streamUrl
        referer = sniffed.referer
      }

      const isHls = /\.m3u8(\?|$)/i.test(targetUrl) || targetUrl.toLowerCase().includes('m3u8')
      if (isHls) {
        return {
          playableUrl: proxy.buildM3u8ProxyUrl(targetUrl, payload.adFilter, referer),
          resolvedRawUrl: targetUrl,
          isHls: true
        }
      }
      // MP4 等非 HLS 直链同样接入本地代理，复用 Keep-Alive 长连接池、IPv4 优先 DNS 与 1MB 分块 Range 预读
      if (/^https?:\/\//i.test(targetUrl)) {
        return {
          playableUrl: proxy.buildMediaProxyUrl(targetUrl, referer),
          resolvedRawUrl: targetUrl,
          isHls: false
        }
      }
      return {
        playableUrl: targetUrl,
        resolvedRawUrl: targetUrl,
        isHls: false
      }
    }
  )

  ipcMain.handle('proxy:adStats', (_e, targetUrl: string) => {
    return proxy.getLastAdStats(targetUrl)
  })

  ipcMain.handle('proxy:probeLines', async (_e, candidates: StreamProbeCandidate[]) => {
    const list = Array.isArray(candidates) ? candidates : []
    const results = await proxy.probeCandidates(list)
    for (const r of results) {
      if (r.ok && r.kbps > 0) {
        const sample = list.find((c) => c.lineKey === r.lineKey)
        sharedLineHealth.recordMeasuredSpeed(r.sourceId, r.sampleHost ? `https://${r.sampleHost}/` : sample?.url, r.kbps)
      }
    }
    return results
  })

  ipcMain.handle('proxy:streamStats', () => {
    return proxy.getRuntimeStats()
  })

  ipcMain.handle('proxy:reportSlowLine', (_e, payload: { sourceId: string; url?: string }) => {
    if (payload?.sourceId || payload?.url) {
      sharedLineHealth.reportSlow(payload.sourceId || '', payload.url)
    }
    return true
  })

  ipcMain.handle('proxy:recordLineSpeed', (_e, payload: { sourceId: string; url?: string; kbps: number }) => {
    if (payload && payload.kbps > 0) {
      sharedLineHealth.recordMeasuredSpeed(payload.sourceId || '', payload.url, payload.kbps)
    }
    return true
  })

  ipcMain.handle('dialog:pickExe', async () => {
    const win = getWindow()
    const res = await dialog.showOpenDialog(win || undefined!, {
      title: '选择本地外部播放器（PotPlayer / MPV / VLC）',
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
      properties: ['openFile']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.handle('player:launchExternal', async (_e, payload: { url: string; title?: string }) => {
    const exePath = (store.getSettings().externalPlayerPath || '').trim()
    if (!exePath || !fs.existsSync(exePath)) {
      return { ok: false, error: '请先在「设置」中配置本地外部播放器路径（如 PotPlayer / MPV / VLC）' }
    }
    try {
      const child = spawn(exePath, [payload.url], {
        detached: true,
        stdio: 'ignore'
      })
      child.unref()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  // ---- Danmaku ----
  ipcMain.handle(
    'danmaku:fetch',
    async (_e, payload: { title: string; episode: number; episodeName?: string }) => {
      return danmakuManager.fetchAuto(payload.title, payload.episode, payload.episodeName)
    }
  )

  ipcMain.handle(
    'danmaku:fetchStream',
    async (
      _e,
      payload: { requestId: string; title: string; episode: number; episodeName?: string }
    ) => {
      const win = getWindow()
      return danmakuManager.fetchAutoStream(
        payload.title,
        payload.episode,
        payload.episodeName,
        (update) => {
          if (win && !win.isDestroyed()) {
            win.webContents.send('danmaku:streamUpdate', {
              requestId: payload.requestId,
              ...update
            })
          }
        }
      )
    }
  )

  ipcMain.handle('danmaku:clearCache', () => {
    danmakuManager.clearCache()
    return true
  })

  ipcMain.handle('cache:clearLines', () => {
    lineCache.clear()
    return true
  })

  ipcMain.handle('app:openDataDir', async () => {
    await shell.openPath(store.getDataDir())
    return true
  })

  ipcMain.handle('danmaku:search', async (_e, keyword: string) => {
    return danmakuManager.searchCandidates(keyword)
  })

  ipcMain.handle(
    'danmaku:fetchByCandidate',
    async (_e, payload: { candidate: DanmakuCandidate; episode: number }) => {
      return danmakuManager.fetchByCandidate(payload.candidate, payload.episode)
    }
  )

  ipcMain.handle('danmaku:fetchByUrl', async (_e, officialUrl: string) => {
    return danmakuManager.fetchByOfficialUrl(officialUrl)
  })

  ipcMain.handle('danmaku:importXml', async () => {
    const win = getWindow()
    const res = await dialog.showOpenDialog(win || undefined!, {
      title: '导入本地 XML 弹幕文件',
      filters: [{ name: '弹幕 XML 文件', extensions: ['xml'] }],
      properties: ['openFile']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    const fp = res.filePaths[0]
    const xml = fs.readFileSync(fp, 'utf8')
    const items = danmakuManager.parseXmlContent(xml)
    return { items, fileName: path.basename(fp) }
  })

  ipcMain.handle('danmaku:getLocal', (_e, episodeKey: string) => store.getLocalDanmaku(episodeKey))
  ipcMain.handle('danmaku:addLocal', (_e, payload: { episodeKey: string; item: DanmakuItem }) =>
    store.addLocalDanmaku(payload.episodeKey, payload.item)
  )

  // ---- MacCMS Sources ----
  ipcMain.handle('sources:get', () => store.getSources())
  ipcMain.handle('sources:save', (_e, sources: VideoSource[]) => store.saveSources(sources))
  ipcMain.handle('sources:reset', () => store.resetDefaultSources())

  ipcMain.handle('sources:testOne', async (_e, source: VideoSource) => {
    const checked = await sourceEngine.testSource(source)
    const all = store.getSources().map((s) => (s.id === checked.id ? checked : s))
    store.saveSources(all)
    return checked
  })

  ipcMain.handle('sources:testAll', async () => {
    const checked = await sourceEngine.testAllSources(store.getSources())
    checked.sort((a, b) => {
      if (a.status === 'ok' && b.status !== 'ok') return -1
      if (a.status !== 'ok' && b.status === 'ok') return 1
      return (a.latencyMs || 99999) - (b.latencyMs || 99999)
    })
    return store.saveSources(checked)
  })

  ipcMain.handle('sources:importJson', (_e, rawText: string) => {
    const parsedJson = JSON.parse(rawText)
    const incoming = parseImportedSources(parsedJson)
    const existing = store.getSources()
    const existingApis = new Set(existing.map((s) => s.api))
    const toAdd = incoming.filter((s) => !existingApis.has(s.api))
    const merged = [...existing, ...toAdd]
    store.saveSources(merged)
    return { added: toAdd.length, total: merged.length, sources: merged }
  })

  ipcMain.handle('sources:syncSubscription', async (_e, url: string) => {
    const incoming = await sourceEngine.fetchSubscription(url)
    store.updateSettings({ subscriptionUrl: url })
    const existing = store.getSources()
    const existingApis = new Set(existing.map((s) => s.api))
    const toAdd = incoming.filter((s) => !existingApis.has(s.api))
    const merged = [...existing, ...toAdd]
    store.saveSources(merged)
    return { added: toAdd.length, total: merged.length, sources: merged }
  })

  // ---- Web Rules (Online Video Sites) ----
  ipcMain.handle('webRules:get', () => store.getWebRules())
  ipcMain.handle('webRules:save', (_e, rules: WebSiteRule[]) => store.saveWebRules(rules))
  ipcMain.handle('webRules:reset', () => store.resetDefaultWebRules())

  ipcMain.handle('webRules:testOne', async (_e, rule: WebSiteRule) => {
    const proxyInfo = await resolveProxyForSettings()
    const checked = await webRuleEngine.testRule(
      rule,
      proxyInfo.enabled ? proxyInfo.proxyUrl : '',
      proxyResolver
    )
    const key = (r: WebSiteRule) => `${r.baseUrl.replace(/\/+$/, '').toLowerCase()}::${r.id}`
    const targetKey = key(checked)
    const all = store.getWebRules().map((r) => (key(r) === targetKey ? checked : r))
    store.saveWebRules(all)
    return checked
  })

  ipcMain.handle('webRules:testAll', async (_e, onlyCategory?: string) => {
    const settings = store.getSettings()
    const proxyInfo = await resolveProxyForSettings()
    const all = store.getWebRules()
    const targets = all.filter((r) => {
      if (r.requiresProxy && !settings.showProxySources) return false
      if (onlyCategory && onlyCategory !== 'all') {
        const cat = r.requiresProxy ? 'proxy' : r.category || 'cinema'
        return cat === onlyCategory
      }
      return true
    })

    const key = (r: WebSiteRule) => `${r.baseUrl.replace(/\/+$/, '').toLowerCase()}::${r.id}`
    const updatedMap = new Map<string, WebSiteRule>()
    let idx = 0
    const worker = async () => {
      while (idx < targets.length) {
        const r = targets[idx++]
        const checked = await webRuleEngine.testRule(
          r,
          proxyInfo.enabled ? proxyInfo.proxyUrl : '',
          proxyResolver
        )
        updatedMap.set(key(checked), checked)
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, targets.length) }, () => worker()))

    const merged = all.map((r) => updatedMap.get(key(r)) || r)
    return store.saveWebRules(merged)
  })

  ipcMain.handle('webRules:importJson', (_e, rawText: string) => {
    const parsedJson = JSON.parse(rawText)
    const incoming = parseImportedWebRules(parsedJson)
    const existing = store.getWebRules()
    const existingUrls = new Set(existing.map((r) => r.baseUrl))
    const toAdd = incoming.filter((r) => !existingUrls.has(r.baseUrl))
    const merged = [...existing, ...toAdd]
    store.saveWebRules(merged)
    return { added: toAdd.length, total: merged.length, rules: merged }
  })

  ipcMain.handle(
    'webRules:probeAndAdd',
    async (_e, payload: { rawText: string; category?: 'cinema' | 'featured' | 'anime' | 'proxy' }) => {
      const existing = store.getWebRules()
      const existingUrls = new Set(existing.map((r) => r.baseUrl.replace(/\/+$/, '')))
      const category = payload.category || 'anime'
      const results = await webRuleEngine.probeSitesBatch(
        payload.rawText,
        category,
        existingUrls
      )

      const toAdd: WebSiteRule[] = []
      for (const r of results) {
        if (r.ok && r.rule && !existingUrls.has(r.rule.baseUrl.replace(/\/+$/, ''))) {
          existingUrls.add(r.rule.baseUrl.replace(/\/+$/, ''))
          toAdd.push(r.rule)
        }
      }

      const merged = toAdd.length > 0 ? [...existing, ...toAdd] : existing
      if (toAdd.length > 0) {
        store.saveWebRules(merged)
      }
      return {
        added: toAdd.length,
        total: merged.length,
        results,
        rules: merged
      }
    }
  )

  // ---- History, Search History, Favorites, Skip & Settings ----
  const mapHistoryPosters = (list: WatchHistoryItem[]) =>
    list.map((h) => ({
      ...h,
      poster: resolveRenderablePosterUrl(h.poster, proxy.getBaseUrl(), { forceProxyAll: true })
    }))
  const mapFavoritePosters = (list: FavoriteItem[]) =>
    list.map((f) => ({
      ...f,
      poster: resolveRenderablePosterUrl(f.poster, proxy.getBaseUrl(), { forceProxyAll: true })
    }))

  ipcMain.handle('history:get', () => mapHistoryPosters(store.getHistory()))
  ipcMain.handle('history:upsert', (_e, item: WatchHistoryItem) =>
    mapHistoryPosters(store.upsertHistory(item))
  )
  ipcMain.handle('history:remove', (_e, key: string) => mapHistoryPosters(store.removeHistory(key)))
  ipcMain.handle('history:clear', () => store.clearHistory())

  ipcMain.handle('searchHistory:get', () => store.getSearchHistory())
  ipcMain.handle('searchHistory:add', (_e, keyword: string) => store.addSearchHistory(keyword))
  ipcMain.handle('searchHistory:remove', (_e, keyword: string) => store.removeSearchHistory(keyword))
  ipcMain.handle('searchHistory:clear', () => store.clearSearchHistory())

  ipcMain.handle('favorites:get', () => mapFavoritePosters(store.getFavorites()))
  ipcMain.handle('favorites:toggle', (_e, item: Omit<FavoriteItem, 'addedAt'>) => {
    const res = store.toggleFavorite(item)
    return { favorited: res.favorited, list: mapFavoritePosters(res.list) }
  })

  ipcMain.handle('skip:get', (_e, mediaKey: string) => store.getSkipConfig(mediaKey))
  ipcMain.handle('skip:save', (_e, payload: { mediaKey: string; config: SkipConfig }) =>
    store.saveSkipConfig(payload.mediaKey, payload.config)
  )

  ipcMain.handle('settings:get', () => store.getSettings())
  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings>) => {
    const updated = store.updateSettings(patch)
    if (typeof patch.alwaysOnTop === 'boolean') {
      getWindow()?.setAlwaysOnTop(patch.alwaysOnTop)
    }
    return updated
  })

  // ---- WebDAV Multi-Device Sync ----
  const createNodeWebDavTransport = async (): Promise<HttpTransport> => {
    const proxyInfo = await resolveProxyForSettings()
    const looseAgent = new https.Agent({ rejectUnauthorized: false })
    return {
      async request(req) {
        const agent = proxyInfo.enabled ? proxyResolver.getAgent(proxyInfo.proxyUrl) : undefined
        const res = await axios.request<string>({
          url: req.url,
          method: (req.method || 'GET') as any,
          headers: req.headers,
          data: req.body,
          timeout: req.timeoutMs || 12000,
          responseType: 'text',
          transformResponse: [(d) => (typeof d === 'string' ? d : d == null ? '' : String(d))],
          validateStatus: () => true,
          proxy: false,
          httpsAgent: agent || looseAgent,
          httpAgent: agent
        })
        const outHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(res.headers || {})) {
          outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : String(v ?? '')
        }
        return {
          status: res.status,
          headers: outHeaders,
          text: String(res.data || '')
        }
      }
    }
  }

  ipcMain.handle(
    'webdav:test',
    async (_e, cfg: Pick<WebDavConfig, 'serverUrl' | 'username' | 'password'>) => {
      const transport = await createNodeWebDavTransport()
      return testWebDavConnection(cfg, transport)
    }
  )

  ipcMain.handle('webdav:sync', async (_e, scope: WebDavSyncScope = 'all') => {
    const settings = store.getSettings()
    const transport = await createNodeWebDavTransport()
    const { result, merged } = await performWebDavSync(
      settings.webdav,
      {
        history: store.getHistory(),
        favorites: store.getFavorites(),
        danmakuBlockWords: settings.danmakuBlockWords || [],
        sources: store.getSources(),
        webRules: store.getWebRules(),
        comicBookshelf: store.getComicBookshelf(),
        comicHistory: store.getComicHistory(),
        comicSourcePrefs: store.getComicSourcePrefs(),
        comicReaderPrefs: store.getComicReaderPrefs()
      },
      scope,
      transport
    )
    if (result.ok) {
      const wantWatch = scope === 'all' || scope === 'watch'
      const wantRules = scope === 'all' || scope === 'rules'
      if (wantWatch && settings.webdav.syncHistory) {
        store.replaceHistory(merged.history)
        if (Array.isArray(merged.comicHistory)) store.replaceComicHistory(merged.comicHistory)
      }
      if (wantWatch && settings.webdav.syncFavorites) {
        store.replaceFavorites(merged.favorites)
        if (Array.isArray(merged.comicBookshelf)) store.replaceComicBookshelf(merged.comicBookshelf)
      }
      if (wantRules && settings.webdav.syncSources) {
        store.saveSources(merged.sources)
        store.saveWebRules(merged.webRules)
        if (Array.isArray(merged.comicSourcePrefs)) store.saveComicSourcePrefs(merged.comicSourcePrefs)
      }
      if (merged.comicReaderPrefs) {
        store.updateComicReaderPrefs(merged.comicReaderPrefs)
      }
      store.updateSettings({
        ...(wantRules && settings.webdav.syncDanmakuBlockWords
          ? { danmakuBlockWords: merged.danmakuBlockWords }
          : {}),
        webdav: {
          ...settings.webdav,
          lastSyncedAt: result.syncedAt
        }
      })
    }
    return result
  })

  // ---- Comic Module IPC (HTTP + Shared CookieJar + Bypass + Persistence) ----
  ipcMain.handle('comic:httpRequest', (_e, payload: ComicHttpRequestPayload) =>
    comicBridge.request(payload)
  )
  ipcMain.handle('comic:getCookies', (_e, url: string) =>
    comicBridge.cookieJar.getCookiesForUrl(url)
  )
  ipcMain.handle(
    'comic:setCookies',
    (_e, payload: { url: string; cookies: Array<{ name: string; value: string; domain?: string }> }) => {
      comicBridge.cookieJar.setCookies(payload.url, payload.cookies)
      return true
    }
  )
  ipcMain.handle('comic:deleteCookies', (_e, url: string) => {
    comicBridge.cookieJar.deleteCookies(url)
    return true
  })
  ipcMain.handle('comic:openBypass', (_e, url: string) =>
    comicBridge.openBypassWindow(url, getWindow())
  )
  ipcMain.handle('comic:getBookshelf', () => store.getComicBookshelf())
  ipcMain.handle(
    'comic:toggleBookshelf',
    (_e, item: Omit<ComicBookshelfItem, 'addedAt' | 'updatedAt'>) =>
      store.toggleComicBookshelf(item)
  )
  ipcMain.handle('comic:getHistory', () => store.getComicHistory())
  ipcMain.handle('comic:upsertHistory', (_e, item: ComicHistoryItem) =>
    store.upsertComicHistory(item)
  )
  ipcMain.handle('comic:removeHistory', (_e, key: string) => store.removeComicHistory(key))
  ipcMain.handle('comic:clearHistory', () => store.clearComicHistory())
  ipcMain.handle('comic:getSourcePrefs', () => store.getComicSourcePrefs())
  ipcMain.handle('comic:saveSourcePrefs', (_e, prefs: ComicSourceUserPref[]) =>
    store.saveComicSourcePrefs(prefs)
  )
  ipcMain.handle('comic:getReaderPrefs', () => store.getComicReaderPrefs())
  ipcMain.handle('comic:updateReaderPrefs', (_e, patch: Partial<ComicReaderPrefs>) =>
    store.updateComicReaderPrefs(patch)
  )

  // ---- Updater ----
  ipcMain.handle('updater:getState', () => updater.getState())
  ipcMain.handle('updater:check', (_e, silent = false) => updater.checkForUpdates(Boolean(silent)))
  ipcMain.handle('updater:download', () => updater.downloadUpdate())
  ipcMain.handle('updater:install', () => updater.quitAndInstall())
  ipcMain.handle('updater:ignore', (_e, version: string) => updater.ignoreVersion(version))

  // ---- Offline Cache & Downloads ----
  ipcMain.handle('offline:getState', () => ctx.offlineManager.getSnapshot())
  ipcMain.handle('offline:getNetworkStatus', () => ctx.offlineManager.getNetworkStatus())
  ipcMain.handle('offline:enqueueVideos', (_e, reqs: OfflineVideoDownloadRequest[]) =>
    ctx.offlineManager.enqueueVideoDownloads(Array.isArray(reqs) ? reqs : [])
  )
  ipcMain.handle('offline:enqueueComics', (_e, reqs: OfflineComicDownloadRequest[]) =>
    ctx.offlineManager.enqueueComicDownloads(Array.isArray(reqs) ? reqs : [])
  )
  ipcMain.handle('offline:pauseTask', (_e, payload: { taskId: string; reason?: OfflinePauseReason }) =>
    ctx.offlineManager.pauseTask(payload.taskId, payload.reason || 'user')
  )
  ipcMain.handle('offline:pauseAll', (_e, reason?: OfflinePauseReason) =>
    ctx.offlineManager.pauseAll(reason || 'user')
  )
  ipcMain.handle('offline:resumeTask', (_e, taskId: string) =>
    ctx.offlineManager.resumeTask(taskId)
  )
  ipcMain.handle('offline:resumeAll', () => ctx.offlineManager.resumeAll())
  ipcMain.handle('offline:removeTask', (_e, taskId: string) =>
    ctx.offlineManager.removeTask(taskId)
  )
  ipcMain.handle('offline:removeGroup', (_e, payload: { kind: 'video' | 'comic'; groupKey: string }) =>
    ctx.offlineManager.removeGroup(payload.kind, payload.groupKey)
  )
  ipcMain.handle('offline:clearAll', (_e, kind?: 'video' | 'comic') =>
    ctx.offlineManager.clearAll(kind)
  )
  ipcMain.handle('offline:openDir', async () => {
    await shell.openPath(ctx.offlineManager.getOfflineRootDir())
    return true
  })
  ipcMain.handle('offline:switchVideoSources', (_e, reqs: OfflineSwitchVideoSourceRequest[]) =>
    ctx.offlineManager.switchVideoSources(Array.isArray(reqs) ? reqs : [])
  )
  ipcMain.handle('offline:pickAndChangeDir', async () => {
    const win = ctx.getWindow()
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择离线缓存保存位置（将在所选目录下创建 CineBoxCache）',
          defaultPath: ctx.offlineManager.getOfflineRootDir(),
          properties: ['openDirectory', 'createDirectory']
        })
      : await dialog.showOpenDialog({
          title: '选择离线缓存保存位置（将在所选目录下创建 CineBoxCache）',
          defaultPath: ctx.offlineManager.getOfflineRootDir(),
          properties: ['openDirectory', 'createDirectory']
        })
    if (picked.canceled || !picked.filePaths?.[0]) {
      return { ok: false, cancelled: true }
    }
    return ctx.offlineManager.changeRootDir(picked.filePaths[0])
  })
}

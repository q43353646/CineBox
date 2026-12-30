import type {
  ComicBookshelfItem,
  ComicHistoryItem,
  ComicReaderPrefs,
  ComicSourceUserPref,
  FavoriteItem,
  VideoSource,
  WatchHistoryItem,
  WebDavConfig,
  WebDavSyncResult,
  WebDavTestResult,
  WebSiteRule
} from '../shared/types'
import { encodeUtf8Base64, type HttpTransport } from './httpClient'

export type WebDavSyncScope = 'all' | 'watch' | 'rules'

export interface SyncDataBundle {
  version: number
  updatedAt: number
  history: WatchHistoryItem[]
  favorites: FavoriteItem[]
  danmakuBlockWords: string[]
  sources: VideoSource[]
  webRules: WebSiteRule[]
  /** 漫画模块轻量云同步数据（向后兼容旧版 cinebox-sync.json） */
  comicBookshelf?: ComicBookshelfItem[]
  comicHistory?: ComicHistoryItem[]
  comicSourcePrefs?: ComicSourceUserPref[]
  comicReaderPrefs?: ComicReaderPrefs
}

const SYNC_DIR_NAME = 'CineBox'
const SYNC_FILE_NAME = 'cinebox-sync.json'

function normalizeServerBase(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  return withProto.replace(/\/+$/, '')
}

function buildAuthHeaders(cfg: Pick<WebDavConfig, 'username' | 'password'>): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'CineBox-WebDAV/1.3'
  }
  if (cfg.username || cfg.password) {
    headers.Authorization = `Basic ${encodeUtf8Base64(`${cfg.username || ''}:${cfg.password || ''}`)}`
  }
  return headers
}

function resolveRemotePaths(serverUrl: string): { rootUrl: string; dirUrl: string; fileUrl: string } {
  const rootUrl = normalizeServerBase(serverUrl)
  // 如果用户填写的地址本身已经指向 CineBox 目录或 .json 文件，不重复拼接子目录
  if (/\.json$/i.test(rootUrl)) {
    const dirUrl = rootUrl.replace(/\/[^/]+$/, '')
    return { rootUrl: dirUrl, dirUrl, fileUrl: rootUrl }
  }
  if (new RegExp(`/${SYNC_DIR_NAME}$`, 'i').test(rootUrl)) {
    return { rootUrl, dirUrl: rootUrl, fileUrl: `${rootUrl}/${SYNC_FILE_NAME}` }
  }
  const dirUrl = `${rootUrl}/${SYNC_DIR_NAME}`
  return { rootUrl, dirUrl, fileUrl: `${dirUrl}/${SYNC_FILE_NAME}` }
}

export async function testWebDavConnection(
  cfg: Pick<WebDavConfig, 'serverUrl' | 'username' | 'password'>,
  transport: HttpTransport
): Promise<WebDavTestResult> {
  const base = normalizeServerBase(cfg.serverUrl)
  if (!base) {
    return { ok: false, message: '请先填写 WebDAV 服务器地址' }
  }
  const auth = buildAuthHeaders(cfg)
  const { rootUrl, dirUrl } = resolveRemotePaths(base)

  try {
    const res = await transport.request({
      url: `${rootUrl}/`,
      method: 'PROPFIND',
      headers: { ...auth, Depth: '0' },
      timeoutMs: 10000
    })

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        message: '认证失败（401/403），请检查用户名及应用授权码是否正确'
      }
    }

    if (res.status >= 200 && res.status < 300) {
      // 顺手确保 CineBox 子目录存在（已存在返回 405/301/201 均正常）
      if (dirUrl !== rootUrl) {
        await transport
          .request({
            url: `${dirUrl}/`,
            method: 'MKCOL',
            headers: auth,
            timeoutMs: 8000
          })
          .catch(() => {})
      }
      return { ok: true, status: res.status, message: 'WebDAV 连接测试通过，可以开始同步' }
    }

    if (res.status === 404) {
      const mk = await transport.request({
        url: `${rootUrl}/`,
        method: 'MKCOL',
        headers: auth,
        timeoutMs: 8000
      })
      if (mk.status >= 200 && mk.status < 300) {
        return { ok: true, status: mk.status, message: '连接成功并已自动创建同步目录' }
      }
      return {
        ok: false,
        status: res.status,
        message: '目标路径不存在（404），请确认云盘目录路径是否正确'
      }
    }

    if (res.status === 405) {
      // 部分轻量 WebDAV/对象网关禁用了 PROPFIND，改用 OPTIONS 探测
      const opt = await transport.request({
        url: `${rootUrl}/`,
        method: 'OPTIONS',
        headers: auth,
        timeoutMs: 8000
      })
      if (opt.status >= 200 && opt.status < 300) {
        return { ok: true, status: opt.status, message: 'WebDAV 服务器已连通' }
      }
    }

    return {
      ok: false,
      status: res.status,
      message: `服务器返回异常状态码 ${res.status}`
    }
  } catch (err) {
    return {
      ok: false,
      message: `无法连接服务器：${(err as Error).message || '网络超时'}`
    }
  }
}

export function mergeHistoryLists(
  local: WatchHistoryItem[],
  remote: WatchHistoryItem[]
): WatchHistoryItem[] {
  const map = new Map<string, WatchHistoryItem>()
  for (const item of [...remote, ...local]) {
    if (!item?.key) continue
    const prev = map.get(item.key)
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      map.set(item.key, { ...item })
    }
  }
  return Array.from(map.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 300)
}

export function mergeFavoriteLists(
  local: FavoriteItem[],
  remote: FavoriteItem[]
): FavoriteItem[] {
  const map = new Map<string, FavoriteItem>()
  for (const item of [...remote, ...local]) {
    if (!item?.key) continue
    const prev = map.get(item.key)
    if (!prev || (item.addedAt || 0) >= (prev.addedAt || 0)) {
      map.set(item.key, { ...item })
    }
  }
  return Array.from(map.values()).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
}

export function mergeBlockWords(local: string[], remote: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const w of [...local, ...remote]) {
    const clean = String(w || '').trim()
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(clean)
  }
  return out
}

export function mergeVideoSources(local: VideoSource[], remote: VideoSource[]): VideoSource[] {
  const map = new Map<string, VideoSource>()
  for (const s of remote) {
    const key = String(s.api || '').trim().replace(/\?.*$/, '').toLowerCase()
    if (key) map.set(key, { ...s })
  }
  for (const s of local) {
    const key = String(s.api || '').trim().replace(/\?.*$/, '').toLowerCase()
    if (key) map.set(key, { ...s })
  }
  return Array.from(map.values())
}

export function mergeWebRules(local: WebSiteRule[], remote: WebSiteRule[]): WebSiteRule[] {
  const map = new Map<string, WebSiteRule>()
  for (const r of remote) {
    const key = String(r.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase()
    if (key) map.set(key, { ...r })
  }
  for (const r of local) {
    const key = String(r.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase()
    if (key) map.set(key, { ...r })
  }
  return Array.from(map.values())
}

export function mergeComicBookshelfLists(
  local: ComicBookshelfItem[],
  remote: ComicBookshelfItem[]
): ComicBookshelfItem[] {
  const map = new Map<string, ComicBookshelfItem>()
  for (const item of [...remote, ...local]) {
    if (!item?.key) continue
    const prev = map.get(item.key)
    const ts = item.updatedAt || item.addedAt || 0
    const prevTs = prev ? prev.updatedAt || prev.addedAt || 0 : -1
    if (!prev || ts >= prevTs) {
      map.set(item.key, { ...item })
    }
  }
  return Array.from(map.values()).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
}

export function mergeComicHistoryLists(
  local: ComicHistoryItem[],
  remote: ComicHistoryItem[]
): ComicHistoryItem[] {
  const map = new Map<string, ComicHistoryItem>()
  for (const item of [...remote, ...local]) {
    if (!item?.key) continue
    const prev = map.get(item.key)
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      map.set(item.key, { ...item })
    }
  }
  return Array.from(map.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 300)
}

export function mergeComicSourcePrefs(
  local: ComicSourceUserPref[],
  remote: ComicSourceUserPref[]
): ComicSourceUserPref[] {
  const map = new Map<string, ComicSourceUserPref>()
  for (const p of remote) {
    if (p?.id) map.set(p.id, { ...p })
  }
  for (const p of local) {
    if (p?.id) map.set(p.id, { ...p })
  }
  return Array.from(map.values()).sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
}

export async function performWebDavSync(
  cfg: WebDavConfig,
  local: Omit<SyncDataBundle, 'version' | 'updatedAt'>,
  scope: WebDavSyncScope,
  transport: HttpTransport
): Promise<{ result: WebDavSyncResult; merged: SyncDataBundle }> {
  const base = normalizeServerBase(cfg.serverUrl)
  if (!base) {
    return {
      result: { ok: false, message: '未配置 WebDAV 服务器地址', syncedAt: Date.now() },
      merged: { version: 1, updatedAt: Date.now(), ...local }
    }
  }

  const auth = buildAuthHeaders(cfg)
  const { rootUrl, dirUrl, fileUrl } = resolveRemotePaths(base)

  // 1. 拉取远端已有数据（404 视为首次同步）
  let remoteBundle: Partial<SyncDataBundle> = {}
  try {
    const getRes = await transport.request({
      url: fileUrl,
      method: 'GET',
      headers: auth,
      timeoutMs: 12000
    })
    if (getRes.status === 401 || getRes.status === 403) {
      return {
        result: {
          ok: false,
          message: 'WebDAV 认证失败，请检查账号或应用授权码',
          syncedAt: Date.now()
        },
        merged: { version: 1, updatedAt: Date.now(), ...local }
      }
    }
    if (getRes.status >= 200 && getRes.status < 300 && getRes.text.trim().startsWith('{')) {
      try {
        remoteBundle = JSON.parse(getRes.text) as Partial<SyncDataBundle>
      } catch {
        remoteBundle = {}
      }
    }
  } catch (err) {
    return {
      result: {
        ok: false,
        message: `读取云端同步文件失败：${(err as Error).message || '网络异常'}`,
        syncedAt: Date.now()
      },
      merged: { version: 1, updatedAt: Date.now(), ...local }
    }
  }

  const wantWatch = scope === 'all' || scope === 'watch'
  const wantRules = scope === 'all' || scope === 'rules'

  const mergedHistory =
    wantWatch && cfg.syncHistory
      ? mergeHistoryLists(local.history, Array.isArray(remoteBundle.history) ? remoteBundle.history : [])
      : local.history

  const mergedFavorites =
    wantWatch && cfg.syncFavorites
      ? mergeFavoriteLists(
          local.favorites,
          Array.isArray(remoteBundle.favorites) ? remoteBundle.favorites : []
        )
      : local.favorites

  const mergedBlockWords =
    wantRules && cfg.syncDanmakuBlockWords
      ? mergeBlockWords(
          local.danmakuBlockWords,
          Array.isArray(remoteBundle.danmakuBlockWords) ? remoteBundle.danmakuBlockWords : []
        )
      : local.danmakuBlockWords

  const mergedSources =
    wantRules && cfg.syncSources
      ? mergeVideoSources(local.sources, Array.isArray(remoteBundle.sources) ? remoteBundle.sources : [])
      : local.sources

  const mergedWebRules =
    wantRules && cfg.syncSources
      ? mergeWebRules(local.webRules, Array.isArray(remoteBundle.webRules) ? remoteBundle.webRules : [])
      : local.webRules

  const localComicShelf = Array.isArray(local.comicBookshelf) ? local.comicBookshelf : []
  const remoteComicShelf = Array.isArray(remoteBundle.comicBookshelf) ? remoteBundle.comicBookshelf : []
  const mergedComicShelf =
    wantWatch && cfg.syncFavorites
      ? mergeComicBookshelfLists(localComicShelf, remoteComicShelf)
      : localComicShelf

  const localComicHistory = Array.isArray(local.comicHistory) ? local.comicHistory : []
  const remoteComicHistory = Array.isArray(remoteBundle.comicHistory) ? remoteBundle.comicHistory : []
  const mergedComicHistory =
    wantWatch && cfg.syncHistory
      ? mergeComicHistoryLists(localComicHistory, remoteComicHistory)
      : localComicHistory

  const localComicSources = Array.isArray(local.comicSourcePrefs) ? local.comicSourcePrefs : []
  const remoteComicSources = Array.isArray(remoteBundle.comicSourcePrefs) ? remoteBundle.comicSourcePrefs : []
  const mergedComicSources =
    wantRules && cfg.syncSources
      ? mergeComicSourcePrefs(localComicSources, remoteComicSources)
      : localComicSources

  const mergedComicReaderPrefs = local.comicReaderPrefs || remoteBundle.comicReaderPrefs

  const now = Date.now()
  // 写入云端时，对于本次未参与同步的字段尽量保留远端原值避免覆盖
  const remotePayload: SyncDataBundle = {
    version: 1,
    updatedAt: now,
    history:
      wantWatch && cfg.syncHistory
        ? mergedHistory
        : Array.isArray(remoteBundle.history)
          ? remoteBundle.history
          : local.history,
    favorites:
      wantWatch && cfg.syncFavorites
        ? mergedFavorites
        : Array.isArray(remoteBundle.favorites)
          ? remoteBundle.favorites
          : local.favorites,
    danmakuBlockWords:
      wantRules && cfg.syncDanmakuBlockWords
        ? mergedBlockWords
        : Array.isArray(remoteBundle.danmakuBlockWords)
          ? remoteBundle.danmakuBlockWords
          : local.danmakuBlockWords,
    sources:
      wantRules && cfg.syncSources
        ? mergedSources
        : Array.isArray(remoteBundle.sources)
          ? remoteBundle.sources
          : local.sources,
    webRules:
      wantRules && cfg.syncSources
        ? mergedWebRules
        : Array.isArray(remoteBundle.webRules)
          ? remoteBundle.webRules
          : local.webRules,
    comicBookshelf:
      wantWatch && cfg.syncFavorites
        ? mergedComicShelf
        : remoteComicShelf.length > 0
          ? remoteComicShelf
          : localComicShelf,
    comicHistory:
      wantWatch && cfg.syncHistory
        ? mergedComicHistory
        : remoteComicHistory.length > 0
          ? remoteComicHistory
          : localComicHistory,
    comicSourcePrefs:
      wantRules && cfg.syncSources
        ? mergedComicSources
        : remoteComicSources.length > 0
          ? remoteComicSources
          : localComicSources,
    ...(mergedComicReaderPrefs ? { comicReaderPrefs: mergedComicReaderPrefs } : {})
  }

  const localMerged: SyncDataBundle = {
    version: 1,
    updatedAt: now,
    history: mergedHistory,
    favorites: mergedFavorites,
    danmakuBlockWords: mergedBlockWords,
    sources: mergedSources,
    webRules: mergedWebRules,
    comicBookshelf: mergedComicShelf,
    comicHistory: mergedComicHistory,
    comicSourcePrefs: mergedComicSources,
    ...(mergedComicReaderPrefs ? { comicReaderPrefs: mergedComicReaderPrefs } : {})
  }

  // 2. 上传合并后的快照（先确保目录存在）
  try {
    if (dirUrl !== rootUrl) {
      await transport
        .request({
          url: `${dirUrl}/`,
          method: 'MKCOL',
          headers: auth,
          timeoutMs: 8000
        })
        .catch(() => {})
    }

    const putRes = await transport.request({
      url: fileUrl,
      method: 'PUT',
      headers: {
        ...auth,
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify(remotePayload, null, 2),
      timeoutMs: 15000
    })

    if (putRes.status < 200 || putRes.status >= 300) {
      return {
        result: {
          ok: false,
          message: `上传云端失败（HTTP ${putRes.status}），请检查云盘写权限`,
          syncedAt: now
        },
        merged: localMerged
      }
    }

    return {
      result: {
        ok: true,
        message: '双向同步完成',
        syncedAt: now,
        counts: {
          history: mergedHistory.length,
          favorites: mergedFavorites.length,
          danmakuBlockWords: mergedBlockWords.length,
          sources: mergedSources.length,
          webRules: mergedWebRules.length
        }
      },
      merged: localMerged
    }
  } catch (err) {
    return {
      result: {
        ok: false,
        message: `上传同步数据异常：${(err as Error).message || '网络超时'}`,
        syncedAt: now
      },
      merged: localMerged
    }
  }
}

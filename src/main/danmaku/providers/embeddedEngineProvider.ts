import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import type { DanmakuCandidate, DanmakuItem, DanmakuProviderId } from '../../../shared/types'
import { type DanmakuProvider, normalizeHexColor } from '../types'

interface EngineSourceInstance {
  search(keyword: string): Promise<unknown>
  getComments(id: string, sourceName: string): Promise<unknown>
}

interface EngineSourceMeta {
  key: string
  displayName: string
  logName: string
  instance: EngineSourceInstance
  handleAdapter: (
    instance: EngineSourceInstance,
    searchResult: unknown,
    queryTitle: string,
    isolatedAnimes: Array<Record<string, unknown>>,
    isolatedDetailStore: Map<unknown, Record<string, unknown>>,
    targetSeason: unknown
  ) => Promise<unknown>
}

interface EngineRegistryModule {
  getSourceMetaByKey: (key: string) => EngineSourceMeta | null
}

let engineInitPromise: Promise<EngineRegistryModule | null> | null = null

// 绕过打包器静态分析，确保运行时按真实路径动态加载内置 ESM 弹幕引擎
async function dynamicImport(url: string): Promise<unknown> {
  try {
    const fn = new Function('u', 'return import(u)') as (u: string) => Promise<unknown>
    return await fn(url)
  } catch {
    return await import(/* @vite-ignore */ url)
  }
}

function resolveEngineRoot(): string | null {
  const candidates: string[] = []
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'danmu-engine', 'danmu_api'))
  }
  candidates.push(path.resolve(process.cwd(), 'vendor', 'danmu-engine', 'danmu_api'))
  candidates.push(path.resolve(__dirname, '../../../vendor/danmu-engine/danmu_api'))

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'sources', 'registry.js'))) {
      return dir
    }
  }
  return null
}

async function getEngineRegistry(): Promise<EngineRegistryModule | null> {
  if (engineInitPromise) return engineInitPromise
  engineInitPromise = (async () => {
    try {
      const root = resolveEngineRoot()
      if (!root) {
        console.warn('[EmbeddedEngine] engine root not found')
        return null
      }

      const globalsMod = (await dynamicImport(
        pathToFileURL(path.join(root, 'configs', 'globals.js')).href
      )) as { Globals?: { init: (env: Record<string, string>) => unknown } }

      globalsMod.Globals?.init({
        SOURCE_ORDER:
          'imgo,renren,sohu,migu,leshi,xigua,maiduidui,hanjutv,dongmanguo,jcy,bahamut',
        LOG_LEVEL: 'error',
        RATE_LIMIT_MAX_REQUESTS: '0'
      })

      const registryMod = (await dynamicImport(
        pathToFileURL(path.join(root, 'sources', 'registry.js')).href
      )) as EngineRegistryModule

      return typeof registryMod?.getSourceMetaByKey === 'function' ? registryMod : null
    } catch (err) {
      console.warn('[EmbeddedEngine] init failed:', err)
      return null
    }
  })()
  return engineInitPromise
}

function cleanEngineTitle(rawTitle: string): { title: string; year?: string } {
  const raw = String(rawTitle || '').trim()
  const yearMatch = raw.match(/\((\d{4})\)/)
  const title = raw
    .replace(/\s*from\s+[a-z0-9_-]+$/i, '')
    .replace(/【[^】]*】/g, '')
    .replace(/\(\d{4}\)/g, '')
    .trim()
  return { title: title || raw, year: yearMatch?.[1] }
}

function parseEngineComments(raw: unknown, sourceId: string): DanmakuItem[] {
  if (!Array.isArray(raw)) return []
  const out: DanmakuItem[] = []
  for (const item of raw as Array<Record<string, unknown>>) {
    const p = String(item?.p || '').split(',')
    const time = parseFloat(p[0] || '-1')
    const rawMode = parseInt(p[1] || '1', 10)
    const color = normalizeHexColor(p[2])
    const text = String(item?.m || '').trim()
    if (!text || Number.isNaN(time) || time < 0) continue
    const mode: 0 | 1 | 2 = rawMode === 5 ? 1 : rawMode === 4 ? 2 : 0
    out.push({ time, text, mode, color, source: sourceId })
  }
  out.sort((a, b) => a.time - b.time)
  if (out.length > 5000) {
    const step = out.length / 5000
    return Array.from({ length: 5000 }, (_, i) => out[Math.floor(i * step)])
  }
  return out
}

interface CachedEngineLink {
  url: string
  title: string
}

export class EmbeddedEngineDanmakuProvider implements DanmakuProvider {
  readonly id: DanmakuProviderId
  readonly name: string
  private readonly engineKey: string
  private readonly linksCache = new Map<string, CachedEngineLink[]>()

  constructor(id: DanmakuProviderId, engineKey: string, name: string) {
    this.id = id
    this.engineKey = engineKey
    this.name = name
  }

  async search(keyword: string): Promise<DanmakuCandidate[]> {
    try {
      const reg = await getEngineRegistry()
      if (!reg) return []
      const meta = reg.getSourceMetaByKey(this.engineKey)
      if (!meta) return []

      const raw = await meta.instance.search(keyword)
      const isolatedAnimes: Array<Record<string, unknown>> = []
      const detailStore = new Map<unknown, Record<string, unknown>>()
      await meta.handleAdapter(meta.instance, raw, keyword, isolatedAnimes, detailStore, null)

      const detailList = Array.from(detailStore.values())
      const candidates: DanmakuCandidate[] = []
      for (const anime of isolatedAnimes.slice(0, 6)) {
        const animeId = anime.animeId ?? anime.bangumiId
        if (animeId == null) continue
        const animeIdStr = String(animeId)
        const bangumiIdStr = anime.bangumiId != null ? String(anime.bangumiId) : ''
        const detail =
          detailStore.get(animeId) ||
          detailStore.get(animeIdStr) ||
          detailStore.get(Number(animeId)) ||
          detailList.find(
            (d) =>
              String(d?.animeId ?? '') === animeIdStr ||
              (bangumiIdStr && String(d?.bangumiId ?? '') === bangumiIdStr)
          )
        const rawLinks = Array.isArray(detail?.links) ? (detail.links as Array<Record<string, unknown>>) : []
        const links: CachedEngineLink[] = rawLinks
          .map((l) => {
            if (typeof l === 'string') return { url: l, title: '' }
            return {
              url: String(l?.url || l?.id || ''),
              title: String(l?.title || l?.name || '')
            }
          })
          .filter((l) => Boolean(l.url))

        if (links.length === 0) continue

        const cacheKey = `${this.id}:${animeId}`
        this.linksCache.set(cacheKey, links)
        if (this.linksCache.size > 80) {
          const oldest = this.linksCache.keys().next().value
          if (oldest) this.linksCache.delete(oldest)
        }

        const { title, year } = cleanEngineTitle(String(anime.animeTitle || keyword))
        candidates.push({
          id: cacheKey,
          provider: this.id,
          providerName: this.name,
          title,
          year,
          episodeCount: Number(anime.episodeCount || links.length) || links.length,
          extra: {
            cacheKey,
            firstUrl: links[0].url
          }
        })
      }

      return candidates
    } catch {
      return []
    }
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuItem[]> {
    try {
      const reg = await getEngineRegistry()
      if (!reg) return []
      const meta = reg.getSourceMetaByKey(this.engineKey)
      if (!meta) return []

      const links = this.linksCache.get(candidate.extra.cacheKey) || []
      let targetUrl = candidate.extra.firstUrl || ''

      if (links.length > 0) {
        const epRegex = new RegExp(`(?:第|EP|E)\\s*0*${episode}(?:\\s*[集话期回]|$|[^\\d])`, 'i')
        const matched =
          links.find((l) => epRegex.test(l.title)) ||
          links[Math.max(0, Math.min(links.length - 1, episode - 1))] ||
          links[0]
        targetUrl = matched?.url || targetUrl
      }

      if (!targetUrl) return []
      const rawComments = await meta.instance.getComments(targetUrl, meta.logName)
      return parseEngineComments(rawComments, this.id)
    } catch {
      return []
    }
  }
}

import http from 'http'
import https from 'https'
import axios from 'axios'
import { XMLParser } from 'fast-xml-parser'
import type {
  AggregatedSearchResult,
  CatalogCategory,
  EpisodeItem,
  MediaSummary,
  SourceLine,
  VideoSource
} from '../../shared/types'

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const macHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 24, maxFreeSockets: 8 })
const macHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 24,
  maxFreeSockets: 8
})

export function destroySourceEngineAgents(): void {
  macHttpAgent.destroy()
  macHttpsAgent.destroy()
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  cdataPropName: '__cdata',
  trimValues: true
})

export function stripHtml(input: string): string {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeTitle(title: string): string {
  return stripHtml(title)
    .toLowerCase()
    .replace(/[《》【】\[\]()（）「」『』·•:：\-—_\s.,，。!?！？'"]+/g, '')
    .replace(/第[一二三四五六七八九十0-9]+季/g, (m) => m)
    .replace(/(hd|bd|ts|tc|1080p|720p|4k|国语|粤语|中字|未删减版|完整版|高清版)+$/gi, '')
    .trim()
}

/**
 * 严格相关性校验：过滤采集站搜索接口返回的无关脏数据（如搜番剧却返回 NBA/英超赛程）
 */
export function isTitleRelevantToQuery(title: string, query: string): boolean {
  const rawTitle = stripHtml(title).toLowerCase().trim()
  const rawQuery = String(query || '').toLowerCase().trim()
  if (!rawTitle || !rawQuery) return false

  const normTitle = normalizeTitle(rawTitle)
  const normQuery = normalizeTitle(rawQuery)
  if (!normQuery) return true
  if (normTitle.includes(normQuery) || rawTitle.includes(rawQuery)) return true
  if (normTitle.length >= 2 && normQuery.includes(normTitle)) return true

  const cjkChars = Array.from(new Set(normQuery.match(/[\u4e00-\u9fff]/g) || []))
  const latinTokens = (rawQuery.match(/[a-z0-9]{2,}/g) || []).filter(Boolean)

  if (cjkChars.length > 0) {
    const matchedCjk = cjkChars.filter((ch) => normTitle.includes(ch)).length
    const threshold =
      cjkChars.length <= 2 ? cjkChars.length : Math.max(2, Math.ceil(cjkChars.length * 0.65))
    if (matchedCjk >= threshold) return true
  }

  if (latinTokens.length > 0) {
    const matchedLatin = latinTokens.filter((tk) => rawTitle.includes(tk)).length
    if (matchedLatin === latinTokens.length) return true
  }

  return false
}

export function scoreTitleRelevance(title: string, query: string): number {
  const normTitle = normalizeTitle(title)
  const normQuery = normalizeTitle(query)
  if (!normTitle || !normQuery) return 0
  if (normTitle === normQuery) return 100
  if (normTitle.startsWith(normQuery)) return 80
  if (normTitle.includes(normQuery)) return 65
  if (normQuery.includes(normTitle)) return 45
  return 20
}

export function isBlockedByPureFilter(
  text: string,
  enabled: boolean,
  blockedKeywords: string[]
): boolean {
  if (!enabled || !text) return false
  const lower = text.toLowerCase()
  return blockedKeywords.some((kw) => kw && lower.includes(kw.toLowerCase()))
}

export function inferQualityLabel(remarks?: string, playFrom?: string, sourceName?: string): string {
  const hay = `${remarks || ''} ${playFrom || ''} ${sourceName || ''}`.toUpperCase()
  if (/4K|2160P|UHD/.test(hay)) return '4K'
  if (/1440P|2K/.test(hay)) return '2K'
  if (/1080P|FHD/.test(hay)) return '1080P'
  if (/720P/.test(hay)) return '720P'
  if (/480P/.test(hay)) return '480P'
  return '高清'
}

/**
 * 解析 MacCMS 标准的 vod_play_from + vod_play_url（支持 $$$ 分隔多组线路，# 分隔分集，$ 分隔集名与地址）
 * 优先筛选包含 .m3u8 的直连播放线路，其次回退其他可用线路
 */
export function parsePlayGroups(
  playFromRaw: string,
  playUrlRaw: string
): Array<{ playFrom: string; episodes: EpisodeItem[]; hasM3u8: boolean }> {
  const froms = String(playFromRaw || '')
    .split('$$$')
    .map((s) => s.trim())
  const urlGroups = String(playUrlRaw || '')
    .split('$$$')
    .map((s) => s.trim())

  const groups: Array<{ playFrom: string; episodes: EpisodeItem[]; hasM3u8: boolean }> = []

  urlGroups.forEach((groupStr, idx) => {
    if (!groupStr) return
    const playFrom = froms[idx] || `线路${idx + 1}`
    const rawItems = groupStr
      .split('#')
      .map((s) => s.trim())
      .filter(Boolean)

    const episodes: EpisodeItem[] = []
    let hasM3u8 = false

    rawItems.forEach((item, epIdx) => {
      const parts = item.split('$')
      let name = ''
      let url = ''
      if (parts.length >= 2) {
        name = parts[0].trim() || `第${epIdx + 1}集`
        url = parts[1].trim()
      } else {
        name = `第${epIdx + 1}集`
        url = parts[0].trim()
      }
      if (!/^https?:\/\//i.test(url)) return
      if (/\.m3u8(\?|$)/i.test(url) || url.toLowerCase().includes('m3u8')) {
        hasM3u8 = true
      }
      episodes.push({ name, url, index: episodes.length })
    })

    if (episodes.length > 0) {
      groups.push({ playFrom, episodes, hasM3u8 })
    }
  })

  // m3u8 优先排前面
  groups.sort((a, b) => Number(b.hasM3u8) - Number(a.hasM3u8))
  return groups
}

interface RawVodItem {
  vod_id: string
  vod_name: string
  vod_pic: string
  vod_year: string
  vod_area: string
  type_name: string
  vod_remarks: string
  vod_actor: string
  vod_director: string
  vod_content: string
  vod_play_from: string
  vod_play_url: string
}

function extractText(val: unknown): string {
  if (val == null) return ''
  if (typeof val === 'object' && '__cdata' in (val as Record<string, unknown>)) {
    return String((val as Record<string, unknown>).__cdata || '')
  }
  return String(val)
}

export function parseMacCmsResponse(rawData: string | Record<string, unknown>): {
  list: RawVodItem[]
  categories: CatalogCategory[]
  pageCount: number
} {
  // 1. JSON 格式
  let jsonObj: Record<string, unknown> | null = null
  if (typeof rawData === 'object' && rawData !== null) {
    jsonObj = rawData
  } else if (typeof rawData === 'string') {
    const trimmed = rawData.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        jsonObj = JSON.parse(trimmed)
      } catch {
        jsonObj = null
      }
    }
  }

  if (jsonObj) {
    const rawList = Array.isArray(jsonObj.list) ? (jsonObj.list as Record<string, unknown>[]) : []
    const rawClass = Array.isArray(jsonObj.class) ? (jsonObj.class as Record<string, unknown>[]) : []
    const list: RawVodItem[] = rawList.map((it) => ({
      vod_id: String(it.vod_id ?? it.id ?? ''),
      vod_name: stripHtml(String(it.vod_name ?? it.name ?? '')),
      vod_pic: String(it.vod_pic ?? it.pic ?? ''),
      vod_year: String(it.vod_year ?? it.year ?? ''),
      vod_area: String(it.vod_area ?? it.area ?? ''),
      type_name: String(it.type_name ?? it.type ?? ''),
      vod_remarks: stripHtml(String(it.vod_remarks ?? it.note ?? '')),
      vod_actor: stripHtml(String(it.vod_actor ?? it.actor ?? '')),
      vod_director: stripHtml(String(it.vod_director ?? it.director ?? '')),
      vod_content: stripHtml(String(it.vod_content ?? it.vod_blurb ?? it.des ?? '')),
      vod_play_from: String(it.vod_play_from ?? ''),
      vod_play_url: String(it.vod_play_url ?? '')
    }))
    const categories: CatalogCategory[] = rawClass
      .map((c) => ({
        id: String(c.type_id ?? c.id ?? ''),
        name: String(c.type_name ?? c.name ?? '').trim()
      }))
      .filter((c) => c.id && c.name)

    return {
      list,
      categories,
      pageCount: Number(jsonObj.pagecount || 1)
    }
  }

  // 2. XML 格式回退解析
  if (typeof rawData === 'string' && rawData.includes('<rss')) {
    const parsed = xmlParser.parse(rawData)
    const rss = parsed?.rss
    const videosNode = rss?.list?.video
    const videos = Array.isArray(videosNode) ? videosNode : videosNode ? [videosNode] : []
    const classNode = rss?.class?.ty
    const classes = Array.isArray(classNode) ? classNode : classNode ? [classNode] : []

    const list: RawVodItem[] = videos.map((v: Record<string, unknown>) => {
      const ddNode = (v.dl as Record<string, unknown>)?.dd
      const dds = Array.isArray(ddNode) ? ddNode : ddNode ? [ddNode] : []
      const playFroms: string[] = []
      const playUrls: string[] = []
      for (const dd of dds) {
        if (typeof dd === 'object' && dd !== null) {
          playFroms.push(String((dd as Record<string, unknown>)['@_flag'] || 'default'))
          playUrls.push(extractText((dd as Record<string, unknown>)['#text'] ?? dd))
        } else {
          playFroms.push('default')
          playUrls.push(String(dd || ''))
        }
      }
      return {
        vod_id: extractText(v.id),
        vod_name: stripHtml(extractText(v.name)),
        vod_pic: extractText(v.pic),
        vod_year: extractText(v.year),
        vod_area: extractText(v.area),
        type_name: extractText(v.type),
        vod_remarks: stripHtml(extractText(v.note)),
        vod_actor: stripHtml(extractText(v.actor)),
        vod_director: stripHtml(extractText(v.director)),
        vod_content: stripHtml(extractText(v.des)),
        vod_play_from: playFroms.join('$$$'),
        vod_play_url: playUrls.join('$$$')
      }
    })

    const categories: CatalogCategory[] = classes
      .map((c: Record<string, unknown>) => ({
        id: String(c['@_id'] || ''),
        name: extractText(c['#text'] ?? c).trim()
      }))
      .filter((c) => c.id && c.name)

    return {
      list,
      categories,
      pageCount: Number(rss?.list?.['@_pagecount'] || 1)
    }
  }

  return { list: [], categories: [], pageCount: 1 }
}

/**
 * 兼容多种开源格式导入采集站列表：
 * - CineBox 原生数组 VideoSource[]
 * - LibreTV / MoonTV api_site 字典对象
 * - ZyPlayer sites 数组（{ key, name, api }）
 * - TVBox 简化 sites 数组（type=0/1 且含 api URL）
 */
export function parseImportedSources(input: unknown): VideoSource[] {
  const result: VideoSource[] = []
  const seenApi = new Set<string>()

  const pushSource = (name: string, api: string, id?: string, enabled = true): void => {
    const cleanApi = String(api || '').trim()
    if (!/^https?:\/\//i.test(cleanApi)) return
    const normApi = cleanApi.replace(/\?.*$/, '')
    if (seenApi.has(normApi)) return
    seenApi.add(normApi)
    result.push({
      id: id || `src_${Buffer.from(normApi).toString('base64url').slice(0, 10)}`,
      name: String(name || '未命名源').trim(),
      api: normApi,
      format: 'auto',
      enabled
    })
  }

  if (Array.isArray(input)) {
    for (const item of input) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        if (typeof obj.api === 'string') {
          pushSource(
            String(obj.name || obj.key || '采集源'),
            obj.api,
            String(obj.id || obj.key || ''),
            obj.enabled !== false && obj.isActive !== false
          )
        }
      }
    }
    return result
  }

  if (input && typeof input === 'object') {
    const root = input as Record<string, unknown>
    // ZyPlayer / TVBox sites 数组
    if (Array.isArray(root.sites)) {
      for (const item of root.sites) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>
          const api = String(obj.api || '')
          if (/^https?:\/\//i.test(api)) {
            pushSource(
              String(obj.name || obj.key || '采集源'),
              api,
              String(obj.id || obj.key || ''),
              obj.isActive !== false && obj.enabled !== false
            )
          }
        }
      }
    }
    // LibreTV / MoonTV api_site 对象
    const apiSite = root.api_site || root.sources
    if (apiSite && typeof apiSite === 'object' && !Array.isArray(apiSite)) {
      for (const [k, v] of Object.entries(apiSite as Record<string, unknown>)) {
        if (v && typeof v === 'object') {
          const obj = v as Record<string, unknown>
          if (typeof obj.api === 'string') {
            pushSource(String(obj.name || k), obj.api, k, true)
          }
        }
      }
    } else if (Array.isArray(apiSite)) {
      return parseImportedSources(apiSite)
    }
  }

  return result
}

export class SourceEngine {
  private categoryCache = new Map<string, { at: number; list: CatalogCategory[] }>()

  private buildRequestUrl(api: string, params: Record<string, string | number>): string {
    const u = new URL(api)
    for (const [k, v] of Object.entries(params)) {
      if (v !== '' && v != null) {
        u.searchParams.set(k, String(v))
      }
    }
    return u.toString()
  }

  private async fetchRaw(source: VideoSource, params: Record<string, string | number>, timeout = 8000) {
    const url = this.buildRequestUrl(source.api, params)
    const t0 = Date.now()
    const res = await axios.get<string>(url, {
      timeout,
      httpAgent: macHttpAgent,
      httpsAgent: macHttpsAgent,
      proxy: false,
      responseType: 'text',
      transformResponse: [(d) => d],
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'application/json, text/xml, */*',
        ...(source.headers || {})
      }
    })
    return {
      data: parseMacCmsResponse(res.data),
      latencyMs: Date.now() - t0
    }
  }

  async testSource(source: VideoSource): Promise<VideoSource> {
    const t0 = Date.now()
    try {
      const { data, latencyMs } = await this.fetchRaw(source, { ac: 'list', pg: 1 }, 6500)
      const ok = data.list.length > 0 || data.categories.length > 0
      return {
        ...source,
        status: ok ? 'ok' : 'error',
        latencyMs,
        lastCheckedAt: Date.now()
      }
    } catch {
      return {
        ...source,
        status: 'error',
        latencyMs: Date.now() - t0,
        lastCheckedAt: Date.now()
      }
    }
  }

  async testAllSources(sources: VideoSource[]): Promise<VideoSource[]> {
    return Promise.all(sources.map((s) => this.testSource(s)))
  }

  async fetchSubscription(url: string): Promise<VideoSource[]> {
    const res = await axios.get(url, {
      timeout: 12000,
      headers: { 'User-Agent': DEFAULT_UA }
    })
    const parsed = parseImportedSources(res.data)
    if (parsed.length === 0) {
      throw new Error('订阅链接未解析到任何有效采集站接口')
    }
    return parsed
  }

  async browseSource(
    source: VideoSource,
    options: { typeId?: string; page: number; pureFilter: boolean; blockedKeywords: string[] }
  ): Promise<{ items: MediaSummary[]; categories: CatalogCategory[]; hasMore: boolean }> {
    // 获取分类目录（带 30 分钟缓存）
    let categories: CatalogCategory[] = []
    const cachedCat = this.categoryCache.get(source.id)
    if (cachedCat && Date.now() - cachedCat.at < 30 * 60 * 1000) {
      categories = cachedCat.list
    } else {
      try {
        const listRes = await this.fetchRaw(source, { ac: 'list', pg: 1 }, 7000)
        categories = listRes.data.categories
        this.categoryCache.set(source.id, { at: Date.now(), list: categories })
      } catch {
        categories = []
      }
    }

    const filteredCats = categories.filter(
      (c) => !isBlockedByPureFilter(c.name, options.pureFilter, options.blockedKeywords)
    )

    const params: Record<string, string | number> = {
      ac: 'detail',
      pg: Math.max(1, options.page)
    }
    if (options.typeId && options.typeId !== 'all') {
      params.t = options.typeId
    }

    const { data, latencyMs } = await this.fetchRaw(source, params, 9000)
    const items: MediaSummary[] = []

    for (const raw of data.list) {
      if (
        isBlockedByPureFilter(
          `${raw.type_name} ${raw.vod_name}`,
          options.pureFilter,
          options.blockedKeywords
        )
      ) {
        continue
      }
      const groups = parsePlayGroups(raw.vod_play_from, raw.vod_play_url)
      const matchedLines: SourceLine[] = groups.map((g) => ({
        sourceId: source.id,
        sourceName: groups.length > 1 ? `${source.name} · ${g.playFrom}` : source.name,
        vodId: raw.vod_id,
        playFrom: g.playFrom,
        episodes: g.episodes,
        latencyMs,
        remarks: raw.vod_remarks,
        kind: 'maccms',
        qualityLabel: inferQualityLabel(raw.vod_remarks, g.playFrom, source.name)
      }))

      items.push({
        id: `${source.id}:${raw.vod_id}`,
        title: raw.vod_name,
        poster: raw.vod_pic,
        year: raw.vod_year,
        area: raw.vod_area,
        typeName: raw.type_name,
        remarks: raw.vod_remarks,
        actors: raw.vod_actor,
        director: raw.vod_director,
        description: raw.vod_content,
        sourceId: source.id,
        sourceName: source.name,
        sourceCount: matchedLines.length,
        matchedLines
      })
    }

    return {
      items,
      categories: filteredCats,
      hasMore: options.page < data.pageCount
    }
  }

  /**
   * 并发聚合搜索所有启用的采集站，并按清洗后的片名做同名合并去重
   */
  async searchAllSources(
    query: string,
    sources: VideoSource[],
    options: {
      pureFilter: boolean
      blockedKeywords: string[]
      exactTitle?: string
      onProgress?: (done: number, total: number) => void
      onMatchedLines?: (lines: SourceLine[], meta?: Partial<AggregatedSearchResult>) => void
    }
  ): Promise<AggregatedSearchResult[]> {
    const enabled = sources.filter((s) => s.enabled)
    const total = enabled.length
    let done = 0
    const targetNorm = normalizeTitle(options.exactTitle || query)

    const perSourceHits = await Promise.all(
      enabled.map(async (source) => {
        try {
          const { data, latencyMs } = await this.fetchRaw(
            source,
            { ac: 'detail', wd: query.trim() },
            7500
          )
          done++
          options.onProgress?.(done, total)

          // 若调用方需要流式竞速秒播，命中后立即推送，不等慢源
          if (options.onMatchedLines && data.list.length > 0) {
            const matchedLines: SourceLine[] = []
            let matchedMeta: Partial<AggregatedSearchResult> | undefined
            for (const raw of data.list) {
              if (!raw.vod_name) continue
              if (
                isBlockedByPureFilter(
                  `${raw.type_name} ${raw.vod_name}`,
                  options.pureFilter,
                  options.blockedKeywords
                )
              ) {
                continue
              }
              const norm = normalizeTitle(raw.vod_name)
              const isMatch =
                norm === targetNorm ||
                norm.includes(targetNorm) ||
                (targetNorm.length >= 2 && targetNorm.includes(norm))
              if (!isMatch) continue

              const groups = parsePlayGroups(raw.vod_play_from, raw.vod_play_url)
              if (groups.length === 0) continue
              const preferred = groups.filter((g) => g.hasM3u8)
              const chosen = preferred.length > 0 ? preferred.slice(0, 2) : groups.slice(0, 1)
              for (const g of chosen) {
                matchedLines.push({
                  sourceId: source.id,
                  sourceName: chosen.length > 1 ? `${source.name} (${g.playFrom})` : source.name,
                  vodId: raw.vod_id,
                  playFrom: g.playFrom,
                  episodes: g.episodes,
                  latencyMs,
                  remarks: raw.vod_remarks,
                  kind: 'maccms',
                  qualityLabel: inferQualityLabel(raw.vod_remarks, g.playFrom, source.name)
                })
              }
              if (!matchedMeta) {
                matchedMeta = {
                  title: raw.vod_name,
                  poster: raw.vod_pic,
                  year: raw.vod_year,
                  area: raw.vod_area,
                  typeName: raw.type_name,
                  remarks: raw.vod_remarks,
                  actors: raw.vod_actor,
                  director: raw.vod_director,
                  description: raw.vod_content
                }
              }
            }
            if (matchedLines.length > 0) {
              options.onMatchedLines(matchedLines, matchedMeta)
            }
          }

          return { source, latencyMs, list: data.list }
        } catch {
          done++
          options.onProgress?.(done, total)
          return { source, latencyMs: 9999, list: [] as RawVodItem[] }
        }
      })
    )

    const merged = new Map<string, AggregatedSearchResult>()

    for (const hit of perSourceHits) {
      for (const raw of hit.list) {
        if (!raw.vod_name) continue
        if (!isTitleRelevantToQuery(raw.vod_name, query)) continue
        if (
          isBlockedByPureFilter(
            `${raw.type_name} ${raw.vod_name}`,
            options.pureFilter,
            options.blockedKeywords
          )
        ) {
          continue
        }

        const groups = parsePlayGroups(raw.vod_play_from, raw.vod_play_url)
        if (groups.length === 0) continue

        // 优先取带 m3u8 的主线路（避免每个源重复塞一堆跳转网页线路）
        const preferred = groups.filter((g) => g.hasM3u8)
        const chosenGroups = preferred.length > 0 ? preferred.slice(0, 2) : groups.slice(0, 1)

        const normKey = normalizeTitle(raw.vod_name) || raw.vod_name
        const existing = merged.get(normKey)

        const newLines: SourceLine[] = chosenGroups.map((g) => ({
          sourceId: hit.source.id,
          sourceName: chosenGroups.length > 1 ? `${hit.source.name} (${g.playFrom})` : hit.source.name,
          vodId: raw.vod_id,
          playFrom: g.playFrom,
          episodes: g.episodes,
          latencyMs: hit.latencyMs,
          remarks: raw.vod_remarks,
          kind: 'maccms',
          qualityLabel: inferQualityLabel(raw.vod_remarks, g.playFrom, hit.source.name)
        }))

        if (!existing) {
          merged.set(normKey, {
            key: normKey,
            title: raw.vod_name,
            poster: raw.vod_pic,
            year: raw.vod_year,
            area: raw.vod_area,
            typeName: raw.type_name,
            remarks: raw.vod_remarks,
            actors: raw.vod_actor,
            director: raw.vod_director,
            description: raw.vod_content,
            lines: newLines
          })
        } else {
          // 补充更完整的元数据
          if (!existing.poster && raw.vod_pic) existing.poster = raw.vod_pic
          if (!existing.description && raw.vod_content) existing.description = raw.vod_content
          if (!existing.actors && raw.vod_actor) existing.actors = raw.vod_actor
          if (!existing.year && raw.vod_year) existing.year = raw.vod_year
          existing.lines.push(...newLines)
        }
      }
    }

    const qNorm = normalizeTitle(options.exactTitle || query)
    const results = Array.from(merged.values()).map((item) => {
      // 组内按集数完整度 + 响应速度排序
      item.lines.sort((a, b) => {
        const epDiff = b.episodes.length - a.episodes.length
        if (Math.abs(epDiff) >= 3) return epDiff
        return (a.latencyMs || 9999) - (b.latencyMs || 9999)
      })
      return item
    })

    // 精确命中排前，其次按可用线路数与相关度排序
    results.sort((a, b) => {
      const aExact = a.key === qNorm ? 2 : a.key.includes(qNorm) ? 1 : 0
      const bExact = b.key === qNorm ? 2 : b.key.includes(qNorm) ? 1 : 0
      if (aExact !== bExact) return bExact - aExact
      return b.lines.length - a.lines.length
    })

    return results
  }

  /**
   * 给定豆瓣影片名，并发在所有采集站中精准匹配所有播放线路
   */
  async resolveLinesForTitle(
    title: string,
    sources: VideoSource[],
    options: {
      pureFilter: boolean
      blockedKeywords: string[]
      year?: string
      onMatchedLines?: (lines: SourceLine[], meta?: Partial<AggregatedSearchResult>) => void
    }
  ): Promise<{ lines: SourceLine[]; meta?: Partial<AggregatedSearchResult> }> {
    const clean = title.replace(/\s+第[一二三四五六七八九十0-9]+季.*$/, '').trim()
    const aggregated = await this.searchAllSources(title, sources, {
      pureFilter: options.pureFilter,
      blockedKeywords: options.blockedKeywords,
      exactTitle: title,
      onMatchedLines: options.onMatchedLines
    })

    const targetNorm = normalizeTitle(title)
    const cleanNorm = normalizeTitle(clean)

    const exact = aggregated.find((r) => r.key === targetNorm)
    if (exact) {
      return { lines: exact.lines, meta: exact }
    }

    const fuzzy = aggregated.find(
      (r) =>
        r.key.includes(targetNorm) ||
        targetNorm.includes(r.key) ||
        (cleanNorm.length >= 2 && r.key.includes(cleanNorm))
    )
    if (fuzzy) {
      return { lines: fuzzy.lines, meta: fuzzy }
    }

    // 二次用去季号短标题兜底搜索
    if (clean !== title && clean.length >= 2) {
      const fallback = await this.searchAllSources(clean, sources, {
        pureFilter: options.pureFilter,
        blockedKeywords: options.blockedKeywords,
        exactTitle: title
      })
      if (fallback.length > 0) {
        return { lines: fallback[0].lines, meta: fallback[0] }
      }
    }

    return { lines: aggregated[0]?.lines || [], meta: aggregated[0] }
  }
}

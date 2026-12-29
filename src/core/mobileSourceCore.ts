import { DOMParser } from '@xmldom/xmldom'
import * as cheerio from 'cheerio'
import { XMLParser } from 'fast-xml-parser'
import xpath from 'xpath'
import type {
  AggregatedSearchResult,
  CatalogCategory,
  CatalogQuery,
  CatalogResponse,
  EpisodeItem,
  KazumiApiRequestConfig,
  KazumiChapterApiConfig,
  KazumiSearchApiConfig,
  MediaCreditItem,
  MediaDetail,
  MediaReviewItem,
  MediaSummary,
  SourceLine,
  VideoSource,
  WebRuleCategory,
  WebSiteRule
} from '../shared/types'
import { buildUrlWithParams, type HttpTransport } from './httpClient'

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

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
    .replace(/(hd|bd|ts|tc|1080p|720p|4k|国语|粤语|中字|未删减版|完整版|高清版)+$/gi, '')
    .trim()
}

export function isTitleRelevantToQuery(title: string, query: string): boolean {
  const rawTitle = stripHtml(title).toLowerCase().trim()
  const rawQuery = String(query || '').toLowerCase().trim()
  if (!rawTitle || !rawQuery) return false
  const normTitle = normalizeTitle(rawTitle)
  const normQuery = normalizeTitle(rawQuery)
  if (!normQuery) return true
  if (normTitle.includes(normQuery) || rawTitle.includes(rawQuery)) return true
  if (normTitle.length >= 2 && normQuery.includes(normTitle)) return true

  const cjk = Array.from(new Set(normQuery.match(/[\u4e00-\u9fff]/g) || []))
  const latin = (rawQuery.match(/[a-z0-9]{2,}/g) || []).filter(Boolean)
  if (cjk.length > 0) {
    const matched = cjk.filter((ch) => normTitle.includes(ch)).length
    const threshold = cjk.length <= 2 ? cjk.length : Math.max(2, Math.ceil(cjk.length * 0.65))
    if (matched >= threshold) return true
  }
  if (latin.length > 0 && latin.every((tk) => rawTitle.includes(tk))) return true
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

function stableShortHash(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= ch + ((i * 31) & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.slice(0, 10)
}

function isKazumiRuleObject(o: Record<string, unknown>): boolean {
  return Boolean(
    typeof o.baseURL === 'string' ||
      typeof o.searchList === 'string' ||
      typeof o.chapterRoads === 'string' ||
      o.searchApiConfig ||
      o.chapterApiConfig
  )
}

export function parseImportedWebRulesForMobile(input: unknown): WebSiteRule[] {
  const arr = Array.isArray(input)
    ? input
    : input && typeof input === 'object' && Array.isArray((input as Record<string, unknown>).rules)
      ? ((input as Record<string, unknown>).rules as unknown[])
      : input && typeof input === 'object'
        ? [input]
        : []

  const out: WebSiteRule[] = []
  const seen = new Set<string>()
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>

    if (isKazumiRuleObject(o)) {
      const rawBase = String(o.baseURL || o.baseUrl || '').trim().replace(/\/+$/, '')
      if (!rawBase) continue
      const name = String(o.name || '高清番剧源').trim()
      const dedupKey = rawBase.toLowerCase()
      if (seen.has(dedupKey)) continue

      const isApiSearch = o.searchMode === 'api' || Boolean(o.searchApiConfig)
      const isApiChapter = o.chapterMode === 'api' || Boolean(o.chapterApiConfig)
      const rawSearchUrl = String(o.searchURL || o.searchUrl || '')
        .trim()
        .replace(/@keyword/g, '{keyword}')
      const searchList = String(o.searchList || '').trim()
      const chapterResult = String(o.chapterResult || '').trim()

      if (!isApiSearch && (!rawSearchUrl || !searchList)) continue
      if (!isApiChapter && !chapterResult) continue

      seen.add(dedupKey)
      const antiCrawler = o.antiCrawlerConfig as { enabled?: boolean } | undefined
      const hasCaptcha = Boolean(antiCrawler?.enabled)
      const idHash = stableShortHash(`kazumi:${name}:${rawBase}`)

      out.push({
        id: `kazumi_${idHash}`,
        name,
        category: 'anime',
        requiresProxy: false,
        baseUrl: rawBase,
        enabled: !hasCaptcha,
        ruleFormat: 'kazumi',
        searchMode: isApiSearch ? 'api' : 'xpath',
        chapterMode: isApiChapter ? 'api' : 'xpath',
        usePost: Boolean(o.usePost),
        referer: o.referer ? String(o.referer).trim() : undefined,
        userAgent: o.userAgent ? String(o.userAgent).trim() : undefined,
        searchUrl: rawSearchUrl,
        searchItemSelector: searchList,
        searchTitleSelector: String(o.searchName || './/a').trim(),
        searchLinkSelector: String(o.searchResult || './/a').trim(),
        episodeGroupSelector: o.chapterRoads ? String(o.chapterRoads).trim() : undefined,
        episodeItemSelector: chapterResult,
        searchApiConfig: o.searchApiConfig as KazumiSearchApiConfig | undefined,
        chapterApiConfig: o.chapterApiConfig as KazumiChapterApiConfig | undefined,
        needsSniff: true,
        qualityHint: hasCaptcha ? '需验证码 · 默认关闭' : isApiSearch ? '高速番剧源' : '高清番剧源'
      })
      continue
    }

    const baseUrl = String(o.baseUrl || '').trim().replace(/\/+$/, '')
    const searchUrl = String(o.searchUrl || '').trim()
    const searchItemSelector = String(o.searchItemSelector || '').trim()
    const episodeItemSelector = String(o.episodeItemSelector || '').trim()
    const isApiSearch = o.searchMode === 'api' && Boolean(o.searchApiConfig)
    const isApiChapter = o.chapterMode === 'api' && Boolean(o.chapterApiConfig)
    if (!baseUrl) continue
    if (!isApiSearch && (!searchUrl || !searchItemSelector)) continue
    if (!isApiChapter && !episodeItemSelector) continue
    if (seen.has(baseUrl.toLowerCase())) continue
    seen.add(baseUrl.toLowerCase())

    const requiresProxy = Boolean(o.requiresProxy || o.category === 'proxy')
    const rawCat = String(o.category || (requiresProxy ? 'proxy' : 'cinema'))
    const category: WebRuleCategory =
      requiresProxy || rawCat === 'proxy'
        ? 'proxy'
        : rawCat === 'featured' || rawCat === 'anime'
          ? rawCat
          : 'cinema'
    const idHash = stableShortHash(baseUrl)

    out.push({
      id: String(o.id || `web_${idHash}`),
      name: String(o.name || '网页规则源').trim(),
      category,
      requiresProxy,
      baseUrl,
      enabled: o.enabled !== false,
      ruleFormat: (o.ruleFormat as 'css' | 'kazumi' | undefined) || 'css',
      searchMode: o.searchMode as 'css' | 'xpath' | 'api' | undefined,
      chapterMode: o.chapterMode as 'css' | 'xpath' | 'api' | undefined,
      usePost: Boolean(o.usePost),
      referer: o.referer ? String(o.referer).trim() : undefined,
      userAgent: o.userAgent ? String(o.userAgent).trim() : undefined,
      searchUrl,
      searchItemSelector,
      searchTitleSelector: String(o.searchTitleSelector || 'a').trim(),
      searchLinkSelector: String(o.searchLinkSelector || 'a').trim(),
      searchPosterSelector: o.searchPosterSelector ? String(o.searchPosterSelector).trim() : undefined,
      searchRemarksSelector: o.searchRemarksSelector ? String(o.searchRemarksSelector).trim() : undefined,
      episodeGroupSelector: o.episodeGroupSelector ? String(o.episodeGroupSelector).trim() : undefined,
      episodeGroupNameSelector: o.episodeGroupNameSelector
        ? String(o.episodeGroupNameSelector).trim()
        : undefined,
      episodeItemSelector,
      searchApiConfig: o.searchApiConfig as KazumiSearchApiConfig | undefined,
      chapterApiConfig: o.chapterApiConfig as KazumiChapterApiConfig | undefined,
      needsSniff: o.needsSniff !== false,
      qualityHint: o.qualityHint ? String(o.qualityHint).trim() : '高清网页源'
    })
  }
  return out
}

export function mergeDefaultWebRules(
  saved: WebSiteRule[] | null,
  defaults: WebSiteRule[]
): { rules: WebSiteRule[]; changed: boolean } {
  if (!saved || saved.length === 0) {
    return {
      rules: defaults.map((r) => ({ ...r, baseUrl: String(r.baseUrl || '').trim().replace(/\/+$/, '') })),
      changed: true
    }
  }

  const obsoleteIds = new Set(['web_ncat_tpl', 'web_libvio_tpl'])
  const seenUrl = new Set<string>()
  const seenId = new Set<string>()
  const cleaned: WebSiteRule[] = []
  let changed = false

  for (const r of saved) {
    if (!r || obsoleteIds.has(r.id)) {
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
      nextId = `web_${stableShortHash(`${r.ruleFormat || 'web'}:${r.name}:${normUrl}`)}`
      changed = true
    }
    seenId.add(nextId)

    let nextHint = r.qualityHint
    if (nextHint && /kazumi/i.test(nextHint)) {
      nextHint = /api/i.test(nextHint) ? '高速番剧源' : '高清番剧源'
      changed = true
    }
    if (normUrl !== r.baseUrl) changed = true
    cleaned.push({ ...r, id: nextId, baseUrl: normUrl, qualityHint: nextHint })
  }

  const existingMap = new Map(cleaned.map((r) => [r.baseUrl.toLowerCase(), r]))
  for (const def of defaults) {
    const normDefUrl = String(def.baseUrl || '').trim().replace(/\/+$/, '')
    if (!normDefUrl) continue
    const old = existingMap.get(normDefUrl.toLowerCase())
    if (!old) {
      const copy = { ...def, baseUrl: normDefUrl }
      cleaned.push(copy)
      existingMap.set(normDefUrl.toLowerCase(), copy)
      changed = true
    } else if (!old.category || old.requiresProxy === undefined) {
      old.category = def.category
      old.requiresProxy = def.requiresProxy
      changed = true
    }
  }

  return { rules: cleaned, changed }
}

export interface MobileWebSearchHit {
  ruleId: string
  ruleName: string
  title: string
  detailUrl: string
  poster: string
  remarks: string
  latencyMs: number
  qualityHint?: string
}

export function selectWebRulesForMedia(
  allRules: WebSiteRule[],
  ctx: { typeName?: string; area?: string; showProxySources: boolean }
): WebSiteRule[] {
  const active = allRules.filter((r) => {
    if (!r.enabled) return false
    if (r.requiresProxy && !ctx.showProxySources) return false
    return true
  })
  if (active.length === 0) return []

  const hint = `${ctx.typeName || ''} ${ctx.area || ''}`
  const isAnime = /动漫|动画|番剧|二次元/.test(hint)
  const isFeatured = /韩|美|日|港|台|泰|英|欧|海外|tvb|粤语/i.test(hint)

  const priority = (r: WebSiteRule): number => {
    const cat = r.requiresProxy ? 'proxy' : r.category || 'cinema'
    if (isAnime) {
      if (cat === 'anime') return 1
      if (cat === 'cinema') return 2
      if (cat === 'featured') return 3
      return 4
    }
    if (isFeatured) {
      if (cat === 'featured') return 1
      if (cat === 'cinema') return 2
      if (cat === 'proxy') return 3
      return 4
    }
    if (cat === 'cinema') return 1
    if (cat === 'featured') return 2
    if (cat === 'proxy') return 3
    return 4
  }

  return [...active].sort((a, b) => {
    const pDiff = priority(a) - priority(b)
    if (pDiff !== 0) return pDiff
    const aOk = a.status === 'ok' ? 0 : a.status === 'error' ? 2 : 1
    const bOk = b.status === 'ok' ? 0 : b.status === 'error' ? 2 : 1
    if (aOk !== bOk) return aOk - bOk
    return (a.latencyMs || 5000) - (b.latencyMs || 5000)
  })
}

export function isBlockedByPureFilter(text: string, enabled: boolean, keywords: string[]): boolean {
  if (!enabled || !text) return false
  const lower = text.toLowerCase()
  return keywords.some((kw) => kw && lower.includes(kw.toLowerCase()))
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

export function parsePlayGroups(
  playFromRaw: string,
  playUrlRaw: string
): Array<{ playFrom: string; episodes: EpisodeItem[]; hasM3u8: boolean }> {
  const froms = String(playFromRaw || '').split('$$$').map((s) => s.trim())
  const urlGroups = String(playUrlRaw || '').split('$$$').map((s) => s.trim())
  const groups: Array<{ playFrom: string; episodes: EpisodeItem[]; hasM3u8: boolean }> = []

  urlGroups.forEach((groupStr, idx) => {
    if (!groupStr) return
    const playFrom = froms[idx] || `线路${idx + 1}`
    const rawItems = groupStr.split('#').map((s) => s.trim()).filter(Boolean)
    const episodes: EpisodeItem[] = []
    let hasM3u8 = false

    rawItems.forEach((item, epIdx) => {
      const parts = item.split('$')
      const name = parts.length >= 2 ? parts[0].trim() || `第${epIdx + 1}集` : `第${epIdx + 1}集`
      const url = (parts.length >= 2 ? parts[1] : parts[0]).trim()
      if (!/^https?:\/\//i.test(url)) return
      if (/\.m3u8(\?|$)/i.test(url) || url.toLowerCase().includes('m3u8')) hasM3u8 = true
      episodes.push({ name, url, index: episodes.length })
    })
    if (episodes.length > 0) groups.push({ playFrom, episodes, hasM3u8 })
  })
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

function extractXmlText(val: unknown): string {
  if (val == null) return ''
  if (typeof val === 'object' && '__cdata' in (val as Record<string, unknown>)) {
    return String((val as Record<string, unknown>).__cdata || '')
  }
  return String(val)
}

export function parseMacCmsResponse(rawData: string): {
  list: RawVodItem[]
  categories: CatalogCategory[]
  pageCount: number
} {
  const trimmed = String(rawData || '').trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const jsonObj = JSON.parse(trimmed) as Record<string, unknown>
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
        .map((c) => ({ id: String(c.type_id ?? c.id ?? ''), name: String(c.type_name ?? c.name ?? '').trim() }))
        .filter((c) => c.id && c.name)
      return { list, categories, pageCount: Number(jsonObj.pagecount || 1) }
    } catch {
      // fall through to xml
    }
  }

  if (trimmed.includes('<rss')) {
    try {
      const parsed = xmlParser.parse(trimmed)
      const rss = parsed?.rss
      const vNode = rss?.list?.video
      const videos = Array.isArray(vNode) ? vNode : vNode ? [vNode] : []
      const cNode = rss?.class?.ty
      const classes = Array.isArray(cNode) ? cNode : cNode ? [cNode] : []
      const list: RawVodItem[] = videos.map((v: Record<string, unknown>) => {
        const ddNode = (v.dl as Record<string, unknown>)?.dd
        const dds = Array.isArray(ddNode) ? ddNode : ddNode ? [ddNode] : []
        const froms: string[] = []
        const urls: string[] = []
        for (const dd of dds) {
          if (typeof dd === 'object' && dd !== null) {
            froms.push(String((dd as Record<string, unknown>)['@_flag'] || 'default'))
            urls.push(extractXmlText((dd as Record<string, unknown>)['#text'] ?? dd))
          } else {
            froms.push('default')
            urls.push(String(dd || ''))
          }
        }
        return {
          vod_id: extractXmlText(v.id),
          vod_name: stripHtml(extractXmlText(v.name)),
          vod_pic: extractXmlText(v.pic),
          vod_year: extractXmlText(v.year),
          vod_area: extractXmlText(v.area),
          type_name: extractXmlText(v.type),
          vod_remarks: stripHtml(extractXmlText(v.note)),
          vod_actor: stripHtml(extractXmlText(v.actor)),
          vod_director: stripHtml(extractXmlText(v.director)),
          vod_content: stripHtml(extractXmlText(v.des)),
          vod_play_from: froms.join('$$$'),
          vod_play_url: urls.join('$$$')
        }
      })
      const categories: CatalogCategory[] = classes
        .map((c: Record<string, unknown>) => ({
          id: String(c['@_id'] || ''),
          name: extractXmlText(c['#text'] ?? c).trim()
        }))
        .filter((c) => c.id && c.name)
      return { list, categories, pageCount: Number(rss?.list?.['@_pagecount'] || 1) }
    } catch {
      return { list: [], categories: [], pageCount: 1 }
    }
  }
  return { list: [], categories: [], pageCount: 1 }
}

function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function resolveAbsUrl(raw: string, base: string): string {
  try {
    return new URL(raw, base).toString()
  } catch {
    return raw
  }
}

function parseHtmlToXmlDoc(html: string): Document | null {
  try {
    const $ = cheerio.load(html)
    $('script, style, noscript, template').remove()
    let xml = $.xml()
    xml = xml
      .replace(/\sxmlns="[^"]*"/gi, '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    return new DOMParser({ errorHandler: () => {} }).parseFromString(xml, 'text/xml') as unknown as Document
  } catch {
    return null
  }
}

function normalizeRelativeXPath(expr: string): string {
  return expr
    .split('|')
    .map((p) => {
      const s = p.trim()
      if (!s) return ''
      if (s.startsWith('/self::')) return s.slice(1)
      if (s.startsWith('//') || s.startsWith('/')) return `.${s}`
      return s
    })
    .filter(Boolean)
    .join(' | ')
}

function selectXPath(expr: string, ctx: Node): Node[] {
  if (!expr) return []
  try {
    const res = xpath.select(expr, ctx)
    return Array.isArray(res) ? (res as Node[]) : []
  } catch {
    return []
  }
}

function nodeAttr(node: Node | undefined, attr: string): string {
  if (!node) return ''
  const el = node as unknown as { getAttribute?: (k: string) => string }
  return typeof el.getAttribute === 'function' ? String(el.getAttribute(attr) || '').trim() : ''
}

function nodeText(node: Node | undefined): string {
  if (!node) return ''
  const el = node as unknown as { textContent?: string; nodeValue?: string }
  return String(el.textContent ?? el.nodeValue ?? '').replace(/\s+/g, ' ').trim()
}

function replaceTemplate(val: unknown, vars: Record<string, string>): unknown {
  if (typeof val === 'string') {
    let out = val
    for (const [k, v] of Object.entries(vars)) out = out.split(k).join(v)
    return out
  }
  if (Array.isArray(val)) return val.map((x) => replaceTemplate(x, vars))
  if (val && typeof val === 'object') {
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      next[k] = replaceTemplate(v, vars)
    }
    return next
  }
  return val
}

function evalJsonPath(data: unknown, expr: string): unknown[] {
  const clean = String(expr || '').trim()
  if (!clean || clean === '$') return data != null ? [data] : []
  const tokens = (clean.startsWith('$') ? clean.slice(1) : clean).split('.').map((s) => s.trim()).filter(Boolean)
  let current: unknown[] = [data]
  for (const tok of tokens) {
    const next: unknown[] = []
    const isWild = tok.endsWith('[*]')
    const key = isWild ? tok.slice(0, -3) : tok
    for (const item of current) {
      if (item == null) continue
      let val: unknown = item
      if (key) {
        if (typeof item !== 'object') continue
        val = (item as Record<string, unknown>)[key]
      }
      if (val == null) continue
      if (isWild) {
        if (Array.isArray(val)) next.push(...val)
      } else {
        next.push(val)
      }
    }
    current = next
  }
  return current
}

export class MobileMediaEngine {
  private transport: HttpTransport
  private catalogCache = new Map<string, { at: number; data: CatalogResponse }>()
  private detailCache = new Map<string, { at: number; detail: MediaDetail }>()
  private categoryCache = new Map<string, { at: number; list: CatalogCategory[] }>()

  constructor(transport: HttpTransport) {
    this.transport = transport
  }

  // ---- Douban Catalog ----
  async fetchDoubanCatalog(
    query: CatalogQuery,
    wrapImage: (url: string) => string
  ): Promise<CatalogResponse> {
    const page = Math.max(1, query.page || 1)
    const pageSize = query.pageSize || 24
    const start = (page - 1) * pageSize
    const cacheKey = JSON.stringify({ ...query, page })
    const hit = this.catalogCache.get(cacheKey)
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data

    try {
      const useSimple =
        !query.genre &&
        !query.region &&
        !query.year &&
        query.tag &&
        query.tag !== '全部' &&
        (query.mediaType === 'tv' || query.mediaType === 'movie')

      let items: MediaSummary[] = []
      if (useSimple) {
        const sortMap: Record<string, string> = { U: 'recommend', T: 'recommend', S: 'rank', R: 'time' }
        const res = await this.transport.request({
          url: buildUrlWithParams('https://movie.douban.com/j/search_subjects', {
            type: query.mediaType === 'movie' ? 'movie' : 'tv',
            tag: query.tag,
            sort: sortMap[query.sort || 'U'] || 'recommend',
            page_limit: pageSize,
            page_start: start
          }),
          method: 'GET',
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://movie.douban.com/' },
          timeoutMs: 10000
        })
        const json = (safeParseJson(res.text) || {}) as Record<string, unknown>
        const subjects = Array.isArray(json.subjects) ? (json.subjects as Array<Record<string, unknown>>) : []
        items = subjects.map((s) => ({
          id: `douban:${s.id}`,
          doubanId: String(s.id || ''),
          doubanUrl: String(s.url || ''),
          title: String(s.title || ''),
          poster: wrapImage(String(s.cover || '')),
          rating: String(s.rate || ''),
          typeName: query.mediaType === 'movie' ? '电影' : '电视剧',
          remarks: s.is_new ? '新上线' : s.rate ? `豆瓣 ${s.rate}` : ''
        }))
      } else {
        const typeMap: Record<string, string> = { tv: '电视剧', movie: '电影', show: '综艺', anime: '动漫' }
        const tags = [typeMap[query.mediaType || 'tv'] || '电视剧']
        if (query.tag && query.tag !== '全部' && query.tag !== '热门' && !tags.includes(query.tag)) {
          tags.push(query.tag)
        }
        const params: Record<string, string | number | undefined> = {
          sort: query.sort || 'U',
          range: '0,10',
          tags: tags.join(','),
          start,
          limit: pageSize,
          genres: query.genre && query.genre !== '全部' ? query.genre : undefined,
          countries: query.region && query.region !== '全部' ? query.region : undefined,
          year_range:
            query.year && query.year !== '全部'
              ? query.year.includes(',')
                ? query.year
                : `${query.year},${query.year}`
              : undefined
        }
        const res = await this.transport.request({
          url: buildUrlWithParams('https://movie.douban.com/j/new_search_subjects', params),
          method: 'GET',
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://movie.douban.com/tag/' },
          timeoutMs: 10000
        })
        const json = (safeParseJson(res.text) || {}) as Record<string, unknown>
        const list = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : []
        items = list.map((s) => ({
          id: `douban:${s.id}`,
          doubanId: String(s.id || ''),
          doubanUrl: String(s.url || ''),
          title: String(s.title || ''),
          poster: wrapImage(String(s.cover || '')),
          rating: String(s.rate || ''),
          actors: Array.isArray(s.casts) ? (s.casts as string[]).join(' / ') : '',
          director: Array.isArray(s.directors) ? (s.directors as string[]).join(' / ') : '',
          typeName: typeMap[query.mediaType || 'tv'] || '影视',
          remarks: s.rate ? `豆瓣 ${s.rate}` : ''
        }))
      }

      const data: CatalogResponse = { items, hasMore: items.length >= pageSize }
      this.catalogCache.set(cacheKey, { at: Date.now(), data })
      return data
    } catch (err) {
      return {
        items: [],
        hasMore: false,
        warning: `豆瓣榜单请求超时（${(err as Error).message}），可切换到「源站直览」正常浏览`
      }
    }
  }

  // ---- Douban Detail (5 Rexxar Endpoints) ----
  async fetchMediaDetail(summary: MediaSummary, wrapImage: (url: string) => string): Promise<MediaDetail> {
    let doubanId = summary.doubanId || ''
    let kind: 'tv' | 'movie' = summary.typeName?.includes('电影') ? 'movie' : 'tv'

    if (!doubanId) {
      try {
        const clean = summary.title.replace(/\s*(HD|BD|TS|TC|1080P|4K|国语|粤语|中字|完结|更新至.*|全\d+集)$/gi, '').trim()
        const res = await this.transport.request({
          url: buildUrlWithParams('https://movie.douban.com/j/subject_suggest', { q: clean }),
          method: 'GET',
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://movie.douban.com/' },
          timeoutMs: 6500
        })
        const list = safeParseJson(res.text)
        if (Array.isArray(list) && list.length > 0) {
          const picked =
            (summary.year && list.find((x: Record<string, unknown>) => String(x.year || '') === String(summary.year) && x.id)) ||
            list.find((x: Record<string, unknown>) => String(x.title || '').includes(clean) && x.id) ||
            list[0]
          if (picked?.id) {
            doubanId = String(picked.id)
            kind = picked.episode || String(picked.type || '').toLowerCase() === 'tv' ? 'tv' : 'movie'
          }
        }
      } catch {
        // fallback below
      }
    }

    if (doubanId) {
      const hit = this.detailCache.get(doubanId)
      if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.detail

      const headers = {
        'User-Agent': DESKTOP_UA,
        Referer: `https://m.douban.com/movie/subject/${doubanId}/`,
        Accept: 'application/json, text/plain, */*'
      }
      let subject: Record<string, unknown> | null = null
      let actualKind: 'tv' | 'movie' = kind
      for (const k of [kind, kind === 'tv' ? 'movie' : 'tv'] as const) {
        try {
          const res = await this.transport.request({
            url: `https://m.douban.com/rexxar/api/v2/${k}/${doubanId}`,
            method: 'GET',
            headers,
            timeoutMs: 8500
          })
          const parsed = safeParseJson(res.text) as Record<string, unknown> | null
          if (parsed?.id) {
            subject = parsed
            actualKind = k
            break
          }
        } catch {
          // try alternate
        }
      }

      if (subject) {
        const [ratingR, intR, credR, recR] = await Promise.allSettled([
          this.transport.request({ url: `https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/rating`, method: 'GET', headers, timeoutMs: 7000 }),
          this.transport.request({ url: buildUrlWithParams(`https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/interests`, { start: 0, count: 15, order_by: 'hot' }), method: 'GET', headers, timeoutMs: 7500 }),
          this.transport.request({ url: `https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/credits`, method: 'GET', headers, timeoutMs: 7500 }),
          this.transport.request({ url: `https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/recommendations`, method: 'GET', headers, timeoutMs: 7500 })
        ])

        const ratingData = ratingR.status === 'fulfilled' ? ((safeParseJson(ratingR.value.text) || {}) as Record<string, unknown>) : {}
        const intData = intR.status === 'fulfilled' ? ((safeParseJson(intR.value.text) || {}) as Record<string, unknown>) : {}
        const credData = credR.status === 'fulfilled' ? ((safeParseJson(credR.value.text) || {}) as Record<string, unknown>) : {}
        const recRaw = recR.status === 'fulfilled' ? safeParseJson(recR.value.text) : []

        const statsRaw = Array.isArray(ratingData.stats) ? (ratingData.stats as number[]) : []
        const ratingStats = statsRaw.length === 5 ? statsRaw : [0.02, 0.05, 0.15, 0.35, 0.43]
        const ratingObj = (subject.rating || {}) as Record<string, unknown>
        const picObj = (subject.pic || {}) as Record<string, string>
        const posterRaw = picObj.large || picObj.normal || String(subject.cover_url || '')
        const poster = posterRaw ? wrapImage(posterRaw) : summary.poster
        const genres = Array.isArray(subject.genres) ? (subject.genres as string[]) : []
        const countries = Array.isArray(subject.countries) ? (subject.countries as string[]) : []
        const languages = Array.isArray(subject.languages) ? (subject.languages as string[]) : []
        const durations = Array.isArray(subject.durations) ? (subject.durations as string[]) : []
        const pubdates = Array.isArray(subject.pubdate) ? (subject.pubdate as string[]) : []
        const aka = Array.isArray(subject.aka) ? (subject.aka as string[]) : []
        const rawTags = Array.isArray(subject.tags) ? (subject.tags as Array<Record<string, unknown> | string>) : []
        const tags: Array<{ name: string; count?: number }> = []
        for (const t of rawTags) {
          if (typeof t === 'string') tags.push({ name: t })
          else if (t && typeof t === 'object' && t.name) tags.push({ name: String(t.name), count: Number(t.count || 0) || undefined })
        }
        if (tags.length === 0) {
          genres.forEach((g) => tags.push({ name: g }))
          countries.forEach((c) => tags.push({ name: c }))
        }
        const rawReviews = Array.isArray(intData.interests) ? (intData.interests as Array<Record<string, unknown>>) : []
        const rawCredits = Array.isArray(credData.items) ? (credData.items as Array<Record<string, unknown>>) : []
        const rawRecs = Array.isArray(recRaw) ? (recRaw as Array<Record<string, unknown>>) : []
        const honors = Array.isArray(subject.honor_infos) ? (subject.honor_infos as Array<Record<string, unknown>>) : []
        const honor0 = honors[0]
        const honorText = honor0?.title ? (honor0.rank ? `${honor0.title} #${honor0.rank}` : String(honor0.title)) : undefined

        const detail: MediaDetail = {
          id: `douban:${doubanId}`,
          doubanId,
          doubanUrl: String(subject.url || `https://movie.douban.com/subject/${doubanId}/`),
          mediaKind: actualKind,
          title: String(subject.title || summary.title),
          originalTitle: String(subject.original_title || '') || undefined,
          aka,
          poster,
          backdrop: poster,
          pubdate: pubdates[0] || String(subject.year || summary.year || ''),
          year: String(subject.year || summary.year || ''),
          rating: Number(ratingObj.value || summary.rating || 0),
          ratingCount: Number(ratingObj.count || 0),
          ratingStats,
          doingCount: Number(ratingData.doing_count || 0) || undefined,
          doneCount: Number(ratingData.done_count || 0) || undefined,
          honorText,
          countries,
          languages,
          genres,
          tags,
          episodesCount: Number(subject.episodes_count || 0) || undefined,
          durations,
          intro: String(subject.intro || summary.description || '暂无剧情简介'),
          reviews: rawReviews.map((r) => this.mapReview(r, wrapImage)),
          reviewsTotal: Number(intData.total || rawReviews.length),
          credits: rawCredits.slice(0, 30).map((c) => this.mapCredit(c, wrapImage)),
          recommendations: rawRecs.slice(0, 12).map((rec) => {
            const rp = (rec.pic || {}) as Record<string, string>
            const rr = (rec.rating || {}) as Record<string, unknown>
            return {
              id: `douban:${rec.id}`,
              doubanId: String(rec.id || ''),
              doubanUrl: String(rec.url || ''),
              title: String(rec.title || ''),
              poster: rp.large || rp.normal ? wrapImage(rp.large || rp.normal) : '',
              rating: rr.value ? String(rr.value) : '',
              typeName: rec.type === 'movie' ? '电影' : '电视剧',
              remarks: String(rec.card_subtitle || '').split('/')[0]?.trim() || ''
            }
          })
        }
        this.detailCache.set(doubanId, { at: Date.now(), detail })
        return detail
      }
    }

    const actors = (summary.actors || '').split(/[,，/\s]+/).map((s) => s.trim()).filter(Boolean)
    const directors = (summary.director || '').split(/[,，/\s]+/).map((s) => s.trim()).filter(Boolean)
    return {
      id: summary.id,
      doubanId: summary.doubanId,
      mediaKind: summary.typeName?.includes('电影') ? 'movie' : 'tv',
      title: summary.title,
      poster: summary.poster,
      backdrop: summary.poster,
      pubdate: summary.year || '',
      year: summary.year || '',
      rating: Number(summary.rating || 0) || 0,
      ratingCount: 0,
      ratingStats: [0, 0, 0, 0, 0],
      countries: summary.area ? [summary.area] : [],
      languages: [],
      genres: summary.typeName ? [summary.typeName] : [],
      tags: [summary.typeName, summary.area, summary.year].filter(Boolean).map((n) => ({ name: String(n) })),
      durations: [],
      intro: summary.description || '暂无剧情简介，可点击「选集与线路」直接播放。',
      reviews: [],
      reviewsTotal: 0,
      credits: [
        ...directors.map((name, i) => ({ id: `d_${i}`, name, avatar: '', role: '导演', category: 'director' as const })),
        ...actors.map((name, i) => ({ id: `a_${i}`, name, avatar: '', role: '主演', category: 'actor' as const }))
      ],
      recommendations: []
    }
  }

  async fetchMoreReviews(
    doubanId: string,
    kind: 'tv' | 'movie',
    start: number,
    count: number,
    wrapImage: (url: string) => string
  ): Promise<{ reviews: MediaReviewItem[]; total: number }> {
    const headers = { 'User-Agent': DESKTOP_UA, Referer: `https://m.douban.com/movie/subject/${doubanId}/` }
    for (const k of [kind, kind === 'tv' ? 'movie' : 'tv']) {
      try {
        const res = await this.transport.request({
          url: buildUrlWithParams(`https://m.douban.com/rexxar/api/v2/${k}/${doubanId}/interests`, { start, count, order_by: 'hot' }),
          method: 'GET',
          headers,
          timeoutMs: 8000
        })
        const d = (safeParseJson(res.text) || {}) as Record<string, unknown>
        const raw = Array.isArray(d.interests) ? (d.interests as Array<Record<string, unknown>>) : []
        return { reviews: raw.map((r) => this.mapReview(r, wrapImage)), total: Number(d.total || raw.length) }
      } catch {
        // try alternate
      }
    }
    return { reviews: [], total: 0 }
  }

  private mapReview(r: Record<string, unknown>, wrapImage: (url: string) => string): MediaReviewItem {
    const user = (r.user || {}) as Record<string, unknown>
    const rating = (r.rating || {}) as Record<string, unknown>
    const av = String(user.avatar || '')
    return {
      id: String(r.id || Math.random().toString(36).slice(2)),
      author: String(user.name || '豆瓣网友'),
      avatar: av ? wrapImage(av) : '',
      rating: Number(rating.value || 0),
      createdAt: String(r.create_time || ''),
      comment: String(r.comment || '').trim(),
      voteCount: Number(r.vote_count || 0)
    }
  }

  private mapCredit(c: Record<string, unknown>, wrapImage: (url: string) => string): MediaCreditItem {
    const av = (c.avatar || {}) as Record<string, string>
    const avRaw = av.normal || av.large || ''
    const rawCat = String(c.category || '')
    const category: MediaCreditItem['category'] = rawCat.includes('导')
      ? 'director'
      : rawCat.includes('编')
        ? 'writer'
        : rawCat.includes('演') || rawCat.includes('配')
          ? 'actor'
          : 'staff'
    return {
      id: String(c.id || Math.random().toString(36).slice(2)),
      name: String(c.name || ''),
      latinName: String(c.latin_name || '') || undefined,
      avatar: avRaw ? wrapImage(avRaw) : '',
      role: String(c.simple_character || c.character || rawCat || '演职员'),
      category
    }
  }

  // ---- MacCMS Sources ----
  private async fetchMacRaw(source: VideoSource, params: Record<string, string | number>, timeoutMs = 8000) {
    const t0 = Date.now()
    const res = await this.transport.request({
      url: buildUrlWithParams(source.api, params),
      method: 'GET',
      headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json, text/xml, */*', ...(source.headers || {}) },
      timeoutMs
    })
    return { data: parseMacCmsResponse(res.text), latencyMs: Date.now() - t0 }
  }

  async testSource(source: VideoSource): Promise<VideoSource> {
    const t0 = Date.now()
    try {
      const { data, latencyMs } = await this.fetchMacRaw(source, { ac: 'list', pg: 1 }, 6500)
      const ok = data.list.length > 0 || data.categories.length > 0
      return { ...source, status: ok ? 'ok' : 'error', latencyMs, lastCheckedAt: Date.now() }
    } catch {
      return { ...source, status: 'error', latencyMs: Date.now() - t0, lastCheckedAt: Date.now() }
    }
  }

  async browseSource(
    source: VideoSource,
    options: { typeId?: string; page: number; pureFilter: boolean; blockedKeywords: string[] }
  ): Promise<{ items: MediaSummary[]; categories: CatalogCategory[]; hasMore: boolean }> {
    let categories: CatalogCategory[] = []
    const hit = this.categoryCache.get(source.id)
    if (hit && Date.now() - hit.at < 30 * 60 * 1000) {
      categories = hit.list
    } else {
      try {
        const res = await this.fetchMacRaw(source, { ac: 'list', pg: 1 }, 7000)
        categories = res.data.categories
        this.categoryCache.set(source.id, { at: Date.now(), list: categories })
      } catch {
        categories = []
      }
    }
    const filteredCats = categories.filter((c) => !isBlockedByPureFilter(c.name, options.pureFilter, options.blockedKeywords))
    const params: Record<string, string | number> = { ac: 'detail', pg: Math.max(1, options.page) }
    if (options.typeId && options.typeId !== 'all') params.t = options.typeId
    const { data, latencyMs } = await this.fetchMacRaw(source, params, 9000)

    const items: MediaSummary[] = []
    for (const raw of data.list) {
      if (isBlockedByPureFilter(`${raw.type_name} ${raw.vod_name}`, options.pureFilter, options.blockedKeywords)) continue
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
    return { items, categories: filteredCats, hasMore: options.page < data.pageCount }
  }

  async searchMacSources(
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

    const hits = await Promise.all(
      enabled.map(async (source) => {
        try {
          const { data, latencyMs } = await this.fetchMacRaw(source, { ac: 'detail', wd: query.trim() }, 7500)
          done++
          options.onProgress?.(done, total)

          if (options.onMatchedLines && data.list.length > 0) {
            const matchedLines: SourceLine[] = []
            let matchedMeta: Partial<AggregatedSearchResult> | undefined
            for (const raw of data.list) {
              if (!raw.vod_name) continue
              if (isBlockedByPureFilter(`${raw.type_name} ${raw.vod_name}`, options.pureFilter, options.blockedKeywords)) continue
              const norm = normalizeTitle(raw.vod_name)
              if (!(norm === targetNorm || norm.includes(targetNorm) || (targetNorm.length >= 2 && targetNorm.includes(norm)))) continue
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
            if (matchedLines.length > 0) options.onMatchedLines(matchedLines, matchedMeta)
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
    for (const hit of hits) {
      for (const raw of hit.list) {
        if (!raw.vod_name || !isTitleRelevantToQuery(raw.vod_name, query)) continue
        if (isBlockedByPureFilter(`${raw.type_name} ${raw.vod_name}`, options.pureFilter, options.blockedKeywords)) continue
        const groups = parsePlayGroups(raw.vod_play_from, raw.vod_play_url)
        if (groups.length === 0) continue
        const preferred = groups.filter((g) => g.hasM3u8)
        const chosen = preferred.length > 0 ? preferred.slice(0, 2) : groups.slice(0, 1)
        const normKey = normalizeTitle(raw.vod_name) || raw.vod_name
        const newLines: SourceLine[] = chosen.map((g) => ({
          sourceId: hit.source.id,
          sourceName: chosen.length > 1 ? `${hit.source.name} (${g.playFrom})` : hit.source.name,
          vodId: raw.vod_id,
          playFrom: g.playFrom,
          episodes: g.episodes,
          latencyMs: hit.latencyMs,
          remarks: raw.vod_remarks,
          kind: 'maccms',
          qualityLabel: inferQualityLabel(raw.vod_remarks, g.playFrom, hit.source.name)
        }))
        const existing = merged.get(normKey)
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
          if (!existing.poster && raw.vod_pic) existing.poster = raw.vod_pic
          if (!existing.description && raw.vod_content) existing.description = raw.vod_content
          existing.lines.push(...newLines)
        }
      }
    }

    const qNorm = normalizeTitle(options.exactTitle || query)
    const results = Array.from(merged.values()).map((it) => {
      it.lines.sort((a, b) => {
        const epDiff = b.episodes.length - a.episodes.length
        if (Math.abs(epDiff) >= 3) return epDiff
        return (a.latencyMs || 9999) - (b.latencyMs || 9999)
      })
      return it
    })
    results.sort((a, b) => {
      const aE = a.key === qNorm ? 2 : a.key.includes(qNorm) ? 1 : 0
      const bE = b.key === qNorm ? 2 : b.key.includes(qNorm) ? 1 : 0
      if (aE !== bE) return bE - aE
      return b.lines.length - a.lines.length
    })
    return results
  }

  // ---- Web Rules Engine (CSS + XPath + API) ----
  private async execApiRequest(req: KazumiApiRequestConfig, rule: WebSiteRule, vars: Record<string, string>): Promise<unknown> {
    const url = String(replaceTemplate(req.url, vars))
    const query = req.query ? (replaceTemplate(req.query, vars) as Record<string, string | number>) : undefined
    const body = req.body !== undefined ? JSON.stringify(replaceTemplate(req.body, vars)) : undefined
    const headers: Record<string, string> = {
      'User-Agent': rule.userAgent || DESKTOP_UA,
      Accept: 'application/json, text/plain, */*',
      ...(req.bodyType === 'json' ? { 'Content-Type': 'application/json' } : {}),
      ...(rule.referer ? { Referer: rule.referer } : {}),
      ...((replaceTemplate(req.headers || {}, vars) as Record<string, string>) || {})
    }
    const res = await this.transport.request({
      url: buildUrlWithParams(url, query),
      method: String(req.method || 'GET').toUpperCase(),
      headers,
      body,
      timeoutMs: 8500,
      requiresProxy: Boolean(rule.requiresProxy)
    })
    return safeParseJson(res.text)
  }

  private async fetchWebHtml(url: string, rule: WebSiteRule, timeoutMs = 8000, usePost = false): Promise<string> {
    const headers: Record<string, string> = {
      'User-Agent': rule.userAgent || DESKTOP_UA,
      Referer: rule.referer || rule.baseUrl,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...(rule.headers || {})
    }
    if (usePost) {
      const qIdx = url.indexOf('?')
      const endpoint = qIdx >= 0 ? url.slice(0, qIdx) : url
      const formBody = qIdx >= 0 ? url.slice(qIdx + 1) : ''
      const res = await this.transport.request({
        url: endpoint,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          ...headers
        },
        body: formBody,
        timeoutMs,
        requiresProxy: Boolean(rule.requiresProxy)
      })
      return res.text
    }
    const res = await this.transport.request({
      url,
      method: 'GET',
      headers,
      timeoutMs,
      requiresProxy: Boolean(rule.requiresProxy)
    })
    return res.text
  }

  async searchWebRuleHits(rule: WebSiteRule, keyword: string): Promise<MobileWebSearchHit[]> {
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const t0 = Date.now()
    const hits: MobileWebSearchHit[] = []
    const seen = new Set<string>()

    if (rule.searchMode === 'api' && rule.searchApiConfig) {
      const raw = await this.execApiRequest(rule.searchApiConfig.request, rule, {
        '@keyword': kw,
        '{keyword}': kw
      })
      const items = evalJsonPath(raw, rule.searchApiConfig.listPath)
      const latencyMs = Date.now() - t0
      for (const item of items) {
        const t = String(evalJsonPath(item, rule.searchApiConfig.namePath)[0] ?? '').trim()
        const sid = String(evalJsonPath(item, rule.searchApiConfig.sourcePath)[0] ?? '').trim()
        if (!t || !sid) continue
        const detailUrl = `kazumi-api://${sid}`
        if (seen.has(detailUrl)) continue
        seen.add(detailUrl)
        hits.push({
          ruleId: rule.id,
          ruleName: rule.name,
          title: t,
          detailUrl,
          poster: '',
          remarks: '',
          latencyMs,
          qualityHint: rule.qualityHint
        })
      }
      return hits
    }

    const url = rule.searchUrl.replace(/@keyword|\{keyword\}/g, encodeURIComponent(kw))
    const html = await this.fetchWebHtml(url, rule, 8000, Boolean(rule.usePost))
    const latencyMs = Date.now() - t0

    if (rule.searchMode === 'xpath' || rule.searchItemSelector.trim().startsWith('//')) {
      const doc = parseHtmlToXmlDoc(html)
      if (!doc) return []
      const nodes = selectXPath(rule.searchItemSelector, doc as unknown as Node)
      const nameExpr = normalizeRelativeXPath(rule.searchTitleSelector || './/a')
      const linkExpr = normalizeRelativeXPath(rule.searchLinkSelector || './/a')
      for (const n of nodes) {
        const nn = selectXPath(nameExpr, n)[0]
        const ln = selectXPath(linkExpr, n)[0] || n
        const t = (nodeAttr(nn, 'title') || nodeText(nn) || nodeAttr(ln, 'title') || nodeText(ln)).trim()
        const href = nodeAttr(ln, 'href') || nodeAttr(n, 'href')
        if (!t || !href || href.startsWith('#') || href.startsWith('javascript')) continue
        const detailUrl = resolveAbsUrl(href, rule.baseUrl)
        if (seen.has(detailUrl)) continue
        seen.add(detailUrl)
        hits.push({
          ruleId: rule.id,
          ruleName: rule.name,
          title: t,
          detailUrl,
          poster: '',
          remarks: '',
          latencyMs,
          qualityHint: rule.qualityHint
        })
      }
      return hits
    }

    const $ = cheerio.load(html)
    $(rule.searchItemSelector).each((_, el) => {
      const node = $(el)
      const titleEl = rule.searchTitleSelector === ':self' ? node : node.find(rule.searchTitleSelector).first()
      const linkEl = rule.searchLinkSelector === ':self' ? node : node.find(rule.searchLinkSelector).first()
      const t = (titleEl.attr('title') || titleEl.text() || linkEl.attr('title') || linkEl.text() || '')
        .replace(/\s+/g, ' ')
        .trim()
      const href = linkEl.attr('href') || node.attr('href') || ''
      if (!t || !href || href.startsWith('#') || href.startsWith('javascript')) return
      const detailUrl = resolveAbsUrl(href, rule.baseUrl)
      if (seen.has(detailUrl)) return
      seen.add(detailUrl)

      let poster = ''
      if (rule.searchPosterSelector) {
        const img = node.find(rule.searchPosterSelector).first()
        const rawSrc = img.attr('data-original') || img.attr('data-src') || img.attr('src') || ''
        if (rawSrc) poster = resolveAbsUrl(rawSrc, rule.baseUrl)
      }
      let remarks = ''
      if (rule.searchRemarksSelector) {
        remarks = node.find(rule.searchRemarksSelector).first().text().replace(/\s+/g, ' ').trim()
      }

      hits.push({
        ruleId: rule.id,
        ruleName: rule.name,
        title: t,
        detailUrl,
        poster,
        remarks,
        latencyMs,
        qualityHint: rule.qualityHint
      })
    })
    return hits
  }

  async fetchWebRuleLinesForHit(rule: WebSiteRule, hit: MobileWebSearchHit): Promise<SourceLine[]> {
    const latencyMs = hit.latencyMs
    const cat: WebRuleCategory = rule.requiresProxy ? 'proxy' : rule.category || 'cinema'

    if (rule.chapterMode === 'api' && rule.chapterApiConfig) {
      const cfg = rule.chapterApiConfig
      const sid = hit.detailUrl.replace(/^kazumi-api:\/\//, '')
      const raw = await this.execApiRequest(cfg.request, rule, { '@source': sid })
      const roads = evalJsonPath(raw, cfg.roadsPath)
      const lines: SourceLine[] = []
      roads.forEach((road, idx) => {
        const gName = cfg.roadNamePath
          ? String(evalJsonPath(road, cfg.roadNamePath)[0] || `线路${idx + 1}`).trim()
          : `线路${idx + 1}`
        const epObjs = evalJsonPath(road, cfg.episodesPath)
        const episodes: EpisodeItem[] = []
        for (const ep of epObjs) {
          const epName = String(evalJsonPath(ep, cfg.episodeNamePath)[0] ?? '').trim()
          const epUrlVal = String(evalJsonPath(ep, cfg.episodeUrlPath)[0] ?? '').trim()
          if (!epName || !epUrlVal) continue
          let playUrl = epUrlVal
          if (cfg.episodePage?.url) {
            playUrl = String(replaceTemplate(cfg.episodePage.url, { '@source': sid, '@episodeUrl': epUrlVal }))
            if (cfg.episodePage.query) {
              const q = replaceTemplate(cfg.episodePage.query, { '@source': sid, '@episodeUrl': epUrlVal }) as Record<
                string,
                string
              >
              playUrl = buildUrlWithParams(playUrl, q)
            }
          } else if (!/^https?:\/\//i.test(playUrl)) {
            playUrl = resolveAbsUrl(playUrl, rule.baseUrl)
          }
          episodes.push({
            name: epName,
            url: playUrl,
            index: episodes.length,
            needsSniff: rule.needsSniff,
            referer: rule.referer || rule.baseUrl
          })
        }
        if (episodes.length > 0) {
          lines.push({
            sourceId: rule.id,
            sourceName: `${rule.name} · ${gName}`,
            vodId: hit.detailUrl,
            playFrom: gName,
            episodes,
            latencyMs,
            kind: 'web',
            category: cat,
            qualityLabel: rule.qualityHint || '高速番剧源',
            needsSniff: rule.needsSniff,
            requiresProxy: Boolean(rule.requiresProxy),
            referer: rule.referer || rule.baseUrl
          })
        }
      })
      return lines.slice(0, 3)
    }

    const html = await this.fetchWebHtml(hit.detailUrl, rule, 8000, false)

    if (
      rule.chapterMode === 'xpath' ||
      (rule.episodeGroupSelector || '').trim().startsWith('//') ||
      rule.episodeItemSelector.trim().startsWith('//') ||
      rule.episodeItemSelector.trim().startsWith('.//') ||
      rule.episodeItemSelector.trim().startsWith('/self::')
    ) {
      const doc = parseHtmlToXmlDoc(html)
      if (!doc) return []
      const lines: SourceLine[] = []
      const roadExpr = (rule.episodeGroupSelector || '').trim()
      const epExprRaw = (rule.episodeItemSelector || '').trim()

      const extractEps = (ctx: Node, rootMode: boolean): EpisodeItem[] => {
        const nodes = selectXPath(rootMode ? epExprRaw : normalizeRelativeXPath(epExprRaw), ctx)
        const eps: EpisodeItem[] = []
        const seen = new Set<string>()
        for (const n of nodes) {
          const href = nodeAttr(n, 'href')
          const name = (nodeText(n) || nodeAttr(n, 'title')).trim()
          if (!href || !name || href.startsWith('#') || href.startsWith('javascript')) continue
          if (/立即播放|开始播放|收藏|报错|下载/.test(name)) continue
          const abs = resolveAbsUrl(href, hit.detailUrl)
          if (seen.has(abs)) continue
          seen.add(abs)
          eps.push({
            name,
            url: abs,
            index: eps.length,
            needsSniff: rule.needsSniff,
            referer: rule.referer || hit.detailUrl
          })
        }
        return eps
      }

      if (roadExpr && roadExpr !== '//') {
        selectXPath(roadExpr, doc as unknown as Node).forEach((rn, idx) => {
          const episodes = extractEps(rn, false)
          if (episodes.length === 0) return
          lines.push({
            sourceId: rule.id,
            sourceName: `${rule.name} · 线路${idx + 1}`,
            vodId: hit.detailUrl,
            playFrom: `线路${idx + 1}`,
            episodes,
            latencyMs,
            kind: 'web',
            category: cat,
            qualityLabel: rule.qualityHint || '高清番剧源',
            needsSniff: rule.needsSniff,
            requiresProxy: Boolean(rule.requiresProxy),
            referer: rule.referer || hit.detailUrl
          })
        })
      }
      if (lines.length === 0 && epExprRaw) {
        const episodes = extractEps(doc as unknown as Node, true)
        if (episodes.length > 0) {
          lines.push({
            sourceId: rule.id,
            sourceName: `${rule.name} · 线路1`,
            vodId: hit.detailUrl,
            playFrom: '线路1',
            episodes,
            latencyMs,
            kind: 'web',
            category: cat,
            qualityLabel: rule.qualityHint || '高清番剧源',
            needsSniff: rule.needsSniff,
            requiresProxy: Boolean(rule.requiresProxy),
            referer: rule.referer || hit.detailUrl
          })
        }
      }
      return lines.slice(0, 3)
    }

    const $ = cheerio.load(html)
    const lines: SourceLine[] = []
    const extractCss = (root: cheerio.Cheerio<any>): EpisodeItem[] => {
      const eps: EpisodeItem[] = []
      const seen = new Set<string>()
      root.find(rule.episodeItemSelector).each((_, el) => {
        const a = $(el)
        const href = a.attr('href') || ''
        const name = a.text().replace(/\s+/g, ' ').trim()
        if (!href || !name || href.startsWith('#') || href.startsWith('javascript')) return
        if (/立即播放|开始播放|收藏|报错|下载/.test(name)) return
        const abs = resolveAbsUrl(href, hit.detailUrl)
        if (seen.has(abs)) return
        seen.add(abs)
        eps.push({ name, url: abs, index: eps.length, needsSniff: rule.needsSniff, referer: hit.detailUrl })
      })
      return eps
    }

    if (rule.episodeGroupSelector) {
      const names: string[] = []
      if (rule.episodeGroupNameSelector) {
        const puaRe = new RegExp('[\\uE000-\\uF8FF]', 'g')
        $(rule.episodeGroupNameSelector).each((_, el) => {
          const n = $(el).text().replace(puaRe, '').replace(/\s+/g, ' ').trim()
          if (n) names.push(n)
        })
      }
      $(rule.episodeGroupSelector).each((idx, el) => {
        const episodes = extractCss($(el))
        if (episodes.length === 0) return
        const gName = names[idx] || `线路${idx + 1}`
        lines.push({
          sourceId: rule.id,
          sourceName: `${rule.name} · ${gName}`,
          vodId: hit.detailUrl,
          playFrom: gName,
          episodes,
          latencyMs,
          kind: 'web',
          category: cat,
          qualityLabel: rule.qualityHint || '网页高清',
          needsSniff: rule.needsSniff,
          requiresProxy: Boolean(rule.requiresProxy),
          referer: hit.detailUrl
        })
      })
    }
    if (lines.length === 0) {
      const episodes = extractCss($.root())
      if (episodes.length > 0) {
        lines.push({
          sourceId: rule.id,
          sourceName: `${rule.name} (网页源)`,
          vodId: hit.detailUrl,
          playFrom: 'web',
          episodes,
          latencyMs,
          kind: 'web',
          category: cat,
          qualityLabel: rule.qualityHint || '网页高清',
          needsSniff: rule.needsSniff,
          requiresProxy: Boolean(rule.requiresProxy),
          referer: hit.detailUrl
        })
      }
    }
    return lines.slice(0, 3)
  }

  async searchAllWebRules(
    query: string,
    allRules: WebSiteRule[],
    ctx: {
      showProxySources: boolean
      maxConcurrency?: number
      isCancelled?: () => boolean
      onProgress?: (done: number, total: number) => void
      onHit?: (item: {
        title: string
        poster: string
        remarks?: string
        typeName?: string
        lines: SourceLine[]
      }) => void
    }
  ): Promise<void> {
    const activeRules = allRules.filter((r) => {
      if (!r.enabled) return false
      if (r.requiresProxy && !ctx.showProxySources) return false
      return true
    })
    activeRules.sort((a, b) => {
      const aOk = a.status === 'ok' ? 0 : a.status === 'error' ? 2 : 1
      const bOk = b.status === 'ok' ? 0 : b.status === 'error' ? 2 : 1
      if (aOk !== bOk) return aOk - bOk
      return (a.latencyMs || 5000) - (b.latencyMs || 5000)
    })

    const total = activeRules.length
    if (total === 0) return

    const concurrency = Math.max(1, Math.min(6, ctx.maxConcurrency || 5))
    let cursor = 0
    let done = 0

    const worker = async () => {
      while (cursor < activeRules.length) {
        if (ctx.isCancelled?.()) return
        const rule = activeRules[cursor++]
        try {
          const hits = await this.searchWebRuleHits(rule, query)
          if (ctx.isCancelled?.()) return
          const relevant = hits
            .filter((h) => isTitleRelevantToQuery(h.title, query))
            .sort((a, b) => scoreTitleRelevance(b.title, query) - scoreTitleRelevance(a.title, query))
            .slice(0, 3)

          for (const hit of relevant) {
            if (ctx.isCancelled?.()) return
            try {
              const lines = await this.fetchWebRuleLinesForHit(rule, hit)
              if (ctx.isCancelled?.()) return
              if (lines.length === 0) continue
              ctx.onHit?.({
                title: hit.title,
                poster: hit.poster || '',
                remarks: hit.remarks || rule.qualityHint || '',
                typeName: rule.category === 'anime' ? '动漫番剧' : '在线影视',
                lines
              })
            } catch {
              // 单条详情解析失败跳过
            }
          }
        } catch {
          // 单站失败静默熔断
        } finally {
          done++
          if (!ctx.isCancelled?.()) {
            ctx.onProgress?.(done, total)
          }
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()))
  }

  async resolveWebLinesForTitle(
    title: string,
    allRules: WebSiteRule[],
    options: {
      showProxySources: boolean
      typeName?: string
      area?: string
      maxConcurrency?: number
      isCancelled?: () => boolean
      onChunk?: (lines: SourceLine[]) => void
    }
  ): Promise<SourceLine[]> {
    const rules = selectWebRulesForMedia(allRules, {
      typeName: options.typeName,
      area: options.area,
      showProxySources: options.showProxySources
    })
    if (rules.length === 0) return []

    const targetNorm = normalizeTitle(title)
    const concurrency = Math.max(1, Math.min(6, options.maxConcurrency || 5))
    const allLines: SourceLine[] = []
    let cursor = 0

    const worker = async () => {
      while (cursor < rules.length) {
        if (options.isCancelled?.()) return
        const rule = rules[cursor++]
        try {
          const lines = await this.resolveSingleWebRule(rule, title, targetNorm)
          if (options.isCancelled?.()) return
          if (lines.length > 0) {
            allLines.push(...lines)
            options.onChunk?.(lines)
          }
        } catch {
          // ignore rule error
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, rules.length) }, () => worker()))
    return allLines.sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
  }

  async testWebRule(rule: WebSiteRule): Promise<WebSiteRule> {
    const sampleKeywords = rule.category === 'anime' ? ['海贼王', '凡人修仙传'] : ['狂飙']
    const t0 = Date.now()
    try {
      let ok = false
      for (const kw of sampleKeywords) {
        const hits = await this.searchWebRuleHits(rule, kw)
        if (hits.length > 0) {
          ok = true
          break
        }
      }
      return {
        ...rule,
        status: ok ? 'ok' : 'error',
        latencyMs: Date.now() - t0,
        lastCheckedAt: Date.now()
      }
    } catch {
      return { ...rule, status: 'error', latencyMs: Date.now() - t0, lastCheckedAt: Date.now() }
    }
  }

  private async resolveSingleWebRule(rule: WebSiteRule, keyword: string, targetNorm: string): Promise<SourceLine[]> {
    const hits = await this.searchWebRuleHits(rule, keyword)
    if (hits.length === 0) return []
    const picked =
      hits.find((h) => normalizeTitle(h.title) === targetNorm) ||
      hits.find((h) => {
        const hn = normalizeTitle(h.title)
        return hn.includes(targetNorm) || (targetNorm.length >= 2 && targetNorm.includes(hn))
      })
    if (!picked) return []
    return this.fetchWebRuleLinesForHit(rule, picked)
  }
}

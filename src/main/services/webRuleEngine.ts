import crypto from 'crypto'
import http from 'http'
import https from 'https'
import { DOMParser } from '@xmldom/xmldom'
import axios, { type AxiosRequestConfig } from 'axios'
import * as cheerio from 'cheerio'
import xpath from 'xpath'
import type {
  EpisodeItem,
  KazumiApiRequestConfig,
  KazumiChapterApiConfig,
  KazumiSearchApiConfig,
  SourceLine,
  WebRuleCategory,
  WebRuleProbeResult,
  WebSiteRule
} from '../../shared/types'
import type { SystemProxyResolver } from './proxyDetector'
import { isTitleRelevantToQuery, normalizeTitle } from './sourceEngine'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const keepAliveHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 24, maxFreeSockets: 8 })
const looseAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 24,
  maxFreeSockets: 8
})

export function destroyWebRuleEngineAgents(): void {
  keepAliveHttpAgent.destroy()
  looseAgent.destroy()
}

export interface WebSearchHit {
  ruleId: string
  ruleName: string
  title: string
  detailUrl: string
  poster: string
  remarks: string
  latencyMs: number
  qualityHint?: string
}

export interface WebResolveContext {
  typeName?: string
  area?: string
  showProxySources: boolean
  proxyUrl?: string
  proxyResolver?: SystemProxyResolver
  maxConcurrency?: number
  onChunk?: (lines: SourceLine[]) => void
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

export function parseImportedWebRules(input: unknown): WebSiteRule[] {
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

    // 兼容 Kazumi 标准规则格式（XPath 模式 & API 模式）
    if (isKazumiRuleObject(o)) {
      const rawBase = String(o.baseURL || o.baseUrl || '').trim().replace(/\/+$/, '')
      if (!rawBase) continue
      const name = String(o.name || '高清番剧源').trim()
      const dedupKey = `${rawBase.toLowerCase()}`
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
      const idHash = crypto.createHash('sha1').update(`kazumi:${name}:${rawBase}`).digest('hex').slice(0, 10)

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
    if (!baseUrl || !searchUrl || !searchItemSelector || !episodeItemSelector) continue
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
    const idHash = crypto.createHash('sha1').update(baseUrl).digest('hex').slice(0, 10)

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

function parseHtmlToXmlDoc(html: string): Document | null {
  try {
    const $ = cheerio.load(html)
    // 移除 script/style/noscript，避免 JS 中的 < 或 && 导致 XML 解析器提前截断 DOM
    $('script, style, noscript, template').remove()
    let xml = $.xml()
    // 剥离根元素默认 XHTML 命名空间、非法控制字符并转义孤立 &，确保标准 XPath 1.0 稳定命中
    xml = xml
      .replace(/\sxmlns="[^"]*"/gi, '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    return new DOMParser({
      errorHandler: () => {}
    }).parseFromString(xml, 'text/xml') as unknown as Document
  } catch {
    return null
  }
}

function normalizeRelativeXPath(expr: string): string {
  return expr
    .split('|')
    .map((part) => {
      const p = part.trim()
      if (!p) return ''
      if (p.startsWith('/self::')) return p.slice(1)
      if (p.startsWith('//')) return `.${p}`
      if (p.startsWith('/')) return `.${p}`
      return p
    })
    .filter(Boolean)
    .join(' | ')
}

function selectXPathNodes(expr: string, contextNode: Node): Node[] {
  if (!expr) return []
  try {
    const res = xpath.select(expr, contextNode)
    return Array.isArray(res) ? (res as Node[]) : []
  } catch {
    return []
  }
}

function nodeText(node: Node | undefined): string {
  if (!node) return ''
  const el = node as unknown as { getAttribute?: (k: string) => string; textContent?: string; nodeValue?: string }
  const raw = el.textContent ?? el.nodeValue ?? ''
  return String(raw).replace(/\s+/g, ' ').trim()
}

function nodeAttr(node: Node | undefined, attr: string): string {
  if (!node) return ''
  const el = node as unknown as { getAttribute?: (k: string) => string }
  return typeof el.getAttribute === 'function' ? String(el.getAttribute(attr) || '').trim() : ''
}

function replaceTemplateValue(val: unknown, vars: Record<string, string>): unknown {
  if (typeof val === 'string') {
    let out = val
    for (const [k, v] of Object.entries(vars)) {
      out = out.split(k).join(v)
    }
    return out
  }
  if (Array.isArray(val)) return val.map((item) => replaceTemplateValue(item, vars))
  if (val && typeof val === 'object') {
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      next[k] = replaceTemplateValue(v, vars)
    }
    return next
  }
  return val
}

function evalJsonPath(data: unknown, expr: string): unknown[] {
  const clean = String(expr || '').trim()
  if (!clean || clean === '$') return data != null ? [data] : []
  const body = clean.startsWith('$') ? clean.slice(1) : clean
  const tokens = body
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean)

  let current: unknown[] = [data]
  for (const tok of tokens) {
    const next: unknown[] = []
    const isWildcard = tok.endsWith('[*]')
    const key = isWildcard ? tok.slice(0, -3) : tok
    for (const item of current) {
      if (item == null) continue
      let val: unknown = item
      if (key) {
        if (typeof item !== 'object') continue
        val = (item as Record<string, unknown>)[key]
      }
      if (val == null) continue
      if (isWildcard) {
        if (Array.isArray(val)) next.push(...val)
      } else {
        next.push(val)
      }
    }
    current = next
  }
  return current
}

/**
 * 按影片类型与地区智能筛选需要调度的网页规则分组，避免无效并发拖慢速度
 */
export function selectRulesForMedia(
  allRules: WebSiteRule[],
  ctx: Pick<WebResolveContext, 'typeName' | 'area' | 'showProxySources' | 'proxyUrl'>
): WebSiteRule[] {
  const active = allRules.filter((r) => {
    if (!r.enabled) return false
    if (r.requiresProxy) {
      // 未开启需代理站点开关，或当前无可用代理时，严格跳过
      return Boolean(ctx.showProxySources && ctx.proxyUrl)
    }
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
      if (cat === 'proxy') return 3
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

  // 动漫只优先跑动漫+在线影院（及已开代理站），避免白跑韩剧/港剧站；非动漫跳过纯动漫专站
  const filtered = active.filter((r) => {
    const cat = r.requiresProxy ? 'proxy' : r.category || 'cinema'
    if (isAnime) return cat === 'anime' || cat === 'cinema' || cat === 'proxy'
    if (cat === 'anime' && hint.trim().length > 0 && !isAnime) return false
    return true
  })

  const chosen = filtered.length > 0 ? filtered : active
  return [...chosen].sort((a, b) => {
    const pd = priority(a) - priority(b)
    if (pd !== 0) return pd
    return (a.latencyMs || 5000) - (b.latencyMs || 5000)
  })
}

export class WebRuleEngine {
  private resolveUrl(raw: string, base: string): string {
    try {
      return new URL(raw, base).toString()
    } catch {
      return raw
    }
  }

  private async fetchHtml(
    url: string,
    rule: WebSiteRule,
    timeout = 8500,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<string> {
    const cfg: AxiosRequestConfig = {
      timeout,
      responseType: 'text',
      proxy: false,
      headers: {
        'User-Agent': UA,
        Referer: rule.baseUrl,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(rule.headers || {})
      }
    }

    if (rule.requiresProxy && proxyUrl && proxyResolver) {
      const agent = proxyResolver.getAgent(proxyUrl)
      cfg.httpsAgent = agent
      cfg.httpAgent = agent
    } else {
      cfg.httpAgent = keepAliveHttpAgent
      cfg.httpsAgent = looseAgent
    }

    const res = await axios.get<string>(url, cfg)
    return String(res.data || '')
  }

  parseSearchHtml(html: string, rule: WebSiteRule, latencyMs: number): WebSearchHit[] {
    const $ = cheerio.load(html)
    const hits: WebSearchHit[] = []
    const seen = new Set<string>()

    $(rule.searchItemSelector).each((_, el) => {
      const node = $(el)
      const titleEl =
        rule.searchTitleSelector === ':self' ? node : node.find(rule.searchTitleSelector).first()
      const linkEl =
        rule.searchLinkSelector === ':self' ? node : node.find(rule.searchLinkSelector).first()

      const title = (
        titleEl.attr('title') ||
        titleEl.text() ||
        linkEl.attr('title') ||
        linkEl.text() ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
      const href = linkEl.attr('href') || node.attr('href') || ''
      if (!title || !href || href.startsWith('#') || href.startsWith('javascript')) return

      const detailUrl = this.resolveUrl(href, rule.baseUrl)
      if (seen.has(detailUrl)) return
      seen.add(detailUrl)

      let poster = ''
      if (rule.searchPosterSelector) {
        const img = node.find(rule.searchPosterSelector).first()
        const rawSrc = img.attr('data-original') || img.attr('data-src') || img.attr('src') || ''
        if (rawSrc) poster = this.resolveUrl(rawSrc, rule.baseUrl)
      }

      let remarks = ''
      if (rule.searchRemarksSelector) {
        remarks = node.find(rule.searchRemarksSelector).first().text().replace(/\s+/g, ' ').trim()
      }

      hits.push({
        ruleId: rule.id,
        ruleName: rule.name,
        title,
        detailUrl,
        poster,
        remarks,
        latencyMs,
        qualityHint: rule.qualityHint
      })
    })

    return hits
  }

  parseDetailHtml(html: string, rule: WebSiteRule, detailUrl: string, latencyMs: number): SourceLine[] {
    const $ = cheerio.load(html)
    const lines: SourceLine[] = []

    const extractEpisodes = (root: cheerio.Cheerio<any>): EpisodeItem[] => {
      const eps: EpisodeItem[] = []
      const seenUrl = new Set<string>()
      root.find(rule.episodeItemSelector).each((_, el) => {
        const a = $(el)
        const href = a.attr('href') || ''
        const name = a.text().replace(/\s+/g, ' ').trim()
        if (!href || !name || href.startsWith('#') || href.startsWith('javascript')) return
        if (/立即播放|开始播放|收藏|报错|下载/.test(name)) return
        const abs = this.resolveUrl(href, detailUrl)
        if (seenUrl.has(abs)) return
        seenUrl.add(abs)
        eps.push({
          name,
          url: abs,
          index: eps.length,
          needsSniff: rule.needsSniff,
          referer: detailUrl
        })
      })
      return eps
    }

    const cat: WebRuleCategory = rule.requiresProxy ? 'proxy' : rule.category || 'cinema'

    if (rule.episodeGroupSelector) {
      const groupNames: string[] = []
      if (rule.episodeGroupNameSelector) {
        $(rule.episodeGroupNameSelector).each((_, el) => {
          const n = $(el).text().replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim()
          if (n) groupNames.push(n)
        })
      }

      $(rule.episodeGroupSelector).each((idx, el) => {
        const episodes = extractEpisodes($(el))
        if (episodes.length === 0) return
        const gName = groupNames[idx] || `线路${idx + 1}`
        lines.push({
          sourceId: rule.id,
          sourceName: `${rule.name} · ${gName}`,
          vodId: detailUrl,
          playFrom: gName,
          episodes,
          latencyMs,
          kind: 'web',
          category: cat,
          qualityLabel: rule.qualityHint || '网页高清',
          needsSniff: rule.needsSniff,
          requiresProxy: Boolean(rule.requiresProxy),
          referer: detailUrl
        })
      })
    }

    if (lines.length === 0) {
      const episodes = extractEpisodes($.root())
      if (episodes.length > 0) {
        lines.push({
          sourceId: rule.id,
          sourceName: `${rule.name} (网页源)`,
          vodId: detailUrl,
          playFrom: 'web',
          episodes,
          latencyMs,
          kind: 'web',
          category: cat,
          qualityLabel: rule.qualityHint || '网页高清',
          needsSniff: rule.needsSniff,
          requiresProxy: Boolean(rule.requiresProxy),
          referer: detailUrl
        })
      }
    }

    return lines.slice(0, 2)
  }

  private parseSearchHtmlXPath(html: string, rule: WebSiteRule, latencyMs: number): WebSearchHit[] {
    const doc = parseHtmlToXmlDoc(html)
    if (!doc) return []
    const listNodes = selectXPathNodes(rule.searchItemSelector, doc as unknown as Node)
    const nameExpr = normalizeRelativeXPath(rule.searchTitleSelector || './/a')
    const linkExpr = normalizeRelativeXPath(rule.searchLinkSelector || './/a')
    const hits: WebSearchHit[] = []
    const seen = new Set<string>()

    for (const itemNode of listNodes) {
      const nameNodes = selectXPathNodes(nameExpr, itemNode)
      const linkNodes = selectXPathNodes(linkExpr, itemNode)
      const nameNode = nameNodes[0]
      const linkNode = linkNodes[0] || itemNode
      const title = (nodeAttr(nameNode, 'title') || nodeText(nameNode) || nodeAttr(linkNode, 'title') || nodeText(linkNode)).trim()
      const href = nodeAttr(linkNode, 'href') || nodeAttr(itemNode, 'href')
      if (!title || !href || href.startsWith('#') || href.startsWith('javascript')) continue
      const detailUrl = this.resolveUrl(href, rule.baseUrl)
      if (seen.has(detailUrl)) continue
      seen.add(detailUrl)
      hits.push({
        ruleId: rule.id,
        ruleName: rule.name,
        title,
        detailUrl,
        poster: '',
        remarks: '',
        latencyMs,
        qualityHint: rule.qualityHint
      })
    }
    return hits
  }

  private parseDetailHtmlXPath(
    html: string,
    rule: WebSiteRule,
    detailUrl: string,
    latencyMs: number
  ): SourceLine[] {
    const doc = parseHtmlToXmlDoc(html)
    if (!doc) return []
    const cat: WebRuleCategory = rule.requiresProxy ? 'proxy' : rule.category || 'anime'
    const roadExpr = (rule.episodeGroupSelector || '').trim()
    const epExprRaw = (rule.episodeItemSelector || '').trim()
    const lines: SourceLine[] = []

    const extractFromRoad = (roadNode: Node, useRootExpr: boolean): EpisodeItem[] => {
      const expr = useRootExpr ? epExprRaw : normalizeRelativeXPath(epExprRaw)
      const epNodes = selectXPathNodes(expr, roadNode)
      const eps: EpisodeItem[] = []
      const seen = new Set<string>()
      for (const n of epNodes) {
        const href = nodeAttr(n, 'href')
        const name = (nodeText(n) || nodeAttr(n, 'title')).trim()
        if (!href || !name || href.startsWith('#') || href.startsWith('javascript')) continue
        if (/立即播放|开始播放|收藏|报错|下载/.test(name)) continue
        const abs = this.resolveUrl(href, detailUrl)
        if (seen.has(abs)) continue
        seen.add(abs)
        eps.push({
          name,
          url: abs,
          index: eps.length,
          needsSniff: rule.needsSniff,
          referer: rule.referer || detailUrl
        })
      }
      return eps
    }

    if (roadExpr && roadExpr !== '//') {
      const roadNodes = selectXPathNodes(roadExpr, doc as unknown as Node)
      roadNodes.forEach((roadNode, idx) => {
        const episodes = extractFromRoad(roadNode, false)
        if (episodes.length === 0) return
        const gName = `线路${idx + 1}`
        lines.push({
          sourceId: rule.id,
          sourceName: `${rule.name} · ${gName}`,
          vodId: detailUrl,
          playFrom: gName,
          episodes,
          latencyMs,
          kind: 'web',
          category: cat,
          qualityLabel: rule.qualityHint || '高清番剧源',
          needsSniff: rule.needsSniff,
          requiresProxy: Boolean(rule.requiresProxy),
          referer: rule.referer || detailUrl
        })
      })
    }

    if (lines.length === 0 && epExprRaw) {
      const episodes = extractFromRoad(doc as unknown as Node, true)
      if (episodes.length > 0) {
        lines.push({
          sourceId: rule.id,
          sourceName: `${rule.name} · 线路1`,
          vodId: detailUrl,
          playFrom: '线路1',
          episodes,
          latencyMs,
          kind: 'web',
          category: cat,
          qualityLabel: rule.qualityHint || '高清番剧源',
          needsSniff: rule.needsSniff,
          requiresProxy: Boolean(rule.requiresProxy),
          referer: rule.referer || detailUrl
        })
      }
    }

    return lines.slice(0, 3)
  }

  private async executeKazumiApiRequest(
    req: KazumiApiRequestConfig,
    rule: WebSiteRule,
    vars: Record<string, string>,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<unknown> {
    const method = String(req.method || 'GET').toUpperCase()
    const url = String(replaceTemplateValue(req.url, vars))
    const headers: Record<string, string> = {
      'User-Agent': rule.userAgent || UA,
      Accept: 'application/json, text/plain, */*',
      ...(req.bodyType === 'json' ? { 'Content-Type': 'application/json' } : {}),
      ...(rule.referer ? { Referer: rule.referer } : {}),
      ...((replaceTemplateValue(req.headers || {}, vars) as Record<string, string>) || {})
    }
    const params = req.query
      ? (replaceTemplateValue(req.query, vars) as Record<string, unknown>)
      : undefined
    const data = req.body !== undefined ? replaceTemplateValue(req.body, vars) : undefined

    const baseCfg: AxiosRequestConfig = {
      method,
      url,
      headers,
      params,
      data,
      timeout: 8500,
      proxy: false,
      httpAgent: keepAliveHttpAgent,
      httpsAgent: looseAgent
    }

    try {
      const res = await axios.request(baseCfg)
      return res.data
    } catch (directErr) {
      if (proxyUrl && proxyResolver) {
        const agent = proxyResolver.getAgent(proxyUrl)
        const res = await axios.request({ ...baseCfg, httpsAgent: agent, httpAgent: agent })
        return res.data
      }
      throw directErr
    }
  }

  private async fetchHtmlWithKazumiFallback(
    url: string,
    rule: WebSiteRule,
    timeoutMs: number,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<string> {
    try {
      return await this.fetchHtml(url, rule, timeoutMs, proxyUrl, proxyResolver)
    } catch (err) {
      // 国内源优先直连；仅当 Kazumi 源直连超时/被阻断且本机已有系统代理时自动回退代理
      if (rule.ruleFormat === 'kazumi' && !rule.requiresProxy && proxyUrl && proxyResolver) {
        return await this.fetchHtml(url, { ...rule, requiresProxy: true }, timeoutMs, proxyUrl, proxyResolver)
      }
      throw err
    }
  }

  async searchByRule(
    rule: WebSiteRule,
    keyword: string,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<WebSearchHit[]> {
    const kw = keyword.trim()
    const t0 = Date.now()

    if (rule.searchMode === 'api' && rule.searchApiConfig) {
      const cfg = rule.searchApiConfig
      const raw = await this.executeKazumiApiRequest(
        cfg.request,
        rule,
        { '@keyword': kw, '{keyword}': kw },
        proxyUrl,
        proxyResolver
      )
      const items = evalJsonPath(raw, cfg.listPath)
      const hits: WebSearchHit[] = []
      const seen = new Set<string>()
      for (const item of items) {
        const title = String(evalJsonPath(item, cfg.namePath)[0] ?? '').trim()
        const sourceId = String(evalJsonPath(item, cfg.sourcePath)[0] ?? '').trim()
        if (!title || !sourceId) continue
        const detailUrl = `kazumi-api://${sourceId}`
        if (seen.has(detailUrl)) continue
        seen.add(detailUrl)
        hits.push({
          ruleId: rule.id,
          ruleName: rule.name,
          title,
          detailUrl,
          poster: '',
          remarks: '',
          latencyMs: Date.now() - t0,
          qualityHint: rule.qualityHint
        })
      }
      return hits
    }

    const encodedKw = encodeURIComponent(kw)
    const url = rule.searchUrl.replace(/@keyword|\{keyword\}/g, encodedKw)
    const html = await this.fetchHtmlWithKazumiFallback(url, rule, 8500, proxyUrl, proxyResolver)
    const latencyMs = Date.now() - t0
    if (rule.searchMode === 'xpath' || rule.searchItemSelector.trim().startsWith('//')) {
      return this.parseSearchHtmlXPath(html, rule, latencyMs)
    }
    return this.parseSearchHtml(html, rule, latencyMs)
  }

  async fetchLinesForHit(
    rule: WebSiteRule,
    hit: WebSearchHit,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<SourceLine[]> {
    if (rule.chapterMode === 'api' && rule.chapterApiConfig) {
      const cfg = rule.chapterApiConfig
      const sourceId = hit.detailUrl.replace(/^kazumi-api:\/\//, '')
      const raw = await this.executeKazumiApiRequest(
        cfg.request,
        rule,
        { '@source': sourceId },
        proxyUrl,
        proxyResolver
      )
      const roads = evalJsonPath(raw, cfg.roadsPath)
      const cat: WebRuleCategory = rule.requiresProxy ? 'proxy' : rule.category || 'anime'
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
            playUrl = String(
              replaceTemplateValue(cfg.episodePage.url, {
                '@source': sourceId,
                '@episodeUrl': epUrlVal
              })
            )
            if (cfg.episodePage.query && Object.keys(cfg.episodePage.query).length > 0) {
              const u = new URL(playUrl)
              const q = replaceTemplateValue(cfg.episodePage.query, {
                '@source': sourceId,
                '@episodeUrl': epUrlVal
              }) as Record<string, unknown>
              for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v))
              playUrl = u.href
            }
          } else if (!/^https?:\/\//i.test(playUrl)) {
            playUrl = this.resolveUrl(playUrl, rule.baseUrl)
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
            latencyMs: hit.latencyMs,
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

    const html = await this.fetchHtmlWithKazumiFallback(hit.detailUrl, rule, 8500, proxyUrl, proxyResolver)
    if (
      rule.chapterMode === 'xpath' ||
      (rule.episodeGroupSelector || '').trim().startsWith('//') ||
      rule.episodeItemSelector.trim().startsWith('//') ||
      rule.episodeItemSelector.trim().startsWith('/self::')
    ) {
      return this.parseDetailHtmlXPath(html, rule, hit.detailUrl, hit.latencyMs)
    }
    return this.parseDetailHtml(html, rule, hit.detailUrl, hit.latencyMs)
  }

  async testRule(
    rule: WebSiteRule,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<WebSiteRule> {
    const sampleKeywords = rule.category === 'anime' ? ['海贼王', '凡人修仙传'] : ['狂飙']
    const t0 = Date.now()
    try {
      let ok = false
      for (const kw of sampleKeywords) {
        const hits = await this.searchByRule(rule, kw, proxyUrl, proxyResolver)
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
      return {
        ...rule,
        status: 'error',
        latencyMs: Date.now() - t0,
        lastCheckedAt: Date.now()
      }
    }
  }

  /**
   * 受控并发池（默认最多 6 路并发 + 单站 8.5s 熔断）按影片类型智能聚合网页规则线路
   */
  async resolveLinesForTitle(
    title: string,
    allRules: WebSiteRule[],
    ctx: WebResolveContext
  ): Promise<SourceLine[]> {
    const selected = selectRulesForMedia(allRules, ctx)
    if (selected.length === 0) return []

    const targetNorm = normalizeTitle(title)
    const concurrency = Math.max(1, Math.min(8, ctx.maxConcurrency || 6))
    const collected: SourceLine[] = []
    let cursor = 0

    const worker = async () => {
      while (cursor < selected.length) {
        const rule = selected[cursor++]
        try {
          const hits = await this.searchByRule(rule, title, ctx.proxyUrl, ctx.proxyResolver)
          if (hits.length === 0) continue
          const best =
            hits.find((h) => normalizeTitle(h.title) === targetNorm) ||
            hits.find(
              (h) =>
                normalizeTitle(h.title).includes(targetNorm) ||
                targetNorm.includes(normalizeTitle(h.title))
            )
          if (!best) continue
          const lines = await this.fetchLinesForHit(rule, best, ctx.proxyUrl, ctx.proxyResolver)
          if (lines.length > 0) {
            collected.push(...lines)
            ctx.onChunk?.(lines)
          }
        } catch {
          // 单站失败静默熔断，不影响其他站点
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, selected.length) }, () => worker())
    )

    return collected.sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
  }

  /**
   * 聚合搜索页专用：并发检索已启用的网页/番剧规则，过滤无关结果并解析可播放线路，通过 onHit 实时流式回传
   */
  async searchAllWebRules(
    query: string,
    allRules: WebSiteRule[],
    ctx: {
      showProxySources: boolean
      proxyUrl?: string
      proxyResolver?: SystemProxyResolver
      maxConcurrency?: number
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
    // 优先检索近期测活成功（绿灯）或番剧类规则，显著缩短首屏出图时间
    activeRules.sort((a, b) => {
      const aOk = a.status === 'ok' ? 0 : a.status === 'error' ? 2 : 1
      const bOk = b.status === 'ok' ? 0 : b.status === 'error' ? 2 : 1
      if (aOk !== bOk) return aOk - bOk
      return (a.latencyMs || 5000) - (b.latencyMs || 5000)
    })

    const total = activeRules.length
    if (total === 0) return

    const concurrency = Math.max(1, Math.min(8, ctx.maxConcurrency || 6))
    let cursor = 0
    let done = 0

    const worker = async () => {
      while (cursor < activeRules.length) {
        const rule = activeRules[cursor++]
        try {
          const hits = await this.searchByRule(rule, query, ctx.proxyUrl, ctx.proxyResolver)
          const relevant = hits
            .filter((h) => isTitleRelevantToQuery(h.title, query))
            .slice(0, 3)

          for (const hit of relevant) {
            try {
              const lines = await this.fetchLinesForHit(rule, hit, ctx.proxyUrl, ctx.proxyResolver)
              if (lines.length === 0) continue
              ctx.onHit?.({
                title: hit.title,
                poster: hit.poster || '',
                remarks: hit.remarks || rule.qualityHint || '',
                typeName: rule.category === 'anime' ? '动漫番剧' : '在线影视',
                lines
              })
            } catch {
              // 单条详情抓取失败跳过
            }
          }
        } catch {
          // 单站熔断跳过
        } finally {
          done++
          ctx.onProgress?.(done, total)
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()))
  }

  /**
   * 针对单个网址自动探测搜索入口、列表选择器与详情页选集结构，生成可直接启用的 WebSiteRule
   */
  async probeSiteRule(
    input: { name?: string; url: string; category?: WebRuleCategory },
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<WebRuleProbeResult> {
    const rawUrl = String(input.url || '').trim()
    const category: WebRuleCategory = input.category || 'anime'
    const fallbackName = String(input.name || '').trim()
    const t0 = Date.now()

    let parsedUrl: URL
    try {
      parsedUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`)
    } catch {
      return {
        name: fallbackName || rawUrl,
        inputUrl: rawUrl,
        ok: false,
        status: 'unreachable',
        reason: '网址格式无效',
        latencyMs: 0
      }
    }

    const tempRule: WebSiteRule = {
      id: 'probe_tmp',
      name: fallbackName || parsedUrl.hostname,
      category,
      requiresProxy: false,
      baseUrl: parsedUrl.origin,
      enabled: true,
      searchUrl: parsedUrl.origin,
      searchItemSelector: 'a',
      searchTitleSelector: 'a',
      searchLinkSelector: 'a',
      episodeItemSelector: 'a',
      needsSniff: true
    }

    let homeHtml = ''
    let finalOrigin = parsedUrl.origin
    try {
      const cfg: AxiosRequestConfig = {
        timeout: 9000,
        maxRedirects: 5,
        httpsAgent: looseAgent,
        responseType: 'text',
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Referer: `${parsedUrl.origin}/`
        }
      }
      const res = await axios.get<string>(parsedUrl.href, cfg)
      homeHtml = typeof res.data === 'string' ? res.data : ''
      const resUrl = (res.request as { res?: { responseUrl?: string } } | undefined)?.res?.responseUrl
      if (resUrl) {
        try {
          finalOrigin = new URL(resUrl).origin
        } catch {
          // keep original
        }
      }
    } catch (err) {
      return {
        name: fallbackName || parsedUrl.hostname,
        inputUrl: rawUrl,
        ok: false,
        status: 'unreachable',
        reason: `无法直连（${(err as Error)?.message?.slice(0, 48) || '超时或被拦截'}）`,
        latencyMs: Date.now() - t0
      }
    }

    const homeLatency = Date.now() - t0
    if (/cloudflare|cf-browser-verification|Just a moment|Attention Required/i.test(homeHtml)) {
      return {
        name: fallbackName || parsedUrl.hostname,
        inputUrl: rawUrl,
        finalUrl: finalOrigin,
        ok: false,
        status: 'cloudflare',
        reason: '检测到 Cloudflare 人机盾拦截',
        latencyMs: homeLatency
      }
    }

    const $home = cheerio.load(homeHtml)
    const pageTitle = $home('title').text().trim().split(/[-_|—–]/)[0]?.trim() || ''
    const siteName = fallbackName || pageTitle || parsedUrl.hostname

    // 1. 收集搜索 URL 候选（优先首页表单，再补常见苹果CMS/动漫站路径）
    const searchTemplates: string[] = []
    $home('form').each((_, el) => {
      const action = ($home(el).attr('action') || '').trim()
      const inputs: string[] = []
      $home(el)
        .find('input[name]')
        .each((__, inp) => {
          const n = ($home(inp).attr('name') || '').trim()
          const t = ($home(inp).attr('type') || 'text').toLowerCase()
          if (n && t !== 'hidden' && t !== 'submit') inputs.push(n)
        })
      const param = inputs.find((n) => /wd|q|key|search|s|kw/i.test(n)) || inputs[0]
      if (action && param) {
        try {
          const full = new URL(action, `${finalOrigin}/`).href
          searchTemplates.push(
            full.includes('?') ? `${full}&${param}={keyword}` : `${full}?${param}={keyword}`
          )
        } catch {
          // ignore
        }
      }
    })

    searchTemplates.push(
      `${finalOrigin}/vodsearch/-------------.html?wd={keyword}`,
      `${finalOrigin}/search/-------------.html?wd={keyword}`,
      `${finalOrigin}/index.php/vod/search.html?wd={keyword}`,
      `${finalOrigin}/search.html?wd={keyword}`,
      `${finalOrigin}/search?wd={keyword}`,
      `${finalOrigin}/vch/.html?wd={keyword}`,
      `${finalOrigin}/search/{keyword}----------1---.html`,
      `${finalOrigin}/vodsearch/{keyword}-------------.html`
    )
    const uniqueTemplates = Array.from(new Set(searchTemplates))

    const searchPresets = [
      {
        searchItemSelector: '.module-card-item',
        searchTitleSelector: '.module-card-item-title a',
        searchLinkSelector: '.module-card-item-title a',
        searchPosterSelector: '.module-item-pic img',
        searchRemarksSelector: '.module-item-note'
      },
      {
        searchItemSelector: '.hl-list-item, .hl-item-div',
        searchTitleSelector: '.hl-item-title a, a[title]',
        searchLinkSelector: '.hl-item-title a, a[href]',
        searchPosterSelector: '.hl-item-thumb',
        searchRemarksSelector: '.hl-pic-text'
      },
      {
        searchItemSelector: '.stui-vodlist__media li',
        searchTitleSelector: '.title a, h3 a',
        searchLinkSelector: '.title a, h3 a',
        searchPosterSelector: '.stui-vodlist__thumb',
        searchRemarksSelector: '.pic-text'
      },
      {
        searchItemSelector: '.myui-vodlist__media li',
        searchTitleSelector: '.title a, h4 a',
        searchLinkSelector: '.title a, h4 a',
        searchPosterSelector: '.myui-vodlist__thumb',
        searchRemarksSelector: '.pic-text'
      },
      {
        searchItemSelector:
          '.searchlist_item, .vodlist_item, .pack-ykpack, .movie-item, .video-img-box, .list-item, .item',
        searchTitleSelector: 'h4 a, h3 a, .title a, .name a, a[title]',
        searchLinkSelector: 'h4 a, h3 a, .title a, .name a, a[href]',
        searchPosterSelector: 'img',
        searchRemarksSelector: '.pic_text, .pack-prb, .remarks, .note'
      }
    ]

    const detailPresets = [
      {
        episodeGroupSelector: '.module-play-list',
        episodeGroupNameSelector: '.module-tab-item',
        episodeItemSelector: 'a.module-play-list-link'
      },
      {
        episodeGroupSelector: '.hl-plays-list',
        episodeGroupNameSelector: '.hl-plays-from a',
        episodeItemSelector: 'li a'
      },
      {
        episodeGroupSelector: '.stui-content__playlist',
        episodeGroupNameSelector: '.stui-pannel__head h3, .nav-tabs li a',
        episodeItemSelector: 'li a'
      },
      {
        episodeGroupSelector: '.content_playlist',
        episodeGroupNameSelector: '.play_source_tab a',
        episodeItemSelector: 'li a'
      },
      {
        episodeGroupSelector: '.myui-content__list',
        episodeGroupNameSelector: '.nav-tabs li a',
        episodeItemSelector: 'li a'
      },
      {
        episodeItemSelector:
          'a[href*="/vodplay/"], a[href*="/play/"], a[href*="/watch/"], a[href*="/ep/"], a[href*="play-"]'
      }
    ]

    const sampleKeywords = category === 'anime' ? ['凡人修仙传', '海贼王'] : ['狂飙', '庆余年']
    let sawCaptcha = false
    let matchedSearchUrl = ''
    let matchedSearchPreset: (typeof searchPresets)[number] | null = null
    let matchedHits: WebSearchHit[] = []

    for (const tpl of uniqueTemplates) {
      for (const kw of sampleKeywords) {
        const testUrl = tpl.replace('{keyword}', encodeURIComponent(kw))
        let html = ''
        try {
          html = await this.fetchHtml(
            testUrl,
            { ...tempRule, baseUrl: finalOrigin },
            7500,
            proxyUrl,
            proxyResolver
          )
        } catch {
          continue
        }
        if (!html) continue

        for (const preset of searchPresets) {
          const candRule: WebSiteRule = {
            ...tempRule,
            baseUrl: finalOrigin,
            searchUrl: tpl,
            ...preset
          }
          const hits = this.parseSearchHtml(html, candRule, homeLatency)
          if (hits.length > 0) {
            matchedSearchUrl = tpl
            matchedSearchPreset = preset
            matchedHits = hits
            break
          }
        }
        if (matchedHits.length > 0) break

        if (/请输入验证码|安全验证|滑块验证|人机验证|verify_code|mac_verify/i.test(html)) {
          sawCaptcha = true
        }
      }
      if (matchedHits.length > 0) break
    }

    if (matchedHits.length === 0 || !matchedSearchPreset) {
      return {
        name: siteName,
        inputUrl: rawUrl,
        finalUrl: finalOrigin,
        ok: false,
        status: sawCaptcha ? 'captcha' : 'no_match',
        reason: sawCaptcha
          ? '搜索接口触发验证码/人机验证，无法稳定自动抓取'
          : '未识别到有效搜索接口或结果列表（可能为纯前端渲染或结构特殊）',
        latencyMs: Date.now() - t0
      }
    }

    // 2. 探测详情页选集选择器
    let detailHtml = ''
    const firstHit = matchedHits[0]
    try {
      detailHtml = await this.fetchHtml(
        firstHit.detailUrl,
        { ...tempRule, baseUrl: finalOrigin },
        8000,
        proxyUrl,
        proxyResolver
      )
    } catch {
      return {
        name: siteName,
        inputUrl: rawUrl,
        finalUrl: finalOrigin,
        ok: false,
        status: 'no_episodes',
        reason: '搜索成功但详情页无法打开',
        latencyMs: Date.now() - t0,
        hitCount: matchedHits.length
      }
    }

    let bestDetailPreset: (typeof detailPresets)[number] | null = null
    let bestEpisodeCount = 0

    for (const dp of detailPresets) {
      const candRule: WebSiteRule = {
        ...tempRule,
        baseUrl: finalOrigin,
        searchUrl: matchedSearchUrl,
        ...matchedSearchPreset,
        ...dp
      }
      const lines = this.parseDetailHtml(detailHtml, candRule, firstHit.detailUrl, homeLatency)
      const epCount = lines.reduce((sum, l) => sum + l.episodes.length, 0)
      if (epCount > bestEpisodeCount) {
        bestEpisodeCount = epCount
        bestDetailPreset = dp
      }
    }

    if (!bestDetailPreset || bestEpisodeCount === 0) {
      return {
        name: siteName,
        inputUrl: rawUrl,
        finalUrl: finalOrigin,
        ok: false,
        status: 'no_episodes',
        reason: '搜索成功但详情页未提取到选集播放链接',
        latencyMs: Date.now() - t0,
        hitCount: matchedHits.length
      }
    }

    const idHash = crypto.createHash('sha1').update(finalOrigin).digest('hex').slice(0, 10)
    const qualityHint =
      category === 'anime' ? '高清番剧源' : category === 'featured' ? '高清特色源' : '高清网页源'

    const finalRule: WebSiteRule = {
      id: `web_${idHash}`,
      name: siteName,
      category,
      requiresProxy: false,
      baseUrl: finalOrigin,
      enabled: true,
      searchUrl: matchedSearchUrl,
      ...matchedSearchPreset,
      ...bestDetailPreset,
      needsSniff: true,
      qualityHint,
      latencyMs: homeLatency,
      status: 'ok',
      lastCheckedAt: Date.now()
    }

    return {
      name: siteName,
      inputUrl: rawUrl,
      finalUrl: finalOrigin,
      ok: true,
      status: 'ok',
      reason: `直连通过（搜索 ${matchedHits.length} 条 · 选集 ${bestEpisodeCount} 集）`,
      latencyMs: homeLatency,
      hitCount: matchedHits.length,
      episodeCount: bestEpisodeCount,
      rule: finalRule
    }
  }

  /**
   * 批量探测多行文本中的站点（支持 "名称：网址" / "名称,网址" / 纯网址）
   */
  async probeSitesBatch(
    rawText: string,
    defaultCategory: WebRuleCategory,
    existingBaseUrls: Set<string>,
    proxyUrl?: string,
    proxyResolver?: SystemProxyResolver
  ): Promise<WebRuleProbeResult[]> {
    const entries = parseProbeInputLines(rawText)
    if (entries.length === 0) return []

    const results: WebRuleProbeResult[] = new Array(entries.length)
    let cursor = 0
    const concurrency = Math.min(4, entries.length)

    const worker = async () => {
      while (cursor < entries.length) {
        const i = cursor++
        const item = entries[i]
        try {
          const normalizedOrigin = new URL(
            /^https?:\/\//i.test(item.url) ? item.url : `https://${item.url}`
          ).origin
          if (existingBaseUrls.has(normalizedOrigin)) {
            results[i] = {
              name: item.name || normalizedOrigin,
              inputUrl: item.url,
              finalUrl: normalizedOrigin,
              ok: false,
              status: 'duplicate',
              reason: '该站点已存在于片源列表中，已自动跳过',
              latencyMs: 0
            }
            continue
          }
        } catch {
          // let probeSiteRule return formatted error
        }

        results[i] = await this.probeSiteRule(
          { name: item.name, url: item.url, category: defaultCategory },
          proxyUrl,
          proxyResolver
        )
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()))
    return results
  }
}

export function parseProbeInputLines(rawText: string): Array<{ name: string; url: string }> {
  const out: Array<{ name: string; url: string }> = []
  const seen = new Set<string>()
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  for (const line of lines) {
    const urlMatch = line.match(/https?:\/\/[^\s,，]+/i)
    if (!urlMatch) continue
    const url = urlMatch[0].replace(/[。；;，,]+$/, '')
    const namePart = line
      .slice(0, urlMatch.index)
      .replace(/[:：,，=\-—\s]+$/, '')
      .replace(/^[-*•\d.\s]+/, '')
      .trim()
    const key = url.replace(/\/+$/, '').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name: namePart, url })
  }
  return out
}

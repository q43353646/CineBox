import type {
  ComicCategoryTab,
  ComicChapter,
  ComicDetail,
  ComicImagePage,
  ComicRegionChannel,
  ComicSourceMeta,
  ComicSummary
} from '../../shared/types'
import {
  VeneraConvert,
  decodeBase64Bytes,
  decodeObfuscatedImageArray,
  encodeBase64Bytes,
  hexToBytes,
  unpackDeanEdwardsPacker
} from './cryptoCompat'
import {
  CloudflareChallengeError,
  VeneraHtmlDocument,
  isCloudflareBlocked,
  type ComicRuntimeTransport
} from './veneraRuntime'

export interface ComicAdapterContext {
  baseUrl: string
  transport: ComicRuntimeTransport
  requiresProxy: boolean
}

export interface ComicFilterRequest {
  region?: ComicRegionChannel
  genre?: string
  status?: 'all' | 'serial' | 'completed'
  sort?: 'hot' | 'latest'
  categoryId?: string
  page: number
}

export interface BuiltinComicAdapter {
  meta: Omit<ComicSourceMeta, 'enabled' | 'order' | 'customBaseUrl' | 'status' | 'latencyMs' | 'lastCheckedAt' | 'lastError'>
  categories: ComicCategoryTab[]
  loadCategory(req: ComicFilterRequest, ctx: ComicAdapterContext): Promise<{ items: ComicSummary[]; hasMore: boolean }>
  search(keyword: string, page: number, ctx: ComicAdapterContext): Promise<{ items: ComicSummary[]; hasMore: boolean }>
  loadDetail(comicId: string, ctx: ComicAdapterContext): Promise<ComicDetail>
  loadChapterImages(
    comicId: string,
    chapterId: string,
    ctx: ComicAdapterContext,
    extra?: Record<string, string>
  ): Promise<ComicImagePage[]>
}

function fixUrl(raw: string | undefined | null, baseUrl: string): string {
  const s = String(raw || '').trim()
  if (!s || s.startsWith('data:')) return ''
  if (s.startsWith('http://') || s.startsWith('https://')) return s
  if (s.startsWith('//')) return `https:${s}`
  const cleanBase = baseUrl.replace(/\/+$/, '')
  return `${cleanBase}${s.startsWith('/') ? s : `/${s}`}`
}

async function fetchText(
  url: string,
  ctx: ComicAdapterContext,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}
): Promise<string> {
  const res = await ctx.transport.httpRequest({
    url,
    method: opts.method || 'GET',
    headers: opts.headers,
    body: opts.body,
    timeoutMs: opts.timeoutMs || 14000,
    requiresProxy: ctx.requiresProxy
  })
  if (isCloudflareBlocked(res.status, res.text)) {
    throw new CloudflareChallengeError(url)
  }
  if (res.status < 200 || res.status >= 400) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.text
}

function dedupeSummaries(list: ComicSummary[]): ComicSummary[] {
  const seen = new Set<string>()
  const out: ComicSummary[] = []
  for (const item of list) {
    if (!item.id || !item.title || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

// =========================================================================
// 1. 包子漫画 (App V2 直连 — 国漫 / 日漫 / 韩漫全覆盖 + 原图替换)
// =========================================================================
const BAOZI_HEADERS = {
  referer: 'https://app.baozimh.com/',
  'app-id': 'com.taoymall.taohuatan.bzmh',
  'app-version': '1.0.31',
  'user-agent': 'baozimh_android/1.0.31/cn/adset',
  'device-code': '182cf1cb355112c5200b44f29bee5566',
  'device-id': 'RKQ1.200826.005'
}
const BAOZI_GENRE_MAP: Record<string, string> = {
  全部: 'all', 恋爱: 'lianai', 纯爱: 'chunai', 古风: 'gufeng', 异能: 'yineng',
  悬疑: 'xuanyi', 剧情: 'juqing', 科幻: 'kehuan', 奇幻: 'qihuan', 玄幻: 'xuanhuan',
  穿越: 'chuanyue', 冒险: 'mouxian', 推理: 'tuili', 武侠: 'wuxia', 格斗: 'gedou',
  战争: 'zhanzheng', 热血: 'rexie', 搞笑: 'gaoxiao', 大女主: 'danuzhu', 都市: 'dushi',
  总裁: 'zongcai', 日常: 'richang', 少年: 'shaonian'
}

const baoziAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'baozimh',
    name: '包子漫画',
    description: '国内直连 App V2 线路，国漫/日漫/韩漫极全，自动切换高清原图',
    defaultBaseUrl: 'https://appcn2.bzmgapp.com',
    regions: ['cn', 'jp', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'all', name: '全部', param: 'type=all&region=all&state=all' },
    { id: 'cn', name: '国漫', param: 'type=all&region=cn&state=all' },
    { id: 'jp', name: '日漫', param: 'type=all&region=jp&state=all' },
    { id: 'kr', name: '韩漫', param: 'type=all&region=kr&state=all' },
    { id: 'serial', name: '连载中', param: 'type=all&region=all&state=serial' },
    { id: 'pub', name: '已完结', param: 'type=all&region=all&state=pub' },
    { id: 'rexie', name: '热血', param: 'type=rexie&region=all&state=all' },
    { id: 'xuanhuan', name: '玄幻', param: 'type=xuanhuan&region=all&state=all' },
    { id: 'dushi', name: '都市', param: 'type=dushi&region=all&state=all' },
    { id: 'lianai', name: '恋爱', param: 'type=lianai&region=all&state=all' },
    { id: 'qihuan', name: '奇幻', param: 'type=qihuan&region=all&state=all' },
    { id: 'chuanyue', name: '穿越', param: 'type=chuanyue&region=all&state=all' },
    { id: 'gufeng', name: '古风', param: 'type=gufeng&region=all&state=all' },
    { id: 'gaoxiao', name: '搞笑', param: 'type=gaoxiao&region=all&state=all' },
    { id: 'xuanyi', name: '悬疑', param: 'type=xuanyi&region=all&state=all' },
    { id: 'mouxian', name: '冒险', param: 'type=mouxian&region=all&state=all' },
    { id: 'kehuan', name: '科幻', param: 'type=kehuan&region=all&state=all' }
  ],
  async loadCategory(req, ctx) {
    let qs = ''
    if (req.categoryId) {
      const cat = this.categories.find((c) => c.id === req.categoryId)
      qs = cat?.param || 'type=all&region=all&state=all'
    } else {
      const region = req.region === 'cn' ? 'cn' : req.region === 'jp' ? 'jp' : req.region === 'kr' ? 'kr' : 'all'
      const type = BAOZI_GENRE_MAP[req.genre || '全部'] || 'all'
      const state = req.status === 'serial' ? 'serial' : req.status === 'completed' ? 'pub' : 'all'
      qs = `type=${type}&region=${region}&state=${state}`
    }
    const html = await fetchText(`${ctx.baseUrl}/baozimhapp/classify?${qs}&filter=%2a&page=${req.page}`, ctx, {
      headers: BAOZI_HEADERS
    })
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('div.classify-items > div.comics-card').map((card) => {
      const infoEl = card.querySelector('div.comics-card__info')
      const onclick = infoEl?.attributes['onclick'] || ''
      const cid = onclick.match(/'comic',\s*'([^']+)'/)?.[1] || ''
      const title = infoEl?.attributes['aria-label'] || infoEl?.querySelector('div.comics-card__title')?.text?.trim() || ''
      const img = card.querySelector('div.img-box > img')
      const cover = fixUrl(img?.attributes['data-src'] || img?.attributes['src'], ctx.baseUrl)
      const author = infoEl?.querySelector('small.tags')?.text?.trim() || ''
      return {
        id: cid,
        sourceId: 'baozimh',
        sourceName: '包子漫画',
        title: title.trim(),
        cover,
        coverReferer: 'https://app.baozimh.com/',
        author
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 18 }
  },
  async search(keyword, _page, ctx) {
    const html = await fetchText(
      `${ctx.baseUrl}/baozimhapp/search?q=${encodeURIComponent(keyword)}`,
      ctx,
      { headers: BAOZI_HEADERS }
    )
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('div.classify-items > div.comics-card').map((card) => {
      const infoEl = card.querySelector('div.comics-card__info')
      const onclick = infoEl?.attributes['onclick'] || ''
      const cid = onclick.match(/'comic',\s*'([^']+)'/)?.[1] || ''
      const title = infoEl?.attributes['aria-label'] || infoEl?.querySelector('div.comics-card__title')?.text?.trim() || ''
      const img = card.querySelector('div.img-box > img')
      const cover = fixUrl(img?.attributes['data-src'] || img?.attributes['src'], ctx.baseUrl)
      const author = infoEl?.querySelector('small.tags')?.text?.trim() || ''
      return {
        id: cid,
        sourceId: 'baozimh',
        sourceName: '包子漫画',
        title: title.trim(),
        cover,
        coverReferer: 'https://app.baozimh.com/',
        author
      }
    })
    return { items: dedupeSummaries(items), hasMore: false }
  },
  async loadDetail(comicId, ctx) {
    const html = await fetchText(`${ctx.baseUrl}/baozimhapp/comic/${comicId}`, ctx, { headers: BAOZI_HEADERS })
    const doc = new VeneraHtmlDocument(html)
    const title = doc.querySelector('h1.comics-detail__title')?.text?.trim() || comicId
    const bgStyle = doc.querySelector('div.de-info__bg')?.attributes['style'] || ''
    const cover =
      bgStyle.match(/background-image:\s*url\(['"]?([^'")]+)['"]?\)/i)?.[1] ||
      doc.querySelector('amp-img, img.comics-detail__cover')?.attributes['src'] ||
      ''
    const description = doc.querySelector('p.comics-detail__desc')?.text?.trim() || ''
    const author = doc.querySelector('h2.comics-detail__author')?.text?.trim() || ''
    const status = doc.querySelector('div.tag-list')?.text?.trim().replace(/\s+/g, ' ') || ''
    const chNodes = [
      ...doc.querySelectorAll('#chapter-items > div.comics-chapters'),
      ...doc.querySelectorAll('#chapters_other_list > div.comics-chapters')
    ]
    const fallbackNodes = chNodes.length ? chNodes : doc.querySelectorAll('div.comics-chapters__item')
    const chapters: ComicChapter[] = []
    const seen = new Set<string>()
    for (const el of fallbackNodes) {
      const btn = el.querySelector('div.comics-chapters__item') || el
      const oc = btn.attributes['onclick'] || ''
      const m = oc.match(/'chapter',\s*'[^']+',\s*(\d+),\s*(\d+)/)
      if (!m) continue
      const chId = `${m[1]}_${m[2]}`
      if (seen.has(chId)) continue
      seen.add(chId)
      chapters.push({
        id: chId,
        title: (el.querySelector('span')?.text || btn.text || `第${chapters.length + 1}话`).trim(),
        index: chapters.length
      })
    }
    return {
      id: comicId,
      sourceId: 'baozimh',
      sourceName: '包子漫画',
      title,
      cover: fixUrl(cover, ctx.baseUrl),
      coverReferer: 'https://app.baozimh.com/',
      author,
      status,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(comicId, chapterId, ctx) {
    const slug = comicId.split('/').filter(Boolean).pop() || comicId
    const html = await fetchText(
      `https://appcn3.baozimh.com/baozimhapp/comic/chapter/${slug}/${chapterId}.html`,
      ctx,
      { headers: BAOZI_HEADERS }
    )
    const doc = new VeneraHtmlDocument(html)
    const imgs = doc.querySelectorAll('.chapter-img > img')
    const pages: ComicImagePage[] = []
    const seen = new Set<string>()
    for (const img of imgs) {
      let u = img.attributes['data-src'] || img.attributes['src'] || ''
      if (!u || u.startsWith('data:')) continue
      u = u
        .replace('/w640:', '')
        .replace(/s[1-4]\.baozicdn\.com/g, 'as.baozimh.com')
      if (!u.startsWith('http')) u = fixUrl(u, 'https://appcn3.baozimh.com')
      if (seen.has(u)) continue
      seen.add(u)
      pages.push({ url: u, headers: { Referer: 'https://app.baozimh.com/' } })
    }
    return pages
  }
}

// =========================================================================
// 2. GoDa漫画 / G站 (2026 新域 m.g-mh.org + v2.apikk.top 直连)
// =========================================================================
const GODA_SEARCH_TOKEN = 'Bearer 9bdaaa44f0dd520da24298a02818944327b8280a79feb480302feda7c009264a'
const GODA_GENRE_MAP: Record<string, string> = {
  热血: 'rexie', 恋爱: 'lianai', 玄幻: 'xuanhuan', 奇幻: 'qihuan', 都市: 'dushi',
  穿越: 'chuanyue', 古风: 'gufeng', 搞笑: 'gaoxiao', 冒险: 'mouxian', 悬疑: 'xuanyi',
  科幻: 'kehuan', 异能: 'yineng', 武侠: 'wuxia', 格斗: 'gedou', 大女主: 'danuzhu', 总裁: 'zongcai'
}

const godaAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'goda',
    name: 'GoDa漫画',
    description: '国内直连 G站 v2 接口，国漫/日漫/韩漫更新极快，高清不限速',
    defaultBaseUrl: 'https://m.g-mh.org',
    regions: ['cn', 'jp', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'hots', name: '人气推荐', param: '/hots/page/{{page}}/' },
    { id: 'dayup', name: '热门更新', param: '/dayup/page/{{page}}/' },
    { id: 'newss', name: '最新上架', param: '/newss/page/{{page}}/' },
    { id: 'cn', name: '国漫', param: '/manga-genre/cn/page/{{page}}/' },
    { id: 'jp', name: '日漫', param: '/manga-genre/jp/page/{{page}}/' },
    { id: 'kr', name: '韩漫', param: '/manga-genre/kr/page/{{page}}/' },
    { id: 'all', name: '全部', param: '/manga/page/{{page}}/' },
    { id: 'rexie', name: '热血', param: '/manga-tag/rexie/page/{{page}}/' },
    { id: 'xuanhuan', name: '玄幻', param: '/manga-tag/xuanhuan/page/{{page}}/' },
    { id: 'lianai', name: '恋爱', param: '/manga-tag/lianai/page/{{page}}/' },
    { id: 'chuanyue', name: '穿越', param: '/manga-tag/chuanyue/page/{{page}}/' },
    { id: 'dushi', name: '都市', param: '/manga-tag/dushi/page/{{page}}/' },
    { id: 'qihuan', name: '奇幻', param: '/manga-tag/qihuan/page/{{page}}/' },
    { id: 'gufeng', name: '古风', param: '/manga-tag/gufeng/page/{{page}}/' }
  ],
  async loadCategory(req, ctx) {
    let tpl = '/hots/page/{{page}}/'
    if (req.categoryId) {
      tpl = this.categories.find((c) => c.id === req.categoryId)?.param || tpl
    } else if (req.genre && req.genre !== '全部' && GODA_GENRE_MAP[req.genre]) {
      tpl = `/manga-tag/${GODA_GENRE_MAP[req.genre]}/page/{{page}}/`
    } else if (req.region === 'cn') {
      tpl = '/manga-genre/cn/page/{{page}}/'
    } else if (req.region === 'jp') {
      tpl = '/manga-genre/jp/page/{{page}}/'
    } else if (req.region === 'kr') {
      tpl = '/manga-genre/kr/page/{{page}}/'
    } else if (req.sort === 'latest') {
      tpl = '/dayup/page/{{page}}/'
    }
    const url = `${ctx.baseUrl}${tpl.replace('{{page}}', String(req.page))}`
    const headers = { Referer: ctx.baseUrl, Origin: ctx.baseUrl }
    const html = await fetchText(url, ctx, { headers })
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('div.cardlist > div.pb-2').map((card) => {
      const href = card.querySelector('a')?.attributes['href'] || ''
      const cid = href.replace(/\/+$/, '').split('/').pop() || ''
      const title = card.querySelector('h3.cardtitle')?.text?.trim() || card.querySelector('a')?.attributes['title'] || ''
      const img = card.querySelector('img')
      const cover = fixUrl(img?.attributes['src'] || img?.attributes['data-src'], ctx.baseUrl)
      return {
        id: cid,
        sourceId: 'goda',
        sourceName: 'GoDa漫画',
        title,
        cover,
        coverReferer: ctx.baseUrl
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 12 }
  },
  async search(keyword, page, ctx) {
    const raw = await fetchText('https://go.mgsearcher.com/indexes/mangaStrapiPro/search', ctx, {
      method: 'POST',
      headers: {
        Referer: ctx.baseUrl,
        Origin: ctx.baseUrl,
        Authorization: GODA_SEARCH_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ q: keyword, limit: 24, offset: (page - 1) * 24 })
    })
    const json = JSON.parse(raw || '{}')
    const hits = Array.isArray(json.hits) ? json.hits : []
    const items: ComicSummary[] = hits.map((h: Record<string, any>) => {
      const cid = String(h.slug || h.id || '')
      let cover = String(h.cover || '')
      if (cid && /cover1\.baozimh\.org|cncover\.godamanga|godamanga\.site/i.test(cover)) {
        const last = cover.lastIndexOf('/')
        if (last >= 0) cover = `https://c-nc-1.6wm.top/manga/${cid}/${cover.slice(last + 1)}`
      } else {
        cover = fixUrl(cover, 'https://c-nc-1.6wm.top')
      }
      const upd = String(h.updatedAt || '')
      return {
        id: cid,
        sourceId: 'goda',
        sourceName: 'GoDa漫画',
        title: String(h.title || '').trim(),
        cover,
        coverReferer: ctx.baseUrl,
        updatedAt: upd.includes('T') ? upd.slice(0, upd.indexOf('T')) : upd
      }
    })
    return { items: dedupeSummaries(items), hasMore: hits.length >= 24 }
  },
  async loadDetail(comicId, ctx) {
    const headers = { Referer: ctx.baseUrl, Origin: ctx.baseUrl }
    const html = await fetchText(`${ctx.baseUrl}/manga/${comicId}`, ctx, { headers })
    const doc = new VeneraHtmlDocument(html)
    const mid =
      doc.querySelector('#mangachapters')?.attributes['data-mid'] ||
      doc.querySelector('#chapterDrawerConfig')?.attributes['data-mid'] ||
      doc.querySelector('#bookmarkData')?.attributes['data-mid'] ||
      html.match(/data-mid="(\d+)"/)?.[1] ||
      ''
    const rawTitle = doc.querySelector('h1.mb-2.text-xl, h1')?.text?.trim() || comicId
    const title = rawTitle.replace(/\s*(連載中|已完結|完結|连载中|已完结|完结|章節下架|章节下架)\s*$/, '').trim()
    const cover = fixUrl(
      doc.querySelector('img.object-cover')?.attributes['src'] ||
        doc.querySelector('#bookmarkData')?.attributes['data-cover'],
      ctx.baseUrl
    )
    const description = (
      doc.querySelector('#info p.text-medium')?.text ||
      doc.querySelector('#info p.text-sm.line-clamp-4')?.text ||
      ''
    ).trim()
    const author = (
      doc.querySelector('#info div.text-small.py-1')?.text ||
      doc.querySelector('#info div.text-sm.py-1.pb-2')?.text ||
      ''
    )
      .replace(/^作者[：:]\s*/, '')
      .trim()
    const status = doc.querySelector('#info h1 > span')?.text?.trim() || ''

    const chapters: ComicChapter[] = []
    if (mid) {
      const chRaw = await fetchText(`https://v2.apikk.top/api/v2/manga/get?mid=${mid}&mode=all`, ctx, { headers })
      const chJson = JSON.parse(chRaw || '{}')
      const list = chJson?.data?.chapters || []
      for (let i = 0; i < list.length; i++) {
        const c = list[i]
        const attr = c?.attributes || {}
        chapters.push({
          id: `m=${mid}&c=${c.id}`,
          title: String(attr.title || `第${attr.order ?? i + 1}话`).trim(),
          index: i
        })
      }
    }
    return {
      id: comicId,
      sourceId: 'goda',
      sourceName: 'GoDa漫画',
      title,
      cover,
      coverReferer: ctx.baseUrl,
      author,
      status,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters,
      extra: { mid }
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const headers = { Referer: ctx.baseUrl, Origin: ctx.baseUrl }
    const raw = await fetchText(`https://v2.apikk.top/api/v2/chapter/getinfo?${chapterId}`, ctx, { headers })
    const root = JSON.parse(raw || '{}')
    const imgObj = root?.data?.info?.images
    if (!imgObj) return []
    const host = Number(imgObj.line) === 2 ? 'https://c-nd2-1.6wm.top' : 'https://c-nd3-1.6wm.top'
    let arr: Array<string | { url?: string; order?: number }> = []
    if (typeof imgObj.images === 'string') {
      arr = decodeObfuscatedImageArray(imgObj.images, 'J7r', 'nQ')
    } else if (Array.isArray(imgObj.images)) {
      arr = imgObj.images
    } else if (Array.isArray(imgObj)) {
      arr = imgObj
    }
    arr.sort((a, b) => {
      const oa = typeof a === 'object' ? Number(a?.order || 0) : 0
      const ob = typeof b === 'object' ? Number(b?.order || 0) : 0
      return oa - ob
    })
    return arr
      .map((item) => (typeof item === 'string' ? item : item?.url || ''))
      .filter(Boolean)
      .map((u) => ({ url: fixUrl(u, host), headers }))
  }
}

// =========================================================================
// 3. 嗨皮漫画 (直连 REST JSON API — 韩漫/国漫/日漫分区 + 广告图剥离)
// =========================================================================
const HIP_GENRE_MAP: Record<string, string> = {
  系统: '67', 玄幻: '27', 穿越: '20', 大女主: '30', 逆袭: '32', 武侠: '39',
  重生: '46', 动作: '40', 冒险: '38', 复仇: '31', 异能: '51', 剧情: '3', 宫斗: '44'
}

function normalizeHipHid(hid: string): string {
  const idx = hid.indexOf('-')
  if (idx <= 0) return hid
  try {
    const dec = new TextDecoder('utf-8').decode(decodeBase64Bytes(hid.slice(0, idx)))
    const m = dec.match(/c:\d+/)
    if (!m) return hid
    const b64 = encodeBase64Bytes(new TextEncoder().encode(m[0]))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    return b64 + hid.slice(idx)
  } catch {
    return hid
  }
}

function stripHipAdImage(arr: string[], orderId: unknown, sid: unknown): string[] {
  if (orderId == null || sid == null || arr.length === 0) return arr
  const len = arr.length
  const mm = Number(orderId)
  const gg = Number(sid)
  if (!Number.isFinite(mm) || !Number.isFinite(gg) || mm < 0 || gg < 0) return arr
  const mul64 = (a: number, b: number): [number, number] => {
    const ua = a >>> 0
    const ub = b >>> 0
    const aL = ua & 0xffff
    const aH = ua >>> 16
    const bL = ub & 0xffff
    const bH = ub >>> 16
    const p0 = aL * bL
    const p1 = aL * bH
    const p2 = aH * bL
    const p3 = aH * bH
    const mid = (p0 >>> 16) + (p1 & 0xffff) + (p2 & 0xffff)
    return [
      (p3 + (p1 >>> 16) + (p2 >>> 16) + (mid >>> 16)) >>> 0,
      ((p0 & 0xffff) | ((mid & 0xffff) << 16)) >>> 0
    ]
  }
  const L = mul64(gg, 2654435761)
  const V = mul64(len, 2246822507)
  const xH = (L[0] ^ V[0]) >>> 0
  const xL = (L[1] ^ V[1]) >>> 0
  const rem = ((((xH % len) * 65536) % len) * 65536 + xL) % len
  const h = ((mm >>> 0) ^ rem) >>> 0
  if (h >= 0 && h < len) {
    return [...arr.slice(0, h), ...arr.slice(h + 1)]
  }
  return arr
}

const hipAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'hipmh',
    name: '嗨皮漫画',
    description: '国内直连纯 JSON 接口，韩漫/国漫/日漫分区清晰，内置广告图自动剔除',
    defaultBaseUrl: 'https://hipapi1.s3file.top',
    regions: ['kr', 'cn', 'jp'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'kr', name: '韩漫专区', param: 'category=1&sort=popular' },
    { id: 'cn', name: '国漫专区', param: 'category=2&sort=popular' },
    { id: 'jp', name: '日漫专区', param: 'category=3&sort=popular' },
    { id: 'popular', name: '人气榜', param: 'sort=popular' },
    { id: 'updated', name: '最近更新', param: 'sort=updated' },
    { id: 'latest', name: '最新上架', param: 'sort=latest' },
    { id: 'ongoing', name: '连载中', param: 'status=ongoing&sort=updated' },
    { id: 'completed', name: '已完结', param: 'status=completed&sort=updated' },
    { id: 'g67', name: '系统', param: 'genre=67&sort=popular' },
    { id: 'g27', name: '玄幻', param: 'genre=27&sort=popular' },
    { id: 'g20', name: '穿越', param: 'genre=20&sort=popular' },
    { id: 'g32', name: '逆袭', param: 'genre=32&sort=popular' },
    { id: 'g40', name: '动作', param: 'genre=40&sort=popular' },
    { id: 'g31', name: '复仇', param: 'genre=31&sort=popular' }
  ],
  async loadCategory(req, ctx) {
    const headers = { Origin: 'https://m.hipmh.com', Referer: 'https://m.hipmh.com/' }
    let param = ''
    if (req.categoryId) {
      param = this.categories.find((c) => c.id === req.categoryId)?.param || 'sort=popular'
    } else {
      const parts: string[] = []
      if (req.region === 'kr') parts.push('category=1')
      else if (req.region === 'cn') parts.push('category=2')
      else if (req.region === 'jp') parts.push('category=3')
      if (req.genre && HIP_GENRE_MAP[req.genre]) parts.push(`genre=${HIP_GENRE_MAP[req.genre]}`)
      if (req.status === 'serial') parts.push('status=ongoing')
      else if (req.status === 'completed') parts.push('status=completed')
      parts.push(`sort=${req.sort === 'latest' ? 'updated' : 'popular'}`)
      param = parts.join('&')
    }
    const raw = await fetchText(`${ctx.baseUrl}/v1/mangas?${param}&page=${req.page}&per_page=18`, ctx, { headers })
    const items = (JSON.parse(raw || '{}')?.data?.items || []).map((it: Record<string, any>) => ({
      id: String(it.mid || it.id || '').split('-')[0],
      sourceId: 'hipmh',
      sourceName: '嗨皮漫画',
      title: String(it.title || '').trim(),
      cover: fixUrl(it.vertical_image_url || it.cover_image_url, 'https://cover.s3imgs.top'),
      coverReferer: 'https://m.hipmh.com/',
      author: Array.isArray(it.author_names) ? it.author_names.join('、') : '',
      updatedAt: String(it.updated_at || '').split('T')[0]
    }))
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 18 }
  },
  async search(keyword, page, ctx) {
    const headers = { Origin: 'https://m.hipmh.com', Referer: 'https://m.hipmh.com/' }
    const raw = await fetchText(
      `${ctx.baseUrl}/v1/search?q=${encodeURIComponent(keyword)}&page=${page}&page_size=20`,
      ctx,
      { headers }
    )
    const list = JSON.parse(raw || '{}')?.data?.data || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => ({
      id: String(it.id || it.mid || '').split('-')[0],
      sourceId: 'hipmh',
      sourceName: '嗨皮漫画',
      title: String(it.title || '').trim(),
      cover: fixUrl(it.vertical_image_url || it.cover_image_url, 'https://cover.s3imgs.top'),
      coverReferer: 'https://m.hipmh.com/',
      author: Array.isArray(it.authors) ? it.authors.map((a: any) => a?.name).filter(Boolean).join('、') : '',
      updatedAt: String(it.updated_at || '').split('T')[0]
    }))
    return { items: dedupeSummaries(items), hasMore: list.length >= 20 }
  },
  async loadDetail(comicId, ctx) {
    const headers = { Origin: 'https://m.hipmh.com', Referer: 'https://m.hipmh.com/' }
    const mid = comicId.split('-')[0]
    const [infoRaw, chRaw] = await Promise.all([
      fetchText(`${ctx.baseUrl}/v1/manga?mid=${mid}`, ctx, { headers }),
      fetchText(`${ctx.baseUrl}/v1/manga/chapters?mid=${mid}&page=1&per_page=200&order=desc`, ctx, { headers })
    ])
    const info = JSON.parse(infoRaw || '{}')?.data || {}
    const chItems = (JSON.parse(chRaw || '{}')?.data?.items || []).slice().reverse()
    const chapters: ComicChapter[] = chItems.map((c: Record<string, any>, idx: number) => ({
      id: String(c.hid || ''),
      title: String(c.title || c.chapter_number || `第${idx + 1}话`).trim(),
      index: idx
    }))
    return {
      id: mid,
      sourceId: 'hipmh',
      sourceName: '嗨皮漫画',
      title: String(info.title || mid).trim(),
      cover: fixUrl(info.vertical_image_url || info.cover_image_url, 'https://cover.s3imgs.top'),
      coverReferer: 'https://m.hipmh.com/',
      author: Array.isArray(info.authors) ? info.authors.map((a: any) => a?.name).filter(Boolean).join('、') : '',
      status: String(info.status || ''),
      description: String(info.description || '').trim(),
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const headers = { Origin: 'https://m.hipmh.com', Referer: 'https://m.hipmh.com/' }
    const raw = await fetchText(`${ctx.baseUrl}/v2/chapter?hid=${normalizeHipHid(chapterId)}`, ctx, { headers })
    const d = JSON.parse(raw || '{}')?.data
    if (!d) return []
    const host = Number(d.line) === 9 ? 'https://hip-cf-s1.s3imgs.top' : 'https://hip-cf-1.s3imgs.top'
    let arr: string[] = []
    if (typeof d.images === 'string') {
      arr = decodeObfuscatedImageArray(d.images, 'qM9', 'Z7', 'Vx', 'pL0') as string[]
    } else if (Array.isArray(d.images)) {
      arr = d.images.map((x: unknown) => String(x || ''))
    }
    arr = stripHipAdImage(arr.filter(Boolean), d.order_id, d.sid)
    return arr.map((u) => ({ url: fixUrl(u, host), headers }))
  }
}

// =========================================================================
// 4. 再漫画 (原动漫之家 v4 纯 JSON API 直连 — 日漫/国漫经典)
// =========================================================================
const ZMH_HEADERS = {
  'user-agent': 'Dart/3.6 (dart:io)',
  appversion: '2.2.4',
  channel: '101_01_01_000',
  buildnumber: '1502164',
  platform: 'android',
  authorization:
    'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhdXRob3JpemVkIjp0cnVlLCJleHAiOjE3ODU5MTc5MzQsImlhdCI6MTc4MzMyNTkzNCwianRpIjoidW5pcXVlX2lkIiwibmJmIjoxNzgzMzI1OTM0LCJzdWIiOiJjaHhpcDYiLCJ1aWQiOjQ4MzEwMywidXNlcl9sZXZlbCI6M30.lu_D7XnonYVyQrwEiJa4YRg5xUql3OMDlAlDQ_RTuAs'
}
const ZMH_GENRE_MAP: Record<string, string> = {
  冒险: '4', 搞笑: '7568', 格斗: '6', 科幻: '7', 恋爱: '8', 校园: '13', 悬疑: '17',
  奇幻: '5848', 热血: '3248', 都市: '5077', 治愈: '3254', 轻小说: '6316'
}

const zaimanhuaAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'zaimanhua',
    name: '再漫画',
    description: '原动漫之家 v4 国内直连纯 JSON 接口，日漫与经典国漫馆藏丰富',
    defaultBaseUrl: 'https://v4api.zaimanhua.com',
    regions: ['jp', 'cn', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'hot', name: '人气榜', param: 'sortType=2&theme=0&cate=0&status=0&zone=0' },
    { id: 'latest', name: '最近更新', param: 'sortType=1&theme=0&cate=0&status=0&zone=0' },
    { id: 'jp', name: '日本', param: 'sortType=2&theme=0&cate=0&status=0&zone=2304' },
    { id: 'cn', name: '内地', param: 'sortType=2&theme=0&cate=0&status=0&zone=2308' },
    { id: 'kr', name: '韩国', param: 'sortType=2&theme=0&cate=0&status=0&zone=2305' },
    { id: 'hk', name: '港台', param: 'sortType=2&theme=0&cate=0&status=0&zone=2307' },
    { id: 't4', name: '冒险', param: 'sortType=2&theme=4&cate=0&status=0&zone=0' },
    { id: 't8', name: '爱情', param: 'sortType=2&theme=8&cate=0&status=0&zone=0' },
    { id: 't6', name: '格斗', param: 'sortType=2&theme=6&cate=0&status=0&zone=0' },
    { id: 't7', name: '科幻', param: 'sortType=2&theme=7&cate=0&status=0&zone=0' },
    { id: 't13', name: '校园', param: 'sortType=2&theme=13&cate=0&status=0&zone=0' },
    { id: 't7568', name: '搞笑', param: 'sortType=2&theme=7568&cate=0&status=0&zone=0' }
  ],
  async loadCategory(req, ctx) {
    let qs = ''
    if (req.categoryId) {
      qs = this.categories.find((c) => c.id === req.categoryId)?.param || 'sortType=2&theme=0&cate=0&status=0&zone=0'
    } else {
      const sortType = req.sort === 'latest' ? '1' : '2'
      const zone = req.region === 'jp' ? '2304' : req.region === 'cn' ? '2308' : req.region === 'kr' ? '2305' : '0'
      const status = req.status === 'serial' ? '2309' : req.status === 'completed' ? '2310' : '0'
      const theme = (req.genre && ZMH_GENRE_MAP[req.genre]) || '0'
      qs = `sortType=${sortType}&theme=${theme}&cate=0&status=${status}&zone=${zone}`
    }
    const raw = await fetchText(
      `${ctx.baseUrl}/app/v1/comic/filter/list?${qs}&page=${req.page}&platform=android&_v=2.2.4&_c=101_01_01_000`,
      ctx,
      { headers: ZMH_HEADERS }
    )
    const list = JSON.parse(raw || '{}')?.data?.comicList || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => ({
      id: String(it.id || ''),
      sourceId: 'zaimanhua',
      sourceName: '再漫画',
      title: String(it.name || it.title || '').trim(),
      cover: String(it.cover || ''),
      coverReferer: 'https://v4api.zaimanhua.com/',
      author: String(it.authors || ''),
      status: String(it.status || '')
    }))
    return { items: dedupeSummaries(items), hasMore: list.length >= 18 }
  },
  async search(keyword, page, ctx) {
    const raw = await fetchText(
      `${ctx.baseUrl}/app/v1/search/index?keyword=${encodeURIComponent(keyword)}&source=0&page=${page}&size=24&platform=android&_v=2.2.4&_c=101_01_01_000`,
      ctx,
      { headers: ZMH_HEADERS }
    )
    const list = JSON.parse(raw || '{}')?.data?.list || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => ({
      id: String(it.id || ''),
      sourceId: 'zaimanhua',
      sourceName: '再漫画',
      title: String(it.title || it.name || '').trim(),
      cover: String(it.cover || ''),
      coverReferer: 'https://v4api.zaimanhua.com/',
      author: String(it.authors || ''),
      latestChapter: String(it.last_name || '')
    }))
    return { items: dedupeSummaries(items), hasMore: list.length >= 24 }
  },
  async loadDetail(comicId, ctx) {
    const raw = await fetchText(
      `${ctx.baseUrl}/app/v1/comic/detail/${comicId}?_v=2.2.4&platform=android&_v=2.2.4&_c=101_01_01_000`,
      ctx,
      { headers: ZMH_HEADERS }
    )
    const d = JSON.parse(raw || '{}')?.data?.data || {}
    const chGroups = Array.isArray(d.chapters) ? d.chapters : []
    const chList = (chGroups[0]?.data || []).slice().reverse()
    const chapters: ComicChapter[] = chList.map((c: Record<string, any>, idx: number) => ({
      id: String(c.chapter_id || ''),
      title: String(c.chapter_title || `第${idx + 1}话`).trim(),
      index: idx
    }))
    return {
      id: comicId,
      sourceId: 'zaimanhua',
      sourceName: '再漫画',
      title: String(d.title || comicId).trim(),
      cover: String(d.cover || ''),
      coverReferer: 'https://v4api.zaimanhua.com/',
      author: Array.isArray(d.authors) ? d.authors.map((a: any) => a?.tag_name).filter(Boolean).join('、') : '',
      status: Array.isArray(d.status) ? d.status.map((s: any) => s?.tag_name).filter(Boolean).join(' ') : '',
      description: String(d.description || '').trim(),
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(comicId, chapterId, ctx) {
    const raw = await fetchText(
      `${ctx.baseUrl}/app/v1/comic/chapter/${comicId}/${chapterId}?platform=android&_v=2.2.4&_c=101_01_01_000`,
      ctx,
      { headers: ZMH_HEADERS }
    )
    const urls: string[] = JSON.parse(raw || '{}')?.data?.data?.page_url || []
    return urls.filter(Boolean).map((u) => ({
      url: u,
      headers: { Referer: 'https://v4api.zaimanhua.com/' }
    }))
  }
}

// =========================================================================
// 5. 动漫啦 (国内直连 HTML — 日本/国产/韩国/港台全分区)
// =========================================================================
const dongmanlaAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'dongmanla',
    name: '动漫啦',
    description: '国内直连全语区漫画站，日漫/国漫/韩漫更新稳，整话直出长图',
    defaultBaseUrl: 'https://www.dongman.la',
    regions: ['jp', 'cn', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'jp', name: '日本', param: '/manhua/japan/' },
    { id: 'cn', name: '国产', param: '/manhua/guochan/' },
    { id: 'kr', name: '韩国', param: '/manhua/hanguo/' },
    { id: 'hk', name: '港台', param: '/manhua/hongkongtaiwan/' },
    { id: 'eu', name: '欧美', param: '/manhua/oumei/' },
    { id: 'serial', name: '连载中', param: '/manhua/serial/' },
    { id: 'finish', name: '已完结', param: '/manhua/finish/' }
  ],
  async loadCategory(req, ctx) {
    let basePath = '/manhua/japan/'
    if (req.categoryId) {
      basePath = this.categories.find((c) => c.id === req.categoryId)?.param || basePath
    } else if (req.region === 'cn') basePath = '/manhua/guochan/'
    else if (req.region === 'kr') basePath = '/manhua/hanguo/'
    else if (req.status === 'completed') basePath = '/manhua/finish/'
    else if (req.status === 'serial') basePath = '/manhua/serial/'
    const suffix = req.page > 1 ? `${req.page}.html` : ''
    const html = await fetchText(`${ctx.baseUrl}${basePath}${suffix}`, ctx, {
      headers: { Referer: ctx.baseUrl }
    })
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('ul > li.flex.gap-3').map((li) => {
      const a = li.querySelector('a')
      const cid = a?.attributes['href'] || ''
      const title = li.querySelector('h3 > a')?.text?.trim() || a?.attributes['title'] || ''
      const cover = fixUrl(li.querySelector('img')?.attributes['src'], ctx.baseUrl)
      return {
        id: cid,
        sourceId: 'dongmanla',
        sourceName: '动漫啦',
        title,
        cover,
        coverReferer: ctx.baseUrl
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 15 }
  },
  async search(keyword, _page, ctx) {
    const html = await fetchText(
      `${ctx.baseUrl}/manhua/so/${encodeURIComponent(keyword)}/`,
      ctx,
      { headers: { Referer: ctx.baseUrl } }
    )
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('ul > li.flex.gap-3').map((li) => {
      const a = li.querySelector('a')
      const cid = a?.attributes['href'] || ''
      const title = li.querySelector('h3 > a')?.text?.trim() || a?.attributes['title'] || ''
      const cover = fixUrl(li.querySelector('img')?.attributes['src'], ctx.baseUrl)
      return {
        id: cid,
        sourceId: 'dongmanla',
        sourceName: '动漫啦',
        title,
        cover,
        coverReferer: ctx.baseUrl
      }
    })
    return { items: dedupeSummaries(items), hasMore: false }
  },
  async loadDetail(comicId, ctx) {
    const html = await fetchText(fixUrl(comicId, ctx.baseUrl), ctx, { headers: { Referer: ctx.baseUrl } })
    const doc = new VeneraHtmlDocument(html)
    const title = doc.querySelector('h1[itemprop="name"], h1')?.text?.trim() || comicId
    const cover = fixUrl(
      doc.querySelector('img[data-cover]')?.attributes['src'] ||
        doc.querySelector('meta[property="og:image"]')?.attributes['content'],
      ctx.baseUrl
    )
    const description = doc.querySelector('p[itemprop="description"]')?.text?.trim() || ''
    const metas = doc.querySelectorAll('p.detail-meta')
    const author = metas[0]?.text?.trim() || ''
    const status = doc.querySelector('span.status-pill')?.text?.trim() || ''
    const chapters: ComicChapter[] = doc.querySelectorAll('#chapterList > a').map((a, idx) => ({
      id: a.attributes['href'] || '',
      title: a.text.trim() || `第${idx + 1}话`,
      index: idx
    }))
    return {
      id: comicId,
      sourceId: 'dongmanla',
      sourceName: '动漫啦',
      title,
      cover,
      coverReferer: ctx.baseUrl,
      author,
      status,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const base = fixUrl(chapterId, ctx.baseUrl)
    const url = base.endsWith('all.html') ? base : `${base}all.html`
    const html = await fetchText(url, ctx, { headers: { Referer: ctx.baseUrl } })
    const doc = new VeneraHtmlDocument(html)
    return doc
      .querySelectorAll('img.reader-img')
      .map((img) => img.attributes['data-src'] || img.attributes['src'] || '')
      .filter((u) => Boolean(u) && !u.startsWith('data:'))
      .map((u) => ({ url: fixUrl(u, ctx.baseUrl), headers: { Referer: ctx.baseUrl } }))
  }
}

// =========================================================================
// 6. 奇妙漫画 (国内极速直连 — 国漫热榜主力，图床免 Referer)
// =========================================================================
const qimiaoAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'qimiaomh',
    name: '奇妙漫画',
    description: '国内极速直连国漫与条漫站，热门排行与连载更新快',
    defaultBaseUrl: 'https://www.cxjob.com.cn',
    regions: ['cn', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'rank', name: '热门排行', param: '/rank/' },
    { id: 'serial', name: '连载中', param: '/category/end/0/' },
    { id: 'completed', name: '已完结', param: '/category/end/1/' },
    { id: 'c1', name: '霸总', param: '/category/1/' },
    { id: 'c2', name: '恋爱', param: '/category/2/' },
    { id: 'c5', name: '古风', param: '/category/5/' },
    { id: 'c6', name: '搞笑', param: '/category/6/' }
  ],
  async loadCategory(req, ctx) {
    let basePath = '/category/end/0/'
    if (req.categoryId) {
      basePath = this.categories.find((c) => c.id === req.categoryId)?.param || basePath
    } else if (req.status === 'completed') basePath = '/category/end/1/'
    else if (req.sort === 'hot' && req.page === 1) basePath = '/rank/'
    const url =
      basePath === '/rank/'
        ? `${ctx.baseUrl}/rank/`
        : `${ctx.baseUrl}${basePath}${req.page > 1 ? `page/${req.page}` : ''}`
    const html = await fetchText(url, ctx)
    const doc = new VeneraHtmlDocument(html)
    const nodes = [
      ...doc.querySelectorAll('div.top3-box-item'),
      ...doc.querySelectorAll('#list_update > li.comic-item')
    ]
    const items = nodes.map((el) => {
      const a = el.querySelector('a.comic-link') || el.querySelector('a')
      const cid = a?.attributes['href'] || ''
      const title = el.querySelector('strong.comic-title')?.text?.trim() || a?.attributes['title'] || ''
      const img = el.querySelector('img')
      const cover = fixUrl(img?.attributes['data-original'] || img?.attributes['src'], ctx.baseUrl)
      return {
        id: cid,
        sourceId: 'qimiaomh',
        sourceName: '奇妙漫画',
        title,
        cover,
        coverReferer: 'none'
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: basePath !== '/rank/' && clean.length >= 12 }
  },
  async search(keyword, _page, ctx) {
    const html = await fetchText(`${ctx.baseUrl}/search/?keyword=${encodeURIComponent(keyword)}`, ctx)
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('#lst_searchResult > li.comic-item').map((el) => {
      const a = el.querySelector('a.comic-link') || el.querySelector('a')
      const cid = a?.attributes['href'] || ''
      const title = el.querySelector('strong.comic-title')?.text?.trim() || ''
      const img = el.querySelector('img')
      const cover = fixUrl(img?.attributes['data-original'] || img?.attributes['src'], ctx.baseUrl)
      const latestChapter = el.querySelector('small.comic-update')?.text?.trim() || ''
      return {
        id: cid,
        sourceId: 'qimiaomh',
        sourceName: '奇妙漫画',
        title,
        cover,
        coverReferer: 'none',
        latestChapter
      }
    })
    return { items: dedupeSummaries(items), hasMore: false }
  },
  async loadDetail(comicId, ctx) {
    const html = await fetchText(fixUrl(comicId, ctx.baseUrl), ctx)
    const doc = new VeneraHtmlDocument(html)
    const title = doc.querySelector('h1.comic-title')?.text?.trim() || comicId
    const img = doc.querySelector('img.head-cover')
    const cover = fixUrl(img?.attributes['data-original'] || img?.attributes['src'], ctx.baseUrl)
    const description = doc.querySelector('div.head-info-desc')?.text?.trim() || ''
    const author = doc.querySelector('div.head-info-author > a')?.text?.trim() || ''
    const status = doc.querySelector('h2.mod-chapter-title > span')?.text?.trim() || ''
    const chapters: ComicChapter[] = doc.querySelectorAll('li.chapter-item').map((el, idx) => ({
      id: el.querySelector('a.chapter-link')?.attributes['href'] || '',
      title: (el.querySelector('p.chapter-title')?.text || el.text || `第${idx + 1}话`).trim(),
      index: idx
    }))
    return {
      id: comicId,
      sourceId: 'qimiaomh',
      sourceName: '奇妙漫画',
      title,
      cover,
      coverReferer: 'none',
      author,
      status,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const html = await fetchText(fixUrl(chapterId, ctx.baseUrl), ctx)
    const doc = new VeneraHtmlDocument(html)
    return doc
      .querySelectorAll('div.comic-pic-box > img')
      .map((img) => img.attributes['data-src'] || img.attributes['src'] || '')
      .filter((u) => Boolean(u) && !u.startsWith('data:'))
      .map((u) => ({ url: fixUrl(u, ctx.baseUrl), headers: { Referer: 'none' } }))
  }
}

// =========================================================================
// 7. 漫画160 (国内直连 — 港台/日韩/大陆全分区)
// =========================================================================
const MH160_HOSTS = ['mhpic5er.tgmhfc.uk', 'mhpic789-5.tgmhfc.uk', 'mhpic7fr.tgmhfc.uk', 'mhpicwt.tgmhfc.uk']

const mh160Adapter: BuiltinComicAdapter = {
  meta: {
    id: 'mh160',
    name: '漫画160',
    description: '国内直连综合站，覆盖大陆/日韩/港台/欧美与十余种题材分类',
    defaultBaseUrl: 'https://www.mh160mh.com',
    regions: ['cn', 'jp', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'allhit', name: '热门人气', param: '/kanmanhua/allhit/{{page}}.html' },
    { id: 'all', name: '最近更新', param: '/kanmanhua/all/{{page}}.html' },
    { id: 'dl', name: '大陆', param: '/kanmanhua/zaixian_dlmh/{{page}}.html' },
    { id: 'rh', name: '日韩', param: '/kanmanhua/zaixian_rhmh/{{page}}.html' },
    { id: 'gt', name: '港台', param: '/kanmanhua/zaixian_gtmh/{{page}}.html' },
    { id: 'rexue', name: '热血', param: '/kanmanhua/rexue/{{page}}.html' },
    { id: 'gedou', name: '格斗', param: '/kanmanhua/gedou/{{page}}.html' },
    { id: 'kehuan', name: '科幻', param: '/kanmanhua/kehuan/{{page}}.html' },
    { id: 'gaoxiao', name: '搞笑', param: '/kanmanhua/gaoxiao/{{page}}.html' },
    { id: 'lianai', name: '恋爱', param: '/kanmanhua/lianai/{{page}}.html' },
    { id: 'xiaoyuan', name: '校园', param: '/kanmanhua/xiaoyuan/{{page}}.html' },
    { id: 'chuanyue', name: '穿越', param: '/kanmanhua/chuanyue/{{page}}.html' }
  ],
  async loadCategory(req, ctx) {
    let tpl = '/kanmanhua/allhit/{{page}}.html'
    if (req.categoryId) {
      tpl = this.categories.find((c) => c.id === req.categoryId)?.param || tpl
    } else if (req.region === 'cn') tpl = '/kanmanhua/zaixian_dlmh/{{page}}.html'
    else if (req.region === 'jp' || req.region === 'kr') tpl = '/kanmanhua/zaixian_rhmh/{{page}}.html'
    else if (req.sort === 'latest') tpl = '/kanmanhua/all/{{page}}.html'
    const html = await fetchText(`${ctx.baseUrl}${tpl.replace('{{page}}', String(req.page))}`, ctx, {
      headers: { Referer: ctx.baseUrl }
    })
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('ul.mh-search-list > li').map((li) => {
      const cid = li.querySelector('div.mh-nlook-w > a')?.attributes['href'] || ''
      const title = li.querySelector('div.mh-works-title > h4 > a')?.text?.trim() || ''
      const cover = fixUrl(li.querySelector('div.mh-nlook-w > a > img')?.attributes['src'], ctx.baseUrl)
      const author = li.querySelector('p.mh-works-tags > span')?.text?.trim() || ''
      const latestChapter = li.querySelector('div.mh-worksbord > p > a > span')?.text?.trim() || ''
      return {
        id: cid,
        sourceId: 'mh160',
        sourceName: '漫画160',
        title,
        cover,
        coverReferer: ctx.baseUrl,
        author,
        latestChapter
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 10 }
  },
  async search(keyword, _page, ctx) {
    const html = await fetchText(
      `${ctx.baseUrl}/statics/searchelxt1e1.aspx?key=${encodeURIComponent(keyword)}`,
      ctx,
      { headers: { Referer: ctx.baseUrl } }
    )
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('.mh-search-result > ul > li').map((li) => ({
      id: li.querySelector('.mh-works-info > a')?.attributes['href'] || '',
      sourceId: 'mh160',
      sourceName: '漫画160',
      title: li.querySelector('h4')?.text?.trim() || '',
      cover: fixUrl(li.querySelector('img')?.attributes['src'], ctx.baseUrl),
      coverReferer: ctx.baseUrl,
      latestChapter: (li.querySelector('.mh-up-time')?.text || '').replace(/更新时间[：:]?/, '').trim()
    }))
    return { items: dedupeSummaries(items), hasMore: false }
  },
  async loadDetail(comicId, ctx) {
    const html = await fetchText(fixUrl(comicId, ctx.baseUrl), ctx, { headers: { Referer: ctx.baseUrl } })
    const doc = new VeneraHtmlDocument(html)
    const coverImg = doc.querySelector('.mh-date-bgpic > a > img')
    const title = coverImg?.attributes['title'] || doc.querySelector('h1')?.text?.trim() || comicId
    const cover = fixUrl(coverImg?.attributes['src'], ctx.baseUrl)
    const description = doc.querySelector('#workint > p')?.text?.trim() || ''
    const author = doc.querySelector('span.one > em')?.text?.trim() || ''
    const chapters: ComicChapter[] = doc
      .querySelectorAll('#mh-chapter-list-ol-0 > li > a')
      .reverse()
      .map((a, idx) => ({
        id: a.attributes['href'] || '',
        title: (a.querySelector('p')?.text || a.text || `第${idx + 1}话`).trim(),
        index: idx
      }))
    return {
      id: comicId,
      sourceId: 'mh160',
      sourceName: '漫画160',
      title,
      cover,
      coverReferer: ctx.baseUrl,
      author,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const html = await fetchText(fixUrl(chapterId, ctx.baseUrl), ctx, { headers: { Referer: ctx.baseUrl } })
    const b64 = html.match(/qTcms_S_m_murl_e="([^"]+)"/)?.[1]
    if (!b64) return []
    const decoded = new TextDecoder('utf-8').decode(decodeBase64Bytes(b64))
    const host = `https://${MH160_HOSTS[0]}`
    return decoded
      .split('$qingtiandy$')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((u) => ({ url: fixUrl(u, host), headers: { Referer: ctx.baseUrl } }))
  }
}

// =========================================================================
// 8. 优酷漫画 (国内直连 — Venera 实测全绿经典聚合源)
// =========================================================================
const ykmhAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'ykmh',
    name: '优酷漫画',
    description: '国内直连老牌漫画聚合源，经典日漫与国漫章节齐全',
    defaultBaseUrl: 'http://www.ykmh.net',
    regions: ['jp', 'cn', 'kr'],
    requiresProxy: false,
    defaultEnabled: true
  },
  categories: [
    { id: 'update', name: '最新更新', param: '/list/update/' },
    { id: 'click', name: '人气排行', param: '/list/click/' },
    { id: 'japan', name: '日本', param: '/list/riben/' },
    { id: 'china', name: '国产', param: '/list/guochan/' },
    { id: 'korea', name: '韩国', param: '/list/hanguo/' },
    { id: 'serial', name: '连载中', param: '/list/lianzai/' },
    { id: 'finish', name: '已完结', param: '/list/wanjie/' }
  ],
  async loadCategory(req, ctx) {
    let basePath = '/list/click/'
    if (req.categoryId) {
      basePath = this.categories.find((c) => c.id === req.categoryId)?.param || basePath
    } else if (req.region === 'cn') basePath = '/list/guochan/'
    else if (req.region === 'jp') basePath = '/list/riben/'
    else if (req.region === 'kr') basePath = '/list/hanguo/'
    else if (req.sort === 'latest') basePath = '/list/update/'
    const url = req.page > 1 ? `${ctx.baseUrl}${basePath}${req.page}/` : `${ctx.baseUrl}${basePath}`
    const html = await fetchText(url, ctx, { headers: { Referer: ctx.baseUrl } })
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('li.list-comic, ul#contList > li').map((li) => {
      const a = li.querySelector('a.comic_img, a')
      const cid = a?.attributes['href'] || ''
      const img = li.querySelector('img')
      const title =
        li.querySelector('a.txtA, .title a')?.text?.trim() ||
        li.querySelector('a.comic_img, a.image-link')?.attributes['title']?.trim() ||
        img?.attributes['alt']?.trim() ||
        li.querySelector('p a')?.text?.trim() ||
        ''
      const cover = fixUrl(img?.attributes['src'] || img?.attributes['data-src'], ctx.baseUrl)
      return {
        id: cid,
        sourceId: 'ykmh',
        sourceName: '优酷漫画',
        title,
        cover,
        coverReferer: ctx.baseUrl
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 18 }
  },
  async search(keyword, page, ctx) {
    const html = await fetchText(
      `${ctx.baseUrl}/search/?keywords=${encodeURIComponent(keyword)}&page=${page}`,
      ctx,
      { headers: { Referer: ctx.baseUrl } }
    )
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('li.list-comic, ul#contList > li').map((li) => {
      const a = li.querySelector('a.comic_img, a')
      const cid = a?.attributes['href'] || ''
      const img = li.querySelector('img')
      const title =
        li.querySelector('a.txtA, .title a')?.text?.trim() ||
        a?.attributes['title']?.trim() ||
        img?.attributes['alt']?.trim() ||
        li.querySelector('p a')?.text?.trim() ||
        ''
      return {
        id: cid,
        sourceId: 'ykmh',
        sourceName: '优酷漫画',
        title,
        cover: fixUrl(img?.attributes['src'] || img?.attributes['data-src'], ctx.baseUrl),
        coverReferer: ctx.baseUrl
      }
    })
    return { items: dedupeSummaries(items), hasMore: items.length >= 18 }
  },
  async loadDetail(comicId, ctx) {
    const html = await fetchText(fixUrl(comicId, ctx.baseUrl), ctx, { headers: { Referer: ctx.baseUrl } })
    const doc = new VeneraHtmlDocument(html)
    const title = doc.querySelector('.comic_deCon > h1, h1')?.text?.trim() || comicId
    const cover = fixUrl(doc.querySelector('.comic_i_img img, .cover img')?.attributes['src'], ctx.baseUrl)
    const description = doc.querySelector('.comic_deCon_d, #intro-all')?.text?.trim() || ''
    const chapters: ComicChapter[] = doc
      .querySelectorAll('ul[id^="chapter-list"] > li > a')
      .map((a, idx) => ({
        id: a.attributes['href'] || '',
        title: (a.querySelector('.list_con_zj')?.text || a.text || `第${idx + 1}话`).trim(),
        index: idx
      }))
    return {
      id: comicId,
      sourceId: 'ykmh',
      sourceName: '优酷漫画',
      title,
      cover,
      coverReferer: ctx.baseUrl,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const html = await fetchText(fixUrl(chapterId, ctx.baseUrl), ctx, { headers: { Referer: ctx.baseUrl } })
    const m = html.match(/var\s+chapterImages\s*=\s*(\[[\s\S]*?\])/)
    const pathM = html.match(/var\s+chapterPath\s*=\s*["']([^"']*)["']/)
    if (!m) return []
    try {
      const arr: string[] = JSON.parse(m[1])
      const prefix = pathM?.[1] || ''
      return arr
        .map((p) => {
          if (p.startsWith('http')) return p
          const joined = prefix && !p.startsWith('/') ? `/${prefix.replace(/^\/+|\/+$/g, '')}/${p}` : p
          return fixUrl(joined, 'http://js.tingliu.cc')
        })
        .map((u) => ({ url: u, headers: { Referer: ctx.baseUrl } }))
    } catch {
      return []
    }
  }
}

// =========================================================================
// 9. 拷贝漫画 (需代理 — 2026 新域 copy4000.com + AES-128-CBC 章节与图链解密)
// =========================================================================
const COPY_GENRE_MAP: Record<string, string> = {
  恋爱: 'aiqing', 搞笑: 'huanlexiang', 冒险: 'maoxian', 奇幻: 'qihuan',
  校园: 'xiaoyuan', 科幻: 'kehuan', 悬疑: 'xuanyi', 治愈: 'zhiyu',
  穿越: 'chuanyue', 武侠: 'wuxia', 热血: 'rexue'
}

function decryptCopyHexPayload(enc: string, keyStr: string): string {
  const iv = new TextEncoder().encode(enc.slice(0, 16))
  const cipherBytes = hexToBytes(enc.slice(16))
  const keyBytes = new TextEncoder().encode(keyStr)
  const plainBuf = VeneraConvert.decryptAesCbc(cipherBytes, keyBytes, iv)
  return VeneraConvert.decodeUtf8(plainBuf)
}

function parseCopyExemptList(rawAttr: string): Array<Record<string, any>> {
  const s = String(rawAttr || '').trim()
  if (!s) return []
  try {
    return JSON.parse(s)
  } catch {
    // HTML list attribute uses Python-style single-quoted literals
    try {
      const normalized = s
        .replace(/\\'/g, '__SQ__')
        .replace(/'/g, '"')
        .replace(/__SQ__/g, "'")
        .replace(/\bNone\b/g, 'null')
        .replace(/\bTrue\b/g, 'true')
        .replace(/\bFalse\b/g, 'false')
      return JSON.parse(normalized)
    } catch {
      return []
    }
  }
}

const copyMangaAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'copymanga',
    name: '拷贝漫画',
    description: '需代理 · 日漫/国漫/韩漫旗舰库，高清原图直出（支持改镜像域名）',
    defaultBaseUrl: 'https://www.copy4000.com',
    regions: ['jp', 'cn', 'kr'],
    requiresProxy: true,
    supportsBypass: true,
    defaultEnabled: false
  },
  categories: [
    { id: 'hot', name: '人气排行', param: '/comics?ordering=-popular&limit=36' },
    { id: 'latest', name: '最近更新', param: '/comics?ordering=-datetime_updated&limit=36' },
    { id: 'aiqing', name: '爱情', param: '/comics?theme=aiqing&ordering=-popular&limit=36' },
    { id: 'maoxian', name: '冒险', param: '/comics?theme=maoxian&ordering=-popular&limit=36' },
    { id: 'qihuan', name: '奇幻', param: '/comics?theme=qihuan&ordering=-popular&limit=36' },
    { id: 'xiaoyuan', name: '校园', param: '/comics?theme=xiaoyuan&ordering=-popular&limit=36' },
    { id: 'kehuan', name: '科幻', param: '/comics?theme=kehuan&ordering=-popular&limit=36' },
    { id: 'xuanyi', name: '悬疑', param: '/comics?theme=xuanyi&ordering=-popular&limit=36' },
    { id: 'chuanyue', name: '穿越', param: '/comics?theme=chuanyue&ordering=-popular&limit=36' },
    { id: 'yishijie', name: '异世界', param: '/comics?theme=yishijie&ordering=-popular&limit=36' }
  ],
  async loadCategory(req, ctx) {
    const headers = { referer: ctx.baseUrl, Dnts: '9' }
    let basePath = `/comics?ordering=${req.sort === 'latest' ? '-datetime_updated' : '-popular'}&limit=36`
    if (req.categoryId) {
      basePath = this.categories.find((c) => c.id === req.categoryId)?.param || basePath
    } else if (req.genre && COPY_GENRE_MAP[req.genre]) {
      basePath += `&theme=${COPY_GENRE_MAP[req.genre]}`
    }
    const offset = (req.page - 1) * 36
    const html = await fetchText(`${ctx.baseUrl}${basePath}&offset=${offset}`, ctx, { headers })
    const doc = new VeneraHtmlDocument(html)
    const rawAttr = doc.querySelector('div.exemptComic-box')?.attributes['list'] || ''
    const arr = parseCopyExemptList(rawAttr)
    const items: ComicSummary[] = arr.map((it) => ({
      id: String(it.path_word || ''),
      sourceId: 'copymanga',
      sourceName: '拷贝漫画',
      title: String(it.name || '').trim(),
      cover: String(it.cover || ''),
      coverReferer: ctx.baseUrl,
      author: Array.isArray(it.author) ? it.author.map((a: any) => a?.name).filter(Boolean).join('、') : ''
    }))
    return { items: dedupeSummaries(items), hasMore: arr.length >= 30 }
  },
  async search(keyword, page, ctx) {
    const headers = { referer: ctx.baseUrl, Dnts: '9' }
    const offset = (page - 1) * 12
    const raw = await fetchText(
      `${ctx.baseUrl}/api/kb/web/searchcl/comics?offset=${offset}&platform=2&limit=12&q=${encodeURIComponent(keyword)}&q_type=`,
      ctx,
      { headers }
    )
    const list = JSON.parse(raw || '{}')?.results?.list || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => ({
      id: String(it.path_word || ''),
      sourceId: 'copymanga',
      sourceName: '拷贝漫画',
      title: String(it.name || '').trim(),
      cover: String(it.cover || ''),
      coverReferer: ctx.baseUrl,
      author: Array.isArray(it.author) ? it.author.map((a: any) => a?.name).filter(Boolean).join('、') : ''
    }))
    return { items: dedupeSummaries(items), hasMore: list.length >= 12 }
  },
  async loadDetail(comicId, ctx) {
    const headers = { referer: ctx.baseUrl, Dnts: '9' }
    const html = await fetchText(`${ctx.baseUrl}/comic/${comicId}`, ctx, { headers })
    const doc = new VeneraHtmlDocument(html)
    const ccz = html.match(/var\s+ccz\s*=\s*['"]([^'"]+)['"]/)?.[1] || 'xxxmanga.woo.key'
    const title = doc.querySelector('div.comicParticulars-title-right h6, h6')?.text?.trim() || comicId
    const cover = doc.querySelector('div.loadingIcon > img')?.attributes['data-src'] || ''
    const description = doc.querySelector('div.comicParticulars-synopsis p')?.text?.trim() || ''
    const author = doc.querySelector('div.comicParticulars-title-right a')?.text?.trim() || ''

    const chRaw = await fetchText(`${ctx.baseUrl}/comicdetail/${comicId}/chapters`, ctx, { headers })
    const enc = JSON.parse(chRaw || '{}')?.results || ''
    const chapters: ComicChapter[] = []
    if (typeof enc === 'string' && enc.length > 16) {
      const decJson = JSON.parse(decryptCopyHexPayload(enc, ccz))
      const groups = decJson?.groups || {}
      const list = [
        ...(groups.default?.chapters || []),
        ...(groups.tankobon?.chapters || []),
        ...(groups.other_honyakuchimu?.chapters || [])
      ]
      for (let i = 0; i < list.length; i++) {
        chapters.push({
          id: String(list[i].id || ''),
          title: String(list[i].name || `第${i + 1}话`).trim(),
          index: i
        })
      }
    }
    return {
      id: comicId,
      sourceId: 'copymanga',
      sourceName: '拷贝漫画',
      title,
      cover: fixUrl(cover, ctx.baseUrl),
      coverReferer: ctx.baseUrl,
      author,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters,
      extra: { ccz }
    }
  },
  async loadChapterImages(comicId, chapterId, ctx, extra) {
    const headers = { referer: ctx.baseUrl, Dnts: '9' }
    const html = await fetchText(`${ctx.baseUrl}/comic/${comicId}/chapter/${chapterId}`, ctx, { headers })
    const ck =
      html.match(/contentKey="([^"]+)"/)?.[1] || html.match(/var\s+contentKey\s*=\s*['"]([^'"]+)['"]/)?.[1] || ''
    const key = html.match(/var\s+jojo\s*=\s*['"]([^'"]+)['"]/)?.[1] || extra?.ccz || 'xxxmanga.woo.key'
    if (!ck || ck.length <= 16) return []
    const arr: Array<{ url?: string }> = JSON.parse(decryptCopyHexPayload(ck, key))
    return arr
      .map((x) => x?.url || '')
      .filter(Boolean)
      .map((u) => ({ url: u, headers }))
  }
}

// =========================================================================
// 10. YY漫画 (需代理 — 日漫/港台漫超清大站 + JSON 分类 + Packer 解包)
// =========================================================================
const yyAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'yymanhua',
    name: 'YY漫画',
    description: '需代理 · 日漫与港台繁体高清源，支持高速 JSON 分类筛选',
    defaultBaseUrl: 'https://www.yymanhua.com',
    regions: ['jp'],
    requiresProxy: true,
    supportsBypass: true,
    defaultEnabled: false
  },
  categories: [
    { id: 'hot', name: '人气排行', param: 'status=0&tagid=0&sort=10' },
    { id: 'latest', name: '最近更新', param: 'status=0&tagid=0&sort=2' },
    { id: 'new', name: '最近添加', param: 'status=0&tagid=0&sort=18' },
    { id: 'serial', name: '连载中', param: 'status=1&tagid=0&sort=10' },
    { id: 'completed', name: '已完结', param: 'status=2&tagid=0&sort=10' },
    { id: 't31', name: '热血', param: 'status=0&tagid=31&sort=10' },
    { id: 't26', name: '恋爱', param: 'status=0&tagid=26&sort=10' },
    { id: 't1', name: '校园', param: 'status=0&tagid=1&sort=10' },
    { id: 't2', name: '冒险', param: 'status=0&tagid=2&sort=10' },
    { id: 't25', name: '科幻', param: 'status=0&tagid=25&sort=10' },
    { id: 't17', name: '悬疑', param: 'status=0&tagid=17&sort=10' },
    { id: 't15', name: '魔法', param: 'status=0&tagid=15&sort=10' }
  ],
  async loadCategory(req, ctx) {
    const headers = { Referer: `${ctx.baseUrl}/` }
    let param = `status=${req.status === 'serial' ? 1 : req.status === 'completed' ? 2 : 0}&tagid=0&sort=${req.sort === 'latest' ? 2 : 10}`
    if (req.categoryId) {
      param = this.categories.find((c) => c.id === req.categoryId)?.param || param
    }
    const raw = await fetchText(
      `${ctx.baseUrl}/manga-list/mangabz.ashx?action=getclasscomics&pageindex=${req.page}&pagesize=21&${param}`,
      ctx,
      { headers }
    )
    const list = JSON.parse(raw || '{}')?.UpdateComicItems || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => {
      const rawId = String(it.UrlKey || it.ID || '').replace(/^\/+|\/+$/g, '')
      const cid = /^\d+$/.test(rawId) ? `${rawId}yy` : rawId
      return {
        id: cid,
        sourceId: 'yymanhua',
        sourceName: 'YY漫画',
        title: String(it.Title || '').trim(),
        cover: fixUrl(it.ShowPicUrlB || it.ShowConver, 'https://cover.yymanhua.com'),
        coverReferer: `${ctx.baseUrl}/`,
        author: Array.isArray(it.Author) ? it.Author.join('、') : String(it.Author || ''),
        latestChapter: String(it.ShowLastPartName || '')
      }
    })
    return { items: dedupeSummaries(items), hasMore: list.length >= 21 }
  },
  async search(keyword, page, ctx) {
    const headers = { Referer: `${ctx.baseUrl}/` }
    const raw = await fetchText(
      `${ctx.baseUrl}/pager.ashx?t=3&pageindex=${page}&pagesize=12&f=0&title=${encodeURIComponent(keyword)}`,
      ctx,
      { headers }
    )
    const list = JSON.parse(raw || '[]')
    const items: ComicSummary[] = (Array.isArray(list) ? list : []).map((it: Record<string, any>) => {
      const rawId = String(it.Url || it.Id || '').replace(/^\/+|\/+$/g, '')
      const cid = /^\d+$/.test(rawId) ? `${rawId}yy` : rawId
      return {
        id: cid,
        sourceId: 'yymanhua',
        sourceName: 'YY漫画',
        title: String(it.Title || '').trim(),
        cover: fixUrl(it.BigPic || it.Pic, 'https://cover.yymanhua.com'),
        coverReferer: `${ctx.baseUrl}/`,
        author: Array.isArray(it.Author) ? it.Author.join('、') : '',
        latestChapter: String(it.LastPartShowName || '')
      }
    })
    return { items: dedupeSummaries(items), hasMore: items.length >= 12 }
  },
  async loadDetail(comicId, ctx) {
    const slug = /^\d+$/.test(comicId) ? `${comicId}yy` : comicId.replace(/^\/+|\/+$/g, '')
    const html = await fetchText(`${ctx.baseUrl}/${slug}/`, ctx, { headers: { Referer: `${ctx.baseUrl}/` } })
    const doc = new VeneraHtmlDocument(html)
    const title = (
      doc.querySelector('.detail-info-title')?.text ||
      doc.querySelector('.detail-main-top-info-title')?.text ||
      slug
    ).trim()
    const cover = fixUrl(
      doc.querySelector('img.detail-info-cover, .detail-main-top-cover-img')?.attributes['src'],
      'https://cover.yymanhua.com'
    )
    const description = (
      doc.querySelector('.detail-info-content, #long, .detail-main-content')?.text || ''
    )
      .replace(/\[\+展開\]|\[\+展开\]|\[-折疊\]|\[-折叠\]/g, '')
      .trim()
    const chapters: ComicChapter[] = doc
      .querySelectorAll('#chapterlistload > a, .detail-list > .detail-list-item > a')
      .reverse()
      .map((a, idx) => ({
        id: (a.attributes['href'] || '').replace(/^\/+|\/+$/g, ''),
        title: a.text.replace(/\s+/g, ' ').trim() || `第${idx + 1}话`,
        index: idx
      }))
    return {
      id: slug,
      sourceId: 'yymanhua',
      sourceName: 'YY漫画',
      title,
      cover,
      coverReferer: `${ctx.baseUrl}/`,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const html = await fetchText(`${ctx.baseUrl}/${chapterId.replace(/^\/+|\/+$/g, '')}/`, ctx, {
      headers: {
        Referer: `${ctx.baseUrl}/`,
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36'
      }
    })
    const unpacked = unpackDeanEdwardsPacker(html)
    const m = unpacked.match(/var\s+newImgs\s*=\s*(\[[^\]]+\])/)
    if (!m) return []
    try {
      const arr: string[] = JSON.parse(m[1].replace(/'/g, '"'))
      return arr
        .filter(Boolean)
        .map((u) => ({ url: fixUrl(u, 'https://image.yymanhua.com'), headers: { Referer: `${ctx.baseUrl}/` } }))
    } catch {
      return []
    }
  }
}

// =========================================================================
// 11. MangaDex (需代理 — 官方免费 API，严格过滤 safe/suggestive 无 18+，支持简繁中文)
// =========================================================================
const MD_HEADERS = {
  'User-Agent': 'CineBox/1.5 (https://github.com/q43353646/CineBox)',
  Accept: 'application/json'
}

function pickMdTitle(attrs: Record<string, any>): string {
  const alt: Array<Record<string, string>> = Array.isArray(attrs?.altTitles) ? attrs.altTitles : []
  for (const lang of ['zh', 'zh-hk', 'zh-ro']) {
    const found = alt.find((a) => a[lang])
    if (found?.[lang]) return found[lang]
  }
  const t = attrs?.title || {}
  return t['zh'] || t['zh-hk'] || t['en'] || Object.values(t)[0] || ''
}

function pickMdCover(item: Record<string, any>): string {
  const rel = (item?.relationships || []).find((r: any) => r?.type === 'cover_art')
  const fn = rel?.attributes?.fileName
  return fn ? `https://uploads.mangadex.org/covers/${item.id}/${fn}.512.jpg` : ''
}

const mangaDexAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'mangadex',
    name: 'MangaDex 中文',
    description: '需代理 · 全球最大免费开源漫画官方接口，全年龄安全筛选，支持简繁中文',
    defaultBaseUrl: 'https://api.mangadex.org',
    regions: ['jp', 'kr', 'cn'],
    requiresProxy: true,
    defaultEnabled: false
  },
  categories: [
    { id: 'hot', name: '中文高人气', param: 'order[followedCount]=desc' },
    { id: 'latest', name: '最新更新', param: 'order[latestUploadedChapter]=desc' },
    { id: 'jp', name: '日本漫画', param: 'originalLanguage[]=ja&order[followedCount]=desc' },
    { id: 'kr', name: '韩国漫画', param: 'originalLanguage[]=ko&order[followedCount]=desc' },
    { id: 'cn', name: '中国漫画', param: 'originalLanguage[]=zh&order[followedCount]=desc' },
    { id: 'completed', name: '已完结', param: 'status[]=completed&order[followedCount]=desc' }
  ],
  async loadCategory(req, ctx) {
    let extra = req.sort === 'latest' ? 'order[latestUploadedChapter]=desc' : 'order[followedCount]=desc'
    if (req.categoryId) {
      extra = this.categories.find((c) => c.id === req.categoryId)?.param || extra
    } else {
      if (req.region === 'jp') extra += '&originalLanguage[]=ja'
      else if (req.region === 'kr') extra += '&originalLanguage[]=ko'
      else if (req.region === 'cn') extra += '&originalLanguage[]=zh'
      if (req.status === 'serial') extra += '&status[]=ongoing'
      else if (req.status === 'completed') extra += '&status[]=completed'
    }
    const offset = (req.page - 1) * 24
    const url = `${ctx.baseUrl}/manga?limit=24&offset=${offset}&${extra}&availableTranslatedLanguage[]=zh&availableTranslatedLanguage[]=zh-hk&contentRating[]=safe&contentRating[]=suggestive&includes[]=cover_art`
    const raw = await fetchText(url, ctx, { headers: MD_HEADERS })
    const list = JSON.parse(raw || '{}')?.data || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => ({
      id: String(it.id || ''),
      sourceId: 'mangadex',
      sourceName: 'MangaDex 中文',
      title: pickMdTitle(it.attributes || {}),
      cover: pickMdCover(it),
      coverReferer: 'https://mangadex.org/',
      status: String(it.attributes?.status || '')
    }))
    return { items: dedupeSummaries(items), hasMore: list.length >= 24 }
  },
  async search(keyword, page, ctx) {
    const offset = (page - 1) * 20
    const url = `${ctx.baseUrl}/manga?limit=20&offset=${offset}&title=${encodeURIComponent(keyword)}&contentRating[]=safe&contentRating[]=suggestive&includes[]=cover_art&order[relevance]=desc`
    const raw = await fetchText(url, ctx, { headers: MD_HEADERS })
    const list = JSON.parse(raw || '{}')?.data || []
    const items: ComicSummary[] = list.map((it: Record<string, any>) => ({
      id: String(it.id || ''),
      sourceId: 'mangadex',
      sourceName: 'MangaDex 中文',
      title: pickMdTitle(it.attributes || {}),
      cover: pickMdCover(it),
      coverReferer: 'https://mangadex.org/',
      status: String(it.attributes?.status || '')
    }))
    return { items: dedupeSummaries(items), hasMore: list.length >= 20 }
  },
  async loadDetail(comicId, ctx) {
    const [infoRaw, feedRaw] = await Promise.all([
      fetchText(`${ctx.baseUrl}/manga/${comicId}?includes[]=cover_art&includes[]=author`, ctx, { headers: MD_HEADERS }),
      fetchText(
        `${ctx.baseUrl}/manga/${comicId}/feed?limit=200&translatedLanguage[]=zh&translatedLanguage[]=zh-hk&order[chapter]=asc&contentRating[]=safe&contentRating[]=suggestive`,
        ctx,
        { headers: MD_HEADERS }
      )
    ])
    const d = JSON.parse(infoRaw || '{}')?.data || {}
    const attrs = d.attributes || {}
    const descObj = attrs.description || {}
    const description = String(descObj['zh'] || descObj['zh-hk'] || descObj['en'] || '').trim()
    const authorRel = (d.relationships || []).find((r: any) => r?.type === 'author')
    const feed = JSON.parse(feedRaw || '{}')?.data || []
    const chapters: ComicChapter[] = feed.map((c: Record<string, any>, idx: number) => {
      const ca = c.attributes || {}
      const label = ca.chapter
        ? `第${ca.chapter}话${ca.title ? ` ${ca.title}` : ''}`
        : ca.title || `第${idx + 1}话`
      return { id: String(c.id || ''), title: label.trim(), index: idx }
    })
    return {
      id: comicId,
      sourceId: 'mangadex',
      sourceName: 'MangaDex 中文',
      title: pickMdTitle(attrs) || comicId,
      cover: pickMdCover(d),
      coverReferer: 'https://mangadex.org/',
      author: String(authorRel?.attributes?.name || ''),
      status: String(attrs.status || ''),
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const raw = await fetchText(`${ctx.baseUrl}/at-home/server/${chapterId}`, ctx, { headers: MD_HEADERS })
    const j = JSON.parse(raw || '{}')
    const base = j?.baseUrl
    const hash = j?.chapter?.hash
    const files: string[] = j?.chapter?.data || j?.chapter?.dataSaver || []
    const folder = j?.chapter?.data?.length ? 'data' : 'data-saver'
    if (!base || !hash) return []
    return files.map((fn) => ({ url: `${base}/${folder}/${hash}/${fn}`, headers: MD_HEADERS }))
  }
}

// =========================================================================
// 12. MyComic (需代理 + 支持一键过 Cloudflare 盾 — 日/韩/国漫大站)
// =========================================================================
const myComicAdapter: BuiltinComicAdapter = {
  meta: {
    id: 'mycomic',
    name: 'MYCOMIC',
    description: '需代理 · 日漫/韩漫/国漫全语区高清库，遇 CF 验证支持一键过盾',
    defaultBaseUrl: 'https://mycomic.com',
    regions: ['jp', 'kr', 'cn'],
    requiresProxy: true,
    supportsBypass: true,
    defaultEnabled: false
  },
  categories: [
    { id: 'views', name: '最高人气', param: 'sort=-views' },
    { id: 'update', name: '最近更新', param: 'sort=-update' },
    { id: 'jp', name: '日本', param: 'filter[country]=japan&sort=-views' },
    { id: 'kr', name: '韩国', param: 'filter[country]=korea&sort=-views' },
    { id: 'cn', name: '内地', param: 'filter[country]=china&sort=-views' },
    { id: 'hk', name: '港台', param: 'filter[country]=hongkong&sort=-views' },
    { id: 'serial', name: '连载中', param: 'filter[end]=0&sort=-update' },
    { id: 'completed', name: '已完结', param: 'filter[end]=1&sort=-views' }
  ],
  async loadCategory(req, ctx) {
    let qs = req.sort === 'latest' ? 'sort=-update' : 'sort=-views'
    if (req.categoryId) {
      qs = this.categories.find((c) => c.id === req.categoryId)?.param || qs
    } else {
      if (req.region === 'jp') qs = `filter[country]=japan&${qs}`
      else if (req.region === 'kr') qs = `filter[country]=korea&${qs}`
      else if (req.region === 'cn') qs = `filter[country]=china&${qs}`
      if (req.status === 'serial') qs += '&filter[end]=0'
      else if (req.status === 'completed') qs += '&filter[end]=1'
    }
    const html = await fetchText(`${ctx.baseUrl}/cn/comics?${qs}&page=${req.page}`, ctx, {
      headers: { Referer: `${ctx.baseUrl}/` }
    })
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('div.grid > div.group').map((el) => {
      const a = el.querySelector('a')
      const href = a?.attributes['href'] || ''
      const cid = href.match(/\/(?:cn\/)?comics\/(\d+)/)?.[1] || href
      const img = el.querySelector('img')
      const title = img?.attributes['alt'] || a?.attributes['title'] || a?.text?.trim() || ''
      const cover = fixUrl(img?.attributes['data-src'] || img?.attributes['src'], ctx.baseUrl)
      return {
        id: cid,
        sourceId: 'mycomic',
        sourceName: 'MYCOMIC',
        title,
        cover,
        coverReferer: `${ctx.baseUrl}/`,
        latestChapter: el.querySelector('div.truncate')?.text?.trim() || ''
      }
    })
    const clean = dedupeSummaries(items)
    return { items: clean, hasMore: clean.length >= 16 }
  },
  async search(keyword, page, ctx) {
    const html = await fetchText(
      `${ctx.baseUrl}/cn/comics?q=${encodeURIComponent(keyword)}&page=${page}`,
      ctx,
      { headers: { Referer: `${ctx.baseUrl}/` } }
    )
    const doc = new VeneraHtmlDocument(html)
    const items = doc.querySelectorAll('div.grid > div.group').map((el) => {
      const a = el.querySelector('a')
      const href = a?.attributes['href'] || ''
      const cid = href.match(/\/(?:cn\/)?comics\/(\d+)/)?.[1] || href
      const img = el.querySelector('img')
      return {
        id: cid,
        sourceId: 'mycomic',
        sourceName: 'MYCOMIC',
        title: img?.attributes['alt'] || a?.attributes['title'] || a?.text?.trim() || '',
        cover: fixUrl(img?.attributes['data-src'] || img?.attributes['src'], ctx.baseUrl),
        coverReferer: `${ctx.baseUrl}/`,
        latestChapter: el.querySelector('div.truncate')?.text?.trim() || ''
      }
    })
    return { items: dedupeSummaries(items), hasMore: items.length >= 16 }
  },
  async loadDetail(comicId, ctx) {
    const html = await fetchText(`${ctx.baseUrl}/cn/comics/${comicId}`, ctx, {
      headers: { Referer: `${ctx.baseUrl}/` }
    })
    const doc = new VeneraHtmlDocument(html)
    const title = (
      doc.querySelector('div[data-flux-card] div[data-flux-heading]')?.text ||
      doc.querySelector('h1')?.text ||
      comicId
    ).trim()
    const img = doc.querySelector('div[data-flux-card] img.object-cover')
    const cover = fixUrl(img?.attributes['data-src'] || img?.attributes['src'], ctx.baseUrl)
    const description = doc.querySelector('meta[name="description"]')?.attributes['content'] || ''
    const cleanHtml = html.replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&amp;/g, '&')
    const chapters: ComicChapter[] = []
    const seen = new Set<string>()
    const re = /chapters\s*:\s*(\[\s*\{[\s\S]*?\}\s*\])/g
    let m: RegExpExecArray | null
    while ((m = re.exec(cleanHtml)) !== null) {
      try {
        const arr = JSON.parse(m[1])
        for (const it of arr) {
          const id = String(it?.id || '')
          if (!id || seen.has(id)) continue
          seen.add(id)
          chapters.push({ id, title: String(it.title || `第${chapters.length + 1}话`), index: chapters.length })
        }
      } catch {
        // ignore invalid json block
      }
    }
    return {
      id: comicId,
      sourceId: 'mycomic',
      sourceName: 'MYCOMIC',
      title,
      cover,
      coverReferer: `${ctx.baseUrl}/`,
      description,
      latestChapter: chapters[chapters.length - 1]?.title || '',
      chapters
    }
  },
  async loadChapterImages(_comicId, chapterId, ctx) {
    const html = await fetchText(`${ctx.baseUrl}/cn/chapters/${chapterId}`, ctx, {
      headers: { Referer: `${ctx.baseUrl}/` }
    })
    const doc = new VeneraHtmlDocument(html)
    return doc
      .querySelectorAll('img[x-ref], img.page')
      .map((img) => img.attributes['data-src'] || img.attributes['src'] || '')
      .filter((u) => Boolean(u) && !u.startsWith('data:'))
      .map((u) => ({ url: fixUrl(u, ctx.baseUrl), headers: { Referer: `${ctx.baseUrl}/` } }))
  }
}

export const BUILTIN_COMIC_ADAPTERS: BuiltinComicAdapter[] = [
  baoziAdapter,
  godaAdapter,
  hipAdapter,
  zaimanhuaAdapter,
  dongmanlaAdapter,
  qimiaoAdapter,
  mh160Adapter,
  ykmhAdapter,
  copyMangaAdapter,
  yyAdapter,
  mangaDexAdapter,
  myComicAdapter
]

export const BUILTIN_COMIC_ADAPTER_MAP = new Map<string, BuiltinComicAdapter>(
  BUILTIN_COMIC_ADAPTERS.map((a) => [a.meta.id, a])
)

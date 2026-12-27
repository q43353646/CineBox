import * as pako from 'pako'
import type {
  AppSettings,
  DanmakuCandidate,
  DanmakuChannelBrief,
  DanmakuItem,
  DanmakuProviderId,
  DanmakuResult
} from '../shared/types'
import { buildUrlWithParams, decodeBase64ToBytes, type HttpTransport } from './httpClient'
import { md5Hex } from './md5'

const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
  28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
  54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
]

const UGC_NOISE_RE =
  /(一口气看完|深度解说|深度解析|逐帧解析|解说|速看|混剪|吐槽|盘点|剪辑|花絮|预告|彩蛋|幕后|reaction|血本无归|回顾|名场面|MAD|AMV|主题曲|片头曲|片尾曲|配音|二创|鬼畜|手书)/i

export function normalizeHexColor(val: unknown): string {
  if (val == null) return '#ffffff'
  const str = String(val).trim()
  if (/^#[0-9a-fA-F]{6}$/.test(str)) return str.toLowerCase()
  if (/^[0-9a-fA-F]{6}$/.test(str)) return `#${str.toLowerCase()}`
  const num = Number(str)
  if (!Number.isNaN(num) && num >= 0 && num <= 0xffffff) {
    return `#${Math.floor(num).toString(16).padStart(6, '0')}`
  }
  return '#ffffff'
}

export function extractEpisodeNumber(episodeName: string, fallbackIndex = 1): number {
  const s = String(episodeName || '').trim()
  const patterns = [
    /第\s*0*(\d{1,4})\s*[集话期回]/,
    /(?:ep|e)\s*0*(\d{1,4})/i,
    /(?:^|[^\d])0*(\d{1,4})(?:\s*$|集|话|期)/
  ]
  for (const p of patterns) {
    const m = s.match(p)
    if (m) {
      const n = parseInt(m[1], 10)
      if (n > 0 && n < 2000) return n
    }
  }
  return Math.max(1, fallbackIndex)
}

export function parseBilibiliXmlDanmaku(xml: string, source = 'xml'): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const regex = /<d\s+p="([^"]+)">([\s\S]*?)<\/d>/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(xml)) !== null) {
    const attrs = m[1].split(',')
    const time = parseFloat(attrs[0])
    const rawMode = parseInt(attrs[1] || '1', 10)
    const color = normalizeHexColor(attrs[3])
    const text = m[2]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim()

    if (!text || Number.isNaN(time) || time < 0) continue
    let mode: 0 | 1 | 2 = 0
    if (rawMode === 5) mode = 1
    else if (rawMode === 4) mode = 2
    items.push({ time, text, mode, color, source })
  }
  return items.sort((a, b) => a.time - b.time)
}

export function parseIqiyiXmlDanmaku(xml: string): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const bulletRegex = /<bulletInfo>([\s\S]*?)<\/bulletInfo>/g
  let m: RegExpExecArray | null
  while ((m = bulletRegex.exec(xml)) !== null) {
    const block = m[1]
    const contentM = block.match(/<content>([\s\S]*?)<\/content>/)
    const timeM = block.match(/<showTime>([0-9.]+)<\/showTime>/)
    const colorM = block.match(/<color>([^<]+)<\/color>/)
    const posM = block.match(/<position>(\d+)<\/position>/)

    const text = (contentM?.[1] || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim()
    const time = parseFloat(timeM?.[1] || '-1')
    if (!text || Number.isNaN(time) || time < 0) continue

    const pos = parseInt(posM?.[1] || '0', 10)
    const mode: 0 | 1 | 2 = pos === 1 ? 1 : pos === 2 ? 2 : 0
    const color = normalizeHexColor(colorM?.[1] || 'ffffff')
    items.push({ time, text, mode, color, source: 'iqiyi' })
  }
  return items
}

function inflateBytesToText(bytes: Uint8Array): string {
  const decoder = new TextDecoder('utf-8', { fatal: false })
  try {
    const plain = decoder.decode(bytes)
    if (plain.includes('<d ') || plain.includes('<i>') || plain.includes('<bulletInfo>')) {
      return plain
    }
  } catch {
    // ignore
  }
  for (const fn of [
    () => pako.inflate(bytes),
    () => pako.inflateRaw(bytes),
    () => pako.ungzip(bytes)
  ]) {
    try {
      const inflated = fn()
      if (inflated && inflated.length > 0) {
        const out = decoder.decode(inflated)
        if (out) return out
      }
    } catch {
      // try next algorithm
    }
  }
  return ''
}

function cleanNorm(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[《》【】\[\]()（）「」『』·•:：\-—_\s.,，。!?！？'"]+/g, '')
}

function titleScore(candTitle: string, query: string): number {
  const a = cleanNorm(candTitle)
  const b = cleanNorm(query)
  if (!a || !b) return 0
  if (a === b) return 100
  if (a.startsWith(b)) return 85
  if (a.includes(b)) return 70
  if (b.includes(a) && a.length >= 2) return 55
  const chars = Array.from(new Set(b.match(/[\u4e00-\u9fff]/g) || []))
  if (chars.length > 0) {
    const hit = chars.filter((c) => a.includes(c)).length
    return Math.round((hit / chars.length) * 50)
  }
  return 0
}

function signWbiParams(
  params: Record<string, string | number>,
  imgKey: string,
  subKey: string
): Record<string, string | number> {
  if (!imgKey || !subKey) return params
  const raw = imgKey + subKey
  const mixinKey = MIXIN_KEY_ENC_TAB.map((n) => raw[n] || '')
    .join('')
    .slice(0, 32)
  const wts = Math.floor(Date.now() / 1000)
  const merged: Record<string, string | number> = { ...params, wts }
  const query = Object.keys(merged)
    .sort()
    .map((k) => {
      const val = String(merged[k]).replace(/[!'()*]/g, '')
      return `${encodeURIComponent(k)}=${encodeURIComponent(val)}`
    })
    .join('&')
  const w_rid = md5Hex(query + mixinKey)
  return { ...merged, w_rid }
}

function parseDurationToSec(raw: unknown): number {
  const s = String(raw || '').trim()
  if (!s) return 0
  if (/^\d+$/.test(s)) return Number(s)
  const parts = s.split(':').map((n) => parseInt(n, 10))
  if (parts.some((n) => Number.isNaN(n))) return 0
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return 0
}

function safeJsonParse(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * 移动端 5 大国内视频平台直连弹幕 + 自定义弹幕接口引擎（零 Node 依赖，走原生 HttpTransport）
 */
export class MobileDanmakuEngine {
  private transport: HttpTransport
  private getSettings: () => AppSettings
  private cache = new Map<string, { at: number; result: DanmakuResult }>()
  private qqEpCache = new Map<string, Array<{ num: number; vid: string }>>()
  private iqiyiEpCache = new Map<string, Array<{ num: number; tvId: string; duration: number }>>()
  private youkuEpCache = new Map<string, Array<{ num: number; vid: string }>>()
  private mgtvEpCache = new Map<string, Array<{ num: number; cid: string; vid: string }>>()
  private biliSession = { cookie: '', imgKey: '', subKey: '', at: 0 }

  constructor(transport: HttpTransport, getSettings: () => AppSettings) {
    this.transport = transport
    this.getSettings = getSettings
  }

  clearCache(): void {
    this.cache.clear()
  }

  private async getJson(
    url: string,
    params?: Record<string, string | number | undefined>,
    headers?: Record<string, string>,
    timeoutMs = 7000
  ): Promise<Record<string, unknown>> {
    const res = await this.transport.request({
      url: buildUrlWithParams(url, params),
      method: 'GET',
      headers: { 'User-Agent': DESKTOP_UA, ...(headers || {}) },
      timeoutMs
    })
    return safeJsonParse(res.text)
  }

  private async getIqiyiUnifiedSearch(keyword: string): Promise<Array<Record<string, unknown>>> {
    try {
      const data = await this.getJson(
        'https://search.video.iqiyi.com/o',
        { if: 'html5', key: keyword, pageNum: 1, pageSize: 12, pos: 1 },
        { Referer: 'https://www.iqiyi.com/' },
        6500
      )
      const inner = (data.data || {}) as Record<string, unknown>
      return Array.isArray(inner.docinfos) ? (inner.docinfos as Array<Record<string, unknown>>) : []
    } catch {
      return []
    }
  }

  // ---- 1. Tencent QQ ----
  private extractQqVid(str: string): string {
    const mImg = String(str || '').match(/\/vpic_cover\/([a-zA-Z0-9]{11})\//)
    if (mImg) return mImg[1]
    const m1 = str.match(/v\.qq\.com\/x\/cover\/[a-zA-Z0-9]+\/([a-zA-Z0-9]{11})\.html/i)
    if (m1) return m1[1]
    const m2 = str.match(/v\.qq\.com\/x\/page\/([a-zA-Z0-9]{11})\.html/i)
    if (m2) return m2[1]
    const m3 = str.match(/[?&]vid=([a-zA-Z0-9]{11})/i)
    return m3 ? m3[1] : ''
  }

  private searchQqFromDocs(docs: Array<Record<string, unknown>>): DanmakuCandidate[] {
    const out: DanmakuCandidate[] = []
    for (const doc of docs) {
      const info = (doc.albumDocInfo || {}) as Record<string, unknown>
      if (info.siteId !== 'qq') continue
      const title = String(info.albumTitle || '').trim()
      const videoinfos = Array.isArray(info.videoinfos)
        ? (info.videoinfos as Array<Record<string, unknown>>)
        : []
      const episodes: Array<{ num: number; vid: string }> = []
      videoinfos.forEach((v, idx) => {
        const vid =
          this.extractQqVid(String(v.itemHImage || '')) ||
          this.extractQqVid(String(v.itemVImage || '')) ||
          this.extractQqVid(String(v.itemLink || ''))
        if (vid) episodes.push({ num: Number(v.itemNumber || idx + 1), vid })
      })
      if (episodes.length === 0) {
        const single =
          this.extractQqVid(String(info.albumHImage || '')) ||
          this.extractQqVid(String(info.albumVImage || ''))
        if (single) episodes.push({ num: 1, vid: single })
      }
      if (!title || episodes.length === 0) continue
      const key = `${title}_${episodes[0].vid}`
      this.qqEpCache.set(key, episodes)
      out.push({
        id: `qq:${key}`,
        provider: 'qq',
        providerName: '腾讯视频弹幕',
        title,
        year: String(info.releaseDate || '').slice(0, 4) || undefined,
        episodeCount: Number(info.itemTotalNumber || episodes.length),
        extra: { cacheKey: key, firstVid: episodes[0].vid }
      })
    }
    return out
  }

  private async fetchQqByVid(vid: string): Promise<DanmakuItem[]> {
    let segmentNames: string[] = []
    try {
      const base = await this.getJson(`https://dm.video.qq.com/barrage/base/${vid}`, undefined, undefined, 7000)
      const segIndex = base.segment_index as Record<string, { segment_start?: string; segment_name?: string }> | undefined
      if (segIndex && typeof segIndex === 'object') {
        segmentNames = Object.values(segIndex)
          .filter((e) => e?.segment_name)
          .sort((a, b) => Number(a.segment_start || 0) - Number(b.segment_start || 0))
          .map((e) => String(e.segment_name))
      }
    } catch {
      // fallback
    }
    if (segmentNames.length === 0) {
      for (let t = 0; t < 2700000; t += 30000) segmentNames.push(`t/v1/${t}/${t + 30000}`)
    }
    let picked = segmentNames
    if (picked.length > 16) {
      const step = picked.length / 16
      picked = Array.from({ length: 16 }, (_, i) => segmentNames[Math.floor(i * step)])
    }
    const all: DanmakuItem[] = []
    await Promise.all(
      picked.map(async (segName) => {
        try {
          const data = await this.getJson(
            `https://dm.video.qq.com/barrage/segment/${vid}/${segName}`,
            undefined,
            undefined,
            4500
          )
          const list = Array.isArray(data.barrage_list)
            ? (data.barrage_list as Array<Record<string, unknown>>)
            : []
          const sorted =
            list.length > 100
              ? [...list].sort((a, b) => Number(b.up_count || 0) - Number(a.up_count || 0)).slice(0, 100)
              : list
          for (const b of sorted) {
            const text = String(b.content || '').trim()
            const timeMs = Number(b.time_offset || -1)
            if (!text || Number.isNaN(timeMs) || timeMs < 0) continue
            let color = '#ffffff'
            let mode: 0 | 1 | 2 = 0
            if (typeof b.content_style === 'string' && b.content_style.startsWith('{')) {
              const st = safeJsonParse(b.content_style)
              if (st.color) color = normalizeHexColor(st.color)
              if (st.position === 2) mode = 1
              else if (st.position === 3) mode = 2
            }
            all.push({ time: Math.round((timeMs / 1000) * 10) / 10, text, mode, color, source: 'qq' })
          }
        } catch {
          // ignore
        }
      })
    )
    return this.capSorted(all)
  }

  // ---- 2. iQIYI ----
  private searchIqiyiFromDocs(docs: Array<Record<string, unknown>>): DanmakuCandidate[] {
    const out: DanmakuCandidate[] = []
    for (const doc of docs) {
      const info = (doc.albumDocInfo || {}) as Record<string, unknown>
      if (info.siteId !== 'iqiyi') continue
      const title = String(info.albumTitle || '').trim()
      if (!title || UGC_NOISE_RE.test(title)) continue
      const videoinfos = Array.isArray(info.videoinfos)
        ? (info.videoinfos as Array<Record<string, unknown>>)
        : []
      const episodes = videoinfos
        .filter((v) => v.tvId)
        .map((v, idx) => ({
          num: Number(v.itemNumber || idx + 1),
          tvId: String(v.tvId),
          duration: Number(v.timeLength || 2700)
        }))
      if (episodes.length === 0 && info.qipu_id) {
        episodes.push({ num: 1, tvId: String(info.qipu_id), duration: Number(info.duration || 5400) })
      }
      if (episodes.length === 0) continue
      const totalEps = Number(info.itemTotalNumber || episodes.length)
      if (totalEps <= 1 && episodes[0].duration > 0 && episodes[0].duration < 720) continue
      const albumId = String(info.albumId || info.qipu_id || episodes[0].tvId)
      this.iqiyiEpCache.set(albumId, episodes)
      out.push({
        id: `iqiyi:${albumId}`,
        provider: 'iqiyi',
        providerName: '爱奇艺弹幕',
        title,
        year: String(info.releaseDate || '').slice(0, 4) || undefined,
        episodeCount: totalEps,
        extra: {
          albumId,
          firstTvId: episodes[0].tvId,
          firstDuration: String(episodes[0].duration || 2700)
        }
      })
    }
    return out
  }

  private async fetchIqiyiByTvId(tvId: string, durationSec = 2700): Promise<DanmakuItem[]> {
    const s = String(tvId).replace(/\D/g, '')
    if (s.length < 4) return []
    const partA = s.slice(-4, -2)
    const partB = s.slice(-2)
    const segCount = Math.max(4, Math.min(16, Math.ceil(durationSec / 300)))
    const indices = Array.from({ length: segCount }, (_, i) => i + 1)
    const all: DanmakuItem[] = []
    await Promise.all(
      indices.map(async (segIdx) => {
        try {
          const url = `https://cmts.iqiyi.com/bullet/${partA}/${partB}/${s}_300_${segIdx}.z`
          const res = await this.transport.request({
            url,
            method: 'GET',
            responseType: 'base64',
            headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://www.iqiyi.com/' },
            timeoutMs: 5500
          })
          if (!res.base64) return
          const bytes = decodeBase64ToBytes(res.base64)
          if (bytes.length < 16) return
          const xml = inflateBytesToText(bytes)
          if (xml) all.push(...parseIqiyiXmlDanmaku(xml))
        } catch {
          // ignore
        }
      })
    )
    return this.capSorted(all)
  }

  // ---- 3. Bilibili ----
  private async getBiliSession(): Promise<{ cookie: string; imgKey: string; subKey: string }> {
    if (this.biliSession.cookie && this.biliSession.imgKey && Date.now() - this.biliSession.at < 20 * 60 * 1000) {
      return this.biliSession
    }
    try {
      const spi = await this.getJson('https://api.bilibili.com/x/frontend/finger/spi', undefined, {
        Referer: 'https://www.bilibili.com/'
      }, 4500)
      const d = (spi.data || {}) as Record<string, unknown>
      if (d.b_3) {
        this.biliSession.cookie = d.b_4 ? `buvid3=${d.b_3}; buvid4=${d.b_4}` : `buvid3=${d.b_3}`
      }
    } catch {
      // ignore
    }
    try {
      const nav = await this.getJson('https://api.bilibili.com/x/web-interface/nav', undefined, {
        Cookie: this.biliSession.cookie,
        Referer: 'https://www.bilibili.com/'
      }, 4500)
      const wbi = ((nav.data || {}) as Record<string, unknown>).wbi_img as Record<string, string> | undefined
      if (wbi?.img_url && wbi?.sub_url) {
        this.biliSession.imgKey = wbi.img_url.split('/').pop()?.split('.')[0] || ''
        this.biliSession.subKey = wbi.sub_url.split('/').pop()?.split('.')[0] || ''
      }
    } catch {
      // ignore
    }
    this.biliSession.at = Date.now()
    return this.biliSession
  }

  private async searchBilibili(keyword: string): Promise<DanmakuCandidate[]> {
    const { cookie, imgKey, subKey } = await this.getBiliSession()
    const headers = { Cookie: cookie, Referer: 'https://search.bilibili.com/' }
    const pgc: DanmakuCandidate[] = []
    const ugc: Array<DanmakuCandidate & { _rank: number }> = []

    await Promise.all(
      (['media_bangumi', 'media_ft', 'video'] as const).map(async (searchType) => {
        try {
          const params = signWbiParams({ search_type: searchType, keyword, page: 1 }, imgKey, subKey)
          const data = await this.getJson(
            'https://api.bilibili.com/x/web-interface/wbi/search/type',
            params,
            headers,
            5500
          )
          const list = Array.isArray((data.data as Record<string, unknown>)?.result)
            ? ((data.data as Record<string, unknown>).result as Array<Record<string, unknown>>)
            : []
          if (searchType === 'video') {
            for (const it of list.slice(0, 12)) {
              const title = String(it.title || '').replace(/<[^>]+>/g, '').trim()
              const bvid = String(it.bvid || '')
              const dur = parseDurationToSec(it.duration)
              const dmCount = Number(it.video_review || 0)
              if (!title || !bvid || UGC_NOISE_RE.test(title) || dur < 720 || dmCount <= 0) continue
              ugc.push({
                id: `bili:ugc:${bvid}`,
                provider: 'bilibili',
                providerName: '哔哩哔哩弹幕',
                title,
                episodeCount: dur >= 3600 ? 12 : 1,
                extra: { kind: 'ugc', bvid },
                _rank: dmCount
              })
            }
          } else {
            for (const it of list.slice(0, 5)) {
              const title = String(it.title || '').replace(/<[^>]+>/g, '').trim()
              if (!title || !it.season_id) continue
              pgc.push({
                id: `bili:${it.season_id}`,
                provider: 'bilibili',
                providerName: '哔哩哔哩弹幕',
                title,
                episodeCount: Number(it.ep_size || 0) || undefined,
                extra: { kind: 'pgc', seasonId: String(it.season_id) }
              })
            }
          }
        } catch {
          // ignore
        }
      })
    )
    ugc.sort((a, b) => b._rank - a._rank)
    return [...pgc, ...ugc.slice(0, 3).map(({ _rank: _, ...r }) => r)]
  }

  private async fetchBiliByCid(cid: string): Promise<DanmakuItem[]> {
    const { cookie } = await this.getBiliSession()
    const urls = [
      `https://comment.bilibili.com/${cid}.xml`,
      `https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}`
    ]
    for (const url of urls) {
      try {
        const res = await this.transport.request({
          url,
          method: 'GET',
          responseType: 'base64',
          headers: { 'User-Agent': DESKTOP_UA, Cookie: cookie, Referer: 'https://www.bilibili.com/' },
          timeoutMs: 6500
        })
        if (!res.base64) continue
        const xml = inflateBytesToText(decodeBase64ToBytes(res.base64))
        if (xml) {
          const parsed = parseBilibiliXmlDanmaku(xml, 'bilibili')
          if (parsed.length > 0) return parsed
        }
      } catch {
        // try next
      }
    }
    return []
  }

  // ---- 4. Youku ----
  private extractYoukuVid(url: string): string {
    const m = String(url || '').match(/id_([a-zA-Z0-9=]+)\.html/i)
    return m ? m[1] : ''
  }

  private searchYoukuFromDocs(docs: Array<Record<string, unknown>>): DanmakuCandidate[] {
    const out: DanmakuCandidate[] = []
    for (const doc of docs) {
      const info = (doc.albumDocInfo || {}) as Record<string, unknown>
      if (info.siteId !== 'youku') continue
      const title = String(info.albumTitle || '').trim()
      const videoinfos = Array.isArray(info.videoinfos)
        ? (info.videoinfos as Array<Record<string, unknown>>)
        : []
      const episodes: Array<{ num: number; vid: string }> = []
      videoinfos.forEach((v, idx) => {
        const vid = this.extractYoukuVid(String(v.itemLink || ''))
        if (vid) episodes.push({ num: Number(v.itemNumber || idx + 1), vid })
      })
      if (episodes.length === 0) {
        const single = this.extractYoukuVid(String(info.albumLink || ''))
        if (single) episodes.push({ num: 1, vid: single })
      }
      if (!title || episodes.length === 0) continue
      const cacheKey = `${title}_${episodes[0].vid}`
      this.youkuEpCache.set(cacheKey, episodes)
      out.push({
        id: `youku:${cacheKey}`,
        provider: 'youku',
        providerName: '优酷弹幕',
        title,
        year: String(info.releaseDate || '').slice(0, 4) || undefined,
        episodeCount: Number(info.itemTotalNumber || episodes.length),
        extra: { cacheKey, firstVid: episodes[0].vid }
      })
    }
    return out
  }

  private async fetchYoukuByVid(vid: string): Promise<DanmakuItem[]> {
    let iid = ''
    let durationSec = 2700
    try {
      const info = await this.getJson(
        'https://openapi.youku.com/v2/videos/show_basic.json',
        { client_id: '53e6cc67237fc59a', video_id: vid },
        undefined,
        5000
      )
      iid = String(info.id || '')
      durationSec = Number(info.duration || 2700)
    } catch {
      // ignore
    }
    if (!iid) return []
    const maxMin = Math.max(5, Math.min(45, Math.ceil(durationSec / 60)))
    const step = maxMin > 16 ? maxMin / 16 : 1
    const mats = Array.from({ length: Math.min(16, maxMin) }, (_, i) => Math.floor(i * step))
    const all: DanmakuItem[] = []
    await Promise.all(
      mats.map(async (mat) => {
        try {
          const data = await this.getJson(
            'https://service.danmu.youku.com/list',
            { mat, mcount: 1, ct: 1001, iid },
            { Referer: 'https://v.youku.com/' },
            5000
          )
          const list = Array.isArray(data.result) ? (data.result as Array<Record<string, unknown>>) : []
          for (const d of list) {
            const text = String(d.content || '').trim()
            const timeMs = Number(d.playat || -1)
            if (!text || Number.isNaN(timeMs) || timeMs < 0) continue
            let color = '#ffffff'
            let mode: 0 | 1 | 2 = 0
            if (typeof d.propertis === 'string' && d.propertis.startsWith('{')) {
              const p = safeJsonParse(d.propertis)
              if (p.color) color = normalizeHexColor(p.color)
              if (p.pos === 4) mode = 1
              else if (p.pos === 5) mode = 2
            }
            all.push({ time: Math.round((timeMs / 1000) * 10) / 10, text, mode, color, source: 'youku' })
          }
        } catch {
          // ignore
        }
      })
    )
    return this.capSorted(all)
  }

  // ---- 5. MangoTV (芒果 TV) ----
  private extractMgtvIds(url: string): { cid: string; vid: string } | null {
    const m = String(url || '').match(/mgtv\.com\/b\/(\d+)\/(\d+)\.html/i)
    return m ? { cid: m[1], vid: m[2] } : null
  }

  private searchMgtvFromDocs(docs: Array<Record<string, unknown>>): DanmakuCandidate[] {
    const out: DanmakuCandidate[] = []
    for (const doc of docs) {
      const info = (doc.albumDocInfo || {}) as Record<string, unknown>
      if (info.siteId !== 'mgtv' && info.siteId !== 'hunantv') continue
      const title = String(info.albumTitle || '').trim()
      const videoinfos = Array.isArray(info.videoinfos)
        ? (info.videoinfos as Array<Record<string, unknown>>)
        : []
      const episodes: Array<{ num: number; cid: string; vid: string }> = []
      videoinfos.forEach((v, idx) => {
        const ids = this.extractMgtvIds(String(v.itemLink || ''))
        if (ids) episodes.push({ num: Number(v.itemNumber || idx + 1), ...ids })
      })
      if (episodes.length === 0) {
        const single = this.extractMgtvIds(String(info.albumLink || ''))
        if (single) episodes.push({ num: 1, ...single })
      }
      if (!title || episodes.length === 0) continue
      const cacheKey = `${title}_${episodes[0].vid}`
      this.mgtvEpCache.set(cacheKey, episodes)
      out.push({
        id: `mgtv:${cacheKey}`,
        provider: 'mgtv',
        providerName: '芒果TV弹幕',
        title,
        year: String(info.releaseDate || '').slice(0, 4) || undefined,
        episodeCount: Number(info.itemTotalNumber || episodes.length),
        extra: { cacheKey, firstCid: episodes[0].cid, firstVid: episodes[0].vid }
      })
    }
    return out
  }

  private async fetchMgtvByIds(cid: string, vid: string): Promise<DanmakuItem[]> {
    const all: DanmakuItem[] = []
    // 先查芒果弹幕元数据拿 cdn 前缀，再并发拉前 40 分钟（16 段）
    let cdnPath = ''
    try {
      const meta = await this.getJson(
        'https://galaxy.bz.mgtv.com/getctlbarrage',
        { version: '8.1.39', abroad: 0, uuid: '', os: '10.0', platform: 0, deviceid: '', mac: '', vid, pid: '', cid, ticket: '' },
        { Referer: 'https://www.mgtv.com/' },
        5000
      )
      const d = (meta.data || {}) as Record<string, unknown>
      const cdnList = String(d.cdn_list || '').split(',')[0]
      const cdnVer = String(d.cdn_version || '')
      if (cdnList && cdnVer) {
        cdnPath = `https://${cdnList}/${cdnVer}`
      }
    } catch {
      // fallback to rdbarrage
    }

    const minutes = Array.from({ length: 16 }, (_, i) => i * 2)
    await Promise.all(
      minutes.map(async (min) => {
        try {
          const url = cdnPath
            ? `${cdnPath}/${min}.json`
            : buildUrlWithParams('https://galaxy.bz.mgtv.com/rdbarrage', {
                version: '2.0.0',
                vid,
                abroad: 0,
                pid: '',
                os: '',
                uuid: '',
                deviceid: '',
                cid,
                ticket: '',
                time: min * 60000,
                mac: '',
                platform: 0
              })
          const data = await this.getJson(url, undefined, { Referer: 'https://www.mgtv.com/', 'User-Agent': UA }, 4500)
          const items = Array.isArray((data.data as Record<string, unknown>)?.items)
            ? ((data.data as Record<string, unknown>).items as Array<Record<string, unknown>>)
            : []
          for (const d of items) {
            const text = String(d.content || '').trim()
            const timeMs = Number(d.time || -1)
            if (!text || Number.isNaN(timeMs) || timeMs < 0) continue
            all.push({
              time: Math.round((timeMs / 1000) * 10) / 10,
              text,
              mode: 0,
              color: '#ffffff',
              source: 'mgtv'
            })
          }
        } catch {
          // ignore
        }
      })
    )
    return this.capSorted(all)
  }

  // ---- 6. Custom Danmaku API ----
  private resolveCustomRoot(): { root: string; headers: Record<string, string> } {
    const s = this.getSettings()
    const rawBase = String(s.customDanmakuApi || '').trim().replace(/\/+$/, '')
    const token = String(s.customDanmakuToken || '').trim().replace(/^\/+|\/+$/g, '')
    if (!rawBase) return { root: '', headers: { 'User-Agent': DESKTOP_UA } }
    const headers: Record<string, string> = { 'User-Agent': DESKTOP_UA, Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const hasToken = token && rawBase.endsWith(`/${token}`)
    const root = token && !hasToken && !rawBase.includes('/api/v2') ? `${rawBase}/${token}` : rawBase
    return { root, headers }
  }

  private parseCustomComments(raw: unknown): DanmakuItem[] {
    if (typeof raw === 'string') {
      if (raw.includes('<d ')) return parseBilibiliXmlDanmaku(raw, 'custom')
      const obj = safeJsonParse(raw)
      return this.parseCustomComments(obj)
    }
    const obj = (raw || {}) as Record<string, unknown>
    const comments = Array.isArray(obj.comments)
      ? obj.comments
      : Array.isArray(obj.danmuku)
        ? obj.danmuku
        : []
    const out: DanmakuItem[] = []
    for (const c of comments as Array<Record<string, unknown>>) {
      if (typeof c.p === 'string' && typeof c.m === 'string') {
        const parts = c.p.split(',')
        const time = parseFloat(parts[0])
        const rawMode = parseInt(parts[1] || '1', 10)
        const color = normalizeHexColor(parts[2])
        const text = c.m.trim()
        if (!text || Number.isNaN(time) || time < 0) continue
        const mode: 0 | 1 | 2 = rawMode === 5 ? 1 : rawMode === 4 ? 2 : 0
        out.push({ time, text, mode, color, source: 'custom' })
      }
    }
    return this.capSorted(out)
  }

  private async searchCustom(keyword: string): Promise<DanmakuCandidate[]> {
    const { root, headers } = this.resolveCustomRoot()
    if (!root) return []
    try {
      const data = await this.getJson(`${root}/api/v2/search/episodes`, { anime: keyword }, headers, 6500)
      const animes = Array.isArray(data.animes) ? (data.animes as Array<Record<string, unknown>>) : []
      if (animes.length > 0) {
        return animes.slice(0, 6).map((a) => {
          const eps = Array.isArray(a.episodes) ? (a.episodes as Array<Record<string, unknown>>) : []
          return {
            id: `custom:${a.animeId}`,
            provider: 'custom' as const,
            providerName: '自定义弹幕接口',
            title: String(a.animeTitle || keyword),
            episodeCount: eps.length || undefined,
            extra: {
              animeId: String(a.animeId || ''),
              episodesJson: JSON.stringify(eps.map((e, idx) => ({ id: String(e.episodeId || ''), num: idx + 1 })))
            }
          }
        })
      }
    } catch {
      // fallback
    }
    return []
  }

  private capSorted(items: DanmakuItem[]): DanmakuItem[] {
    items.sort((a, b) => a.time - b.time)
    if (items.length <= 4500) return items
    const step = items.length / 4500
    return Array.from({ length: 4500 }, (_, i) => items[Math.floor(i * step)])
  }

  private isProviderEnabled(id: DanmakuProviderId): boolean {
    const s = this.getSettings()
    if (id === 'custom') return Boolean(s.customDanmakuApi && s.danmakuSources?.custom !== false)
    return s.danmakuSources?.[id] !== false
  }

  async searchCandidates(keyword: string): Promise<DanmakuCandidate[]> {
    const clean = keyword.trim()
    if (!clean) return []
    const [docs, biliCands, customCands] = await Promise.all([
      this.getIqiyiUnifiedSearch(clean),
      this.isProviderEnabled('bilibili') ? this.searchBilibili(clean) : Promise.resolve([]),
      this.isProviderEnabled('custom') ? this.searchCustom(clean) : Promise.resolve([])
    ])

    const all: DanmakuCandidate[] = [
      ...(this.isProviderEnabled('qq') ? this.searchQqFromDocs(docs) : []),
      ...(this.isProviderEnabled('iqiyi') ? this.searchIqiyiFromDocs(docs) : []),
      ...biliCands,
      ...(this.isProviderEnabled('youku') ? this.searchYoukuFromDocs(docs) : []),
      ...(this.isProviderEnabled('mgtv') ? this.searchMgtvFromDocs(docs) : []),
      ...customCands
    ]

    return all.sort((a, b) => titleScore(b.title, clean) - titleScore(a.title, clean))
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuResult> {
    let items: DanmakuItem[] = []
    if (candidate.provider === 'qq') {
      const eps = this.qqEpCache.get(candidate.extra.cacheKey) || []
      const target = eps.find((e) => e.num === episode) || eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
      const vid = target?.vid || candidate.extra.firstVid
      if (vid) items = await this.fetchQqByVid(vid)
    } else if (candidate.provider === 'iqiyi') {
      const albumId = candidate.extra.albumId
      let eps = this.iqiyiEpCache.get(albumId) || []
      let target = eps.find((e) => e.num === episode)
      if (!target && albumId) {
        const page = Math.ceil(Math.max(1, episode) / 50)
        const more = await this.getJson(
          `https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=${albumId}&page=${page}&size=50`,
          undefined,
          { Referer: 'https://www.iqiyi.com/' },
          6000
        )
        const rawList = Array.isArray((more.data as Record<string, unknown>)?.epsodelist)
          ? ((more.data as Record<string, unknown>).epsodelist as Array<Record<string, unknown>>)
          : []
        if (rawList.length > 0) {
          eps = rawList
            .filter((e) => e.tvId)
            .map((e, idx) => ({ num: Number(e.order || idx + 1), tvId: String(e.tvId), duration: Number(e.duration || 2700) }))
          this.iqiyiEpCache.set(albumId, eps)
          target = eps.find((e) => e.num === episode) || eps[episode - 1]
        }
      }
      if (!target && eps.length > 0) target = eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
      const tvId = target?.tvId || candidate.extra.firstTvId
      const dur = target?.duration || Number(candidate.extra.firstDuration || 2700)
      if (tvId) items = await this.fetchIqiyiByTvId(tvId, dur)
    } else if (candidate.provider === 'bilibili') {
      const { cookie } = await this.getBiliSession()
      const headers = { Cookie: cookie, Referer: 'https://www.bilibili.com/' }
      if (candidate.extra.kind === 'ugc' && candidate.extra.bvid) {
        const view = await this.getJson('https://api.bilibili.com/x/web-interface/view', { bvid: candidate.extra.bvid }, headers, 6000)
        const d = (view.data || {}) as Record<string, unknown>
        const pages = Array.isArray(d.pages) ? (d.pages as Array<Record<string, unknown>>) : []
        const cid =
          pages.length > 0
            ? String((pages[Math.max(0, Math.min(pages.length - 1, episode - 1))] || pages[0]).cid || '')
            : String(d.cid || '')
        if (cid) items = await this.fetchBiliByCid(cid)
      } else if (candidate.extra.seasonId) {
        const season = await this.getJson(
          'https://api.bilibili.com/pgc/view/web/season',
          { season_id: candidate.extra.seasonId },
          headers,
          6000
        )
        const eps = Array.isArray((season.result as Record<string, unknown>)?.episodes)
          ? ((season.result as Record<string, unknown>).episodes as Array<Record<string, unknown>>)
          : []
        const mainEps = eps.filter((e) => !/预告|PV|花絮/i.test(`${e.badge || ''} ${e.long_title || ''}`))
        const pool = mainEps.length > 0 ? mainEps : eps
        const target = pool.find((e) => Number(e.title) === episode) || pool[Math.max(0, Math.min(pool.length - 1, episode - 1))]
        if (target?.cid) items = await this.fetchBiliByCid(String(target.cid))
      }
    } else if (candidate.provider === 'youku') {
      const eps = this.youkuEpCache.get(candidate.extra.cacheKey) || []
      const target = eps.find((e) => e.num === episode) || eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
      const vid = target?.vid || candidate.extra.firstVid
      if (vid) items = await this.fetchYoukuByVid(vid)
    } else if (candidate.provider === 'mgtv') {
      const eps = this.mgtvEpCache.get(candidate.extra.cacheKey) || []
      const target = eps.find((e) => e.num === episode) || eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
      const cid = target?.cid || candidate.extra.firstCid
      const vid = target?.vid || candidate.extra.firstVid
      if (cid && vid) items = await this.fetchMgtvByIds(cid, vid)
    } else if (candidate.provider === 'custom') {
      const { root, headers } = this.resolveCustomRoot()
      if (root) {
        const eps = candidate.extra.episodesJson
          ? (JSON.parse(candidate.extra.episodesJson) as Array<{ id: string; num: number }>)
          : []
        const ep = eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
        if (ep?.id) {
          const res = await this.transport.request({
            url: buildUrlWithParams(`${root}/api/v2/comment/${ep.id}`, { format: 'json', withRelated: 'true' }),
            method: 'GET',
            headers,
            timeoutMs: 8000
          })
          items = this.parseCustomComments(res.text)
        }
      }
    }

    return {
      items,
      provider: candidate.provider,
      providerName: candidate.providerName,
      matchedTitle: candidate.title,
      episodeNumber: episode,
      candidates: [candidate]
    }
  }

  async fetchByUrl(officialUrl: string): Promise<DanmakuResult> {
    const url = String(officialUrl || '').trim()
    let items: DanmakuItem[] = []
    let provider = 'custom'
    let providerName = '官方链接弹幕'
    let title = '正片弹幕'

    if (/v\.qq\.com/i.test(url)) {
      provider = 'qq'
      providerName = '腾讯视频弹幕'
      let vid = this.extractQqVid(url)
      if (!vid) {
        const html = (await this.transport.request({ url, method: 'GET', headers: { 'User-Agent': DESKTOP_UA }, timeoutMs: 8000 })).text
        const m = html.match(/"vid"\s*:\s*"([a-zA-Z0-9]{11})"/)
        if (m) vid = m[1]
      }
      if (vid) items = await this.fetchQqByVid(vid)
    } else if (/iqiyi\.com/i.test(url)) {
      provider = 'iqiyi'
      providerName = '爱奇艺弹幕'
      const html = (await this.transport.request({ url, method: 'GET', headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://www.iqiyi.com/' }, timeoutMs: 8000 })).text
      const m = html.match(/"tvId"\s*:\s*(\d{8,})/) || html.match(/tvid=(\d{8,})/i)
      if (m) items = await this.fetchIqiyiByTvId(m[1], 3600)
    } else if (/bilibili\.com/i.test(url)) {
      provider = 'bilibili'
      providerName = '哔哩哔哩弹幕'
      const { cookie } = await this.getBiliSession()
      const headers = { Cookie: cookie, Referer: 'https://www.bilibili.com/' }
      const bv = url.match(/(BV[0-9A-Za-z]{10})/)
      const ep = url.match(/\/ep(\d+)/i)
      const ss = url.match(/\/ss(\d+)/i)
      if (bv) {
        const view = await this.getJson('https://api.bilibili.com/x/web-interface/view', { bvid: bv[1] }, headers, 6500)
        const cid = (view.data as Record<string, unknown>)?.cid
        if (cid) items = await this.fetchBiliByCid(String(cid))
      } else if (ep || ss) {
        const season = await this.getJson(
          'https://api.bilibili.com/pgc/view/web/season',
          ep ? { ep_id: ep[1] } : { season_id: ss![1] },
          headers,
          6500
        )
        const eps = Array.isArray((season.result as Record<string, unknown>)?.episodes)
          ? ((season.result as Record<string, unknown>).episodes as Array<Record<string, unknown>>)
          : []
        const target = ep ? eps.find((e) => String(e.id) === ep[1]) || eps[0] : eps[0]
        if (target?.cid) items = await this.fetchBiliByCid(String(target.cid))
      }
    } else if (/youku\.com/i.test(url)) {
      provider = 'youku'
      providerName = '优酷弹幕'
      const vid = this.extractYoukuVid(url)
      if (vid) items = await this.fetchYoukuByVid(vid)
    } else if (/mgtv\.com/i.test(url)) {
      provider = 'mgtv'
      providerName = '芒果TV弹幕'
      const ids = this.extractMgtvIds(url)
      if (ids) items = await this.fetchMgtvByIds(ids.cid, ids.vid)
    } else {
      const { root, headers } = this.resolveCustomRoot()
      if (root) {
        const res = await this.transport.request({
          url: `${root}/api/v2/comment?url=${encodeURIComponent(url)}&format=json`,
          method: 'GET',
          headers,
          timeoutMs: 8000
        })
        items = this.parseCustomComments(res.text)
      }
    }

    return {
      items,
      provider,
      providerName,
      matchedTitle: title,
      episodeNumber: 1,
      candidates: []
    }
  }

  async fetchAutoStream(
    title: string,
    episode: number,
    episodeName?: string,
    onUpdate?: (ev: {
      done: boolean
      activeResult?: DanmakuResult
      channels: DanmakuChannelBrief[]
      upgraded?: boolean
    }) => void
  ): Promise<DanmakuResult> {
    const epNum = episodeName ? extractEpisodeNumber(episodeName, episode) : Math.max(1, episode)
    const cacheKey = `${cleanNorm(title)}::${epNum}`
    const hit = this.cache.get(cacheKey)
    if (hit && Date.now() - hit.at < 20 * 60 * 1000) {
      onUpdate?.({ done: true, activeResult: hit.result, channels: hit.result.channels || [] })
      return hit.result
    }

    const candidates = await this.searchCandidates(title)
    // 每个平台取最匹配的 1 个候选并行拉取
    const perProvider = new Map<DanmakuProviderId, DanmakuCandidate>()
    for (const c of candidates) {
      if (!perProvider.has(c.provider) && titleScore(c.title, title) >= 30) {
        perProvider.set(c.provider, c)
      }
    }

    const targets = Array.from(perProvider.values())
    const channels: DanmakuChannelBrief[] = []
    let best: DanmakuResult | null = null

    await Promise.all(
      targets.map(async (cand) => {
        try {
          const res = await this.fetchByCandidate(cand, epNum)
          if (res.items.length === 0) return
          const brief: DanmakuChannelBrief = {
            candidate: { ...cand, count: res.items.length },
            count: res.items.length,
            episodeNumber: epNum
          }
          channels.push(brief)
          channels.sort((a, b) => b.count - a.count)

          const upgraded = !best || res.items.length > best.items.length
          if (upgraded) {
            best = {
              ...res,
              candidates,
              channels: [...channels]
            }
          }
          onUpdate?.({
            done: false,
            activeResult: best || undefined,
            channels: [...channels],
            upgraded
          })
        } catch {
          // ignore individual channel failure
        }
      })
    )

    const finalResult: DanmakuResult = best || {
      items: [],
      provider: 'none',
      providerName: '未匹配到弹幕',
      matchedTitle: title,
      episodeNumber: epNum,
      candidates,
      channels
    }
    finalResult.candidates = candidates
    finalResult.channels = channels
    if (finalResult.items.length > 0) {
      this.cache.set(cacheKey, { at: Date.now(), result: finalResult })
    }
    onUpdate?.({ done: true, activeResult: finalResult, channels })
    return finalResult
  }
}

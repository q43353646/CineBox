import crypto from 'crypto'
import zlib from 'zlib'
import axios from 'axios'
import type { DanmakuCandidate, DanmakuItem } from '../../../shared/types'
import { type DanmakuProvider, parseBilibiliXmlDanmaku } from '../types'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
  28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
  54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
]

const UGC_NOISE_RE =
  /(一口气看完|深度解说|深度解析|逐帧解析|解说|速看|混剪|吐槽|盘点|剪辑|花絮|预告|彩蛋|幕后|reaction|血本无归|回顾|名场面|MAD|AMV|主题曲|片头曲|片尾曲|配音|二创|鬼畜|手书)/i

function decodeBiliXmlBuffer(buf: Buffer): string {
  const str = buf.toString('utf8')
  if (str.includes('<d ') || str.includes('<i>')) return str
  try {
    return zlib.inflateRawSync(buf).toString('utf8')
  } catch {
    try {
      return zlib.inflateSync(buf).toString('utf8')
    } catch {
      try {
        return zlib.gunzipSync(buf).toString('utf8')
      } catch {
        return ''
      }
    }
  }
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
  const w_rid = crypto
    .createHash('md5')
    .update(query + mixinKey)
    .digest('hex')
  return { ...merged, w_rid }
}

export class BilibiliDanmakuProvider implements DanmakuProvider {
  id = 'bilibili' as const
  name = '哔哩哔哩弹幕'
  private cachedCookie = ''
  private imgKey = ''
  private subKey = ''
  private sessionAt = 0

  private async getSession(): Promise<{ cookie: string; imgKey: string; subKey: string }> {
    if (this.cachedCookie && this.imgKey && this.subKey && Date.now() - this.sessionAt < 20 * 60 * 1000) {
      return { cookie: this.cachedCookie, imgKey: this.imgKey, subKey: this.subKey }
    }

    try {
      const spiRes = await axios.get('https://api.bilibili.com/x/frontend/finger/spi', {
        timeout: 4500,
        headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' }
      })
      const b3 = String(spiRes.data?.data?.b_3 || '')
      const b4 = String(spiRes.data?.data?.b_4 || '')
      if (b3) {
        this.cachedCookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`
      }
    } catch {
      // fallback to homepage cookie
    }

    if (!this.cachedCookie) {
      try {
        const homeRes = await axios.get('https://www.bilibili.com/', {
          timeout: 4500,
          headers: { 'User-Agent': UA }
        })
        const setCookies = homeRes.headers['set-cookie'] || []
        this.cachedCookie = setCookies.map((c) => c.split(';')[0]).join('; ')
      } catch {
        this.cachedCookie = ''
      }
    }

    try {
      const navRes = await axios.get('https://api.bilibili.com/x/web-interface/nav', {
        timeout: 4500,
        headers: { 'User-Agent': UA, Cookie: this.cachedCookie, Referer: 'https://www.bilibili.com/' }
      })
      const imgUrl = String(navRes.data?.data?.wbi_img?.img_url || '')
      const subUrl = String(navRes.data?.data?.wbi_img?.sub_url || '')
      this.imgKey = imgUrl.split('/').pop()?.split('.')[0] || ''
      this.subKey = subUrl.split('/').pop()?.split('.')[0] || ''
    } catch {
      // keep previous keys if any
    }

    this.sessionAt = Date.now()
    return { cookie: this.cachedCookie, imgKey: this.imgKey, subKey: this.subKey }
  }

  async search(keyword: string): Promise<DanmakuCandidate[]> {
    const { cookie, imgKey, subKey } = await this.getSession()
    const headers = {
      'User-Agent': UA,
      Cookie: cookie,
      Referer: 'https://search.bilibili.com/'
    }

    const pgcCandidates: DanmakuCandidate[] = []
    const ugcCandidates: Array<DanmakuCandidate & { _dmRank: number }> = []

    const searchTypes = ['media_bangumi', 'media_ft', 'video'] as const
    await Promise.all(
      searchTypes.map(async (searchType) => {
        try {
          const params = signWbiParams({ search_type: searchType, keyword, page: 1 }, imgKey, subKey)
          const res = await axios.get('https://api.bilibili.com/x/web-interface/wbi/search/type', {
            timeout: 5500,
            headers,
            params
          })
          const list = Array.isArray(res.data?.data?.result) ? res.data.data.result : []

          if (searchType === 'video') {
            const kwLower = keyword.toLowerCase().replace(/\s+/g, '')
            for (const it of list.slice(0, 15)) {
              const title = String(it.title || '')
                .replace(/<[^>]+>/g, '')
                .trim()
              const bvid = String(it.bvid || '')
              const durSec = parseDurationToSec(it.duration)
              const dmCount = Number(it.video_review || 0)
              if (!title || !bvid) continue
              if (UGC_NOISE_RE.test(title)) continue
              // 至少 12 分钟且有真实弹幕的正片/全集分P稿件才作为兜底候选
              if (durSec < 720 || dmCount <= 0) continue
              const titleNorm = title.toLowerCase().replace(/\s+/g, '')
              if (kwLower.length >= 2 && !titleNorm.includes(kwLower.slice(0, Math.min(4, kwLower.length)))) {
                continue
              }
              ugcCandidates.push({
                id: `bili:ugc:${bvid}`,
                provider: 'bilibili',
                providerName: this.name,
                title,
                episodeCount: durSec >= 3600 ? 12 : 1,
                extra: {
                  kind: 'ugc',
                  bvid,
                  dmCount: String(dmCount)
                },
                _dmRank: dmCount
              })
            }
          } else {
            for (const it of list.slice(0, 5)) {
              const title = String(it.title || '')
                .replace(/<[^>]+>/g, '')
                .trim()
              if (!title || !it.season_id) continue
              pgcCandidates.push({
                id: `bili:${it.season_id}`,
                provider: 'bilibili',
                providerName: this.name,
                title,
                episodeCount: Number(it.ep_size || 0) || undefined,
                extra: {
                  kind: 'pgc',
                  seasonId: String(it.season_id)
                }
              })
            }
          }
        } catch {
          // ignore individual search type failure
        }
      })
    )

    ugcCandidates.sort((a, b) => b._dmRank - a._dmRank)
    const cleanUgc: DanmakuCandidate[] = ugcCandidates.slice(0, 3).map(({ _dmRank: _, ...rest }) => rest)
    return [...pgcCandidates, ...cleanUgc]
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuItem[]> {
    const { cookie } = await this.getSession()
    const headers = { 'User-Agent': UA, Cookie: cookie, Referer: 'https://www.bilibili.com/' }

    // UGC 全集分P / 单集兜底
    if (candidate.extra.kind === 'ugc' && candidate.extra.bvid) {
      try {
        const res = await axios.get('https://api.bilibili.com/x/web-interface/view', {
          timeout: 6000,
          params: { bvid: candidate.extra.bvid },
          headers
        })
        const pages: Array<Record<string, unknown>> = res.data?.data?.pages || []
        if (pages.length === 0) {
          const singleCid = res.data?.data?.cid
          return singleCid ? this.fetchByCid(String(singleCid), cookie) : []
        }

        // 过滤预告/OP/ED分P，优先按集号匹配分P
        const mainPages = pages.filter((p) => !/预告|PV|OP|ED|花絮/i.test(String(p.part || '')))
        const pool = mainPages.length > 0 ? mainPages : pages
        const epRegex = new RegExp(`(?:^|[^\\d])0*${episode}(?:$|[^\\d])`)
        const matchedPage =
          pool.find((p) => epRegex.test(String(p.part || ''))) ||
          pool[Math.max(0, Math.min(pool.length - 1, episode - 1))] ||
          pool[0]
        const cid = matchedPage?.cid
        return cid ? this.fetchByCid(String(cid), cookie) : []
      } catch {
        return []
      }
    }

    // 官方番剧 / 影视 PGC
    const seasonId = candidate.extra.seasonId
    if (!seasonId) return []
    const res = await axios.get('https://api.bilibili.com/pgc/view/web/season', {
      timeout: 6000,
      params: { season_id: seasonId },
      headers
    })
    const episodes: Array<Record<string, unknown>> = res.data?.result?.episodes || []
    if (episodes.length === 0) return []

    const mainEps = episodes.filter((e) => {
      const badge = String(e.badge || '')
      const title = String(e.long_title || e.title || '')
      return !/预告|PV|花絮/i.test(badge) && !/预告|PV/i.test(title)
    })
    const pool = mainEps.length > 0 ? mainEps : episodes
    const idx = Math.max(0, Math.min(pool.length - 1, episode - 1))
    const targetEp = pool.find((e) => Number(e.title) === episode) || pool[idx] || pool[0]
    const cid = targetEp?.cid
    if (!cid) return []

    return this.fetchByCid(String(cid), cookie)
  }

  private async fetchByCid(cid: string, cookie = ''): Promise<DanmakuItem[]> {
    const endpoints = [
      `https://comment.bilibili.com/${cid}.xml`,
      `https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}`
    ]
    for (const url of endpoints) {
      try {
        const res = await axios.get<ArrayBuffer>(url, {
          timeout: 6500,
          responseType: 'arraybuffer',
          headers: {
            'User-Agent': UA,
            Cookie: cookie,
            Referer: 'https://www.bilibili.com/'
          }
        })
        const xml = decodeBiliXmlBuffer(Buffer.from(res.data))
        if (xml) {
          const parsed = parseBilibiliXmlDanmaku(xml, 'bilibili')
          if (parsed.length > 0) return parsed
        }
      } catch {
        // try next endpoint
      }
    }
    return []
  }

  async fetchByUrl(officialUrl: string) {
    if (!/bilibili\.com/i.test(officialUrl)) return null
    const { cookie } = await this.getSession()
    const headers = { 'User-Agent': UA, Cookie: cookie, Referer: 'https://www.bilibili.com/' }

    const epMatch = officialUrl.match(/\/ep(\d+)/i)
    const ssMatch = officialUrl.match(/\/ss(\d+)/i)
    if (epMatch || ssMatch) {
      const params = epMatch ? { ep_id: epMatch[1] } : { season_id: ssMatch![1] }
      const res = await axios.get('https://api.bilibili.com/pgc/view/web/season', {
        timeout: 7000,
        params,
        headers
      })
      const episodes: Array<Record<string, unknown>> = res.data?.result?.episodes || []
      const ep = epMatch
        ? episodes.find((e) => String(e.id) === epMatch[1]) || episodes[0]
        : episodes[0]
      if (ep?.cid) {
        const items = await this.fetchByCid(String(ep.cid), cookie)
        return {
          items,
          title: String(res.data?.result?.season_title || ep.long_title || 'B站视频'),
          episode: 1
        }
      }
    }

    const bvMatch = officialUrl.match(/(BV[0-9A-Za-z]{10})/)
    if (bvMatch) {
      const res = await axios.get('https://api.bilibili.com/x/web-interface/view', {
        timeout: 7000,
        params: { bvid: bvMatch[1] },
        headers
      })
      const cid = res.data?.data?.cid
      if (cid) {
        const items = await this.fetchByCid(String(cid), cookie)
        return {
          items,
          title: String(res.data?.data?.title || bvMatch[1]),
          episode: 1
        }
      }
    }

    return null
  }
}

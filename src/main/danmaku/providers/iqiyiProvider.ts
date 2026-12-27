import zlib from 'zlib'
import axios from 'axios'
import type { DanmakuCandidate, DanmakuItem } from '../../../shared/types'
import { type DanmakuProvider, parseIqiyiXmlDanmaku } from '../types'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const UGC_TITLE_RE =
  /(一口气看完|深度解说|深度解析|血本无归|速看|解说|吐槽|盘点|混剪|剪辑|花絮|预告|彩蛋|幕后|reaction|#|【[^】]*解说)/i

interface IqiyiEpisodeBrief {
  num: number
  tvId: string
  duration: number
}

function inflateIqiyiBullet(buf: Buffer): string {
  try {
    return zlib.inflateSync(buf).toString('utf8')
  } catch {
    try {
      return zlib.inflateRawSync(buf).toString('utf8')
    } catch {
      try {
        return zlib.gunzipSync(buf).toString('utf8')
      } catch {
        const text = buf.toString('utf8')
        return text.includes('<bulletInfo>') ? text : ''
      }
    }
  }
}

export class IqiyiDanmakuProvider implements DanmakuProvider {
  id = 'iqiyi' as const
  name = '爱奇艺弹幕'
  private epCache = new Map<string, IqiyiEpisodeBrief[]>()

  async search(keyword: string): Promise<DanmakuCandidate[]> {
    try {
      const res = await axios.get('https://search.video.iqiyi.com/o', {
        timeout: 6500,
        params: {
          if: 'html5',
          key: keyword,
          pageNum: 1,
          pageSize: 12,
          pos: 1
        },
        headers: {
          'User-Agent': UA,
          Referer: 'https://www.iqiyi.com/'
        }
      })
      const docinfos: Array<Record<string, unknown>> = res.data?.data?.docinfos || []
      const candidates: DanmakuCandidate[] = []

      for (const doc of docinfos) {
        const info = (doc.albumDocInfo || {}) as Record<string, unknown>
        if (info.siteId !== 'iqiyi') continue

        // 过滤明显非正片（UGC解说、短视频、花絮）
        const docType = Number(doc.docType || info.docType || 0)
        const title = String(info.albumTitle || '').trim()
        if (!title || UGC_TITLE_RE.test(title)) continue

        const channel = String(info.channel || '')
        const isOfficialChannel =
          !channel || /(电视剧|电影|动漫|综艺|纪录片|儿童|少儿)/.test(channel)

        const videoinfos = Array.isArray(info.videoinfos)
          ? (info.videoinfos as Array<Record<string, unknown>>)
          : []
        const episodes: IqiyiEpisodeBrief[] = videoinfos
          .filter((v) => v.tvId)
          .map((v, idx) => ({
            num: Number(v.itemNumber || idx + 1),
            tvId: String(v.tvId),
            duration: Number(v.timeLength || 2700)
          }))

        if (episodes.length === 0 && info.qipu_id) {
          episodes.push({
            num: 1,
            tvId: String(info.qipu_id),
            duration: Number(info.duration || 5400)
          })
        }

        if (episodes.length === 0) continue

        const totalEps = Number(info.itemTotalNumber || episodes.length)
        const firstDur = episodes[0].duration || 0
        // 单集且时长小于 12 分钟的短视频/解说直接过滤
        if (totalEps <= 1 && firstDur > 0 && firstDur < 720) continue
        // 非官方频道且 docType 明确不是正片专辑(1)时过滤
        if (!isOfficialChannel && docType && docType !== 1) continue

        const albumId = String(info.albumId || info.qipu_id || episodes[0].tvId)
        this.epCache.set(albumId, episodes)

        candidates.push({
          id: `iqiyi:${albumId}`,
          provider: 'iqiyi',
          providerName: this.name,
          title,
          year: String(info.releaseDate || '').slice(0, 4) || undefined,
          episodeCount: totalEps,
          extra: {
            albumId,
            firstTvId: episodes[0].tvId,
            firstDuration: String(firstDur || 2700)
          }
        })
      }

      return candidates
    } catch {
      return []
    }
  }

  private async fetchEpisodeListByAlbumId(albumId: string, page = 1): Promise<IqiyiEpisodeBrief[]> {
    try {
      const res = await axios.get(
        `https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=${albumId}&page=${page}&size=50`,
        {
          timeout: 6000,
          headers: {
            'User-Agent': UA,
            Referer: 'https://www.iqiyi.com/'
          }
        }
      )
      const eps: Array<Record<string, unknown>> = res.data?.data?.epsodelist || []
      return eps
        .filter((e) => e.tvId)
        .map((e, idx) => ({
          num: Number(e.order || idx + 1),
          tvId: String(e.tvId),
          duration: Number(e.duration || 2700)
        }))
    } catch {
      return []
    }
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuItem[]> {
    const albumId = candidate.extra.albumId
    let episodes = this.epCache.get(albumId) || []

    let target = episodes.find((e) => e.num === episode)
    if (!target && albumId) {
      const page = Math.ceil(Math.max(1, episode) / 50)
      const more = await this.fetchEpisodeListByAlbumId(albumId, page)
      if (more.length > 0) {
        episodes = more
        this.epCache.set(albumId, more)
        target = more.find((e) => e.num === episode) || more[episode - 1]
      }
    }

    if (!target && episodes.length > 0) {
      target = episodes[Math.max(0, Math.min(episodes.length - 1, episode - 1))]
    }
    const tvId = target?.tvId || candidate.extra.firstTvId
    if (!tvId) return []

    const duration = target?.duration || Number(candidate.extra.firstDuration || 2700)
    return this.fetchByTvId(tvId, duration)
  }

  async fetchByTvId(tvId: string, durationSec = 2700): Promise<DanmakuItem[]> {
    const s = String(tvId).replace(/\D/g, '')
    if (s.length < 4) return []
    const partA = s.slice(-4, -2)
    const partB = s.slice(-2)
    const segmentCount = Math.max(4, Math.min(18, Math.ceil(durationSec / 300)))
    const indices = Array.from({ length: segmentCount }, (_, i) => i + 1)

    const all: DanmakuItem[] = []
    await Promise.all(
      indices.map(async (segIdx) => {
        try {
          const url = `https://cmts.iqiyi.com/bullet/${partA}/${partB}/${s}_300_${segIdx}.z`
          const res = await axios.get<ArrayBuffer>(url, {
            timeout: 5500,
            responseType: 'arraybuffer',
            headers: {
              'User-Agent': UA,
              Referer: 'https://www.iqiyi.com/',
              Accept: '*/*'
            }
          })
          const buf = Buffer.from(res.data)
          if (buf.length < 16) return
          const xml = inflateIqiyiBullet(buf)
          if (!xml) return
          const parsed = parseIqiyiXmlDanmaku(xml)
          all.push(...parsed)
        } catch {
          // 某段无弹幕或超长返回 404 忽略
        }
      })
    )

    all.sort((a, b) => a.time - b.time)
    if (all.length > 5000) {
      const step = all.length / 5000
      return Array.from({ length: 5000 }, (_, i) => all[Math.floor(i * step)])
    }
    return all
  }

  async fetchByUrl(officialUrl: string) {
    if (!/iqiyi\.com/i.test(officialUrl)) return null
    try {
      const res = await axios.get<string>(officialUrl, {
        timeout: 8000,
        responseType: 'text',
        headers: { 'User-Agent': UA, Referer: 'https://www.iqiyi.com/' }
      })
      const html = String(res.data || '')
      const tvIdMatch =
        html.match(/"tvId"\s*:\s*(\d{8,})/) ||
        html.match(/param\['tvid'\]\s*=\s*"(\d{8,})"/) ||
        html.match(/tvid=(\d{8,})/i)
      const titleMatch = html.match(/<title>([^<]+)<\/title>/i)
      if (!tvIdMatch) return null
      const items = await this.fetchByTvId(tvIdMatch[1], 3600)
      return {
        items,
        title: (titleMatch?.[1] || '爱奇艺视频').replace(/-.*$/, '').trim(),
        episode: 1
      }
    } catch {
      return null
    }
  }
}

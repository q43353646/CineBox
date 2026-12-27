import axios from 'axios'
import type { DanmakuCandidate, DanmakuItem } from '../../../shared/types'
import { type DanmakuProvider, normalizeHexColor } from '../types'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface TencentEpisodeBrief {
  num: number
  vid: string
  link: string
}

export class TencentDanmakuProvider implements DanmakuProvider {
  id = 'qq' as const
  name = '腾讯视频弹幕'
  private epCache = new Map<string, TencentEpisodeBrief[]>()

  private extractVidFromImage(imgUrl: string): string {
    const m = String(imgUrl || '').match(/\/vpic_cover\/([a-zA-Z0-9]{11})\//)
    return m ? m[1] : ''
  }

  private extractVidFromUrl(url: string): string {
    const m1 = url.match(/v\.qq\.com\/x\/cover\/[a-zA-Z0-9]+\/([a-zA-Z0-9]{11})\.html/i)
    if (m1) return m1[1]
    const m2 = url.match(/v\.qq\.com\/x\/page\/([a-zA-Z0-9]{11})\.html/i)
    if (m2) return m2[1]
    const m3 = url.match(/[?&]vid=([a-zA-Z0-9]{11})/i)
    if (m3) return m3[1]
    return ''
  }

  async search(keyword: string): Promise<DanmakuCandidate[]> {
    try {
      // 借助爱奇艺全网聚合搜索直取腾讯视频剧目与分集封面中的真实 vid（零跳转、高稳定）
      const res = await axios.get('https://search.video.iqiyi.com/o', {
        timeout: 8000,
        params: { if: 'html5', key: keyword, pageNum: 1, pageSize: 8 },
        headers: { 'User-Agent': UA }
      })
      const docinfos: Array<Record<string, unknown>> = res.data?.data?.docinfos || []
      const candidates: DanmakuCandidate[] = []

      for (const doc of docinfos) {
        const info = (doc.albumDocInfo || {}) as Record<string, unknown>
        if (info.siteId !== 'qq') continue
        const title = String(info.albumTitle || '').trim()
        const videoinfos = Array.isArray(info.videoinfos)
          ? (info.videoinfos as Array<Record<string, unknown>>)
          : []
        const episodes: TencentEpisodeBrief[] = []
        videoinfos.forEach((v, idx) => {
          const vid =
            this.extractVidFromImage(String(v.itemHImage || '')) ||
            this.extractVidFromImage(String(v.itemVImage || '')) ||
            this.extractVidFromUrl(String(v.itemLink || ''))
          if (vid) {
            episodes.push({
              num: Number(v.itemNumber || idx + 1),
              vid,
              link: String(v.itemLink || '')
            })
          }
        })

        // 单部电影可能只给了 albumHImage/albumVImage
        if (episodes.length === 0) {
          const singleVid =
            this.extractVidFromImage(String(info.albumHImage || '')) ||
            this.extractVidFromImage(String(info.albumVImage || ''))
          if (singleVid) {
            episodes.push({ num: 1, vid: singleVid, link: String(info.albumLink || '') })
          }
        }

        if (!title || episodes.length === 0) continue
        const key = `${title}_${episodes[0].vid}`
        this.epCache.set(key, episodes)

        candidates.push({
          id: `qq:${key}`,
          provider: 'qq',
          providerName: this.name,
          title,
          year: String(info.releaseDate || '').slice(0, 4) || undefined,
          episodeCount: Number(info.itemTotalNumber || episodes.length),
          extra: {
            cacheKey: key,
            firstVid: episodes[0].vid
          }
        })
      }

      return candidates
    } catch {
      return []
    }
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuItem[]> {
    const eps = this.epCache.get(candidate.extra.cacheKey) || []
    let target = eps.find((e) => e.num === episode)
    if (!target && eps.length > 0) {
      target = eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
    }
    const vid = target?.vid || candidate.extra.firstVid
    if (!vid) return []
    return this.fetchByVid(vid)
  }

  async fetchByVid(vid: string): Promise<DanmakuItem[]> {
    // 1. 拉取分段索引
    let segmentNames: string[] = []
    try {
      const baseRes = await axios.get(`https://dm.video.qq.com/barrage/base/${vid}`, {
        timeout: 8000,
        headers: { 'User-Agent': UA }
      })
      const segIndex = baseRes.data?.segment_index
      if (segIndex && typeof segIndex === 'object') {
        const entries = Object.values(segIndex as Record<string, { segment_start?: string; segment_name?: string }>)
          .filter((e) => e?.segment_name)
          .sort((a, b) => Number(a.segment_start || 0) - Number(b.segment_start || 0))
        segmentNames = entries.map((e) => String(e.segment_name))
      }
    } catch {
      // 回退默认前 60 分钟分段（每 30 秒一段）
    }

    if (segmentNames.length === 0) {
      for (let t = 0; t < 2700000; t += 30000) {
        segmentNames.push(`t/v1/${t}/${t + 30000}`)
      }
    }

    // 2. 控制最大并发拉取段数（整部剧均匀覆盖最多 18 段并行拉取，避免超时返回 0 弹幕）
    let picked = segmentNames
    if (picked.length > 18) {
      const step = picked.length / 18
      picked = Array.from({ length: 18 }, (_, i) => segmentNames[Math.floor(i * step)])
    }

    const all: DanmakuItem[] = []
    await Promise.all(
      picked.map(async (segName) => {
        try {
          const segUrl = `https://dm.video.qq.com/barrage/segment/${vid}/${segName}`
          const res = await axios.get(segUrl, {
            timeout: 4500,
            headers: { 'User-Agent': UA }
          })
          const list: Array<Record<string, unknown>> = res.data?.barrage_list || []
          // 单段 30 秒内按点赞热度优先保留最多 120 条，避免卡顿
          const sorted =
            list.length > 120
              ? [...list].sort((a, b) => Number(b.up_count || 0) - Number(a.up_count || 0)).slice(0, 120)
              : list

            for (const b of sorted) {
              const text = String(b.content || '').trim()
              const timeMs = Number(b.time_offset || -1)
              if (!text || Number.isNaN(timeMs) || timeMs < 0) continue

              let color = '#ffffff'
              let mode: 0 | 1 | 2 = 0
              if (typeof b.content_style === 'string' && b.content_style.startsWith('{')) {
                try {
                  const st = JSON.parse(b.content_style) as Record<string, unknown>
                  if (st.color) color = normalizeHexColor(st.color)
                  if (st.position === 2) mode = 1
                  else if (st.position === 3) mode = 2
                } catch {
                  // ignore style parse error
                }
              }

              all.push({
                time: Math.round((timeMs / 1000) * 10) / 10,
                text,
                mode,
                color,
                source: 'qq'
              })
            }
        } catch {
          // ignore missing segment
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
    if (!/v\.qq\.com/i.test(officialUrl)) return null
    let vid = this.extractVidFromUrl(officialUrl)
    let title = '腾讯视频'

    if (!vid) {
      try {
        const res = await axios.get<string>(officialUrl, {
          timeout: 9000,
          responseType: 'text',
          headers: { 'User-Agent': UA }
        })
        const html = String(res.data || '')
        const m = html.match(/"vid"\s*:\s*"([a-zA-Z0-9]{11})"/)
        const t = html.match(/<title>([^<]+)<\/title>/i)
        if (m) vid = m[1]
        if (t) title = t[1].replace(/[-_].*$/, '').trim()
      } catch {
        return null
      }
    }

    if (!vid) return null
    const items = await this.fetchByVid(vid)
    return { items, title, episode: 1 }
  }
}

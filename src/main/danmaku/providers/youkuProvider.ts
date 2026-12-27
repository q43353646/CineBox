import axios from 'axios'
import type { DanmakuCandidate, DanmakuItem } from '../../../shared/types'
import { type DanmakuProvider, normalizeHexColor } from '../types'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface YoukuEpisodeBrief {
  num: number
  vid: string
}

/**
 * 优酷原生直连弹幕提供器
 */
export class YoukuDanmakuProvider implements DanmakuProvider {
  id = 'youku' as const
  name = '优酷弹幕'
  private epCache = new Map<string, YoukuEpisodeBrief[]>()

  private extractVidFromUrl(url: string): string {
    const m = String(url || '').match(/id_([a-zA-Z0-9=]+)\.html/i)
    return m ? m[1] : ''
  }

  async search(keyword: string): Promise<DanmakuCandidate[]> {
    try {
      // 借助爱奇艺聚合索引提取优酷正片与分集链接中的真实 vid
      const res = await axios.get('https://search.video.iqiyi.com/o', {
        timeout: 6000,
        params: { if: 'html5', key: keyword, pageNum: 1, pageSize: 10 },
        headers: { 'User-Agent': UA }
      })
      const docinfos: Array<Record<string, unknown>> = res.data?.data?.docinfos || []
      const candidates: DanmakuCandidate[] = []

      for (const doc of docinfos) {
        const info = (doc.albumDocInfo || {}) as Record<string, unknown>
        if (info.siteId !== 'youku') continue
        const title = String(info.albumTitle || '').trim()
        const videoinfos = Array.isArray(info.videoinfos)
          ? (info.videoinfos as Array<Record<string, unknown>>)
          : []
        const episodes: YoukuEpisodeBrief[] = []
        videoinfos.forEach((v, idx) => {
          const vid = this.extractVidFromUrl(String(v.itemLink || ''))
          if (vid) {
            episodes.push({ num: Number(v.itemNumber || idx + 1), vid })
          }
        })
        if (episodes.length === 0) {
          const singleVid = this.extractVidFromUrl(String(info.albumLink || ''))
          if (singleVid) episodes.push({ num: 1, vid: singleVid })
        }
        if (!title || episodes.length === 0) continue

        const cacheKey = `${title}_${episodes[0].vid}`
        this.epCache.set(cacheKey, episodes)
        candidates.push({
          id: `youku:${cacheKey}`,
          provider: 'youku',
          providerName: this.name,
          title,
          year: String(info.releaseDate || '').slice(0, 4) || undefined,
          episodeCount: Number(info.itemTotalNumber || episodes.length),
          extra: {
            cacheKey,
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
    // 先取视频数字 iid 与时长
    let iid = ''
    let durationSec = 2700
    try {
      const infoRes = await axios.get('https://openapi.youku.com/v2/videos/show_basic.json', {
        timeout: 5000,
        params: { client_id: '53e6cc67237fc59a', video_id: vid },
        headers: { 'User-Agent': UA }
      })
      iid = String(infoRes.data?.id || '')
      durationSec = Number(infoRes.data?.duration || 2700)
    } catch {
      // ignore
    }
    if (!iid) return []

    const maxMinutes = Math.max(5, Math.min(45, Math.ceil(durationSec / 60)))
    const step = maxMinutes > 18 ? maxMinutes / 18 : 1
    const mats = Array.from({ length: Math.min(18, maxMinutes) }, (_, i) => Math.floor(i * step))

    const all: DanmakuItem[] = []
    await Promise.all(
      mats.map(async (mat) => {
        try {
          const res = await axios.get('https://service.danmu.youku.com/list', {
            timeout: 5000,
            params: {
              mat,
              mcount: 1,
              ct: 1001,
              iid
            },
            headers: { 'User-Agent': UA, Referer: 'https://v.youku.com/' }
          })
          const list: Array<Record<string, unknown>> = res.data?.result || []
          for (const d of list) {
            const text = String(d.content || '').trim()
            const timeMs = Number(d.playat || -1)
            if (!text || Number.isNaN(timeMs) || timeMs < 0) continue
            let color = '#ffffff'
            let mode: 0 | 1 | 2 = 0
            if (typeof d.propertis === 'string' && d.propertis.startsWith('{')) {
              try {
                const p = JSON.parse(d.propertis) as Record<string, unknown>
                if (p.color) color = normalizeHexColor(p.color)
                if (p.pos === 4) mode = 1
                else if (p.pos === 5) mode = 2
              } catch {
                // ignore
              }
            }
            all.push({
              time: Math.round((timeMs / 1000) * 10) / 10,
              text,
              mode,
              color,
              source: 'youku'
            })
          }
        } catch {
          // ignore
        }
      })
    )

    all.sort((a, b) => a.time - b.time)
    if (all.length > 5000) {
      const s = all.length / 5000
      return Array.from({ length: 5000 }, (_, i) => all[Math.floor(i * s)])
    }
    return all
  }

  async fetchByUrl(officialUrl: string) {
    if (!/youku\.com/i.test(officialUrl)) return null
    const vid = this.extractVidFromUrl(officialUrl)
    if (!vid) return null
    const items = await this.fetchByVid(vid)
    return { items, title: '优酷视频', episode: 1 }
  }
}

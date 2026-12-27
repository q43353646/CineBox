import axios from 'axios'
import type { DanmakuCandidate, DanmakuItem } from '../../../shared/types'
import { type DanmakuProvider, normalizeHexColor, parseBilibiliXmlDanmaku } from '../types'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * 可配置自定义弹幕接口提供器（支持标准弹幕搜索、分集查询、弹幕拉取与 Token 路径鉴权）
 */
export class CustomDanmakuApiProvider implements DanmakuProvider {
  id = 'custom' as const
  name = '自定义弹幕接口'
  private getApiBase: () => string
  private getToken: () => string

  constructor(getApiBase: () => string, getToken?: () => string) {
    this.getApiBase = getApiBase
    this.getToken = getToken || (() => '')
  }

  private resolveRootUrl(): { root: string; headers: Record<string, string> } {
    const rawBase = this.getApiBase().trim().replace(/\/+$/, '')
    const token = this.getToken().trim().replace(/^\/+|\/+$/g, '')
    if (!rawBase) return { root: '', headers: { 'User-Agent': UA } }

    const headers: Record<string, string> = { 'User-Agent': UA, Accept: 'application/json' }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
    // 如果用户填的是 https://xxx.com 且填了 token（huangxd-/danmu_api 默认路径为 /<token>/api/v2/...），自动拼路径前缀
    const hasTokenInPath = token && rawBase.endsWith(`/${token}`)
    const root = token && !hasTokenInPath && !rawBase.includes('/api/v2') ? `${rawBase}/${token}` : rawBase
    return { root, headers }
  }

  async search(keyword: string): Promise<DanmakuCandidate[]> {
    const { root, headers } = this.resolveRootUrl()
    if (!root) return []

    // 1. 优先尝试 /api/v2/search/episodes（一次拿全集）
    try {
      const res = await axios.get(`${root}/api/v2/search/episodes`, {
        timeout: 6500,
        params: { anime: keyword },
        headers
      })
      const animes: Array<Record<string, unknown>> = res.data?.animes || []
      if (animes.length > 0) {
        return animes.slice(0, 6).map((a) => {
          const eps = Array.isArray(a.episodes)
            ? (a.episodes as Array<Record<string, unknown>>)
            : []
          return {
            id: `custom:${a.animeId}`,
            provider: 'custom',
            providerName: this.name,
            title: String(a.animeTitle || keyword),
            episodeCount: eps.length || undefined,
            extra: {
              animeId: String(a.animeId || ''),
              episodesJson: JSON.stringify(
                eps.map((e, idx) => ({
                  id: String(e.episodeId || ''),
                  num: idx + 1,
                  title: String(e.episodeTitle || '')
                }))
              )
            }
          }
        })
      }
    } catch {
      // fallback to /api/v2/search/anime
    }

    // 2. 兼容 huangxd-/danmu_api 的 /api/v2/search/anime
    try {
      const res = await axios.get(`${root}/api/v2/search/anime`, {
        timeout: 6500,
        params: { keyword },
        headers
      })
      const animes: Array<Record<string, unknown>> = res.data?.animes || []
      return animes.slice(0, 6).map((a) => ({
        id: `custom:${a.animeId}`,
        provider: 'custom',
        providerName: this.name,
        title: String(a.animeTitle || keyword),
        episodeCount: Number(a.episodeCount || 0) || undefined,
        extra: {
          animeId: String(a.animeId || ''),
          episodesJson: ''
        }
      }))
    } catch {
      return []
    }
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuItem[]> {
    const { root, headers } = this.resolveRootUrl()
    if (!root) return []
    try {
      let eps: Array<{ id: string; num: number }> = []
      if (candidate.extra.episodesJson) {
        eps = JSON.parse(candidate.extra.episodesJson)
      }
      // 若通过 /api/v2/search/anime 查到，则再调 /api/v2/bangumi/:animeId 获取分集列表
      if (eps.length === 0 && candidate.extra.animeId) {
        const bgRes = await axios.get(`${root}/api/v2/bangumi/${candidate.extra.animeId}`, {
          timeout: 6500,
          headers
        })
        const rawEps: Array<Record<string, unknown>> = bgRes.data?.bangumi?.episodes || []
        eps = rawEps.map((e, idx) => ({
          id: String(e.episodeId || ''),
          num: idx + 1
        }))
      }
      if (eps.length === 0) return []
      const ep = eps[Math.max(0, Math.min(eps.length - 1, episode - 1))]
      if (!ep?.id) return []

      const res = await axios.get(`${root}/api/v2/comment/${ep.id}`, {
        timeout: 8000,
        params: { format: 'json', withRelated: true },
        headers
      })
      return this.parseCommentsPayload(res.data)
    } catch {
      return []
    }
  }

  async fetchByUrl(officialUrl: string) {
    const { root, headers } = this.resolveRootUrl()
    if (!root) return null
    try {
      // 兼容 huangxd-/danmu_api 的 /api/v2/comment?url=... 及通用 ?url=...
      const urls = root.includes('{url}')
        ? [root.replace('{url}', encodeURIComponent(officialUrl))]
        : [
            `${root}/api/v2/comment?url=${encodeURIComponent(officialUrl)}&format=json`,
            `${root}?url=${encodeURIComponent(officialUrl)}`
          ]
      for (const url of urls) {
        try {
          const res = await axios.get(url, { timeout: 8000, headers })
          const items = this.parseCommentsPayload(res.data)
          if (items.length > 0) {
            return { items, title: '自定义接口弹幕', episode: 1 }
          }
        } catch {
          // try next
        }
      }
      return null
    } catch {
      return null
    }
  }

  private parseCommentsPayload(data: unknown): DanmakuItem[] {
    if (typeof data === 'string' && data.includes('<d ')) {
      return parseBilibiliXmlDanmaku(data, 'custom')
    }
    if (!data || typeof data !== 'object') return []
    const root = data as Record<string, unknown>

    if (Array.isArray(root.comments)) {
      const out: DanmakuItem[] = []
      for (const c of root.comments as Array<Record<string, unknown>>) {
        const p = String(c.p || '').split(',')
        const time = parseFloat(p[0] || '-1')
        const rawMode = parseInt(p[1] || '1', 10)
        const color = normalizeHexColor(p[2])
        const text = String(c.m || '').trim()
        if (!text || Number.isNaN(time) || time < 0) continue
        const mode: 0 | 1 | 2 = rawMode === 5 ? 1 : rawMode === 4 ? 2 : 0
        out.push({ time, text, mode, color, source: 'custom' })
      }
      return out.sort((a, b) => a.time - b.time)
    }

    const arr = (root.danmuku || root.data) as unknown
    if (Array.isArray(arr)) {
      const out: DanmakuItem[] = []
      for (const row of arr) {
        if (Array.isArray(row) && row.length >= 5) {
          const time = parseFloat(String(row[0]))
          const rawType = String(row[1])
          const color = normalizeHexColor(row[2])
          const text = String(row[4] || '').trim()
          if (!text || Number.isNaN(time)) continue
          const mode: 0 | 1 | 2 =
            rawType === 'top' || rawType === '1' ? 1 : rawType === 'bottom' || rawType === '2' ? 2 : 0
          out.push({ time, text, mode, color, source: 'custom' })
        }
      }
      return out.sort((a, b) => a.time - b.time)
    }

    return []
  }
}

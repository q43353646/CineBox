import axios from 'axios'
import type {
  MediaCreditItem,
  MediaDetail,
  MediaReviewItem,
  MediaSummary
} from '../../shared/types'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface CacheEntry {
  at: number
  detail: MediaDetail
}

export class DetailService {
  private cache = new Map<string, CacheEntry>()

  private rexxarHeaders(doubanId: string) {
    return {
      'User-Agent': UA,
      Referer: `https://m.douban.com/movie/subject/${doubanId}/`,
      Accept: 'application/json, text/plain, */*'
    }
  }

  /**
   * 按片名反查豆瓣 ID 与类型（支持电影/剧集自动识别）
   */
  async resolveDoubanIdByTitle(
    title: string,
    year?: string
  ): Promise<{ id: string; kind: 'tv' | 'movie' } | null> {
    const clean = title
      .replace(/\s*(HD|BD|TS|TC|1080P|4K|国语|粤语|中字|完结|更新至.*|全\d+集)$/gi, '')
      .trim()
    if (!clean) return null

    try {
      const res = await axios.get('https://movie.douban.com/j/subject_suggest', {
        timeout: 6500,
        params: { q: clean },
        headers: { 'User-Agent': UA, Referer: 'https://movie.douban.com/' }
      })
      const list = Array.isArray(res.data) ? (res.data as Array<Record<string, unknown>>) : []
      if (list.length === 0) return null

      const picked =
        (year && list.find((it) => String(it.year || '') === String(year) && it.id)) ||
        list.find((it) => String(it.title || '').includes(clean) && it.id) ||
        list[0]

      if (!picked?.id) return null
      const kind: 'tv' | 'movie' =
        picked.episode || String(picked.type || '').toLowerCase() === 'tv' ? 'tv' : 'movie'
      return { id: String(picked.id), kind }
    } catch {
      return null
    }
  }

  async fetchMediaDetail(
    summary: MediaSummary,
    wrapImage: (url: string) => string
  ): Promise<MediaDetail> {
    let doubanId = summary.doubanId || ''
    let kind: 'tv' | 'movie' =
      summary.typeName && summary.typeName.includes('电影') ? 'movie' : 'tv'

    if (!doubanId) {
      const matched = await this.resolveDoubanIdByTitle(summary.title, summary.year)
      if (matched) {
        doubanId = matched.id
        kind = matched.kind
      }
    }

    if (doubanId) {
      const cached = this.cache.get(doubanId)
      if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
        return cached.detail
      }

      const detail = await this.fetchFromDoubanRexxar(doubanId, kind, summary, wrapImage)
      if (detail) {
        this.cache.set(doubanId, { at: Date.now(), detail })
        return detail
      }
    }

    // 兜底：无豆瓣条目时，用采集站自身元数据构建干净完整的详情对象
    return this.buildFallbackDetail(summary)
  }

  async fetchMoreReviews(
    doubanId: string,
    kind: 'tv' | 'movie',
    start: number,
    count: number,
    wrapImage: (url: string) => string
  ): Promise<{ reviews: MediaReviewItem[]; total: number }> {
    const headers = this.rexxarHeaders(doubanId)
    for (const k of [kind, kind === 'tv' ? 'movie' : 'tv']) {
      try {
        const res = await axios.get(
          `https://m.douban.com/rexxar/api/v2/${k}/${doubanId}/interests`,
          {
            timeout: 8000,
            params: { start, count, order_by: 'hot' },
            headers
          }
        )
        const rawList = Array.isArray(res.data?.interests)
          ? (res.data.interests as Array<Record<string, unknown>>)
          : []
        return {
          reviews: rawList.map((r) => this.mapReview(r, wrapImage)),
          total: Number(res.data?.total || rawList.length)
        }
      } catch {
        // try alternate kind
      }
    }
    return { reviews: [], total: 0 }
  }

  private async fetchFromDoubanRexxar(
    doubanId: string,
    initialKind: 'tv' | 'movie',
    fallback: MediaSummary,
    wrapImage: (url: string) => string
  ): Promise<MediaDetail | null> {
    const headers = this.rexxarHeaders(doubanId)
    let subject: Record<string, unknown> | null = null
    let actualKind: 'tv' | 'movie' = initialKind

    for (const k of [initialKind, initialKind === 'tv' ? 'movie' : 'tv'] as const) {
      try {
        const res = await axios.get(`https://m.douban.com/rexxar/api/v2/${k}/${doubanId}`, {
          timeout: 8500,
          headers
        })
        if (res.data && res.data.id) {
          subject = res.data as Record<string, unknown>
          actualKind = k
          break
        }
      } catch {
        // try alternate endpoint (tv vs movie)
      }
    }

    if (!subject) return null

    // 并行拉取评分透视、热门吐槽短评、演职员头像列表、关联推荐
    const [ratingRes, interestsRes, creditsRes, recsRes] = await Promise.allSettled([
      axios.get(`https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/rating`, {
        timeout: 7000,
        headers
      }),
      axios.get(`https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/interests`, {
        timeout: 7500,
        params: { start: 0, count: 15, order_by: 'hot' },
        headers
      }),
      axios.get(`https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/credits`, {
        timeout: 7500,
        headers
      }),
      axios.get(`https://m.douban.com/rexxar/api/v2/${actualKind}/${doubanId}/recommendations`, {
        timeout: 7500,
        headers
      })
    ])

    const ratingObj = (subject.rating || {}) as Record<string, unknown>
    const ratingData =
      ratingRes.status === 'fulfilled'
        ? (ratingRes.value.data as Record<string, unknown>)
        : {}
    const statsRaw = Array.isArray(ratingData.stats) ? (ratingData.stats as number[]) : []
    const ratingStats = statsRaw.length === 5 ? statsRaw : [0.02, 0.05, 0.15, 0.35, 0.43]

    const interestsData =
      interestsRes.status === 'fulfilled'
        ? (interestsRes.value.data as Record<string, unknown>)
        : {}
    const rawReviews = Array.isArray(interestsData.interests)
      ? (interestsData.interests as Array<Record<string, unknown>>)
      : []

    const creditsData =
      creditsRes.status === 'fulfilled'
        ? (creditsRes.value.data as Record<string, unknown>)
        : {}
    const rawCredits = Array.isArray(creditsData.items)
      ? (creditsData.items as Array<Record<string, unknown>>)
      : []

    const rawRecs =
      recsRes.status === 'fulfilled' && Array.isArray(recsRes.value.data)
        ? (recsRes.value.data as Array<Record<string, unknown>>)
        : []

    const picObj = (subject.pic || {}) as Record<string, string>
    const posterRaw = picObj.large || picObj.normal || String(subject.cover_url || '')
    const poster = posterRaw ? wrapImage(posterRaw) : fallback.poster

    const honors = Array.isArray(subject.honor_infos)
      ? (subject.honor_infos as Array<Record<string, unknown>>)
      : []
    const honor0 = honors[0]
    const honorText = honor0?.title
      ? honor0.rank
        ? `${honor0.title} #${honor0.rank}`
        : String(honor0.title)
      : undefined

    const genres = Array.isArray(subject.genres) ? (subject.genres as string[]) : []
    const countries = Array.isArray(subject.countries) ? (subject.countries as string[]) : []
    const languages = Array.isArray(subject.languages) ? (subject.languages as string[]) : []
    const durations = Array.isArray(subject.durations) ? (subject.durations as string[]) : []
    const pubdates = Array.isArray(subject.pubdate) ? (subject.pubdate as string[]) : []
    const aka = Array.isArray(subject.aka) ? (subject.aka as string[]) : []

    const rawTags = Array.isArray(subject.tags)
      ? (subject.tags as Array<Record<string, unknown> | string>)
      : []
    const tags: Array<{ name: string; count?: number }> = []
    for (const t of rawTags) {
      if (typeof t === 'string') tags.push({ name: t })
      else if (t && typeof t === 'object' && t.name) {
        tags.push({ name: String(t.name), count: Number(t.count || 0) || undefined })
      }
    }
    if (tags.length === 0) {
      for (const g of genres) tags.push({ name: g })
      for (const c of countries) tags.push({ name: c })
      if (subject.year) tags.push({ name: String(subject.year) })
    }

    return {
      id: `douban:${doubanId}`,
      doubanId,
      doubanUrl: String(subject.url || `https://movie.douban.com/subject/${doubanId}/`),
      mediaKind: actualKind,
      title: String(subject.title || fallback.title),
      originalTitle: String(subject.original_title || '') || undefined,
      aka,
      poster,
      backdrop: poster,
      pubdate: pubdates[0] || String(subject.year || fallback.year || ''),
      year: String(subject.year || fallback.year || ''),
      rating: Number(ratingObj.value || fallback.rating || 0),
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
      intro: String(subject.intro || fallback.description || '暂无剧情简介'),
      reviews: rawReviews.map((r) => this.mapReview(r, wrapImage)),
      reviewsTotal: Number(interestsData.total || rawReviews.length),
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
  }

  private mapReview(r: Record<string, unknown>, wrapImage: (url: string) => string): MediaReviewItem {
    const user = (r.user || {}) as Record<string, unknown>
    const rating = (r.rating || {}) as Record<string, unknown>
    const avatarRaw = String(user.avatar || '')
    return {
      id: String(r.id || Math.random().toString(36).slice(2)),
      author: String(user.name || '豆瓣网友'),
      avatar: avatarRaw ? wrapImage(avatarRaw) : '',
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

  private buildFallbackDetail(summary: MediaSummary): MediaDetail {
    const actors = (summary.actors || '')
      .split(/[,，/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const directors = (summary.director || '')
      .split(/[,，/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)

    const credits: MediaCreditItem[] = [
      ...directors.map((name, i) => ({
        id: `dir_${i}`,
        name,
        avatar: '',
        role: '导演',
        category: 'director' as const
      })),
      ...actors.map((name, i) => ({
        id: `act_${i}`,
        name,
        avatar: '',
        role: '主演',
        category: 'actor' as const
      }))
    ]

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
      tags: [summary.typeName, summary.area, summary.year]
        .filter(Boolean)
        .map((name) => ({ name: String(name) })),
      durations: [],
      intro: summary.description || '暂无剧情简介，可点击「选集与线路」直接播放。',
      reviews: [],
      reviewsTotal: 0,
      credits,
      recommendations: []
    }
  }
}

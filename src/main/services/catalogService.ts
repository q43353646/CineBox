import axios from 'axios'
import type { CatalogQuery, CatalogResponse, MediaSummary } from '../../shared/types'

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface CacheEntry {
  expiresAt: number
  data: CatalogResponse
}

export class CatalogService {
  private cache = new Map<string, CacheEntry>()

  async fetchDoubanCatalog(
    query: CatalogQuery,
    wrapImage: (url: string) => string
  ): Promise<CatalogResponse> {
    const page = Math.max(1, query.page || 1)
    const pageSize = query.pageSize || 24
    const start = (page - 1) * pageSize
    const cacheKey = JSON.stringify({
      t: query.mediaType,
      tag: query.tag,
      genre: query.genre,
      region: query.region,
      year: query.year,
      sort: query.sort,
      page
    })

    const hit = this.cache.get(cacheKey)
    if (hit && hit.expiresAt > Date.now()) {
      return hit.data
    }

    try {
      // 当仅按预设标签（热门/国产剧/美剧/韩剧/日剧/日漫/综艺/豆瓣高分）浏览且未选细粒度地区/年份/类型时，走 search_subjects（响应更快、热剧覆盖最新）
      const useSimpleTag =
        !query.genre &&
        !query.region &&
        !query.year &&
        query.tag &&
        query.tag !== '全部' &&
        (query.mediaType === 'tv' || query.mediaType === 'movie')

      let items: MediaSummary[] = []

      if (useSimpleTag) {
        const sortMap: Record<string, string> = {
          U: 'recommend',
          T: 'recommend',
          S: 'rank',
          R: 'time'
        }
        const url = 'https://movie.douban.com/j/search_subjects'
        const res = await axios.get(url, {
          timeout: 10000,
          params: {
            type: query.mediaType === 'movie' ? 'movie' : 'tv',
            tag: query.tag,
            sort: sortMap[query.sort || 'U'] || 'recommend',
            page_limit: pageSize,
            page_start: start
          },
          headers: {
            'User-Agent': DEFAULT_UA,
            Referer: 'https://movie.douban.com/'
          }
        })
        const subjects = Array.isArray(res.data?.subjects) ? res.data.subjects : []
        items = subjects.map((s: Record<string, unknown>) => ({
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
        // 多维精细筛选走 new_search_subjects（覆盖电影/电视剧/综艺/动漫 + 地区 + 年份 + 类型）
        const typeTagMap: Record<string, string> = {
          tv: '电视剧',
          movie: '电影',
          show: '综艺',
          anime: '动漫'
        }
        const tags: string[] = [typeTagMap[query.mediaType || 'tv'] || '电视剧']
        if (query.tag && query.tag !== '全部' && query.tag !== '热门' && !tags.includes(query.tag)) {
          tags.push(query.tag)
        }

        const params: Record<string, string | number> = {
          sort: query.sort || 'U',
          range: '0,10',
          tags: tags.join(','),
          start,
          limit: pageSize
        }
        if (query.genre && query.genre !== '全部') params.genres = query.genre
        if (query.region && query.region !== '全部') params.countries = query.region
        if (query.year && query.year !== '全部') {
          params.year_range = query.year.includes(',') ? query.year : `${query.year},${query.year}`
        }

        const res = await axios.get('https://movie.douban.com/j/new_search_subjects', {
          timeout: 10000,
          params,
          headers: {
            'User-Agent': DEFAULT_UA,
            Referer: 'https://movie.douban.com/tag/'
          }
        })
        const list = Array.isArray(res.data?.data) ? res.data.data : []
        items = list.map((s: Record<string, unknown>) => ({
          id: `douban:${s.id}`,
          doubanId: String(s.id || ''),
          doubanUrl: String(s.url || ''),
          title: String(s.title || ''),
          poster: wrapImage(String(s.cover || '')),
          rating: String(s.rate || ''),
          actors: Array.isArray(s.casts) ? (s.casts as string[]).join(' / ') : '',
          director: Array.isArray(s.directors) ? (s.directors as string[]).join(' / ') : '',
          typeName: typeTagMap[query.mediaType || 'tv'] || '影视',
          remarks: s.rate ? `豆瓣 ${s.rate}` : ''
        }))
      }

      const result: CatalogResponse = {
        items,
        hasMore: items.length >= pageSize
      }
      this.cache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, data: result })
      return result
    } catch (err) {
      return {
        items: [],
        hasMore: false,
        warning: `豆瓣榜单请求受限或超时（${(err as Error).message}），可切换到「源站直览」模式正常浏览`
      }
    }
  }
}

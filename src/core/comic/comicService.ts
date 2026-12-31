import type {
  ComicAggregatedDiscoverItem,
  ComicAggregatedDiscoverUpdate,
  ComicAggregatedResult,
  ComicDetail,
  ComicDiscoverQuery,
  ComicDiscoverResponse,
  ComicImagePage,
  ComicReaderPrefs,
  ComicRegionChannel,
  ComicSourceMeta,
  ComicSourceUserPref,
  ComicSummary
} from '../../shared/types'
import {
  buildComicSearchKeywords,
  normalizeComicTitle,
  scoreComicTitleMatch
} from '../../shared/comicChapterMatch'
import {
  BUILTIN_COMIC_ADAPTERS,
  BUILTIN_COMIC_ADAPTER_MAP,
  type BuiltinComicAdapter,
  type ComicAdapterContext
} from './builtinSources'
import { CloudflareChallengeError, type ComicRuntimeTransport } from './veneraRuntime'

const PREFERRED_COVER_SOURCES = new Set(['baozimh', 'hipmh', 'zaimanhua', 'goda'])
const DIRTY_COMIC_TITLE_RE = /^(?:第?\s*\d+(?:\.\d+)?\s*[话話回章集卷期]|更新至|最新|ch\.?\s*\d+|\d+)$/i

function isValidAggregatedComicTitle(title: string): boolean {
  const t = String(title || '').trim()
  if (t.length < 2) return false
  return !DIRTY_COMIC_TITLE_RE.test(t)
}

export const COMIC_GENRES = [
  '全部',
  '热血',
  '玄幻',
  '都市',
  '恋爱',
  '奇幻',
  '穿越',
  '古风',
  '搞笑',
  '冒险',
  '悬疑',
  '科幻',
  '校园',
  '武侠',
  '格斗',
  '系统'
]

export function mergeComicSourcesWithPrefs(prefs: ComicSourceUserPref[]): ComicSourceMeta[] {
  const prefMap = new Map(prefs.map((p) => [p.id, p]))
  return BUILTIN_COMIC_ADAPTERS.map((adapter, idx) => {
    const p = prefMap.get(adapter.meta.id)
    return {
      ...adapter.meta,
      enabled: p ? p.enabled : adapter.meta.defaultEnabled,
      order: p ? p.order : idx,
      customBaseUrl: p?.customBaseUrl || undefined,
      status: 'unknown' as const
    }
  }).sort((a, b) => a.order - b.order)
}

export function buildComicImageProxyUrl(
  rawUrl: string,
  proxyBaseUrl: string,
  opts: {
    referer?: string
    origin?: string
    ua?: string
    requiresProxy?: boolean
    manualProxyUrl?: string
    fast?: boolean
  } = {}
): string {
  const clean = String(rawUrl || '').trim()
  if (!clean) return ''
  if (clean.startsWith('blob:') || clean.startsWith('data:')) return clean
  if (!proxyBaseUrl) return clean
  if (clean.startsWith(proxyBaseUrl)) return clean
  const params = new URLSearchParams({ url: clean })
  if (opts.referer) params.set('referer', opts.referer)
  if (opts.origin) params.set('origin', opts.origin)
  if (opts.ua) params.set('ua', opts.ua)
  if (opts.requiresProxy) params.set('useProxy', '1')
  if (opts.requiresProxy && opts.manualProxyUrl) params.set('proxy', opts.manualProxyUrl)
  if (opts.fast) params.set('fast', '1')
  return `${proxyBaseUrl}/proxy/comic-image?${params.toString()}`
}

export class ComicService {
  constructor(private readonly transport: ComicRuntimeTransport) {}

  private buildCtx(source: ComicSourceMeta): ComicAdapterContext {
    const baseUrl = (source.customBaseUrl || source.defaultBaseUrl).replace(/\/+$/, '')
    return {
      baseUrl,
      transport: this.transport,
      requiresProxy: source.requiresProxy
    }
  }

  private getAdapter(sourceId: string): BuiltinComicAdapter {
    const adapter = BUILTIN_COMIC_ADAPTER_MAP.get(sourceId)
    if (!adapter) throw new Error(`未知漫画源: ${sourceId}`)
    return adapter
  }

  /**
   * 为指定语区挑选当前活跃主力源（尊重用户指定 -> 已启用直连匹配 -> 兜底第一个已启用源）
   */
  resolveActiveSourceForChannel(
    channel: ComicRegionChannel,
    sources: ComicSourceMeta[],
    readerPrefs?: ComicReaderPrefs,
    explicitSourceId?: string
  ): ComicSourceMeta {
    const enabled = sources.filter((s) => s.enabled)
    const pool = enabled.length > 0 ? enabled : sources

    if (explicitSourceId) {
      const hit = sources.find((s) => s.id === explicitSourceId)
      if (hit) return hit
    }

    if (channel !== 'source') {
      const preferredId = readerPrefs?.defaultRegionSources?.[channel]
      if (preferredId) {
        const hit = pool.find((s) => s.id === preferredId)
        if (hit) return hit
      }
      const regionKey = channel === 'recommend' ? 'cn' : channel
      const directRegionHit = pool.find((s) => !s.requiresProxy && s.regions.includes(regionKey))
      if (directRegionHit) return directRegionHit
      const anyRegionHit = pool.find((s) => s.regions.includes(regionKey))
      if (anyRegionHit) return anyRegionHit
    }

    return pool[0] || sources[0]
  }

  getSourceCategories(sourceId: string) {
    return BUILTIN_COMIC_ADAPTER_MAP.get(sourceId)?.categories || []
  }

  async discover(
    query: ComicDiscoverQuery,
    sources: ComicSourceMeta[],
    readerPrefs?: ComicReaderPrefs
  ): Promise<ComicDiscoverResponse> {
    const active = this.resolveActiveSourceForChannel(
      query.channel,
      sources,
      readerPrefs,
      query.sourceId
    )
    const adapter = this.getAdapter(active.id)
    const ctx = this.buildCtx(active)

    try {
      const res = await adapter.loadCategory(
        {
          region: query.channel,
          genre: query.genre,
          status: query.status,
          sort: query.sort,
          categoryId: query.channel === 'source' ? query.categoryId || adapter.categories[0]?.id : undefined,
          page: Math.max(1, query.page || 1)
        },
        ctx
      )
      return {
        items: res.items,
        hasMore: res.hasMore,
        activeSourceId: active.id,
        activeSourceName: active.name,
        categories: adapter.categories
      }
    } catch (err) {
      if (err instanceof CloudflareChallengeError) {
        return {
          items: [],
          hasMore: false,
          activeSourceId: active.id,
          activeSourceName: active.name,
          categories: adapter.categories,
          warning: err.message,
          needsBypassUrl: err.bypassUrl
        }
      }
      return {
        items: [],
        hasMore: false,
        activeSourceId: active.id,
        activeSourceName: active.name,
        categories: adapter.categories,
        warning: `${active.name} 加载失败：${(err as Error).message || '网络异常'}`
      }
    }
  }

  /**
   * 漫画首页全源流式聚合发现：
   * - 按语区智能路由已启用源（推荐全源，国/日/韩仅路由支持该语区的源防筛选污染）
   * - 先返回先上屏（流式回调）
   * - 第 1 页按简繁规范化书名去重合并，多源共同热门 + 榜位靠前优先
   * - 第 2 页起仅将全新作品稳定追加到尾部，绝不打乱已上屏卡片顺序防跳屏
   */
  async discoverAggregatedStream(
    query: Omit<ComicDiscoverQuery, 'sourceId' | 'categoryId'>,
    sources: ComicSourceMeta[],
    onUpdate: (update: ComicAggregatedDiscoverUpdate) => void,
    existingItems: ComicAggregatedDiscoverItem[] = []
  ): Promise<ComicAggregatedDiscoverUpdate> {
    const enabled = sources.filter((s) => s.enabled)
    const pool = enabled.length > 0 ? enabled : sources.slice(0, 4)

    let targets: ComicSourceMeta[]
    if (query.channel === 'cn' || query.channel === 'jp' || query.channel === 'kr') {
      const regionMatched = pool.filter((s) => s.regions.includes(query.channel as 'cn' | 'jp' | 'kr'))
      targets = regionMatched.length > 0 ? regionMatched : pool
      // 主语区优先排在前面，首屏更快拿到最贴合语区的精品源
      targets = [...targets].sort((a, b) => {
        const aPrimary = a.regions[0] === query.channel ? 0 : 1
        const bPrimary = b.regions[0] === query.channel ? 0 : 1
        if (aPrimary !== bPrimary) return aPrimary - bPrimary
        return a.order - b.order
      })
    } else {
      targets = [...pool]
    }

    const isFirstPage = (query.page || 1) <= 1
    const baseOrder: string[] = []
    const itemMap = new Map<string, ComicAggregatedDiscoverItem>()
    const rankScore = new Map<string, number>()

    if (!isFirstPage) {
      for (const prev of existingItems) {
        baseOrder.push(prev.key)
        itemMap.set(prev.key, { ...prev, hits: [...prev.hits] })
      }
    }

    const appendedKeys: string[] = []
    let doneSources = 0
    let anyHasMore = false
    let firstBypassUrl = ''
    let lastErrorMsg = ''

    const buildSnapshot = (): ComicAggregatedDiscoverUpdate => {
      let list: ComicAggregatedDiscoverItem[]
      if (isFirstPage) {
        list = Array.from(itemMap.values()).sort((a, b) => {
          const hitDiff = b.hits.length - a.hits.length
          if (hitDiff !== 0) return hitDiff
          return (rankScore.get(b.key) || 0) - (rankScore.get(a.key) || 0)
        })
      } else {
        list = [...baseOrder, ...appendedKeys]
          .map((k) => itemMap.get(k))
          .filter((x): x is ComicAggregatedDiscoverItem => Boolean(x))
      }
      return {
        items: list,
        hasMore: anyHasMore,
        doneSources,
        totalSources: targets.length,
        warning: list.length === 0 && doneSources === targets.length ? lastErrorMsg || undefined : undefined,
        needsBypassUrl: list.length === 0 ? firstBypassUrl || undefined : undefined
      }
    }

    const runOne = async (source: ComicSourceMeta, srcIndex: number) => {
      const adapter = BUILTIN_COMIC_ADAPTER_MAP.get(source.id)
      if (!adapter) return
      const ctx = this.buildCtx(source)
      try {
        const res = await adapter.loadCategory(
          {
            region: query.channel,
            genre: query.genre,
            status: query.status,
            sort: query.sort,
            page: Math.max(1, query.page || 1)
          },
          ctx
        )
        if (res.hasMore && res.items.length > 0) anyHasMore = true
        const primaryBoost =
          (query.channel === 'cn' || query.channel === 'jp' || query.channel === 'kr') &&
          source.regions[0] === query.channel
            ? 15
            : 0
        res.items.forEach((item, rankIdx) => {
          if (!isValidAggregatedComicTitle(item.title)) return
          const key = normalizeComicTitle(item.title) || `${item.sourceId}:${item.id}`
          const score = Math.max(1, 100 - rankIdx * 3) + primaryBoost - srcIndex
          const existing = itemMap.get(key)
          if (!existing) {
            itemMap.set(key, { ...item, key, hits: [item] })
            rankScore.set(key, score)
            if (!isFirstPage) appendedKeys.push(key)
          } else {
            if (!existing.hits.some((h) => h.sourceId === item.sourceId && h.id === item.id)) {
              existing.hits.push(item)
            }
            // 优先使用高稳直连源的封面替换冷门老站易挂封面
            const shouldUpgradeCover =
              Boolean(item.cover) &&
              (!existing.cover ||
                (PREFERRED_COVER_SOURCES.has(item.sourceId) && !PREFERRED_COVER_SOURCES.has(existing.sourceId)))
            if (shouldUpgradeCover) {
              existing.cover = item.cover
              existing.coverReferer = item.coverReferer
            }
            if (!existing.latestChapter && item.latestChapter) {
              existing.latestChapter = item.latestChapter
            }
            if (!existing.author && item.author) {
              existing.author = item.author
            }
            rankScore.set(key, Math.max(rankScore.get(key) || 0, score) + 12)
          }
        })
      } catch (err) {
        if (err instanceof CloudflareChallengeError && !firstBypassUrl) {
          firstBypassUrl = err.bypassUrl
          lastErrorMsg = err.message
        } else if (!lastErrorMsg) {
          lastErrorMsg = `${source.name} 加载失败：${(err as Error).message || '网络异常'}`
        }
      }
    }

    // 最多 6 路并发拉取，先回来的源立刻上屏
    let cursor = 0
    const workers = Array.from({ length: Math.min(6, targets.length) }, async () => {
      while (cursor < targets.length) {
        const idx = cursor++
        await runOne(targets[idx], idx)
        doneSources += 1
        onUpdate(buildSnapshot())
      }
    })
    await Promise.all(workers)
    return buildSnapshot()
  }

  /**
   * 多源并发流式聚合搜索：自动兼容简繁互搜并按规范化书名归并
   */
  async searchStream(
    keyword: string,
    sources: ComicSourceMeta[],
    onUpdate: (results: ComicAggregatedResult[], doneCount: number, totalCount: number) => void
  ): Promise<ComicAggregatedResult[]> {
    const clean = keyword.trim()
    if (!clean) return []
    const activeSources = sources.filter((s) => s.enabled)
    const targets = activeSources.length > 0 ? activeSources : sources.slice(0, 4)
    const kwVariants = buildComicSearchKeywords(clean)

    const grouped = new Map<string, ComicAggregatedResult>()
    let doneCount = 0

    const snapshot = () =>
      Array.from(grouped.values()).sort((a, b) => {
        const sa = scoreComicTitleMatch(clean, a.title)
        const sb = scoreComicTitleMatch(clean, b.title)
        if (sb !== sa) return sb - sa
        return b.hits.length - a.hits.length
      })

    const runOne = async (source: ComicSourceMeta) => {
      const adapter = BUILTIN_COMIC_ADAPTER_MAP.get(source.id)
      if (!adapter) return
      const ctx = this.buildCtx(source)
      let hits: ComicSummary[] = []
      try {
        // 繁体偏重源优先尝试繁体备选，其余用原始关键词，0 命中时自动切换简繁变体补搜
        const order =
          source.id === 'yymanhua' || source.id === 'copymanga'
            ? [...kwVariants].reverse()
            : kwVariants
        for (const kw of order.slice(0, 2)) {
          const r = await adapter.search(kw, 1, ctx)
          if (r.items.length > 0) {
            hits = r.items
            break
          }
        }
      } catch {
        hits = []
      }

      for (const item of hits) {
        const key = normalizeComicTitle(item.title) || `${item.sourceId}:${item.id}`
        const existing = grouped.get(key)
        if (!existing) {
          grouped.set(key, {
            key,
            title: item.title,
            cover: item.cover,
            coverReferer: item.coverReferer,
            author: item.author,
            latestChapter: item.latestChapter,
            hits: [item]
          })
        } else {
          if (!existing.hits.some((h) => h.sourceId === item.sourceId && h.id === item.id)) {
            existing.hits.push(item)
          }
          if (!existing.cover && item.cover) {
            existing.cover = item.cover
            existing.coverReferer = item.coverReferer
          }
          if (!existing.author && item.author) existing.author = item.author
          if (!existing.latestChapter && item.latestChapter) existing.latestChapter = item.latestChapter
        }
      }
    }

    // 限制 5 路并发避免弱网拥塞
    let cursor = 0
    const workers = Array.from({ length: Math.min(5, targets.length) }, async () => {
      while (cursor < targets.length) {
        const src = targets[cursor++]
        await runOne(src)
        doneCount += 1
        onUpdate(snapshot(), doneCount, targets.length)
      }
    })
    await Promise.all(workers)
    return snapshot()
  }

  /**
   * 作品详情页 / 阅读器全源一键换源：并发检索其余已启用图源，只保留同名高匹配候选项
   */
  async findAlternatives(
    title: string,
    currentSourceId: string,
    sources: ComicSourceMeta[]
  ): Promise<ComicSummary[]> {
    const enabled = sources.filter((s) => s.enabled && s.id !== currentSourceId)
    const kwVariants = buildComicSearchKeywords(title)
    const matches: Array<{ item: ComicSummary; score: number }> = []

    await Promise.all(
      enabled.map(async (src) => {
        const adapter = BUILTIN_COMIC_ADAPTER_MAP.get(src.id)
        if (!adapter) return
        const ctx = this.buildCtx(src)
        try {
          for (const kw of kwVariants.slice(0, 2)) {
            const res = await adapter.search(kw, 1, ctx)
            if (res.items.length === 0) continue
            let best: ComicSummary | null = null
            let bestScore = 0
            for (const cand of res.items) {
              const sc = scoreComicTitleMatch(title, cand.title)
              if (sc > bestScore) {
                bestScore = sc
                best = cand
              }
            }
            if (best && bestScore >= 70) {
              matches.push({ item: best, score: bestScore })
              break
            }
          }
        } catch {
          // skip failed source
        }
      })
    )

    return matches.sort((a, b) => b.score - a.score).map((m) => m.item)
  }

  async loadDetail(source: ComicSourceMeta, comicId: string): Promise<ComicDetail> {
    const adapter = this.getAdapter(source.id)
    return adapter.loadDetail(comicId, this.buildCtx(source))
  }

  async loadChapterImages(
    source: ComicSourceMeta,
    comicId: string,
    chapterId: string,
    extra?: Record<string, string>
  ): Promise<ComicImagePage[]> {
    const adapter = this.getAdapter(source.id)
    return adapter.loadChapterImages(comicId, chapterId, this.buildCtx(source), extra)
  }

  async testSource(source: ComicSourceMeta): Promise<ComicSourceMeta> {
    const t0 = Date.now()
    const adapter = BUILTIN_COMIC_ADAPTER_MAP.get(source.id)
    if (!adapter) {
      return { ...source, status: 'error', lastError: '未找到适配器', lastCheckedAt: Date.now() }
    }
    try {
      const res = await adapter.loadCategory(
        { region: 'recommend', categoryId: adapter.categories[0]?.id, page: 1 },
        this.buildCtx(source)
      )
      const ms = Date.now() - t0
      if (res.items.length > 0) {
        return {
          ...source,
          status: 'ok',
          latencyMs: ms,
          lastError: undefined,
          lastCheckedAt: Date.now()
        }
      }
      return {
        ...source,
        status: 'error',
        latencyMs: ms,
        lastError: '分类列表返回为空',
        lastCheckedAt: Date.now()
      }
    } catch (err) {
      const ms = Date.now() - t0
      if (err instanceof CloudflareChallengeError) {
        return {
          ...source,
          status: 'cf',
          latencyMs: ms,
          lastError: '触发 CF 验证，点击过盾即可解锁',
          lastCheckedAt: Date.now()
        }
      }
      return {
        ...source,
        status: 'error',
        latencyMs: ms,
        lastError: (err as Error).message || '连接失败',
        lastCheckedAt: Date.now()
      }
    }
  }
}

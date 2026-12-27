import type {
  DanmakuCandidate,
  DanmakuChannelBrief,
  DanmakuItem,
  DanmakuProviderId,
  DanmakuResult
} from '../../shared/types'
import { normalizeTitle } from '../services/sourceEngine'
import { BilibiliDanmakuProvider } from './providers/bilibiliProvider'
import { CustomDanmakuApiProvider } from './providers/customApiProvider'
import { EmbeddedEngineDanmakuProvider } from './providers/embeddedEngineProvider'
import { IqiyiDanmakuProvider } from './providers/iqiyiProvider'
import { TencentDanmakuProvider } from './providers/tencentProvider'
import { YoukuDanmakuProvider } from './providers/youkuProvider'
import { type DanmakuProvider, extractEpisodeNumber, parseBilibiliXmlDanmaku } from './types'

const NOISY_TITLE_RE =
  /(一口气看完|深度解说|深度解析|血本无归|速看|解说|吐槽|盘点|混剪|剪辑|花絮|预告|彩蛋|幕后|reaction|#|【[^】]*解说)/i

export function isNoisyCandidateTitle(title: string, targetTitle = ''): boolean {
  const t = String(title || '').trim()
  if (!t) return true
  if (NOISY_TITLE_RE.test(t)) return true
  const targetClean = normalizeTitle(targetTitle)
  const candClean = normalizeTitle(t)
  // 如果候选标题比目标片名长出两倍以上且包含标点/感叹号，大概率是营销号解说标题
  if (targetClean.length >= 2 && candClean.length > targetClean.length * 2.5 && /[，。！？!?]/.test(t)) {
    return true
  }
  return false
}

export function scoreCandidate(
  candidate: DanmakuCandidate,
  targetTitle: string,
  epNum = 1
): number {
  const targetNorm = normalizeTitle(targetTitle)
  const candNorm = normalizeTitle(candidate.title)
  if (!candNorm) return -1000
  if (isNoisyCandidateTitle(candidate.title, targetTitle)) return -500

  let score = 0
  if (candNorm === targetNorm) score += 120
  else if (candNorm.startsWith(targetNorm) || targetNorm.startsWith(candNorm)) score += 75
  else if (candNorm.includes(targetNorm) || targetNorm.includes(candNorm)) score += 50

  // 集数覆盖度加分（避免 1 集杂片压过多集正片）
  const epCount = candidate.episodeCount || 0
  if (epNum > 1 && epCount >= epNum) score += 30
  else if (epCount > 1) score += 15
  else if (epNum > 1 && epCount === 1) score -= 25

  // 官方正片/番剧略微优先于 UGC 分P兜底
  if (candidate.extra?.kind === 'pgc') score += 20
  else if (candidate.extra?.kind === 'ugc') score -= 10

  // 长度越接近越精准
  const lenDiff = Math.abs(candNorm.length - targetNorm.length)
  score -= Math.min(25, lenDiff * 2)

  return score
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolve(fallback)
      }
    }, ms)
    promise
      .then((val) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(val)
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(fallback)
        }
      })
  })
}

export interface DanmakuManagerOptions {
  getCustomApi: () => string
  getCustomToken?: () => string
  getEnabledSources?: () => Partial<Record<DanmakuProviderId, boolean>>
}

export interface DanmakuStreamUpdate {
  done: boolean
  activeResult?: DanmakuResult
  channels: DanmakuChannelBrief[]
  upgraded?: boolean
}

export class DanmakuManager {
  private readonly providers: DanmakuProvider[]
  private readonly getEnabledSources: () => Partial<Record<DanmakuProviderId, boolean>>
  private readonly channelCache = new Map<string, { at: number; items: DanmakuItem[] }>()
  private readonly CACHE_TTL_MS = 30 * 60 * 1000

  constructor(opts: DanmakuManagerOptions | (() => string)) {
    const resolvedOpts: DanmakuManagerOptions =
      typeof opts === 'function' ? { getCustomApi: opts } : opts

    this.getEnabledSources = resolvedOpts.getEnabledSources || (() => ({}))
    this.providers = [
      new BilibiliDanmakuProvider(),
      new TencentDanmakuProvider(),
      new IqiyiDanmakuProvider(),
      new YoukuDanmakuProvider(),
      new EmbeddedEngineDanmakuProvider('mgtv', 'imgo', '芒果TV弹幕'),
      new EmbeddedEngineDanmakuProvider('renren', 'renren', '人人视频弹幕'),
      new EmbeddedEngineDanmakuProvider('sohu', 'sohu', '搜狐视频弹幕'),
      new EmbeddedEngineDanmakuProvider('migu', 'migu', '咪咕视频弹幕'),
      new EmbeddedEngineDanmakuProvider('leshi', 'leshi', '乐视弹幕'),
      new EmbeddedEngineDanmakuProvider('xigua', 'xigua', '西瓜视频弹幕'),
      new EmbeddedEngineDanmakuProvider('maiduidui', 'maiduidui', '埋堆堆弹幕'),
      new EmbeddedEngineDanmakuProvider('hanjutv', 'hanjutv', '韩剧TV弹幕'),
      new EmbeddedEngineDanmakuProvider('dongmanguo', 'dongmanguo', '动漫共和国弹幕'),
      new EmbeddedEngineDanmakuProvider('jcy', 'jcy', '囧次元弹幕'),
      new EmbeddedEngineDanmakuProvider('bahamut', 'bahamut', '巴哈姆特弹幕'),
      new CustomDanmakuApiProvider(resolvedOpts.getCustomApi, resolvedOpts.getCustomToken)
    ]
  }

  clearCache(): void {
    this.channelCache.clear()
  }

  private getActiveProviders(): DanmakuProvider[] {
    const map = this.getEnabledSources()
    return this.providers.filter((p) => map[p.id] !== false)
  }

  private cleanSearchKeyword(title: string): string {
    return String(title || '')
      .replace(/（.*?）|\(.*?\)|【.*?】|\[.*?\]/g, '')
      .replace(/第[一二三四五六七八九十0-9]+[季部]/g, '')
      .replace(/\s+(HD|BD|1080P|720P|4K|国语|粤语|中字).*$/i, '')
      .trim()
  }

  private cacheKey(candidateId: string, epNum: number): string {
    return `${candidateId}::ep${epNum}`
  }

  private getCachedItems(candidateId: string, epNum: number): DanmakuItem[] | null {
    const hit = this.channelCache.get(this.cacheKey(candidateId, epNum))
    if (!hit) return null
    if (Date.now() - hit.at > this.CACHE_TTL_MS) {
      this.channelCache.delete(this.cacheKey(candidateId, epNum))
      return null
    }
    return hit.items
  }

  private setCachedItems(candidateId: string, epNum: number, items: DanmakuItem[]): void {
    this.channelCache.set(this.cacheKey(candidateId, epNum), { at: Date.now(), items })
    if (this.channelCache.size > 120) {
      const oldest = this.channelCache.keys().next().value
      if (oldest) this.channelCache.delete(oldest)
    }
  }

  async searchCandidates(keyword: string, epNum = 1): Promise<DanmakuCandidate[]> {
    const clean = this.cleanSearchKeyword(keyword) || keyword.trim()
    if (!clean) return []

    const active = this.getActiveProviders()
    const nested = await Promise.all(
      active.map((p) => withTimeout(p.search(clean), 6500, [] as DanmakuCandidate[]))
    )

    const all = nested.flat().filter((c) => !isNoisyCandidateTitle(c.title, clean))
    all.sort((a, b) => scoreCandidate(b, clean, epNum) - scoreCandidate(a, clean, epNum))
    return all
  }

  /**
   * 并行竞速拉取所有已启用通道：
   * 1) 每个通道最多保留前 2 个候选（若主候选拉取为 0 条，自动回退尝试第 2 个候选，如 B站 PGC->UGC 分P）
   * 2) 首个返回非 0 弹幕的通道立即回调 onProgress 上屏
   * 3) 全部完成后自动对比条数，若发现弹幕更多的通道则平滑升级，并只暴露 >0 条的有效可切换通道
   */
  async fetchAutoStream(
    title: string,
    episodeIndex: number,
    episodeName?: string,
    onProgress?: (update: DanmakuStreamUpdate) => void
  ): Promise<DanmakuResult> {
    const epNum = extractEpisodeNumber(episodeName || '', episodeIndex + 1)
    const cleanTitle = this.cleanSearchKeyword(title) || title.trim()
    const candidates = await this.searchCandidates(cleanTitle, epNum)

    if (candidates.length === 0) {
      const empty: DanmakuResult = {
        items: [],
        provider: 'none',
        providerName: '未匹配到弹幕源',
        matchedTitle: title,
        episodeNumber: epNum,
        candidates: [],
        channels: []
      }
      onProgress?.({ done: true, activeResult: empty, channels: [], upgraded: false })
      return empty
    }

    // 每个提供器按评分保留最多 2 个候选，主候选无弹幕时自动尝试备选
    const perProviderCandidates = new Map<DanmakuProviderId, DanmakuCandidate[]>()
    for (const c of candidates) {
      const arr = perProviderCandidates.get(c.provider) || []
      if (arr.length < 2) {
        arr.push(c)
        perProviderCandidates.set(c.provider, arr)
      }
    }
    const providerGroups = Array.from(perProviderCandidates.values())

    const channelMap = new Map<string, { candidate: DanmakuCandidate; items: DanmakuItem[] }>()
    let firstDisplayedId = ''
    let firstDisplayedCount = 0

    // 右侧可用通道仅展示 >0 条的有效通道，避免 0 条卡片干扰切换
    const buildChannelBriefs = (): DanmakuChannelBrief[] =>
      Array.from(channelMap.values())
        .filter((entry) => entry.items.length > 0)
        .map((entry) => ({
          candidate: { ...entry.candidate, count: entry.items.length },
          count: entry.items.length,
          episodeNumber: epNum
        }))
        .sort((a, b) => b.count - a.count)

    const buildResultFor = (
      cand: DanmakuCandidate,
      items: DanmakuItem[],
      channels: DanmakuChannelBrief[]
    ): DanmakuResult => ({
      items,
      provider: items.length > 0 ? cand.provider : 'none',
      providerName: items.length > 0 ? cand.providerName : '未匹配到有效弹幕',
      matchedTitle: cand.title,
      episodeNumber: epNum,
      candidates,
      channels
    })

    await Promise.all(
      providerGroups.map(async (group) => {
        const provider = this.providers.find((p) => p.id === group[0].provider)
        if (!provider) return

        let chosenCand = group[0]
        let chosenItems: DanmakuItem[] = []

        for (const cand of group) {
          const cached = this.getCachedItems(cand.id, epNum)
          const items =
            cached !== null
              ? cached
              : await withTimeout(provider.fetchByCandidate(cand, epNum), 8000, [] as DanmakuItem[])

          if (cached === null) {
            this.setCachedItems(cand.id, epNum, items)
          }

          if (items.length > 0) {
            chosenCand = cand
            chosenItems = items
            break
          }
        }

        channelMap.set(chosenCand.id, { candidate: chosenCand, items: chosenItems })
        const briefs = buildChannelBriefs()

        // 先到先显：首个拿到有效弹幕的通道立即推送上屏
        if (!firstDisplayedId && chosenItems.length > 0) {
          firstDisplayedId = chosenCand.id
          firstDisplayedCount = chosenItems.length
          onProgress?.({
            done: false,
            activeResult: buildResultFor(chosenCand, chosenItems, briefs),
            channels: briefs,
            upgraded: false
          })
        } else if (onProgress && chosenItems.length > 0) {
          onProgress({
            done: false,
            channels: briefs,
            upgraded: false
          })
        }
      })
    )

    const finalBriefs = buildChannelBriefs()
    const bestEntry = Array.from(channelMap.values()).sort((a, b) => b.items.length - a.items.length)[0]
    const bestCand = bestEntry?.candidate || providerGroups[0][0]
    const bestItems = bestEntry?.items || []
    const finalResult = buildResultFor(bestCand, bestItems, finalBriefs)

    const upgraded =
      Boolean(firstDisplayedId) &&
      bestCand.id !== firstDisplayedId &&
      bestItems.length > firstDisplayedCount

    onProgress?.({
      done: true,
      activeResult: finalResult,
      channels: finalBriefs,
      upgraded
    })

    return finalResult
  }

  async fetchAuto(
    title: string,
    episodeIndex: number,
    episodeName?: string
  ): Promise<DanmakuResult> {
    return this.fetchAutoStream(title, episodeIndex, episodeName)
  }

  async fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuResult> {
    const provider = this.providers.find((p) => p.id === candidate.provider)
    if (!provider) {
      return {
        items: [],
        provider: candidate.provider,
        providerName: candidate.providerName,
        matchedTitle: candidate.title,
        episodeNumber: episode,
        candidates: [candidate]
      }
    }

    const cached = this.getCachedItems(candidate.id, episode)
    const items =
      cached !== null
        ? cached
        : await withTimeout(provider.fetchByCandidate(candidate, episode), 7000, [] as DanmakuItem[])

    if (cached === null) {
      this.setCachedItems(candidate.id, episode, items)
    }

    return {
      items,
      provider: provider.id,
      providerName: provider.name,
      matchedTitle: candidate.title,
      episodeNumber: episode,
      candidates: [{ ...candidate, count: items.length }]
    }
  }

  async fetchByOfficialUrl(officialUrl: string): Promise<DanmakuResult> {
    for (const p of this.providers) {
      if (!p.fetchByUrl) continue
      const res = await p.fetchByUrl(officialUrl).catch(() => null)
      if (res && res.items.length > 0) {
        return {
          items: res.items,
          provider: p.id,
          providerName: p.name,
          matchedTitle: res.title,
          episodeNumber: res.episode,
          candidates: []
        }
      }
    }
    return {
      items: [],
      provider: 'none',
      providerName: '无法解析该链接弹幕',
      matchedTitle: officialUrl,
      episodeNumber: 1,
      candidates: []
    }
  }

  parseXmlContent(xml: string): DanmakuItem[] {
    return parseBilibiliXmlDanmaku(xml, 'local-xml')
  }
}

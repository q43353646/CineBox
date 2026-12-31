import type { EpisodeItem, OfflineVideoFallbackSource, SourceLine } from './types'

export interface MatchedEpisodeResult {
  episodeIndex: number
  episode: EpisodeItem
  matchQuality: 'exact' | 'token' | 'fallback'
}

const PREVIEW_KEYWORDS = /(预告|先导|花絮|彩蛋|特辑|片花|MV|pv|trailer|teaser)/i
const PART_QUALIFIER_PATTERNS: Array<{ re: RegExp; key: string }> = [
  { re: /(加更|番外|特别版|特别篇)/i, key: 'extra' },
  { re: /(纯享|舞台)/i, key: 'pure' },
  { re: /(上集|上期|\(上\)|（上）|上$)/, key: 'part1' },
  { re: /(中集|中期|\(中\)|（中）|中$)/, key: 'part2' },
  { re: /(下集|下期|\(下\)|（下）|下$)/, key: 'part3' }
]

/**
 * 归一化剧集名称用于精确对齐（去空格、标点、全角符号、统一小写）
 */
export function normalizeEpisodeLabel(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_·•|丨/\\()（）【】[\]「」『』《》:：,，.。!！?？~～]/g, '')
}

/**
 * 提取集号/日期期号 + 分段限定词（如上/下/加更），用于跨源防错集对齐
 */
export function extractEpisodeIdentity(raw: string): {
  dateToken?: string
  epNumber?: number
  partKey?: string
  isPreview: boolean
  isFeatureFilm: boolean
} {
  const text = String(raw || '').trim()
  const isPreview = PREVIEW_KEYWORDS.test(text)
  const isFeatureFilm = /^(正片|hd|bd|tc|ts|抢先版|蓝光|超清|高清|国语|粤语|中字|英语|未删减|完整版|全集|1080p|720p|4k)$/i.test(
    normalizeEpisodeLabel(text)
  )

  let partKey: string | undefined
  for (const p of PART_QUALIFIER_PATTERNS) {
    if (p.re.test(text)) {
      partKey = p.key
      break
    }
  }

  // 1) 8位日期期号（综艺常见：第20261106期 / 2026-11-06 / 20261106上）
  const date8 = text.match(/(?:20\d{2})[-./年]?(\d{2})[-./月]?(\d{2})/)
  if (date8) {
    const yearMatch = text.match(/(20\d{2})/)
    const dateToken = `${yearMatch ? yearMatch[1] : ''}${date8[1]}${date8[2]}`
    if (dateToken.length === 8) {
      return { dateToken, partKey, isPreview, isFeatureFilm }
    }
  }

  // 2) 明确集/话/期编号：第01集、EP12、E05、12话、第3期
  const explicitEp = text.match(/(?:第\s*0*(\d{1,4})\s*[集话期回季]?|(?:ep|e)\s*0*(\d{1,4})\b|^\s*0*(\d{1,4})\s*[集话期回]?$)/i)
  if (explicitEp) {
    const numStr = explicitEp[1] || explicitEp[2] || explicitEp[3]
    const epNumber = numStr ? parseInt(numStr, 10) : undefined
    if (epNumber !== undefined && !Number.isNaN(epNumber)) {
      return { epNumber, partKey, isPreview, isFeatureFilm }
    }
  }

  // 3) 兜底提取独立数字（避开 1080p / 720p / 4K 等画质字样）
  const cleaned = text.replace(/\b(2160|1080|720|480|360)p?\b/gi, '').replace(/\b4k\b/gi, '')
  const fallbackNum = cleaned.match(/\b0*(\d{1,4})\b/)
  if (fallbackNum) {
    const epNumber = parseInt(fallbackNum[1], 10)
    if (!Number.isNaN(epNumber)) {
      return { epNumber, partKey, isPreview, isFeatureFilm }
    }
  }

  return { partKey, isPreview, isFeatureFilm }
}

/**
 * 三级智能集名对齐：
 * 1) exact：标准化集名精确匹配
 * 2) token：日期期号或集号 + 上/下/加更限定词匹配（过滤先导片/预告干扰）
 * 3) fallback：仅单集电影或无匹配时退化为同下标（优先跳过先导片）
 */
export function matchEpisodeInLine(
  targetName: string,
  targetIndex: number,
  episodes: EpisodeItem[]
): MatchedEpisodeResult | null {
  if (!episodes || episodes.length === 0) return null

  const normTarget = normalizeEpisodeLabel(targetName)
  const targetId = extractEpisodeIdentity(targetName)

  // Level 1: 标准化精确匹配
  if (normTarget) {
    const exactIdx = episodes.findIndex((ep) => normalizeEpisodeLabel(ep.name) === normTarget)
    if (exactIdx >= 0) {
      return { episodeIndex: exactIdx, episode: episodes[exactIdx], matchQuality: 'exact' }
    }
  }

  // Level 2: 日期期号或集号匹配
  if (targetId.dateToken) {
    let bestIdx = -1
    let bestScore = -1
    for (let i = 0; i < episodes.length; i++) {
      const cand = extractEpisodeIdentity(episodes[i].name)
      if (cand.dateToken !== targetId.dateToken) continue
      if (cand.isPreview !== targetId.isPreview) continue
      let score = 10
      if (targetId.partKey && cand.partKey === targetId.partKey) score += 8
      else if (!targetId.partKey && !cand.partKey) score += 5
      else if (targetId.partKey && cand.partKey && cand.partKey !== targetId.partKey) score -= 6
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    if (bestIdx >= 0 && bestScore >= 6) {
      return { episodeIndex: bestIdx, episode: episodes[bestIdx], matchQuality: 'token' }
    }
  }

  if (targetId.epNumber !== undefined) {
    let bestIdx = -1
    let bestScore = -1
    for (let i = 0; i < episodes.length; i++) {
      const cand = extractEpisodeIdentity(episodes[i].name)
      if (cand.epNumber !== targetId.epNumber) continue
      if (cand.isPreview !== targetId.isPreview) continue
      let score = 10
      if (targetId.partKey && cand.partKey === targetId.partKey) score += 8
      else if (!targetId.partKey && !cand.partKey) score += 5
      else if (targetId.partKey && cand.partKey && cand.partKey !== targetId.partKey) score -= 6
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    if (bestIdx >= 0 && bestScore >= 6) {
      return { episodeIndex: bestIdx, episode: episodes[bestIdx], matchQuality: 'token' }
    }
  }

  // 电影单集场景：目标和备选都为正片/单集
  if (episodes.length === 1 && (targetIndex === 0 || targetId.isFeatureFilm)) {
    return { episodeIndex: 0, episode: episodes[0], matchQuality: 'token' }
  }
  if (targetId.isFeatureFilm) {
    const featureIdx = episodes.findIndex((ep) => {
      const c = extractEpisodeIdentity(ep.name)
      return !c.isPreview && (c.isFeatureFilm || episodes.length <= 3)
    })
    if (featureIdx >= 0) {
      return { episodeIndex: featureIdx, episode: episodes[featureIdx], matchQuality: 'token' }
    }
  }

  // Level 3: 同下标退化（跳过开头明显预告/先导片偏移）
  if (targetIndex >= 0 && targetIndex < episodes.length) {
    const direct = episodes[targetIndex]
    const directId = extractEpisodeIdentity(direct.name)
    if (!targetId.isPreview && directId.isPreview) {
      // 跳过前导预告，尝试定位第一个非预告项偏移
      const nonPreview = episodes
        .map((ep, idx) => ({ ep, idx }))
        .filter((x) => !extractEpisodeIdentity(x.ep.name).isPreview)
      if (targetIndex < nonPreview.length) {
        const picked = nonPreview[targetIndex]
        return { episodeIndex: picked.idx, episode: picked.ep, matchQuality: 'fallback' }
      }
    }
    return { episodeIndex: targetIndex, episode: direct, matchQuality: 'fallback' }
  }

  return null
}

/**
 * 从同片所有可用 SourceLine 中打包当前集数的备选线路快照（直连推荐置顶，去重，最多 24 条）
 */
export function buildFallbackSourcesForEpisode(
  lines: SourceLine[],
  targetEpisodeName: string,
  targetEpisodeIndex: number,
  excludeSourceId?: string
): OfflineVideoFallbackSource[] {
  if (!Array.isArray(lines) || lines.length === 0) return []
  const seen = new Set<string>()
  const out: OfflineVideoFallbackSource[] = []

  for (const line of lines) {
    if (!line || !line.episodes || line.episodes.length === 0) continue
    if (excludeSourceId && line.sourceId === excludeSourceId) continue
    const matched = matchEpisodeInLine(targetEpisodeName, targetEpisodeIndex, line.episodes)
    if (!matched || !matched.episode?.url) continue

    const dedupeKey = `${line.sourceId}::${matched.episode.url}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const isWeb = line.kind === 'web' || Boolean(line.needsSniff || matched.episode.needsSniff)
    out.push({
      sourceId: line.sourceId,
      sourceName: line.sourceName,
      sourceType: isWeb ? 'web' : 'api',
      episodeIndex: matched.episodeIndex,
      episodeName: matched.episode.name || targetEpisodeName,
      episodeUrl: matched.episode.url,
      needsSniff: Boolean(matched.episode.needsSniff || line.needsSniff),
      requiresProxy: Boolean(line.requiresProxy),
      referer: matched.episode.referer || line.referer || '',
      matchQuality: matched.matchQuality
    })
  }

  // 直连推荐 > 精确/号段匹配 > 原序
  const qualityRank = { exact: 0, token: 1, fallback: 2 }
  out.sort((a, b) => {
    const aWeb = a.sourceType === 'web' || a.needsSniff ? 1 : 0
    const bWeb = b.sourceType === 'web' || b.needsSniff ? 1 : 0
    if (aWeb !== bWeb) return aWeb - bWeb
    const aQ = qualityRank[a.matchQuality || 'fallback']
    const bQ = qualityRank[b.matchQuality || 'fallback']
    return aQ - bQ
  })

  return out.slice(0, 24)
}

/**
 * 识别是否为网页嗅探超时或网页源流解析失败错误
 */
export function isSniffTimeoutError(error?: string): boolean {
  const s = String(error || '').toLowerCase()
  if (!s) return false
  return (
    s.includes('嗅探') ||
    s.includes('sniff') ||
    s.includes('超时') ||
    s.includes('timeout') ||
    s.includes('网页源')
  )
}

/**
 * 计算 PC 端专属隔离缓存根目录（防选 D:\ 或非空目录污染/误删用户个人文件）
 * - 若选中目录名已是 CineBoxCache / cinebox-offline，或目录内已含 index.json，则直接使用（不套娃）
 * - 否则自动在所选目录下锁定子目录 `CineBoxCache`
 */
export function resolveIsolatedCacheRootDir(
  selectedDir: string,
  hasIndexJson: (dir: string) => boolean
): string {
  const trimmed = String(selectedDir || '').trim().replace(/[\\/]+$/, '')
  if (!trimmed) return ''
  // Windows 盘符根目录如 "D:" 补全斜杠
  const normalizedBase = /^[a-zA-Z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed
  const segments = normalizedBase.split(/[\\/]/).filter(Boolean)
  const leaf = (segments[segments.length - 1] || '').toLowerCase()
  if (leaf === 'cineboxcache' || leaf === 'cinebox-offline' || hasIndexJson(normalizedBase)) {
    return normalizedBase
  }
  const sep = normalizedBase.includes('\\') && !normalizedBase.includes('/') ? '\\' : '/'
  return normalizedBase.endsWith('\\') || normalizedBase.endsWith('/')
    ? `${normalizedBase}CineBoxCache`
    : `${normalizedBase}${sep}CineBoxCache`
}

/**
 * 深度剥离 Vue 3 Reactive Proxy，防止 Electron IPC Structured Clone 抛出 "An object could not be cloned"
 */
export function clonePlainData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

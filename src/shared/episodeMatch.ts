import type { EpisodeItem, SourceLine } from './types'

export interface EpisodeIdentity {
  kind: 'numbered' | 'movie' | 'other'
  num: number | null
  isTrailer: boolean
  normalized: string
}

export interface AutoSwitchDecision {
  lineIndex: number
  episodeIndex: number
  line: SourceLine
}

export interface OrderedLineDisplayItem {
  line: SourceLine
  originalIndex: number
  matchedEpisodeIndex: number
  hasCurrentEpisode: boolean
}

const TRAILER_RE =
  /预告|預告|花絮|抢先|搶先|彩蛋|特辑|特輯|幕后|幕後|先导|先導|片花|片段|看点|看點|采访|採訪|剧透|劇透|未播|纯享|純享|精编|精編|速看|解说|解說|番外|加更|\b(?:pv|cm|sp|mv|trailer|teaser|preview)\b/i

const QUALITY_NOISE_RE =
  /\b(?:2160p|1440p|1080p|720p|480p|360p|4k|2k|uhd|fhd|hd\d*|bd\d*|tc|ts|dvd|cam|h\.?264|h\.?265|hevc|60fps|120fps)\b/gi

const MOVIE_TOKEN_RE =
  /正片|全集|高清|超清|蓝光|藍光|标清|標清|原画|原畫|国语|國語|粤语|粵語|中字|双语|雙語|未删减|未刪減|完整版|剧场版|劇場版|抢先版|搶先版|\b(?:hd|bd|tc|ts|dvd|1080p|720p|4k)\b/i

function parseChineseNumeral(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    兩: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9
  }
  if (/^[零〇一二两兩三四五六七八九]+$/.test(s)) {
    let val = 0
    for (const ch of s) {
      val = val * 10 + (digits[ch] ?? 0)
    }
    return val > 0 ? val : null
  }
  const m = s.match(/^([一二两兩三四五六七八九])?百(?:零|〇)?([一二两兩三四五六七八九])?十?([一二两兩三四五六七八九])?$/)
  if (m) {
    const hundreds = m[1] ? digits[m[1]] : 1
    const tens = m[2] ? digits[m[2]] : 0
    const ones = m[3] ? digits[m[3]] : 0
    return hundreds * 100 + tens * 10 + ones
  }
  const mTen = s.match(/^([一二两兩三四五六七八九])?十([一二两兩三四五六七八九])?$/)
  if (mTen) {
    const tens = mTen[1] ? digits[mTen[1]] : 1
    const ones = mTen[2] ? digits[mTen[2]] : 0
    return tens * 10 + ones
  }
  return null
}

export function normalizeEpisodeName(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-—–·•()（）\[\]【】<>《》]/g, '')
}

export function isTrailerOrBonusEpisode(name: string): boolean {
  return TRAILER_RE.test(String(name || '').trim())
}

/**
 * 解析单集名称语义：识别集号、是否预告/花絮、是否单集电影，避免 1080P/4K/S01E08 误判。
 */
export function parseEpisodeIdentity(name: string): EpisodeIdentity {
  const raw = String(name || '').trim()
  const isTrailer = isTrailerOrBonusEpisode(raw)
  const normalized = normalizeEpisodeName(raw)

  if (!raw) {
    return { kind: 'other', num: null, isTrailer: false, normalized: '' }
  }

  // 先剥离画质与编码噪声，防止 "HD1080P" 被识别为第 1080 集
  const cleaned = raw.replace(QUALITY_NOISE_RE, ' ').trim()

  // 1. S01E08 / S1E8 模式（优先取 E 后面的集号）
  const seMatch = cleaned.match(/s\d+\s*e0*(\d+(?:\.\d+)?)\b/i)
  if (seMatch) {
    return { kind: 'numbered', num: parseFloat(seMatch[1]), isTrailer, normalized }
  }

  // 2. 第08集 / 第8话 / 第8期 / 第8回
  const cnUnitMatch = cleaned.match(/第\s*0*(\d+(?:\.\d+)?)\s*[集话話期回部节節]/)
  if (cnUnitMatch) {
    return { kind: 'numbered', num: parseFloat(cnUnitMatch[1]), isTrailer, normalized }
  }

  // 3. 中文数字：第八集 / 第十二话
  const cnWordMatch = cleaned.match(/第\s*([零〇一二两兩三四五六七八九十百]+)\s*[集话話期回部节節]/)
  if (cnWordMatch) {
    const n = parseChineseNumeral(cnWordMatch[1])
    if (n !== null) {
      return { kind: 'numbered', num: n, isTrailer, normalized }
    }
  }

  // 4. EP08 / E08 / 第08（无尾字）
  const epPrefixMatch = cleaned.match(/(?:^|[\s\-_[\](（])(?:ep|e|第)\s*0*(\d+(?:\.\d+)?)(?:\b|$|[^\d])/i)
  if (epPrefixMatch) {
    return { kind: 'numbered', num: parseFloat(epPrefixMatch[1]), isTrailer, normalized }
  }

  // 5. 08集 / 8话 / 8期（非"全8集"或"更新至8集"）
  if (!/(?:全|共|更新至|至)\s*\d+\s*[集话話期]/.test(cleaned)) {
    const suffixUnitMatch = cleaned.match(/(?:^|[^\d])0*(\d+(?:\.\d+)?)\s*[集话話期回]/)
    if (suffixUnitMatch) {
      return { kind: 'numbered', num: parseFloat(suffixUnitMatch[1]), isTrailer, normalized }
    }
  }

  // 6. 纯数字（如 "08"、"8"、"[08]"、"(8)"），排除 8 位日期如 20260501
  const pureNumMatch = cleaned.match(/^[\s[\]()（）\-_]*0*(\d{1,4}(?:\.\d+)?)[\s[\]()（）\-_]*$/)
  if (pureNumMatch) {
    const val = parseFloat(pureNumMatch[1])
    if (val > 0 && val < 5000) {
      return { kind: 'numbered', num: val, isTrailer, normalized }
    }
  }

  // 7. 末尾独立集号（如 "高清 08"、"版本-08"，排除 1900..2099 年份与 8 位日期）
  const tailNumMatch = cleaned.match(/(?:^|[\s\-_#])0*(\d{1,4})$/)
  if (tailNumMatch) {
    const val = parseInt(tailNumMatch[1], 10)
    if (val > 0 && (val < 1900 || val > 2099) && val < 5000) {
      return { kind: 'numbered', num: val, isTrailer, normalized }
    }
  }

  if (MOVIE_TOKEN_RE.test(raw)) {
    return { kind: 'movie', num: null, isTrailer, normalized }
  }

  return { kind: 'other', num: null, isTrailer, normalized }
}

/**
 * 在目标线路中严格查找与当前播放集数对应的分集索引；
 * 找不到严格匹配时返回 -1（绝不把第 8 集降级切到第 7 集）。
 */
export function matchEpisodeIndexInLine(
  targetLine: Pick<SourceLine, 'episodes'> | null | undefined,
  currentEp: Pick<EpisodeItem, 'name'> | string | null | undefined,
  currentLineLength = 0
): number {
  const eps = targetLine?.episodes
  if (!eps || eps.length === 0) return -1

  const epName = typeof currentEp === 'string' ? currentEp : currentEp?.name || ''
  if (!epName.trim()) {
    return 0
  }

  const cur = parseEpisodeIdentity(epName)

  // 1. 单集电影互切：两边都是单集且预告属性一致时直接匹配第 0 项
  if (currentLineLength === 1 && eps.length === 1) {
    const targetId = parseEpisodeIdentity(eps[0].name)
    if (targetId.isTrailer === cur.isTrailer) {
      return 0
    }
  }

  // 2. 严格按集号匹配（优先同 trailer 属性）
  if (cur.kind === 'numbered' && cur.num !== null) {
    const byNum = eps.findIndex((e) => {
      const id = parseEpisodeIdentity(e.name)
      return id.kind === 'numbered' && id.num === cur.num && id.isTrailer === cur.isTrailer
    })
    if (byNum >= 0) return byNum

    // 同一集号绝对不可降级成别的集号，也不可把预告片当正片
    return -1
  }

  // 3. 规范化精确同名匹配（如综艺期数 20260501、剧场版名、上下集）
  if (cur.normalized) {
    const exact = eps.findIndex((e) => {
      const id = parseEpisodeIdentity(e.name)
      return id.isTrailer === cur.isTrailer && id.normalized === cur.normalized
    })
    if (exact >= 0) return exact
  }

  // 4. 电影正片命名变体（如 "HD国语" <-> "正片" <-> "1080P中字"）
  if (cur.kind === 'movie') {
    const movieMatch = eps.findIndex((e) => {
      const id = parseEpisodeIdentity(e.name)
      return id.isTrailer === cur.isTrailer && (id.kind === 'movie' || eps.length === 1)
    })
    if (movieMatch >= 0) return movieMatch
  }

  return -1
}

export function lineHasEpisode(
  line: Pick<SourceLine, 'episodes'> | null | undefined,
  currentEp: Pick<EpisodeItem, 'name'> | string | null | undefined,
  currentLineLength = 0
): boolean {
  return matchEpisodeIndexInLine(line, currentEp, currentLineLength) >= 0
}

/**
 * 后台全量线路排序完毕后，仅在「包含目标集数且未失败」的线路中顺延挑选更优源。
 * - 若当前播放源已是“含当前集”里的最优项（或更靠前），返回 null（不打断）。
 * - 若当前播放源缺目标集（例如续播第8集但首发源只有7集），而新列表中有含第8集的源，立即切过去补齐。
 */
export function pickBestAutoSwitchTarget(params: {
  lines: SourceLine[]
  currentLineKey: string
  currentEp: Pick<EpisodeItem, 'name'> | string | null | undefined
  currentLineLength: number
  failedIndices: Set<number>
  lineKeyOf: (line: SourceLine) => string
}): AutoSwitchDecision | null {
  const { lines, currentLineKey, currentEp, currentLineLength, failedIndices, lineKeyOf } = params
  if (lines.length === 0) return null

  const currentIdx = lines.findIndex((l) => lineKeyOf(l) === currentLineKey)
  const currentHasTarget =
    currentIdx >= 0 && matchEpisodeIndexInLine(lines[currentIdx], currentEp, currentLineLength) >= 0

  for (let i = 0; i < lines.length; i++) {
    if (failedIndices.has(i)) continue
    const matchedEpIdx = matchEpisodeIndexInLine(lines[i], currentEp, currentLineLength)
    if (matchedEpIdx < 0) continue

    // 找到排在最前面的、包含目标集数的可用线路
    if (lineKeyOf(lines[i]) === currentLineKey && currentHasTarget) {
      return null
    }
    if (!currentHasTarget || currentIdx < 0 || i < currentIdx) {
      return {
        lineIndex: i,
        episodeIndex: matchedEpIdx,
        line: lines[i]
      }
    }
    return null
  }

  return null
}

/**
 * 播放报错容灾切源：仅从未失败且严格包含当前集的线路中顺延挑选下一条；
 * 所有备源都不含当前集时返回 null（绝不降级切到第 7 集）。
 */
export function pickFallbackLineForError(params: {
  lines: SourceLine[]
  currentLineIdx: number
  currentEp: Pick<EpisodeItem, 'name'> | string | null | undefined
  currentLineLength: number
  failedIndices: Set<number>
}): AutoSwitchDecision | null {
  const { lines, currentLineIdx, currentEp, currentLineLength, failedIndices } = params
  for (let i = 0; i < lines.length; i++) {
    if (i === currentLineIdx || failedIndices.has(i)) continue
    const matchedEpIdx = matchEpisodeIndexInLine(lines[i], currentEp, currentLineLength)
    if (matchedEpIdx >= 0) {
      return {
        lineIndex: i,
        episodeIndex: matchedEpIdx,
        line: lines[i]
      }
    }
  }
  return null
}

/**
 * 为「播放线路」展示列表排序：含当前集的排在前面，缺当前集的排在末尾（保持各自原优先级顺序）。
 */
export function orderLinesForDisplay(
  lines: SourceLine[],
  currentEp: Pick<EpisodeItem, 'name'> | string | null | undefined,
  currentLineLength = 0
): OrderedLineDisplayItem[] {
  const available: OrderedLineDisplayItem[] = []
  const missing: OrderedLineDisplayItem[] = []

  lines.forEach((line, originalIndex) => {
    const matchedEpisodeIndex = matchEpisodeIndexInLine(line, currentEp, currentLineLength)
    const item: OrderedLineDisplayItem = {
      line,
      originalIndex,
      matchedEpisodeIndex,
      hasCurrentEpisode: matchedEpisodeIndex >= 0
    }
    if (item.hasCurrentEpisode) available.push(item)
    else missing.push(item)
  })

  return [...available, ...missing]
}

/**
 * 提取紧凑单集卡片短标签（如 "第08集" -> "08"，"HD国语" -> "正片"）。
 */
export function extractEpisodeShortLabel(name: string, index: number): string {
  const id = parseEpisodeIdentity(name)
  if (id.kind === 'numbered' && id.num !== null && !id.isTrailer) {
    const intVal = Math.floor(id.num)
    if (intVal === id.num) {
      return intVal < 10 ? `0${intVal}` : String(intVal)
    }
    return String(id.num)
  }
  const clean = String(name || '').trim()
  if (clean.length <= 6) return clean || String(index + 1)
  return clean.slice(0, 6)
}

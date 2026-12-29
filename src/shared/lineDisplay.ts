import { formatSpeedLabel } from './lineHealth'
import { resolveLineQualityText } from './videoResolution'
import type { EpisodeItem, SourceLine } from './types'

const PRIVATE_USE_RE = new RegExp('[\\uE000-\\uF8FF]', 'g')

/**
 * 剥离网页源拼在源名后的杂乱线路后缀（如「国内线路3」「高清线路」「播放地址」「量子」「无尽无水印」「排序」「剧情简介」），
 * 只保留纯净源站名称。
 */
export function extractCleanSourceBaseName(rawSourceName?: string): string {
  const cleaned = String(rawSourceName || '')
    .replace(PRIVATE_USE_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return '视频源'

  // 按常见分隔符「·」「|」「/」「 - 」拆出主源站名
  let base = cleaned.split(/\s*[·•|｜]\s*/)[0]?.trim() || cleaned
  if (base.includes(' - ')) {
    base = base.split(' - ')[0].trim()
  }

  // 清理尾部括号备注或路线后缀，如「达达兔影院(高清线路)」或「某某影视高清云播」
  base = base
    .replace(/[（(][^）)]*(?:线路|云播|播放|地址|排序|简介|无水印|备用|高清|超清|蓝光)[^）)]*[）)]/g, '')
    .replace(/(?:国内|海外|高速|极速|高清|超清|蓝光|备用|普通)?(?:线路|云播|播放地址|剧情简介)\s*\d*$/g, '')
    .trim()

  return base || cleaned
}

/**
 * 为一组线路生成统一净化且无歧义的源名称：
 * - 同一纯净源名仅出现 1 次：直显站名（如 `U酷资源`）
 * - 同一纯净源名出现多次：统一简洁编号（如 `雪糕TV 1`、`雪糕TV 2`、`达达兔影院 1`）
 */
export function buildCleanLineNames(lines: Array<Pick<SourceLine, 'sourceName'>>): string[] {
  const bases = lines.map((l) => extractCleanSourceBaseName(l.sourceName))
  const totalCount = new Map<string, number>()
  for (const b of bases) {
    totalCount.set(b, (totalCount.get(b) || 0) + 1)
  }
  const seen = new Map<string, number>()
  return bases.map((b) => {
    const total = totalCount.get(b) || 1
    if (total <= 1) return b
    const idx = (seen.get(b) || 0) + 1
    seen.set(b, idx)
    return `${b} ${idx}`
  })
}

export function formatLatencyLabel(latencyMs?: number): string {
  if (!latencyMs || !Number.isFinite(latencyMs) || latencyMs <= 0 || latencyMs >= 9000) return ''
  return `${Math.round(latencyMs)}ms`
}

/**
 * 清晰度调整界面严格格式：`源名 · 清晰度 · 下载速度 · 延迟`（不显示集数，缺项自然省略）
 */
export function formatQualityRowLabel(params: {
  cleanName: string
  detectedHeight?: number
  qualityLabel?: string
  remarks?: string
  measuredKbps?: number
  latencyMs?: number
}): string {
  const parts: string[] = [
    params.cleanName,
    resolveLineQualityText({
      detectedHeight: params.detectedHeight,
      qualityLabel: params.qualityLabel,
      remarks: params.remarks
    })
  ]
  const speed = formatSpeedLabel(params.measuredKbps)
  if (speed) parts.push(speed)
  const lat = formatLatencyLabel(params.latencyMs)
  if (lat) parts.push(lat)
  return parts.join(' · ')
}

/**
 * 选集/线路界面严格格式：`源名 · 集数 · 下载速度 · 延迟`（不显示清晰度杂词）
 */
export function formatLineRowLabel(params: {
  cleanName: string
  episodeCount: number
  measuredKbps?: number
  latencyMs?: number
  missingCurrentEp?: boolean
}): string {
  const parts: string[] = [params.cleanName, `${params.episodeCount}集`]
  if (params.missingCurrentEp) {
    parts.push('缺当前集')
    return parts.join(' · ')
  }
  const speed = formatSpeedLabel(params.measuredKbps)
  if (speed) parts.push(speed)
  const lat = formatLatencyLabel(params.latencyMs)
  if (lat) parts.push(lat)
  return parts.join(' · ')
}

const PURE_SHORT_EP_RE = /^(?:第?\s*0*\d{1,4}\s*[集话話期回]?|EP?\s*0*\d{1,4}|0*\d{1,4})$/i

/**
 * 智能识别当前线路是否为「长标题分集」（如综艺日期期号 `20261022沉浸版`、带副标题分集、电影多版本），
 * 用于移动端与 PC 端自动在「4 列紧凑方格」与「2 列宽按钮完整展示」间切换。
 */
export function isLongEpisodeTitleList(episodes: Array<Pick<EpisodeItem, 'name'>>): boolean {
  if (!episodes || episodes.length === 0) return false
  let longCount = 0
  for (const ep of episodes) {
    const clean = String(ep.name || '').trim()
    if (!clean || PURE_SHORT_EP_RE.test(clean)) continue
    if (clean.length >= 6) {
      longCount++
    }
  }
  return longCount >= Math.max(1, Math.ceil(episodes.length * 0.25))
}

import type { SourceLine } from './types'

const SLOW_PENALTY_TTL_MS = 30 * 60 * 1000
const SPEED_CACHE_TTL_MS = 25 * 60 * 1000

export function extractMediaHost(rawUrl?: string): string {
  if (!rawUrl) return ''
  try {
    return new URL(rawUrl).host.toLowerCase()
  } catch {
    return ''
  }
}

export function formatSpeedLabel(kbps?: number): string {
  if (!kbps || kbps <= 0) return ''
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`
  return `${Math.round(kbps)} KB/s`
}

interface HealthEntry {
  at: number
  kbps?: number
  slowUntil?: number
}

/**
 * 线路/CDN 健康记忆表：
 * - 记录每个 sourceId 与视频切片 CDN host 的真实下载吞吐 (KB/s)
 * - 记录发生锯齿卡顿或低速淘汰的慢源惩罚（默认冷却 30 分钟，换集/换剧自动绕开）
 */
export class LineHealthTracker {
  private bySource = new Map<string, HealthEntry>()
  private byHost = new Map<string, HealthEntry>()

  recordMeasuredSpeed(sourceId: string, rawUrl: string | undefined, kbps: number, now = Date.now()): void {
    if (!Number.isFinite(kbps) || kbps <= 0) return
    const host = extractMediaHost(rawUrl)
    const isVerySlow = kbps < 200
    const isHealthy = kbps >= 500

    if (sourceId) {
      const prev = this.bySource.get(sourceId)
      const blended = prev?.kbps && now - prev.at < SPEED_CACHE_TTL_MS ? prev.kbps * 0.4 + kbps * 0.6 : kbps
      this.bySource.set(sourceId, {
        at: now,
        kbps: Math.round(blended),
        slowUntil: isVerySlow
          ? now + SLOW_PENALTY_TTL_MS
          : isHealthy
            ? undefined
            : prev?.slowUntil
      })
    }
    if (host && host !== '127.0.0.1' && host !== 'localhost') {
      const prev = this.byHost.get(host)
      const blended = prev?.kbps && now - prev.at < SPEED_CACHE_TTL_MS ? prev.kbps * 0.4 + kbps * 0.6 : kbps
      this.byHost.set(host, {
        at: now,
        kbps: Math.round(blended),
        slowUntil: isVerySlow
          ? now + SLOW_PENALTY_TTL_MS
          : isHealthy
            ? undefined
            : prev?.slowUntil
      })
    }
  }

  reportSlow(sourceId: string, rawUrl?: string, now = Date.now()): void {
    const until = now + SLOW_PENALTY_TTL_MS
    if (sourceId) {
      const prev = this.bySource.get(sourceId)
      this.bySource.set(sourceId, {
        at: now,
        kbps: prev?.kbps && prev.kbps < 200 ? prev.kbps : undefined,
        slowUntil: until
      })
    }
    const host = extractMediaHost(rawUrl)
    if (host && host !== '127.0.0.1' && host !== 'localhost') {
      const prev = this.byHost.get(host)
      this.byHost.set(host, {
        at: now,
        kbps: prev?.kbps && prev.kbps < 200 ? prev.kbps : undefined,
        slowUntil: until
      })
    }
  }

  isPenalized(sourceId: string, rawUrl?: string, now = Date.now()): boolean {
    const s = sourceId ? this.bySource.get(sourceId) : undefined
    if (s?.slowUntil && now < s.slowUntil) return true
    const host = extractMediaHost(rawUrl)
    const h = host ? this.byHost.get(host) : undefined
    if (h?.slowUntil && now < h.slowUntil) return true
    return false
  }

  getMeasuredKbps(line: Pick<SourceLine, 'sourceId' | 'measuredKbps' | 'episodes'>, now = Date.now()): number | undefined {
    if (line.measuredKbps && line.measuredKbps > 0) return line.measuredKbps
    const sampleUrl = line.episodes?.[0]?.url
    const host = extractMediaHost(sampleUrl)
    const h = host ? this.byHost.get(host) : undefined
    if (h?.kbps && now - h.at < SPEED_CACHE_TTL_MS) return h.kbps
    const s = line.sourceId ? this.bySource.get(line.sourceId) : undefined
    if (s?.kbps && now - s.at < SPEED_CACHE_TTL_MS) return s.kbps
    return undefined
  }

  clear(): void {
    this.bySource.clear()
    this.byHost.clear()
  }
}

export const sharedLineHealth = new LineHealthTracker()

/**
 * 流畅优先选源评分：
 * - 优先真实实测吞吐 (measuredKbps) 与低延迟，取消网页高清源 +35 的过度硬偏置
 * - 慢源/卡顿记忆直扣 -70 分沉底，绝不让 2000ms+ 假高清压过 100ms 高速源
 */
export function scoreLineFluencyFirst(
  line: SourceLine,
  maxEpisodes: number,
  health: LineHealthTracker = sharedLineHealth,
  now = Date.now()
): number {
  let score = 0
  if (line.kind === 'web') score += 8

  const sampleUrl = line.episodes?.[0]?.url
  const measuredKbps = health.getMeasuredKbps(line, now)
  if (measuredKbps !== undefined) {
    if (measuredKbps >= 1500) score += 45
    else if (measuredKbps >= 700) score += 28
    else if (measuredKbps >= 350) score += 10
    else if (measuredKbps < 200) score -= 55
    else score -= 18
  } else {
    const ms = line.latencyMs || 1500
    if (ms < 250) score += 30
    else if (ms < 600) score += 18
    else if (ms < 1200) score += 6
    else if (ms > 2500) score -= 45
    else if (ms > 1500) score -= 18
  }

  // 集数完整度
  if (maxEpisodes > 0 && line.episodes.length >= Math.max(1, maxEpisodes - 1)) {
    score += 20
  }

  // 画质仅作同速段微调，不能压倒流畅度
  const q = `${line.qualityLabel || ''} ${line.remarks || ''} ${line.playFrom || ''}`.toLowerCase()
  if (/4k|2160/.test(q)) score += 15
  else if (/蓝光|1080|超清/.test(q)) score += 10
  else if (/720|高清/.test(q)) score += 5

  // 慢源惩罚记忆
  if (health.isPenalized(line.sourceId, sampleUrl, now)) {
    score -= 70
  }

  return score
}

export function rankLinesFluencyFirst(
  list: SourceLine[],
  health: LineHealthTracker = sharedLineHealth,
  now = Date.now()
): SourceLine[] {
  const maxEp = list.reduce((m, l) => Math.max(m, l.episodes.length), 0)
  return [...list]
    .map((line) => {
      const kbps = health.getMeasuredKbps(line, now)
      return kbps !== undefined && line.measuredKbps !== kbps ? { ...line, measuredKbps: kbps } : line
    })
    .sort((a, b) => scoreLineFluencyFirst(b, maxEp, health, now) - scoreLineFluencyFirst(a, maxEp, health, now))
}

export type StallTriggerReason = 'sawtooth' | 'long_stall' | 'low_speed'

export interface StallDetectorOptions {
  windowMs?: number
  maxStallsInWindow?: number
  singleStallThresholdMs?: number
  lowSpeedKbps?: number
  consecutiveLowSpeedLimit?: number
  lowBufferSec?: number
  cooldownMs?: number
}

/**
 * 滑动窗口锯齿卡顿检测器（专治「5 秒一卡顿」）：
 * 满足任一条件触发：
 * 1) 30s 窗口内发生 >= 2 次卡顿（sawtooth）
 * 2) 单次连续缓冲 >= 6s（long_stall）
 * 3) 连续 2 片实测吞吐 < 180 KB/s 且缓冲水位 < 5s（low_speed）
 * 同时内置 25s 防抖冷却，防止短时间内连续切源闪烁。
 */
export class StallWindowDetector {
  private readonly windowMs: number
  private readonly maxStallsInWindow: number
  private readonly singleStallThresholdMs: number
  private readonly lowSpeedKbps: number
  private readonly consecutiveLowSpeedLimit: number
  private readonly lowBufferSec: number
  private readonly cooldownMs: number

  private stallTimestamps: number[] = []
  private bufferingStartedAt: number | null = null
  private consecutiveLowSpeed = 0
  private lastTriggerAt = 0
  private hasPlayedOnce = false

  constructor(opts: StallDetectorOptions = {}) {
    this.windowMs = opts.windowMs ?? 30_000
    this.maxStallsInWindow = opts.maxStallsInWindow ?? 2
    this.singleStallThresholdMs = opts.singleStallThresholdMs ?? 6_000
    this.lowSpeedKbps = opts.lowSpeedKbps ?? 180
    this.consecutiveLowSpeedLimit = opts.consecutiveLowSpeedLimit ?? 2
    this.lowBufferSec = opts.lowBufferSec ?? 5
    this.cooldownMs = opts.cooldownMs ?? 25_000
  }

  resetForNewLine(preserveCooldown = true): void {
    this.stallTimestamps = []
    this.bufferingStartedAt = null
    this.consecutiveLowSpeed = 0
    this.hasPlayedOnce = false
    if (!preserveCooldown) {
      this.lastTriggerAt = 0
    }
  }

  onPlaying(now = Date.now()): void {
    this.hasPlayedOnce = true
    this.bufferingStartedAt = null
    this.pruneWindow(now)
  }

  onPaused(): void {
    this.bufferingStartedAt = null
  }

  private pruneWindow(now: number): void {
    const cutoff = now - this.windowMs
    while (this.stallTimestamps.length > 0 && this.stallTimestamps[0] < cutoff) {
      this.stallTimestamps.shift()
    }
  }

  canTrigger(now = Date.now()): boolean {
    if (this.lastTriggerAt > 0 && now - this.lastTriggerAt < this.cooldownMs) {
      return false
    }
    return true
  }

  markTriggered(now = Date.now()): void {
    this.lastTriggerAt = now
    this.stallTimestamps = []
    this.bufferingStartedAt = null
    this.consecutiveLowSpeed = 0
  }

  /**
   * 进入缓冲态时调用；返回 'sawtooth' 表示已达 30s 内 >=2 次锯齿卡顿
   */
  onBufferingStart(now = Date.now()): StallTriggerReason | null {
    if (this.bufferingStartedAt === null) {
      this.bufferingStartedAt = now
    }
    // 仅在起播成功后统计锯齿卡顿（首帧起播走单次 >= 6s 超时保护；冷却期内不囤积旧事件防刚解冷就误切）
    if (this.hasPlayedOnce && this.canTrigger(now)) {
      this.pruneWindow(now)
      this.stallTimestamps.push(now)
      if (this.stallTimestamps.length >= this.maxStallsInWindow) {
        return 'sawtooth'
      }
    }
    return null
  }

  /**
   * 周期巡检单次连续缓冲是否已满 6s
   */
  evaluateSingleStall(now = Date.now()): StallTriggerReason | null {
    if (this.bufferingStartedAt === null) return null
    if (now - this.bufferingStartedAt >= this.singleStallThresholdMs && this.canTrigger(now)) {
      return 'long_stall'
    }
    return null
  }

  /**
   * 上报最新切片实测吞吐与当前播放器缓冲余量
   */
  onThroughputSample(kbps: number, bufferedAheadSec: number, now = Date.now()): StallTriggerReason | null {
    if (!Number.isFinite(kbps) || kbps <= 0) return null
    if (kbps < this.lowSpeedKbps) {
      this.consecutiveLowSpeed++
    } else {
      this.consecutiveLowSpeed = 0
    }
    if (
      this.consecutiveLowSpeed >= this.consecutiveLowSpeedLimit &&
      bufferedAheadSec < this.lowBufferSec &&
      this.canTrigger(now)
    ) {
      return 'low_speed'
    }
    return null
  }
}

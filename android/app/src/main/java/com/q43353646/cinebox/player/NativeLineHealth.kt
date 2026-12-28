package com.q43353646.cinebox.player

import java.net.URI
import kotlin.math.min
import kotlin.math.roundToInt

internal enum class StallTriggerReason {
    SAWTOOTH,
    LONG_STALL,
    LOW_SPEED
}

internal fun extractMediaHost(rawUrl: String?): String {
    if (rawUrl.isNullOrBlank()) return ""
    return try {
        URI(rawUrl.trim()).host?.lowercase().orEmpty()
    } catch (_: Exception) {
        ""
    }
}

internal fun formatSpeedLabel(kbps: Double): String {
    if (!kbps.isFinite() || kbps <= 0.0) return ""
    if (kbps >= 1024.0) {
        return String.format(java.util.Locale.US, "%.1f MB/s", kbps / 1024.0)
    }
    return "${kbps.roundToInt()} KB/s"
}

/**
 * 与 src/shared/lineHealth.ts 保持 1:1 语义一致：
 * - 30 分钟慢源 / 慢 CDN 惩罚记忆（-70 分），跨集跨片避免重复踩坑
 * - 25 分钟实测吞吐量记忆（KB/s）
 * - 流畅度优先综合评分（实测速度 > 延迟 > 清晰度仅作同速决胜）
 */
internal class NativeLineHealthTracker(
    private val penaltyTtlMs: Long = 30L * 60L * 1000L,
    private val speedTtlMs: Long = 25L * 60L * 1000L
) {
    private data class SpeedRecord(val kbps: Double, val updatedAt: Long)

    private val lock = Any()
    private val sourcePenaltyUntil = mutableMapOf<String, Long>()
    private val hostPenaltyUntil = mutableMapOf<String, Long>()
    private val sourceSpeed = mutableMapOf<String, SpeedRecord>()
    private val hostSpeed = mutableMapOf<String, SpeedRecord>()

    fun markSlow(sourceId: String?, mediaUrl: String? = null, now: Long = System.currentTimeMillis()) {
        synchronized(lock) {
            val until = now + penaltyTtlMs
            if (!sourceId.isNullOrBlank()) {
                sourcePenaltyUntil[sourceId] = until
            }
            val host = extractMediaHost(mediaUrl)
            if (host.isNotEmpty()) {
                hostPenaltyUntil[host] = until
            }
        }
    }

    fun recordSpeed(
        sourceId: String?,
        kbps: Double,
        mediaUrl: String? = null,
        now: Long = System.currentTimeMillis()
    ) {
        if (!kbps.isFinite() || kbps <= 0.0) return
        val clamped = kbps.coerceIn(1.0, 200_000.0)
        synchronized(lock) {
            if (!sourceId.isNullOrBlank()) {
                val prev = sourceSpeed[sourceId]
                val blended = if (prev != null && now - prev.updatedAt < speedTtlMs) {
                    prev.kbps * 0.4 + clamped * 0.6
                } else clamped
                sourceSpeed[sourceId] = SpeedRecord(blended, now)
                if (blended >= 550.0) {
                    sourcePenaltyUntil.remove(sourceId)
                }
            }
            val host = extractMediaHost(mediaUrl)
            if (host.isNotEmpty()) {
                val prev = hostSpeed[host]
                val blended = if (prev != null && now - prev.updatedAt < speedTtlMs) {
                    prev.kbps * 0.4 + clamped * 0.6
                } else clamped
                hostSpeed[host] = SpeedRecord(blended, now)
                if (blended >= 550.0) {
                    hostPenaltyUntil.remove(host)
                }
            }
        }
    }

    fun isPenalized(sourceId: String?, mediaUrl: String? = null, now: Long = System.currentTimeMillis()): Boolean {
        synchronized(lock) {
            if (!sourceId.isNullOrBlank()) {
                val until = sourcePenaltyUntil[sourceId]
                if (until != null) {
                    if (until > now) return true
                    sourcePenaltyUntil.remove(sourceId)
                }
            }
            val host = extractMediaHost(mediaUrl)
            if (host.isNotEmpty()) {
                val until = hostPenaltyUntil[host]
                if (until != null) {
                    if (until > now) return true
                    hostPenaltyUntil.remove(host)
                }
            }
            return false
        }
    }

    fun getMeasuredKbps(sourceId: String?, mediaUrl: String? = null, now: Long = System.currentTimeMillis()): Double {
        synchronized(lock) {
            val host = extractMediaHost(mediaUrl)
            if (host.isNotEmpty()) {
                val rec = hostSpeed[host]
                if (rec != null && now - rec.updatedAt < speedTtlMs) {
                    return rec.kbps
                }
            }
            if (!sourceId.isNullOrBlank()) {
                val rec = sourceSpeed[sourceId]
                if (rec != null && now - rec.updatedAt < speedTtlMs) {
                    return rec.kbps
                }
            }
            return 0.0
        }
    }

    fun clear() {
        synchronized(lock) {
            sourcePenaltyUntil.clear()
            hostPenaltyUntil.clear()
            sourceSpeed.clear()
            hostSpeed.clear()
        }
    }

    fun scoreLine(line: NativeLine, now: Long = System.currentTimeMillis()): Double {
        var score = 0.0
        val sampleUrl = line.episodes.firstOrNull()?.url

        if (line.kind == "web") {
            score += 8.0
        } else if (line.episodes.isNotEmpty() && !line.needsSniff) {
            score += 4.0
        }

        val kbps = maxOf(line.measuredKbps, getMeasuredKbps(line.sourceId, sampleUrl, now))
        if (kbps > 0.0) {
            score += when {
                kbps >= 2500.0 -> 48.0
                kbps >= 1500.0 -> 38.0
                kbps >= 800.0 -> 26.0
                kbps >= 450.0 -> 14.0
                kbps >= 220.0 -> -10.0
                else -> -45.0
            }
        }

        val lat = line.latencyMs
        if (lat in 1..8999) {
            score += when {
                lat <= 250 -> 28.0
                lat <= 500 -> 22.0
                lat <= 900 -> 14.0
                lat <= 1500 -> 5.0
                lat <= 2500 -> -12.0
                else -> -30.0
            }
        } else {
            score -= 6.0
        }

        val q = "${line.qualityLabel} ${line.remarks}".lowercase()
        score += when {
            q.contains("4k") || q.contains("2160") -> 6.0
            q.contains("蓝光") || q.contains("原画") || q.contains("1080") -> 5.0
            q.contains("超清") || q.contains("高清") || q.contains("720") -> 3.0
            q.contains("tc") || q.contains("抢先") || q.contains("枪版") -> -15.0
            else -> 0.0
        }

        score += min(line.episodes.size, 30) * 0.25

        if (isPenalized(line.sourceId, sampleUrl, now)) {
            score -= 70.0
        }
        return score
    }

    fun pickBestFastCandidate(
        lines: List<NativeLine>,
        activeLineIdx: Int,
        currentEpName: String?,
        currentLineLength: Int,
        excludedIndices: Set<Int>,
        probedByLineKey: Map<String, Double> = emptyMap(),
        now: Long = System.currentTimeMillis()
    ): AutoSwitchMatch? {
        var bestMatch: AutoSwitchMatch? = null
        var bestScore = Double.NEGATIVE_INFINITY

        for (i in lines.indices) {
            if (i == activeLineIdx || i in excludedIndices) continue
            val candidate = lines[i]
            val matchedEp = NativeEpisodeMatcher.matchEpisodeIndex(candidate, currentEpName, currentLineLength)
            if (matchedEp < 0) continue

            val probed = probedByLineKey[candidate.lineKey] ?: candidate.measuredKbps
            val effectiveLine = if (probed > candidate.measuredKbps) {
                candidate.copy(measuredKbps = probed)
            } else {
                candidate
            }
            val score = scoreLine(effectiveLine, now)
            if (score > bestScore) {
                bestScore = score
                bestMatch = AutoSwitchMatch(i, matchedEp, effectiveLine)
            }
        }
        return bestMatch
    }
}

internal object SharedNativeLineHealth {
    val tracker = NativeLineHealthTracker()
}

/**
 * 锯齿卡顿 / 长停滞 / 持续低速滑窗检测器（与 src/shared/lineHealth.ts 1:1 对齐）：
 * 任一触发：
 * 1) 30 秒滑窗内缓冲 >= 2 次（专抓 5 秒一卡顿）
 * 2) 单次连续缓冲 >= 6 秒
 * 3) 连续 2 次实测 < 180 KB/s 且前向缓冲 < 5 秒
 * 冷却 25 秒防乒乓切源。
 */
internal class NativeStallDetector(
    private val windowMs: Long = 30_000L,
    private val sawtoothCount: Int = 2,
    private val singleStallMs: Long = 6_000L,
    private val lowSpeedKbps: Double = 180.0,
    private val lowBufferSec: Double = 5.0,
    private val lowSpeedConsecutive: Int = 2,
    private val cooldownMs: Long = 25_000L,
    private val startupGraceMs: Long = 4_000L
) {
    private val stallTimestamps = ArrayDeque<Long>()
    private var bufferingSince: Long? = null
    private var lowSpeedStreak = 0
    private var lastTriggerAt = 0L
    private var startedAt = System.currentTimeMillis()
    private var hasPlayedOnce = false

    fun reset(now: Long = System.currentTimeMillis()) {
        stallTimestamps.clear()
        bufferingSince = null
        lowSpeedStreak = 0
        startedAt = now
        hasPlayedOnce = false
    }

    private fun canTrigger(now: Long): Boolean {
        if (lastTriggerAt > 0L && now - lastTriggerAt < cooldownMs) return false
        return true
    }

    private fun markTriggered(now: Long) {
        lastTriggerAt = now
        stallTimestamps.clear()
        bufferingSince = null
        lowSpeedStreak = 0
    }

    private fun pruneWindow(now: Long) {
        while (stallTimestamps.isNotEmpty() && now - stallTimestamps.first() > windowMs) {
            stallTimestamps.removeFirst()
        }
    }

    fun onBufferingStart(now: Long = System.currentTimeMillis()): StallTriggerReason? {
        if (bufferingSince == null) {
            bufferingSince = now
        }
        // 起播首帧宽限期与冷却期内不计入锯齿计数，避免冷启动首缓冲或刚解冷瞬间误触发
        if (!hasPlayedOnce && now - startedAt < startupGraceMs) {
            return null
        }
        if (!canTrigger(now)) {
            return null
        }
        pruneWindow(now)
        val lastTs = stallTimestamps.lastOrNull()
        if (lastTs == null || now - lastTs >= 1200L) {
            stallTimestamps.addLast(now)
        }
        if (stallTimestamps.size >= sawtoothCount) {
            markTriggered(now)
            return StallTriggerReason.SAWTOOTH
        }
        return null
    }

    fun onPlaying(now: Long = System.currentTimeMillis()) {
        hasPlayedOnce = true
        bufferingSince = null
        pruneWindow(now)
    }

    fun onPaused() {
        bufferingSince = null
        lowSpeedStreak = 0
    }

    fun evaluateSingleStall(now: Long = System.currentTimeMillis()): StallTriggerReason? {
        val since = bufferingSince ?: return null
        if (now - since >= singleStallMs && canTrigger(now)) {
            markTriggered(now)
            return StallTriggerReason.LONG_STALL
        }
        return null
    }

    fun onThroughputSample(
        kbps: Double,
        bufferedAheadSec: Double,
        now: Long = System.currentTimeMillis()
    ): StallTriggerReason? {
        if (!kbps.isFinite() || kbps <= 0.0) return null
        if (kbps < lowSpeedKbps && bufferedAheadSec < lowBufferSec) {
            lowSpeedStreak += 1
            if (lowSpeedStreak >= lowSpeedConsecutive && canTrigger(now)) {
                markTriggered(now)
                return StallTriggerReason.LOW_SPEED
            }
        } else {
            lowSpeedStreak = 0
        }
        return null
    }
}

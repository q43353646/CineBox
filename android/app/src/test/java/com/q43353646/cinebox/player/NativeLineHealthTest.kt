package com.q43353646.cinebox.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeLineHealthTest {

    private fun makeLine(
        sourceId: String,
        sourceName: String,
        kind: String = "maccms",
        latencyMs: Int = 250,
        measuredKbps: Double = 0.0,
        epCount: Int = 8
    ): NativeLine {
        val eps = (1..epCount).map { idx ->
            NativeEpisode(
                name = "第${if (idx < 10) "0$idx" else idx}集",
                url = "https://$sourceId.cdn.test/ep$idx.m3u8",
                index = idx - 1,
                needsSniff = false,
                referer = ""
            )
        }
        return NativeLine(
            sourceId = sourceId,
            sourceName = sourceName,
            vodId = sourceId,
            playFrom = "m3u8",
            qualityLabel = "高清",
            remarks = "全${epCount}集",
            latencyMs = latencyMs,
            kind = kind,
            needsSniff = false,
            referer = "",
            episodes = eps,
            measuredKbps = measuredKbps
        )
    }

    @Test
    fun ranksFastSourceAboveSlowWebAndHonorsPenaltyWindow() {
        val tracker = NativeLineHealthTracker()
        val now = 100_000L
        val slowWeb = makeLine("web_slow", "慢网页源", kind = "web", latencyMs = 2800)
        val fastDirect = makeLine("api_fast", "快直连源", kind = "maccms", latencyMs = 150)

        assertTrue(tracker.scoreLine(fastDirect, now) > tracker.scoreLine(slowWeb, now))

        tracker.markSlow(fastDirect.sourceId, fastDirect.episodes[0].url, now)
        assertTrue(tracker.isPenalized(fastDirect.sourceId, fastDirect.episodes[0].url, now + 5_000L))
        assertTrue(tracker.scoreLine(slowWeb, now + 5_000L) > tracker.scoreLine(fastDirect, now + 5_000L))

        // 30 分钟后自动解除惩罚
        assertTrue(
            tracker.scoreLine(fastDirect, now + 31L * 60L * 1000L) >
                tracker.scoreLine(slowWeb, now + 31L * 60L * 1000L)
        )
    }

    @Test
    fun picksFastestCompatibleEpisodeCandidateUsingProbedThroughput() {
        val tracker = NativeLineHealthTracker()
        val now = 200_000L
        val cur = makeLine("cur", "当前卡顿源", latencyMs = 200, epCount = 8)
        val missingEpFast = makeLine("missing", "缺第8集但很快", latencyMs = 80, measuredKbps = 4000.0, epCount = 7)
        val slowCandidate = makeLine("slow", "含第8集但低速", latencyMs = 180, measuredKbps = 150.0, epCount = 8)
        val bestCandidate = makeLine("best", "含第8集高速源", latencyMs = 600, measuredKbps = 0.0, epCount = 8)

        val picked = tracker.pickBestFastCandidate(
            lines = listOf(cur, missingEpFast, slowCandidate, bestCandidate),
            activeLineIdx = 0,
            currentEpName = "第08集",
            currentLineLength = 8,
            excludedIndices = emptySet(),
            probedByLineKey = mapOf(bestCandidate.lineKey to 2600.0),
            now = now
        )
        assertNotNull(picked)
        assertEquals(3, picked!!.lineIndex)
        assertEquals(7, picked.episodeIndex)
        assertEquals("2.5 MB/s", formatSpeedLabel(2600.0))
    }

    @Test
    fun detectsSawtoothLongStallAndLowSpeedWithCooldown() {
        val det = NativeStallDetector()
        var t = 10_000L
        det.reset(t)
        det.onPlaying(t)

        // 5 秒一卡顿：30s 滑窗内 2 次即触发 SAWTOOTH
        t += 5_000L
        assertNull(det.onBufferingStart(t))
        t += 2_000L
        det.onPlaying(t)
        t += 5_000L
        assertEquals(StallTriggerReason.SAWTOOTH, det.onBufferingStart(t))

        // 25s 冷却期内不重复触发
        t += 5_000L
        det.onPlaying(t)
        t += 4_000L
        assertNull(det.onBufferingStart(t))
        t += 4_000L
        assertNull(det.onBufferingStart(t))

        // 超过冷却期：单次缓冲 6s 触发 LONG_STALL
        t += 20_000L
        det.onPlaying(t)
        t += 2_000L
        assertNull(det.onBufferingStart(t))
        assertNull(det.evaluateSingleStall(t + 5_500L))
        assertEquals(StallTriggerReason.LONG_STALL, det.evaluateSingleStall(t + 6_000L))

        // 超过冷却期：连续 2 次 < 180KB/s 且前向缓冲 < 5s 触发 LOW_SPEED
        t += 35_000L
        det.onPlaying(t)
        assertNull(det.onThroughputSample(120.0, 2.5, t))
        assertEquals(StallTriggerReason.LOW_SPEED, det.onThroughputSample(110.0, 3.0, t + 1_500L))
    }
}

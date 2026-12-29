package com.q43353646.cinebox.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TvProtocolTest {

    @Test
    fun castPayloadRoundTripPreservesEpisodesBackupsAndDanmakuSettings() {
        val payload = TvCastPayload(
            title = "明日乐园",
            mediaKey = "douban:12345",
            sourceId = "ffzy",
            sourceName = "非凡资源",
            episodeIndex = 1,
            episodeName = "第02集",
            url = "https://cdn.example.com/ep2.m3u8",
            referer = "https://ref.example.com/",
            speed = 1.5f,
            skipIntroSec = 90,
            skipOutroSec = 110,
            danmakuOpacity = 0.75f,
            danmakuAreaPercent = 50,
            githubProxyPrefix = "https://ghfast.top/",
            episodes = listOf(
                TvEpisodeItem("第01集", "https://cdn.example.com/ep1.m3u8", false),
                TvEpisodeItem("第02集", "https://cdn.example.com/ep2.m3u8", false)
            ),
            backupLines = listOf(
                TvBackupLine(
                    lineKey = "lz:1:m3u8",
                    sourceId = "lz",
                    sourceName = "量子资源",
                    measuredKbps = 1900.0,
                    episodes = listOf(
                        TvEpisodeItem("第01集", "https://lz.example.com/1.m3u8", false),
                        TvEpisodeItem("第02集", "https://lz.example.com/2.m3u8", false)
                    )
                )
            )
        )
        val parsed = TvCastPayload.fromJsonString(payload.toJson().toString())
        assertNotNull(parsed)
        assertEquals("明日乐园", parsed!!.title)
        assertEquals(1.5f, parsed.speed, 0.01f)
        assertEquals(90, parsed.skipIntroSec)
        assertEquals("https://ghfast.top/", parsed.githubProxyPrefix)
        assertEquals(2, parsed.episodes.size)
        assertEquals(1, parsed.backupLines.size)
        assertEquals("量子资源", parsed.backupLines[0].sourceName)
    }

    @Test
    fun pickTvReleaseApkStrictlySelectsTvPackage() {
        val arr = JSONArray().apply {
            put(JSONObject().apply {
                put("name", "CineBox-Android-1.4.0.apk")
                put("browser_download_url", "https://github.com/q43353646/CineBox/releases/download/v1.4.0/CineBox-Android-1.4.0.apk")
                put("size", 8500000)
            })
            put(JSONObject().apply {
                put("name", "CineBox-TV-1.4.0.apk")
                put("browser_download_url", "https://github.com/q43353646/CineBox/releases/download/v1.4.0/CineBox-TV-1.4.0.apk")
                put("size", 5200000)
            })
        }
        val picked = TvProtocolUtils.pickTvReleaseApk(arr)
        assertNotNull(picked)
        assertEquals("CineBox-TV-1.4.0.apk", picked!!.name)
        assertTrue(TvProtocolUtils.compareSemver("1.4.0", "1.3.3") > 0)
        assertEquals(0, TvProtocolUtils.compareSemver("v1.3.3", "1.3.3"))
    }

    @Test
    fun matchEpisodeIndexAvoidsCrossSourceEpisodeDrift() {
        val sevenEps = (1..7).map { TvEpisodeItem("第0${it}集", "https://a/$it.m3u8") }
        assertEquals(-1, TvProtocolUtils.matchEpisodeIndex(sevenEps, "第08集", 7))
        assertEquals(6, TvProtocolUtils.matchEpisodeIndex(sevenEps, "第07集", 6))
    }

    @Test
    fun memoryProfileSwitchesLowRamDiskRingVsStandardRam() {
        val low = resolveTvMemoryProfile(128)
        assertTrue(low.lowRamMode)
        assertEquals(40L * 1024L * 1024L, low.diskCacheMaxBytes)
        assertEquals(2, low.prefetchConcurrency)

        val std = resolveTvMemoryProfile(256)
        assertFalse(std.lowRamMode)
        assertEquals(32L * 1024L * 1024L, std.ramCacheMaxBytes)
        assertEquals(80L * 1024L * 1024L, std.diskCacheMaxBytes)
        assertEquals(4, std.prefetchConcurrency)
    }

    @Test
    fun tvDohEdgeDnsRacesFastestPublicIpAndEvictsOnFailures() {
        assertTrue(TvDohEdgeDns.isPublicIpv4("119.29.29.29"))
        assertFalse(TvDohEdgeDns.isPublicIpv4("198.19.0.2"))
        assertFalse(TvDohEdgeDns.isPublicRaceableHost("box.local"))

        val dns = TvDohEdgeDns(
            ttlMs = 60_000L,
            customDohFetcher = { listOf("192.168.1.2", "114.114.114.114", "119.29.29.29") },
            customTcpProbe = { ip, _, _ ->
                if (ip == "119.29.29.29") 25 else 110
            }
        )
        val rec = dns.raceHostBlocking("tv.cdn.example.com", 443)
        assertNotNull(rec)
        assertEquals("119.29.29.29", rec!!.ip)
        dns.reportFailure("tv.cdn.example.com", "119.29.29.29")
        dns.reportFailure("tv.cdn.example.com", "119.29.29.29")
        assertNull(dns.getCachedBestIp("tv.cdn.example.com"))
    }

    @Test
    fun stallDetectorAndHealthTrackerPickFastUnpenalizedBackup() {
        val detector = TvStallDetector()
        detector.reset(10_000L)
        detector.onPlaying(11_000L)
        assertNull(detector.onBufferingStart(15_000L))
        detector.onPlaying(16_500L)
        assertEquals(TvStallReason.SAWTOOTH, detector.onBufferingStart(21_000L))

        val tracker = TvLineHealthTracker()
        tracker.markSlow("slow_src", "https://slow.cdn.test/1.m3u8", now = 100_000L)
        val lines = listOf(
            TvBackupLine(
                lineKey = "slow",
                sourceId = "slow_src",
                sourceName = "慢速源",
                measuredKbps = 2200.0,
                episodes = listOf(TvEpisodeItem("第01集", "https://slow.cdn.test/1.m3u8"))
            ),
            TvBackupLine(
                lineKey = "fast",
                sourceId = "fast_src",
                sourceName = "高速源",
                measuredKbps = 1600.0,
                episodes = listOf(TvEpisodeItem("第01集", "https://fast.cdn.test/1.m3u8"))
            )
        )
        val picked = tracker.pickBestBackupLine(lines, "other", "第01集", 0, emptySet(), now = 105_000L)
        assertNotNull(picked)
        assertEquals("fast_src", picked!!.first.sourceId)
    }
}

package com.q43353646.cinebox.cast

import com.q43353646.cinebox.plugins.DohEdgeDns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CineCastAndDlnaTest {

    @Test
    fun didlMetadataContainsStandardDlnaStreamingFlags() {
        val didl = DlnaProtocolUtils.buildEscapedDidlLite(
            title = "测试影片 第1集",
            mediaUrl = "http://192.168.1.2:41234/dlna/s1/playlist.m3u8",
            isHls = true
        )
        assertTrue(didl.contains("DLNA.ORG_OP=01"))
        assertTrue(didl.contains("DLNA.ORG_CI=0"))
        assertTrue(didl.contains("DLNA.ORG_FLAGS=01700000000000000000000000000000"))
        assertTrue(didl.contains("application/vnd.apple.mpegurl"))
    }

    @Test
    fun parseHostPortHandlesPlainIpAndExplicitPort() {
        assertEquals("192.168.1.88" to 19898, CineCastClient.parseHostPortInput("192.168.1.88"))
        assertEquals("192.168.1.88" to 19899, CineCastClient.parseHostPortInput("http://192.168.1.88:19899/api"))
        assertNull(CineCastClient.parseHostPortInput("   "))
    }

    @Test
    fun parseDeviceInfoRejectsNonCineBoxTvApps() {
        val valid = """{"app":"CineBoxTV","version":"1.3.3","name":"客厅小米电视","httpPort":19898,"state":"IDLE"}"""
        val dev = CineCastClient.parseDeviceInfoJson(valid, "192.168.1.50")
        assertNotNull(dev)
        assertEquals("客厅小米电视", dev!!.name)
        assertEquals("192.168.1.50", dev.hostIp)
        assertEquals(19898, dev.httpPort)

        val invalid = """{"app":"OtherPlayer","name":"Bad"}"""
        assertNull(CineCastClient.parseDeviceInfoJson(invalid, "192.168.1.50"))
    }

    @Test
    fun parseRemoteStatusExtractsFullTvTelemetry() {
        val raw = """
            {
              "state":"PLAYING",
              "title":"凡人修仙传",
              "sourceName":"非凡资源",
              "episodeIndex":4,
              "episodeName":"第05集",
              "positionSec":312.5,
              "durationSec":1420.0,
              "speed":1.25,
              "volume":72,
              "danmakuEnabled":true,
              "danmakuCount":1280,
              "measuredKbps":2450.5,
              "usingProxyFallback":false,
              "needsPhoneNextEpisode":true,
              "requestedNextEpisodeIndex":5
            }
        """.trimIndent()
        val st = CineCastClient.parseRemoteStatusJson(raw)
        assertNotNull(st)
        assertEquals("PLAYING", st!!.state)
        assertEquals(4, st.episodeIndex)
        assertEquals(1.25f, st.speed, 0.01f)
        assertEquals(72, st.volume)
        assertTrue(st.danmakuEnabled)
        assertFalse(st.usingProxyFallback)
        assertTrue(st.needsPhoneNextEpisode)
        assertEquals(5, st.requestedNextEpisodeIndex)
    }

    @Test
    fun dohEdgeDnsFiltersPrivateAndFakeIpAndRacesFastest() {
        assertTrue(DohEdgeDns.isPublicIpv4("223.5.5.5"))
        assertFalse(DohEdgeDns.isPublicIpv4("127.0.0.1"))
        assertFalse(DohEdgeDns.isPublicIpv4("192.168.5.10"))
        assertFalse(DohEdgeDns.isPublicIpv4("198.18.0.1"))
        assertFalse(DohEdgeDns.isPublicRaceableHost("localhost"))
        assertFalse(DohEdgeDns.isPublicRaceableHost("192.168.1.5"))
        assertTrue(DohEdgeDns.isPublicRaceableHost("cdn.stream.example.com"))

        val dns = DohEdgeDns(
            ttlMs = 60_000L,
            customDohFetcher = { listOf("10.0.0.1", "198.18.1.2", "114.114.114.114", "223.5.5.5") },
            customTcpProbe = { ip, _, _ ->
                when (ip) {
                    "114.114.114.114" -> 90
                    "223.5.5.5" -> 18
                    else -> -1
                }
            }
        )
        val rec = dns.raceHostBlocking("cdn.stream.example.com", 443)
        assertNotNull(rec)
        assertEquals("223.5.5.5", rec!!.ip)
        assertEquals("223.5.5.5", dns.getCachedBestIp("cdn.stream.example.com"))
        dns.reportFailure("cdn.stream.example.com", "223.5.5.5")
        assertEquals("223.5.5.5", dns.getCachedBestIp("cdn.stream.example.com"))
        dns.reportFailure("cdn.stream.example.com", "223.5.5.5")
        assertNull(dns.getCachedBestIp("cdn.stream.example.com"))
    }
}

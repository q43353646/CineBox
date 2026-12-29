package com.q43353646.cinebox.player

import com.q43353646.cinebox.plugins.VideoResolutionParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeUxRefinementsTest {

    private val sps720p = byteArrayOf(
        0x67, 0x42, 0xC0.toByte(), 0x1F, 0xF4.toByte(), 0x02, 0x80.toByte(), 0x2D, 0xC8.toByte()
    )
    private val sps1080p = byteArrayOf(
        0x67, 0x42, 0xC0.toByte(), 0x28, 0xF4.toByte(), 0x03, 0xC0.toByte(), 0x11, 0x3F, 0x2A
    )

    private fun wrapSpsInTs(sps: ByteArray): ByteArray {
        val ts = ByteArray(4 * 188)
        for (p in 0 until 4) {
            val off = p * 188
            ts[off] = 0x47
            ts[off + 1] = if (p == 0) 0x41 else 0x01
            ts[off + 2] = 0x00
            ts[off + 3] = (0x10 or p).toByte()
            if (p == 0) {
                val pes = byteArrayOf(0x00, 0x00, 0x01, 0xE0.toByte(), 0x00, 0x00, 0x80.toByte(), 0x00, 0x00)
                System.arraycopy(pes, 0, ts, off + 4, pes.size)
                val sc = byteArrayOf(0x00, 0x00, 0x00, 0x01)
                System.arraycopy(sc, 0, ts, off + 13, sc.size)
                System.arraycopy(sps, 0, ts, off + 17, sps.size)
            }
        }
        return ts
    }

    @Test
    fun parsesRealResolutionFromHlsTsAndH264SpsAndFallsBackToHd() {
        val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080\n1080.m3u8\n"
        assertEquals(1080, VideoResolutionParser.parseHlsMasterResolution(master))
        assertEquals(720, VideoResolutionParser.parseH264SpsHeight(sps720p))
        assertEquals(1080, VideoResolutionParser.parseH264SpsHeight(sps1080p))
        assertEquals(720, VideoResolutionParser.parseVideoHeightFromBytes(wrapSpsInTs(sps720p)))
        assertEquals("高清", VideoResolutionParser.resolveQualityText(0, "标清/高清", ""))
        assertEquals("高清", VideoResolutionParser.resolveQualityText(0, "高清网页源", ""))
        assertEquals("1080P", VideoResolutionParser.resolveQualityText(1080, "标清/高清", ""))
    }

    @Test
    fun cleansSourceNamesAndFormatsQualityAndLineRowsStrictly() {
        assertEquals("达达兔影院", NativeLineDisplay.extractCleanBaseName("达达兔影院 · 国内线路3"))
        assertEquals("雪糕TV", NativeLineDisplay.extractCleanBaseName("雪糕TV · 量子"))
        assertEquals("稀饭影视", NativeLineDisplay.extractCleanBaseName("稀饭影视 · 排序"))

        fun mk(name: String) = NativeLine(
            sourceId = name,
            sourceName = name,
            vodId = "1",
            playFrom = "m3u8",
            qualityLabel = "标清/高清",
            remarks = "",
            latencyMs = 80,
            kind = "web",
            needsSniff = false,
            referer = "",
            episodes = listOf(NativeEpisode("第01集", "https://a.test/1.m3u8", 0, false, ""))
        )

        val names = NativeLineDisplay.buildCleanNames(
            listOf(mk("雪糕TV · 量子"), mk("雪糕TV · 无尽无水印"), mk("U酷资源"))
        )
        assertEquals(listOf("雪糕TV 1", "雪糕TV 2", "U酷资源"), names)

        assertEquals(
            "雪糕TV 1 · 1080P · 2.0 MB/s · 80ms",
            NativeLineDisplay.formatQualityRow("雪糕TV 1", 1080, "标清/高清", "", 2048.0, 80)
        )
        assertEquals(
            "雪糕TV 1 · 9集 · 1.5 MB/s · 80ms",
            NativeLineDisplay.formatLineRow("雪糕TV 1", 9, 1536.0, 80, false)
        )
    }

    @Test
    fun preservesFullVarietyEpisodeTitlesWithout6CharTruncation() {
        val varietyEps = listOf(
            NativeEpisode("20261022沉浸版", "u1", 0, false, ""),
            NativeEpisode("20261023上期", "u2", 1, false, ""),
            NativeEpisode("20261023下期", "u3", 2, false, "")
        )
        assertTrue(NativeLineDisplay.isLongEpisodeList(varietyEps))
        assertEquals("20261022沉浸版", NativeEpisodeMatcher.shortEpisodeLabel("20261022沉浸版", 0, allowFullText = true))
        assertEquals("20261022沉浸版", NativeEpisodeMatcher.shortEpisodeLabel("20261022沉浸版", 0, allowFullText = false))

        val dramaEps = listOf(
            NativeEpisode("第01集", "u1", 0, false, ""),
            NativeEpisode("第02集", "u2", 1, false, ""),
            NativeEpisode("第03集", "u3", 2, false, "")
        )
        assertFalse(NativeLineDisplay.isLongEpisodeList(dramaEps))
        assertEquals("01", NativeEpisodeMatcher.shortEpisodeLabel("第01集", 0, allowFullText = false))
    }
}

package com.q43353646.cinebox.tv

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

object TvProtocol {
    const val UDP_DISCOVERY_PORT = 19896
    const val HTTP_CONTROL_PORT = 19898
    const val DISCOVER_MAGIC = "CINEBOX_TV_DISCOVER_V1"
    const val APP_ID = "CineBoxTV"
}

data class TvEpisodeItem(
    val name: String,
    val url: String,
    val needsSniff: Boolean = false
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("name", name)
        put("url", url)
        put("needsSniff", needsSniff)
    }

    companion object {
        fun fromJson(obj: JSONObject?): TvEpisodeItem? {
            if (obj == null) return null
            val url = obj.optString("url", "").trim()
            if (url.isEmpty()) return null
            return TvEpisodeItem(
                name = obj.optString("name", "").trim().ifEmpty { "正片" },
                url = url,
                needsSniff = obj.optBoolean("needsSniff", false)
            )
        }
    }
}

data class TvBackupLine(
    val lineKey: String,
    val sourceId: String,
    val sourceName: String,
    val qualityLabel: String = "高清",
    val latencyMs: Int = 0,
    val measuredKbps: Double = 0.0,
    val referer: String = "",
    val userAgent: String = "",
    val cookie: String = "",
    val episodes: List<TvEpisodeItem> = emptyList()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("lineKey", lineKey)
        put("sourceId", sourceId)
        put("sourceName", sourceName)
        put("qualityLabel", qualityLabel)
        put("latencyMs", latencyMs)
        put("measuredKbps", measuredKbps)
        put("referer", referer)
        put("userAgent", userAgent)
        put("cookie", cookie)
        put("episodes", JSONArray().apply { episodes.forEach { put(it.toJson()) } })
    }

    companion object {
        fun fromJson(obj: JSONObject?): TvBackupLine? {
            if (obj == null) return null
            val epsArr = obj.optJSONArray("episodes")
            val eps = mutableListOf<TvEpisodeItem>()
            if (epsArr != null) {
                for (i in 0 until epsArr.length()) {
                    TvEpisodeItem.fromJson(epsArr.optJSONObject(i))?.let { eps.add(it) }
                }
            }
            if (eps.isEmpty()) return null
            return TvBackupLine(
                lineKey = obj.optString("lineKey", "").trim(),
                sourceId = obj.optString("sourceId", "").trim(),
                sourceName = obj.optString("sourceName", "").trim().ifEmpty { "备用线路" },
                qualityLabel = obj.optString("qualityLabel", "高清").trim().ifEmpty { "高清" },
                latencyMs = obj.optInt("latencyMs", 0),
                measuredKbps = obj.optDouble("measuredKbps", 0.0).takeIf { it.isFinite() } ?: 0.0,
                referer = obj.optString("referer", "").trim(),
                userAgent = obj.optString("userAgent", "").trim(),
                cookie = obj.optString("cookie", "").trim(),
                episodes = eps
            )
        }
    }
}

data class TvCastPayload(
    val title: String,
    val mediaKey: String,
    val sourceId: String,
    val sourceName: String,
    val episodeIndex: Int,
    val episodeName: String,
    val url: String,
    val referer: String = "",
    val userAgent: String = "",
    val cookie: String = "",
    val fallbackProxyUrl: String = "",
    val adFilter: Boolean = true,
    val positionSec: Double = 0.0,
    val speed: Float = 1.0f,
    val skipIntroSec: Int = 0,
    val skipOutroSec: Int = 0,
    val autoNextEpisode: Boolean = true,
    val danmakuEnabled: Boolean = true,
    val danmakuOpacity: Float = 0.85f,
    val danmakuFontSize: Float = 22f,
    val danmakuAreaPercent: Int = 75,
    val danmakuLineHeight: Float = 1.35f,
    val danmakuSpeed: Float = 1.0f,
    val danmakuShowScroll: Boolean = true,
    val danmakuShowTop: Boolean = true,
    val danmakuShowBottom: Boolean = true,
    val danmakuColorEnabled: Boolean = true,
    val danmakuItemsJson: String = "[]",
    val githubProxyPrefix: String = "",
    val episodes: List<TvEpisodeItem> = emptyList(),
    val backupLines: List<TvBackupLine> = emptyList()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("title", title)
        put("mediaKey", mediaKey)
        put("sourceId", sourceId)
        put("sourceName", sourceName)
        put("episodeIndex", episodeIndex)
        put("episodeName", episodeName)
        put("url", url)
        put("referer", referer)
        put("userAgent", userAgent)
        put("cookie", cookie)
        put("fallbackProxyUrl", fallbackProxyUrl)
        put("adFilter", adFilter)
        put("positionSec", positionSec)
        put("speed", speed.toDouble())
        put("skipIntroSec", skipIntroSec)
        put("skipOutroSec", skipOutroSec)
        put("autoNextEpisode", autoNextEpisode)
        put("danmakuEnabled", danmakuEnabled)
        put("danmakuOpacity", danmakuOpacity.toDouble())
        put("danmakuFontSize", danmakuFontSize.toDouble())
        put("danmakuAreaPercent", danmakuAreaPercent)
        put("danmakuLineHeight", danmakuLineHeight.toDouble())
        put("danmakuSpeed", danmakuSpeed.toDouble())
        put("danmakuShowScroll", danmakuShowScroll)
        put("danmakuShowTop", danmakuShowTop)
        put("danmakuShowBottom", danmakuShowBottom)
        put("danmakuColorEnabled", danmakuColorEnabled)
        put("danmakuItemsJson", danmakuItemsJson)
        put("githubProxyPrefix", githubProxyPrefix)
        put("episodes", JSONArray().apply { episodes.forEach { put(it.toJson()) } })
        put("backupLines", JSONArray().apply { backupLines.forEach { put(it.toJson()) } })
    }

    companion object {
        fun fromJsonString(raw: String): TvCastPayload? {
            return try {
                fromJson(JSONObject(raw))
            } catch (_: Exception) {
                null
            }
        }

        fun fromJson(obj: JSONObject): TvCastPayload? {
            val url = obj.optString("url", "").trim()
            if (url.isEmpty()) return null
            val eps = mutableListOf<TvEpisodeItem>()
            val epsArr = obj.optJSONArray("episodes")
            if (epsArr != null) {
                for (i in 0 until epsArr.length()) {
                    TvEpisodeItem.fromJson(epsArr.optJSONObject(i))?.let { eps.add(it) }
                }
            }
            val backups = mutableListOf<TvBackupLine>()
            val backupsArr = obj.optJSONArray("backupLines")
            if (backupsArr != null) {
                for (i in 0 until backupsArr.length()) {
                    TvBackupLine.fromJson(backupsArr.optJSONObject(i))?.let { backups.add(it) }
                }
            }
            return TvCastPayload(
                title = obj.optString("title", "CineBox TV").trim().ifEmpty { "CineBox TV" },
                mediaKey = obj.optString("mediaKey", "").trim(),
                sourceId = obj.optString("sourceId", "").trim(),
                sourceName = obj.optString("sourceName", "直连线路").trim().ifEmpty { "直连线路" },
                episodeIndex = obj.optInt("episodeIndex", 0).coerceAtLeast(0),
                episodeName = obj.optString("episodeName", "第1集").trim().ifEmpty { "第1集" },
                url = url,
                referer = obj.optString("referer", "").trim(),
                userAgent = obj.optString("userAgent", "").trim(),
                cookie = obj.optString("cookie", "").trim(),
                fallbackProxyUrl = obj.optString("fallbackProxyUrl", "").trim(),
                adFilter = obj.optBoolean("adFilter", true),
                positionSec = obj.optDouble("positionSec", 0.0).takeIf { it.isFinite() && it >= 0.0 } ?: 0.0,
                speed = obj.optDouble("speed", 1.0).toFloat().coerceIn(0.5f, 3.0f),
                skipIntroSec = obj.optInt("skipIntroSec", 0).coerceIn(0, 600),
                skipOutroSec = obj.optInt("skipOutroSec", 0).coerceIn(0, 600),
                autoNextEpisode = obj.optBoolean("autoNextEpisode", true),
                danmakuEnabled = obj.optBoolean("danmakuEnabled", true),
                danmakuOpacity = obj.optDouble("danmakuOpacity", 0.85).toFloat().coerceIn(0.15f, 1.0f),
                danmakuFontSize = obj.optDouble("danmakuFontSize", 22.0).toFloat().coerceIn(14f, 36f),
                danmakuAreaPercent = obj.optInt("danmakuAreaPercent", 75).coerceIn(25, 100),
                danmakuLineHeight = obj.optDouble("danmakuLineHeight", 1.35).toFloat().coerceIn(1.05f, 2.2f),
                danmakuSpeed = obj.optDouble("danmakuSpeed", 1.0).toFloat().coerceIn(0.5f, 1.8f),
                danmakuShowScroll = obj.optBoolean("danmakuShowScroll", true),
                danmakuShowTop = obj.optBoolean("danmakuShowTop", true),
                danmakuShowBottom = obj.optBoolean("danmakuShowBottom", true),
                danmakuColorEnabled = obj.optBoolean("danmakuColorEnabled", true),
                danmakuItemsJson = obj.optString("danmakuItemsJson", "[]").ifBlank { "[]" },
                githubProxyPrefix = obj.optString("githubProxyPrefix", "").trim(),
                episodes = eps,
                backupLines = backups
            )
        }
    }
}

data class TvControlCommand(
    val action: String,
    val positionSec: Double = 0.0,
    val speed: Float = 1.0f,
    val enabled: Boolean = true,
    val delta: Int = 0,
    val volume: Int = -1,
    val index: Int = -1,
    val aspectMode: String = "fit"
) {
    companion object {
        fun fromJsonString(raw: String): TvControlCommand? {
            return try {
                val obj = JSONObject(raw)
                val action = obj.optString("action", "").trim().lowercase(Locale.US)
                if (action.isEmpty()) return null
                TvControlCommand(
                    action = action,
                    positionSec = obj.optDouble("positionSec", 0.0).takeIf { it.isFinite() } ?: 0.0,
                    speed = obj.optDouble("speed", 1.0).toFloat().coerceIn(0.5f, 3.0f),
                    enabled = obj.optBoolean("enabled", true),
                    delta = obj.optInt("delta", 0),
                    volume = obj.optInt("volume", -1),
                    index = obj.optInt("index", -1),
                    aspectMode = obj.optString("aspectMode", "fit").trim().lowercase(Locale.US)
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}

data class TvStatusSnapshot(
    val state: String = "IDLE", // IDLE / BUFFERING / PLAYING / PAUSED / ENDED
    val title: String = "",
    val mediaKey: String = "",
    val sourceName: String = "",
    val episodeIndex: Int = 0,
    val episodeName: String = "",
    val positionSec: Double = 0.0,
    val durationSec: Double = 0.0,
    val speed: Float = 1.0f,
    val volume: Int = 50,
    val danmakuEnabled: Boolean = true,
    val danmakuCount: Int = 0,
    val measuredKbps: Double = 0.0,
    val usingProxyFallback: Boolean = false,
    val needsPhoneNextEpisode: Boolean = false,
    val requestedNextEpisodeIndex: Int = -1,
    val updatedAt: Long = System.currentTimeMillis()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("state", state)
        put("title", title)
        put("mediaKey", mediaKey)
        put("sourceName", sourceName)
        put("episodeIndex", episodeIndex)
        put("episodeName", episodeName)
        put("positionSec", positionSec)
        put("durationSec", durationSec)
        put("speed", speed.toDouble())
        put("volume", volume)
        put("danmakuEnabled", danmakuEnabled)
        put("danmakuCount", danmakuCount)
        put("measuredKbps", measuredKbps)
        put("usingProxyFallback", usingProxyFallback)
        put("needsPhoneNextEpisode", needsPhoneNextEpisode)
        put("requestedNextEpisodeIndex", requestedNextEpisodeIndex)
        put("updatedAt", updatedAt)
    }
}

data class TvReleaseAsset(
    val name: String,
    val downloadUrl: String,
    val sizeBytes: Long
)

object TvProtocolUtils {
    private val epNumRegex = Regex("""(?:第\s*0*(\d{1,4})\s*[集话期回]|(?:ep|e)\s*0*(\d{1,4})|(?:^|[^\d])0*(\d{1,4})(?:\s*$|集|话|期))""", RegexOption.IGNORE_CASE)

    fun extractMediaHost(rawUrl: String?): String {
        if (rawUrl.isNullOrBlank()) return ""
        return try {
            URI(rawUrl.trim()).host?.lowercase(Locale.US).orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    fun formatSpeedLabel(kbps: Double): String {
        if (!kbps.isFinite() || kbps <= 0.0) return ""
        return if (kbps >= 1024.0) {
            String.format(Locale.US, "%.1f MB/s", kbps / 1024.0)
        } else {
            "${kbps.roundToInt()} KB/s"
        }
    }

    fun extractEpisodeNumber(name: String?, fallbackOneBased: Int): Int {
        val raw = name?.trim().orEmpty()
        if (raw.isNotEmpty()) {
            val m = epNumRegex.find(raw)
            if (m != null) {
                val n = (m.groupValues[1].ifEmpty { m.groupValues[2] }.ifEmpty { m.groupValues[3] }).toIntOrNull()
                if (n != null && n in 1..2000) return n
            }
        }
        return max(1, fallbackOneBased)
    }

    fun normalizeEpisodeName(name: String?): String {
        return name.orEmpty()
            .lowercase(Locale.US)
            .replace(Regex("""[\s_\-·•【】\[\]()（）《》]+"""), "")
    }

    /**
     * 严格匹配目标线路里对应当前集的下标；找不到返回 -1（绝不错误落到最后一集）
     */
    fun matchEpisodeIndex(episodes: List<TvEpisodeItem>, targetName: String?, fallbackZeroBasedIdx: Int): Int {
        if (episodes.isEmpty()) return -1
        val normTarget = normalizeEpisodeName(targetName)
        if (normTarget.isNotEmpty()) {
            val exact = episodes.indexOfFirst { normalizeEpisodeName(it.name) == normTarget }
            if (exact >= 0) return exact
        }
        val targetNum = extractEpisodeNumber(targetName, fallbackZeroBasedIdx + 1)
        val byNum = episodes.indexOfFirst { ep ->
            val n = extractEpisodeNumber(ep.name, -1)
            n > 0 && n == targetNum
        }
        if (byNum >= 0) return byNum
        if (episodes.size == 1 && fallbackZeroBasedIdx == 0) return 0
        if (fallbackZeroBasedIdx in episodes.indices && targetName.isNullOrBlank()) {
            return fallbackZeroBasedIdx
        }
        return -1
    }

    /**
     * 严格从 GitHub Release assets 中筛选 CineBox TV APK（避免下载到手机端 APK）
     */
    fun pickTvReleaseApk(assets: JSONArray?): TvReleaseAsset? {
        if (assets == null) return null
        val tvCandidates = mutableListOf<TvReleaseAsset>()
        for (i in 0 until assets.length()) {
            val obj = assets.optJSONObject(i) ?: continue
            val name = obj.optString("name", "").trim()
            val url = obj.optString("browser_download_url", "").trim()
            val size = obj.optLong("size", 0L)
            if (name.isEmpty() || url.isEmpty()) continue
            val lower = name.lowercase(Locale.US)
            if (!lower.endsWith(".apk")) continue
            val isTv = Regex("""(^|[-_.])tv([-_.]|$)""").containsMatchIn(lower)
            if (isTv) {
                tvCandidates.add(TvReleaseAsset(name, url, size))
            }
        }
        return tvCandidates.firstOrNull { it.name.lowercase(Locale.US).contains("cinebox") }
            ?: tvCandidates.firstOrNull()
    }

    fun compareSemver(a: String, b: String): Int {
        val pa = a.trim().removePrefix("v").removePrefix("V").split(".").map { it.toIntOrNull() ?: 0 }
        val pb = b.trim().removePrefix("v").removePrefix("V").split(".").map { it.toIntOrNull() ?: 0 }
        val len = max(pa.size, pb.size)
        for (i in 0 until len) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }

    fun applyGithubProxy(rawUrl: String, proxyPrefix: String): String {
        val url = rawUrl.trim()
        val prefix = proxyPrefix.trim()
        if (prefix.isEmpty() || !url.startsWith("http")) return url
        if (!url.contains("github.com") && !url.contains("githubusercontent.com")) return url
        val normalizedPrefix = if (prefix.endsWith("/")) prefix else "$prefix/"
        return if (url.startsWith(normalizedPrefix)) url else "$normalizedPrefix$url"
    }

    fun formatDuration(sec: Double): String {
        val total = max(0, sec.roundToInt())
        val h = total / 3600
        val m = (total % 3600) / 60
        val s = total % 60
        return if (h > 0) {
            String.format(Locale.US, "%d:%02d:%02d", h, m, s)
        } else {
            String.format(Locale.US, "%02d:%02d", m, s)
        }
    }
}

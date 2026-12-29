package com.q43353646.cinebox.player

internal data class NativeEpisode(
    val name: String,
    val url: String,
    val index: Int,
    val needsSniff: Boolean,
    val referer: String
)

internal data class NativeLine(
    val sourceId: String,
    val sourceName: String,
    val vodId: String,
    val playFrom: String,
    val qualityLabel: String,
    val remarks: String,
    val latencyMs: Int,
    val kind: String,
    val needsSniff: Boolean,
    val referer: String,
    val episodes: List<NativeEpisode>,
    val measuredKbps: Double = 0.0,
    val detectedHeight: Int = 0
) {
    val lineKey: String
        get() = "$sourceId:$vodId:$playFrom"
}

internal data class EpisodeIdentity(
    val kind: String, // "numbered" | "movie" | "other"
    val num: Double?,
    val isTrailer: Boolean,
    val normalized: String
)

internal data class AutoSwitchMatch(
    val lineIndex: Int,
    val episodeIndex: Int,
    val line: NativeLine
)

internal data class OrderedNativeLine(
    val line: NativeLine,
    val originalIndex: Int,
    val matchedEpisodeIndex: Int,
    val hasCurrentEpisode: Boolean
)

/**
 * 与 src/shared/episodeMatch.ts 保持 1:1 一致的剧集语义匹配器：
 * 严格按集号与预告/正片属性匹配，绝不把第 8 集降级切到第 7 集。
 */
internal object NativeEpisodeMatcher {

    private val trailerRegex = Regex(
        "预告|預告|花絮|抢先|搶先|彩蛋|特辑|特輯|幕后|幕後|先导|先導|片花|片段|看点|看點|采访|採訪|剧透|劇透|未播|纯享|純享|精编|精編|速看|解说|解說|番外|加更|\\b(?:pv|cm|sp|mv|trailer|teaser|preview)\\b",
        RegexOption.IGNORE_CASE
    )
    private val qualityNoiseRegex = Regex(
        "\\b(?:2160p|1440p|1080p|720p|480p|360p|4k|2k|uhd|fhd|hd\\d*|bd\\d*|tc|ts|dvd|cam|h\\.?264|h\\.?265|hevc|60fps|120fps)\\b",
        RegexOption.IGNORE_CASE
    )
    private val movieTokenRegex = Regex(
        "正片|全集|高清|超清|蓝光|藍光|标清|標清|原画|原畫|国语|國語|粤语|粵語|中字|双语|雙語|未删减|未刪減|完整版|剧场版|劇場版|抢先版|搶先版|\\b(?:hd|bd|tc|ts|dvd|1080p|720p|4k)\\b",
        RegexOption.IGNORE_CASE
    )
    private val normStripRegex = Regex("[\\s_\\-—–·•()（）\\[\\]【】<>《》]")
    private val seRegex = Regex("s\\d+\\s*e0*(\\d+(?:\\.\\d+)?)\\b", RegexOption.IGNORE_CASE)
    private val cnUnitRegex = Regex("第\\s*0*(\\d+(?:\\.\\d+)?)\\s*[集话話期回部节節]")
    private val cnWordRegex = Regex("第\\s*([零〇一二两兩三四五六七八九十百]+)\\s*[集话話期回部节節]")
    private val epPrefixRegex = Regex("(?:^|[\\s\\-_\\[\\](（])(?:ep|e|第)\\s*0*(\\d+(?:\\.\\d+)?)(?:\\b|$|[^\\d])", RegexOption.IGNORE_CASE)
    private val totalSeriesRegex = Regex("(?:全|共|更新至|至)\\s*\\d+\\s*[集话話期]")
    private val suffixUnitRegex = Regex("(?:^|[^\\d])0*(\\d+(?:\\.\\d+)?)\\s*[集话話期回]")
    private val pureNumRegex = Regex("^[\\s\\[\\]()（）\\-_]*0*(\\d{1,4}(?:\\.\\d+)?)[\\s\\[\\]()（）\\-_]*$")
    private val tailNumRegex = Regex("(?:^|[\\s\\-_#])0*(\\d{1,4})$")

    private val cnDigits = mapOf(
        '零' to 0, '〇' to 0, '一' to 1, '二' to 2, '两' to 2, '兩' to 2,
        '三' to 3, '四' to 4, '五' to 5, '六' to 6, '七' to 7, '八' to 8, '九' to 9
    )

    private fun parseChineseNumeral(raw: String): Double? {
        val s = raw.trim()
        if (s.isEmpty()) return null
        if (s.all { it in cnDigits }) {
            var v = 0
            for (ch in s) v = v * 10 + (cnDigits[ch] ?: 0)
            return if (v > 0) v.toDouble() else null
        }
        val mHundred = Regex("^([一二两兩三四五六七八九])?百(?:零|〇)?([一二两兩三四五六七八九])?十?([一二两兩三四五六七八九])?$").find(s)
        if (mHundred != null) {
            val h = mHundred.groupValues[1].firstOrNull()?.let { cnDigits[it] } ?: 1
            val t = mHundred.groupValues[2].firstOrNull()?.let { cnDigits[it] } ?: 0
            val o = mHundred.groupValues[3].firstOrNull()?.let { cnDigits[it] } ?: 0
            return (h * 100 + t * 10 + o).toDouble()
        }
        val mTen = Regex("^([一二两兩三四五六七八九])?十([一二两兩三四五六七八九])?$").find(s)
        if (mTen != null) {
            val t = mTen.groupValues[1].firstOrNull()?.let { cnDigits[it] } ?: 1
            val o = mTen.groupValues[2].firstOrNull()?.let { cnDigits[it] } ?: 0
            return (t * 10 + o).toDouble()
        }
        return null
    }

    fun parseIdentity(name: String): EpisodeIdentity {
        val raw = name.trim()
        val isTrailer = trailerRegex.containsMatchIn(raw)
        val normalized = raw.lowercase().replace(normStripRegex, "")
        if (raw.isEmpty()) return EpisodeIdentity("other", null, false, "")

        val cleaned = raw.replace(qualityNoiseRegex, " ").trim()

        seRegex.find(cleaned)?.let {
            return EpisodeIdentity("numbered", it.groupValues[1].toDoubleOrNull(), isTrailer, normalized)
        }
        cnUnitRegex.find(cleaned)?.let {
            return EpisodeIdentity("numbered", it.groupValues[1].toDoubleOrNull(), isTrailer, normalized)
        }
        cnWordRegex.find(cleaned)?.let { m ->
            parseChineseNumeral(m.groupValues[1])?.let { n ->
                return EpisodeIdentity("numbered", n, isTrailer, normalized)
            }
        }
        epPrefixRegex.find(cleaned)?.let {
            return EpisodeIdentity("numbered", it.groupValues[1].toDoubleOrNull(), isTrailer, normalized)
        }
        if (!totalSeriesRegex.containsMatchIn(cleaned)) {
            suffixUnitRegex.find(cleaned)?.let {
                return EpisodeIdentity("numbered", it.groupValues[1].toDoubleOrNull(), isTrailer, normalized)
            }
        }
        pureNumRegex.find(cleaned)?.let { m ->
            val v = m.groupValues[1].toDoubleOrNull()
            if (v != null && v > 0 && v < 5000) {
                return EpisodeIdentity("numbered", v, isTrailer, normalized)
            }
        }
        tailNumRegex.find(cleaned)?.let { m ->
            val v = m.groupValues[1].toIntOrNull()
            if (v != null && v > 0 && (v < 1900 || v > 2099) && v < 5000) {
                return EpisodeIdentity("numbered", v.toDouble(), isTrailer, normalized)
            }
        }
        if (movieTokenRegex.containsMatchIn(raw)) {
            return EpisodeIdentity("movie", null, isTrailer, normalized)
        }
        return EpisodeIdentity("other", null, isTrailer, normalized)
    }

    fun matchEpisodeIndex(targetLine: NativeLine?, currentEpName: String?, currentLineLength: Int = 0): Int {
        val eps = targetLine?.episodes ?: return -1
        if (eps.isEmpty()) return -1
        val epName = currentEpName?.trim().orEmpty()
        if (epName.isEmpty()) return 0

        val cur = parseIdentity(epName)

        if (currentLineLength == 1 && eps.size == 1) {
            val tId = parseIdentity(eps[0].name)
            if (tId.isTrailer == cur.isTrailer) return 0
        }

        if (cur.kind == "numbered" && cur.num != null) {
            val idx = eps.indexOfFirst { e ->
                val id = parseIdentity(e.name)
                id.kind == "numbered" && id.num == cur.num && id.isTrailer == cur.isTrailer
            }
            return idx // -1 when missing — never downgrade!
        }

        if (cur.normalized.isNotEmpty()) {
            val exact = eps.indexOfFirst { e ->
                val id = parseIdentity(e.name)
                id.isTrailer == cur.isTrailer && id.normalized == cur.normalized
            }
            if (exact >= 0) return exact
        }

        if (cur.kind == "movie") {
            val movieIdx = eps.indexOfFirst { e ->
                val id = parseIdentity(e.name)
                id.isTrailer == cur.isTrailer && (id.kind == "movie" || eps.size == 1)
            }
            if (movieIdx >= 0) return movieIdx
        }

        return -1
    }

    fun pickBestAutoSwitchTarget(
        lines: List<NativeLine>,
        currentLineKey: String,
        targetEpName: String?,
        currentLineLength: Int,
        failedIndices: Set<Int>
    ): AutoSwitchMatch? {
        if (lines.isEmpty()) return null
        val currentIdx = lines.indexOfFirst { it.lineKey == currentLineKey }
        val currentHasTarget = currentIdx >= 0 &&
            matchEpisodeIndex(lines[currentIdx], targetEpName, currentLineLength) >= 0

        for (i in lines.indices) {
            if (i in failedIndices) continue
            val matchedEp = matchEpisodeIndex(lines[i], targetEpName, currentLineLength)
            if (matchedEp < 0) continue

            if (lines[i].lineKey == currentLineKey && currentHasTarget) {
                return null
            }
            if (!currentHasTarget || currentIdx < 0 || i < currentIdx) {
                return AutoSwitchMatch(i, matchedEp, lines[i])
            }
            return null
        }
        return null
    }

    fun pickFallbackLineForError(
        lines: List<NativeLine>,
        currentLineIdx: Int,
        currentEpName: String?,
        currentLineLength: Int,
        failedIndices: Set<Int>
    ): AutoSwitchMatch? {
        for (i in lines.indices) {
            if (i == currentLineIdx || i in failedIndices) continue
            val matchedEp = matchEpisodeIndex(lines[i], currentEpName, currentLineLength)
            if (matchedEp >= 0) {
                return AutoSwitchMatch(i, matchedEp, lines[i])
            }
        }
        return null
    }

    fun orderLinesForDisplay(
        lines: List<NativeLine>,
        currentEpName: String?,
        currentLineLength: Int
    ): List<OrderedNativeLine> {
        val available = mutableListOf<OrderedNativeLine>()
        val missing = mutableListOf<OrderedNativeLine>()
        lines.forEachIndexed { idx, line ->
            val m = matchEpisodeIndex(line, currentEpName, currentLineLength)
            val item = OrderedNativeLine(line, idx, m, m >= 0)
            if (item.hasCurrentEpisode) available.add(item) else missing.add(item)
        }
        return available + missing
    }

    fun shortEpisodeLabel(name: String, index: Int, allowFullText: Boolean = false): String {
        val clean = name.trim()
        if (allowFullText) {
            return clean.ifEmpty { "第${index + 1}集" }
        }
        val id = parseIdentity(clean)
        if (id.kind == "numbered" && id.num != null && !id.isTrailer) {
            // 避免把「20261022沉浸版」这类长综艺日期误缩成纯数字
            if (clean.length <= 7) {
                val intVal = id.num.toInt()
                return if (intVal.toDouble() == id.num) {
                    if (intVal < 10) "0$intVal" else intVal.toString()
                } else {
                    id.num.toString()
                }
            }
        }
        return clean.ifEmpty { (index + 1).toString() }
    }
}

package com.q43353646.cinebox.player

import com.q43353646.cinebox.plugins.VideoResolutionParser

/**
 * 与 src/shared/lineDisplay.ts 保持 1:1 一致的源名净化、面板行格式与长标题分集识别。
 */
internal object NativeLineDisplay {

    private val privateUseRegex = Regex("[\\uE000-\\uF8FF]")
    private val splitSepRegex = Regex("\\s*[·•|｜]\\s*")
    private val parenNoiseRegex = Regex("[（(][^）)]*(?:线路|云播|播放|地址|排序|简介|无水印|备用|高清|超清|蓝光)[^）)]*[）)]")
    private val suffixNoiseRegex = Regex("(?:国内|海外|高速|极速|高清|超清|蓝光|备用|普通)?(?:线路|云播|播放地址|剧情简介)\\s*\\d*$")
    private val pureShortEpRegex = Regex("^(?:第?\\s*0*\\d{1,4}\\s*[集话話期回]?|EP?\\s*0*\\d{1,4}|0*\\d{1,4})$", RegexOption.IGNORE_CASE)

    fun extractCleanBaseName(rawSourceName: String?): String {
        val cleaned = rawSourceName.orEmpty()
            .replace(privateUseRegex, "")
            .replace(Regex("\\s+"), " ")
            .trim()
        if (cleaned.isEmpty()) return "视频源"

        var base = cleaned.split(splitSepRegex).firstOrNull()?.trim().orEmpty().ifEmpty { cleaned }
        if (base.contains(" - ")) {
            base = base.substringBefore(" - ").trim()
        }
        base = base
            .replace(parenNoiseRegex, "")
            .replace(suffixNoiseRegex, "")
            .trim()
        return base.ifEmpty { cleaned }
    }

    fun buildCleanNames(lines: List<NativeLine>): List<String> {
        val bases = lines.map { extractCleanBaseName(it.sourceName) }
        val totals = HashMap<String, Int>()
        for (b in bases) totals[b] = (totals[b] ?: 0) + 1
        val seen = HashMap<String, Int>()
        return bases.map { b ->
            if ((totals[b] ?: 1) <= 1) {
                b
            } else {
                val n = (seen[b] ?: 0) + 1
                seen[b] = n
                "$b $n"
            }
        }
    }

    fun formatLatency(latencyMs: Int): String =
        if (latencyMs in 1..8999) "${latencyMs}ms" else ""

    /**
     * 清晰度调整界面严格格式：`源名 · 清晰度 · 下载速度 · 延迟`
     */
    fun formatQualityRow(
        cleanName: String,
        detectedHeight: Int,
        qualityLabel: String?,
        remarks: String?,
        measuredKbps: Double,
        latencyMs: Int
    ): String {
        val parts = mutableListOf(
            cleanName,
            VideoResolutionParser.resolveQualityText(detectedHeight, qualityLabel, remarks)
        )
        val speed = formatSpeedLabel(measuredKbps)
        if (speed.isNotEmpty()) parts.add(speed)
        val lat = formatLatency(latencyMs)
        if (lat.isNotEmpty()) parts.add(lat)
        return parts.joinToString(" · ")
    }

    /**
     * 选集/线路界面严格格式：`源名 · 集数 · 下载速度 · 延迟`
     */
    fun formatLineRow(
        cleanName: String,
        episodeCount: Int,
        measuredKbps: Double,
        latencyMs: Int,
        missingCurrentEp: Boolean = false
    ): String {
        val parts = mutableListOf(cleanName, "${episodeCount}集")
        if (missingCurrentEp) {
            parts.add("缺当前集")
            return parts.joinToString(" · ")
        }
        val speed = formatSpeedLabel(measuredKbps)
        if (speed.isNotEmpty()) parts.add(speed)
        val lat = formatLatency(latencyMs)
        if (lat.isNotEmpty()) parts.add(lat)
        return parts.joinToString(" · ")
    }

    /**
     * 判断当前线路分集是否属于长标题分集（综艺日期期号 / 带副标题等）
     */
    fun isLongEpisodeList(episodes: List<NativeEpisode>): Boolean {
        if (episodes.isEmpty()) return false
        var longCount = 0
        for (ep in episodes) {
            val clean = ep.name.trim()
            if (clean.isEmpty() || pureShortEpRegex.matches(clean)) continue
            if (clean.length >= 6) longCount++
        }
        val threshold = ((episodes.size * 0.25) + 0.999).toInt().coerceAtLeast(1)
        return longCount >= threshold
    }
}

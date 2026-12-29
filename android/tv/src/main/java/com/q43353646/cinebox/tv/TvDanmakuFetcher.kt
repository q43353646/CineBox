package com.q43353646.cinebox.tv

import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.util.Locale
import java.util.zip.GZIPInputStream
import java.util.zip.Inflater
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * TV 端内置轻量 5 平台（腾讯 / 爱奇艺 / 优酷 / 芒果 / 哔哩哔哩）弹幕直连抓取器：
 * - 当手机锁屏/退出后，TV 自主连播下一集时自动按剧名+集数抓取下一集弹幕
 * - 输出标准 JSON 数组 [{"time":12.3,"text":"...","mode":0,"color":"#ffffff"}]
 */
object TvDanmakuFetcher {
    private data class DanmakuRow(
        val time: Double,
        val text: String,
        val mode: Int,
        val color: String
    )

    private val qqVidRegex1 = Regex("""/vpic_cover/([a-zA-Z0-9]{11})/""")
    private val qqVidRegex2 = Regex("""v\.qq\.com/x/(?:cover/[a-zA-Z0-9]+|page)/([a-zA-Z0-9]{11})\.html""", RegexOption.IGNORE_CASE)
    private val youkuVidRegex = Regex("""id_([a-zA-Z0-9=]+)\.html""", RegexOption.IGNORE_CASE)
    private val mgtvIdRegex = Regex("""mgtv\.com/b/(\d+)/(\d+)\.html""", RegexOption.IGNORE_CASE)
    private val biliXmlRegex = Regex("""<d\s+p="([^"]+)">([\s\S]*?)</d>""")
    private val iqiyiBulletRegex = Regex("""<bulletInfo>([\s\S]*?)</bulletInfo>""")

    fun fetchDanmakuJson(title: String, episodeNumber: Int): String {
        val cleanTitle = title.trim()
        if (cleanTitle.isEmpty()) return "[]"
        val epNum = max(1, episodeNumber)
        val merged = mutableListOf<DanmakuRow>()

        // 1. 一次统一搜索拿到腾讯 / 爱奇艺 / 优酷 / 芒果 4 平台剧集索引
        val docs = fetchUnifiedSearchDocs(cleanTitle)
        if (docs.isNotEmpty()) {
            val ranked = docs.sortedByDescending { doc ->
                val info = doc.optJSONObject("albumDocInfo")
                titleMatchScore(info?.optString("albumTitle", "").orEmpty(), cleanTitle)
            }
            for (doc in ranked) {
                if (merged.size >= 1200) break
                val info = doc.optJSONObject("albumDocInfo") ?: continue
                val score = titleMatchScore(info.optString("albumTitle", ""), cleanTitle)
                if (score < 45) continue
                val siteId = info.optString("siteId", "").lowercase(Locale.US)
                val found = when (siteId) {
                    "qq" -> fetchQqFromDoc(info, epNum)
                    "iqiyi" -> fetchIqiyiFromDoc(info, epNum)
                    "youku" -> fetchYoukuFromDoc(info, epNum)
                    "mgtv", "hunantv" -> fetchMgtvFromDoc(info, epNum)
                    else -> emptyList()
                }
                if (found.isNotEmpty()) {
                    merged.addAll(found)
                    if (merged.size >= 500) break
                }
            }
        }

        // 2. 若 4 平台未命中或数量偏少，补查哔哩哔哩番剧/影视
        if (merged.size < 120) {
            merged.addAll(fetchBilibiliFallback(cleanTitle, epNum))
        }

        if (merged.isEmpty()) return "[]"
        val deduped = capAndSort(merged, 3200)
        val arr = JSONArray()
        for (item in deduped) {
            arr.put(JSONObject().apply {
                put("time", item.time)
                put("text", item.text)
                put("mode", item.mode)
                put("color", item.color)
            })
        }
        return arr.toString()
    }

    private fun fetchUnifiedSearchDocs(keyword: String): List<JSONObject> {
        val enc = URLEncoder.encode(keyword, "UTF-8")
        val url = "https://search.video.iqiyi.com/o?if=html5&key=$enc&pageNum=1&pageSize=10&pos=1"
        val json = getJson(url, "https://www.iqiyi.com/") ?: return emptyList()
        val arr = json.optJSONObject("data")?.optJSONArray("docinfos") ?: return emptyList()
        val list = mutableListOf<JSONObject>()
        for (i in 0 until arr.length()) {
            arr.optJSONObject(i)?.let { list.add(it) }
        }
        return list
    }

    private fun fetchQqFromDoc(info: JSONObject, epNum: Int): List<DanmakuRow> {
        val videoinfos = info.optJSONArray("videoinfos")
        var vid = ""
        if (videoinfos != null) {
            for (i in 0 until videoinfos.length()) {
                val v = videoinfos.optJSONObject(i) ?: continue
                val n = v.optInt("itemNumber", i + 1)
                if (n == epNum || (i == epNum - 1 && vid.isEmpty())) {
                    val candidate = extractQqVid(v.optString("itemHImage"))
                        .ifEmpty { extractQqVid(v.optString("itemVImage")) }
                        .ifEmpty { extractQqVid(v.optString("itemLink")) }
                    if (candidate.isNotEmpty()) {
                        vid = candidate
                        if (n == epNum) break
                    }
                }
            }
        }
        if (vid.isEmpty() && epNum == 1) {
            vid = extractQqVid(info.optString("albumHImage")).ifEmpty { extractQqVid(info.optString("albumVImage")) }
        }
        if (vid.isEmpty()) return emptyList()

        val segNames = mutableListOf<String>()
        val base = getJson("https://dm.video.qq.com/barrage/base/$vid", "https://v.qq.com/")
        val segIndex = base?.optJSONObject("segment_index")
        if (segIndex != null) {
            val entries = mutableListOf<Pair<Long, String>>()
            val keys = segIndex.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val e = segIndex.optJSONObject(k) ?: continue
                val name = e.optString("segment_name", "")
                if (name.isNotEmpty()) {
                    entries.add((e.optString("segment_start", "0").toLongOrNull() ?: 0L) to name)
                }
            }
            entries.sortBy { it.first }
            entries.forEach { segNames.add(it.second) }
        }
        if (segNames.isEmpty()) {
            var t = 0
            while (t < 2400000) {
                segNames.add("t/v1/$t/${t + 30000}")
                t += 30000
            }
        }
        val picked = sampleList(segNames, 12)
        val out = mutableListOf<DanmakuRow>()
        for (seg in picked) {
            val data = getJson("https://dm.video.qq.com/barrage/segment/$vid/$seg", "https://v.qq.com/") ?: continue
            val list = data.optJSONArray("barrage_list") ?: continue
            val limit = min(list.length(), 80)
            for (i in 0 until limit) {
                val b = list.optJSONObject(i) ?: continue
                val text = b.optString("content", "").trim()
                val timeMs = b.optDouble("time_offset", -1.0)
                if (text.isEmpty() || timeMs < 0.0) continue
                var color = "#ffffff"
                var mode = 0
                val styleStr = b.optString("content_style", "")
                if (styleStr.startsWith("{")) {
                    try {
                        val st = JSONObject(styleStr)
                        color = normalizeHexColor(st.optString("color", "ffffff"))
                        val pos = st.optInt("position", 0)
                        if (pos == 2) mode = 1 else if (pos == 3) mode = 2
                    } catch (_: Exception) {}
                }
                out.add(DanmakuRow(timeMs / 1000.0, text, mode, color))
            }
        }
        return out
    }

    private fun fetchIqiyiFromDoc(info: JSONObject, epNum: Int): List<DanmakuRow> {
        var tvId = ""
        var duration = 2700
        val videoinfos = info.optJSONArray("videoinfos")
        if (videoinfos != null) {
            for (i in 0 until videoinfos.length()) {
                val v = videoinfos.optJSONObject(i) ?: continue
                val n = v.optInt("itemNumber", i + 1)
                if (n == epNum || (i == epNum - 1 && tvId.isEmpty())) {
                    val id = v.optString("tvId", "").trim()
                    if (id.isNotEmpty()) {
                        tvId = id
                        duration = v.optInt("timeLength", 2700).coerceAtLeast(300)
                        if (n == epNum) break
                    }
                }
            }
        }
        if (tvId.isEmpty()) {
            val albumId = info.optString("albumId", "").trim()
            if (albumId.isNotEmpty()) {
                val page = ((epNum - 1) / 50) + 1
                val more = getJson(
                    "https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=$albumId&page=$page&size=50",
                    "https://www.iqiyi.com/"
                )
                val eps = more?.optJSONObject("data")?.optJSONArray("epsodelist")
                if (eps != null) {
                    for (i in 0 until eps.length()) {
                        val e = eps.optJSONObject(i) ?: continue
                        if (e.optInt("order", i + 1) == epNum) {
                            tvId = e.optString("tvId", "").trim()
                            duration = e.optInt("duration", 2700).coerceAtLeast(300)
                            break
                        }
                    }
                }
            }
        }
        if (tvId.isEmpty() && epNum == 1) {
            tvId = info.optString("qipu_id", "").trim()
        }
        val digits = tvId.filter { it.isDigit() }
        if (digits.length < 4) return emptyList()
        val partA = digits.substring(digits.length - 4, digits.length - 2)
        val partB = digits.substring(digits.length - 2)
        val segCount = ceil(duration / 300.0).toInt().coerceIn(4, 12)
        val out = mutableListOf<DanmakuRow>()
        for (segIdx in 1..segCount) {
            val bytes = getBytes(
                "https://cmts.iqiyi.com/bullet/$partA/$partB/${digits}_300_${segIdx}.z",
                "https://www.iqiyi.com/"
            ) ?: continue
            val xml = inflateToUtf8(bytes)
            if (xml.isNotEmpty()) out.addAll(parseIqiyiXml(xml))
        }
        return out
    }

    private fun fetchYoukuFromDoc(info: JSONObject, epNum: Int): List<DanmakuRow> {
        var vid = ""
        val videoinfos = info.optJSONArray("videoinfos")
        if (videoinfos != null) {
            for (i in 0 until videoinfos.length()) {
                val v = videoinfos.optJSONObject(i) ?: continue
                if (v.optInt("itemNumber", i + 1) == epNum) {
                    vid = extractYoukuVid(v.optString("itemLink"))
                    if (vid.isNotEmpty()) break
                }
            }
        }
        if (vid.isEmpty() && epNum == 1) {
            vid = extractYoukuVid(info.optString("albumLink"))
        }
        if (vid.isEmpty()) return emptyList()
        val basic = getJson(
            "https://openapi.youku.com/v2/videos/show_basic.json?client_id=53e6cc67237fc59a&video_id=$vid",
            "https://v.youku.com/"
        ) ?: return emptyList()
        val iid = basic.optString("id", "").trim()
        if (iid.isEmpty()) return emptyList()
        val duration = basic.optInt("duration", 2700)
        val maxMin = ceil(duration / 60.0).toInt().coerceIn(5, 45)
        val mats = sampleList((0 until maxMin).toList(), 10)
        val out = mutableListOf<DanmakuRow>()
        for (mat in mats) {
            val data = getJson(
                "https://service.danmu.youku.com/list?mat=$mat&mcount=1&ct=1001&iid=$iid",
                "https://v.youku.com/"
            ) ?: continue
            val list = data.optJSONArray("result") ?: continue
            for (i in 0 until list.length()) {
                val d = list.optJSONObject(i) ?: continue
                val text = d.optString("content", "").trim()
                val playAt = d.optDouble("playat", -1.0)
                if (text.isEmpty() || playAt < 0.0) continue
                out.add(DanmakuRow(playAt / 1000.0, text, 0, "#ffffff"))
            }
        }
        return out
    }

    private fun fetchMgtvFromDoc(info: JSONObject, epNum: Int): List<DanmakuRow> {
        var cid = ""
        var vid = ""
        val videoinfos = info.optJSONArray("videoinfos")
        if (videoinfos != null) {
            for (i in 0 until videoinfos.length()) {
                val v = videoinfos.optJSONObject(i) ?: continue
                if (v.optInt("itemNumber", i + 1) == epNum) {
                    val m = mgtvIdRegex.find(v.optString("itemLink"))
                    if (m != null) {
                        cid = m.groupValues[1]
                        vid = m.groupValues[2]
                        break
                    }
                }
            }
        }
        if (cid.isEmpty() && epNum == 1) {
            val m = mgtvIdRegex.find(info.optString("albumLink"))
            if (m != null) {
                cid = m.groupValues[1]
                vid = m.groupValues[2]
            }
        }
        if (cid.isEmpty() || vid.isEmpty()) return emptyList()
        val out = mutableListOf<DanmakuRow>()
        for (minute in listOf(0, 3, 6, 10, 15, 20, 25, 30, 35, 40)) {
            val url = "https://galaxy.bz.mgtv.com/rdbarrage?version=2.0.0&vid=$vid&abroad=0&pid=&os=&uuid=&deviceid=&cid=$cid&ticket=&time=${minute * 60000}&mac=&platform=0"
            val data = getJson(url, "https://www.mgtv.com/") ?: continue
            val items = data.optJSONObject("data")?.optJSONArray("items") ?: continue
            for (i in 0 until items.length()) {
                val d = items.optJSONObject(i) ?: continue
                val text = d.optString("content", "").trim()
                val timeMs = d.optDouble("time", -1.0)
                if (text.isEmpty() || timeMs < 0.0) continue
                out.add(DanmakuRow(timeMs / 1000.0, text, 0, "#ffffff"))
            }
        }
        return out
    }

    private fun fetchBilibiliFallback(keyword: String, epNum: Int): List<DanmakuRow> {
        val enc = URLEncoder.encode(keyword, "UTF-8")
        val search = getJson(
            "https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=$enc&page=1",
            "https://search.bilibili.com/"
        )
        val result = search?.optJSONObject("data")?.optJSONArray("result") ?: return emptyList()
        var bestSeasonId = ""
        var bestScore = 0
        for (i in 0 until min(result.length(), 5)) {
            val item = result.optJSONObject(i) ?: continue
            val t = item.optString("title", "").replace(Regex("<[^>]+>"), "")
            val sc = titleMatchScore(t, keyword)
            if (sc > bestScore) {
                bestScore = sc
                bestSeasonId = item.optString("season_id", "")
            }
        }
        if (bestSeasonId.isEmpty() || bestScore < 45) return emptyList()
        val season = getJson(
            "https://api.bilibili.com/pgc/view/web/season?season_id=$bestSeasonId",
            "https://www.bilibili.com/"
        ) ?: return emptyList()
        val eps = season.optJSONObject("result")?.optJSONArray("episodes") ?: return emptyList()
        var cid = ""
        for (i in 0 until eps.length()) {
            val e = eps.optJSONObject(i) ?: continue
            val t = e.optString("title", "")
            if (t.toIntOrNull() == epNum || (i == epNum - 1 && cid.isEmpty())) {
                cid = e.optString("cid", "")
                if (t.toIntOrNull() == epNum) break
            }
        }
        if (cid.isEmpty()) return emptyList()
        val bytes = getBytes("https://comment.bilibili.com/$cid.xml", "https://www.bilibili.com/") ?: return emptyList()
        val xml = inflateToUtf8(bytes)
        return parseBilibiliXml(xml)
    }

    private fun parseBilibiliXml(xml: String): List<DanmakuRow> {
        val out = mutableListOf<DanmakuRow>()
        for (m in biliXmlRegex.findAll(xml)) {
            val attrs = m.groupValues[1].split(",")
            val time = attrs.getOrNull(0)?.toDoubleOrNull() ?: continue
            val rawMode = attrs.getOrNull(1)?.toIntOrNull() ?: 1
            val color = normalizeHexColor(attrs.getOrNull(3).orEmpty())
            val text = unescapeXml(m.groupValues[2]).trim()
            if (text.isEmpty() || time < 0.0) continue
            val mode = when (rawMode) {
                5 -> 1
                4 -> 2
                else -> 0
            }
            out.add(DanmakuRow(time, text, mode, color))
        }
        return out
    }

    private fun parseIqiyiXml(xml: String): List<DanmakuRow> {
        val out = mutableListOf<DanmakuRow>()
        for (m in iqiyiBulletRegex.findAll(xml)) {
            val block = m.groupValues[1]
            val textRaw = Regex("""<content>([\s\S]*?)</content>""").find(block)?.groupValues?.get(1).orEmpty()
            val text = unescapeXml(textRaw.replace(Regex("""<!\[CDATA\[([\s\S]*?)]]>"""), "$1")).trim()
            val time = Regex("""<showTime>([0-9.]+)</showTime>""").find(block)?.groupValues?.get(1)?.toDoubleOrNull() ?: -1.0
            if (text.isEmpty() || time < 0.0) continue
            val color = normalizeHexColor(Regex("""<color>([^<]+)</color>""").find(block)?.groupValues?.get(1).orEmpty())
            val pos = Regex("""<position>(\d+)</position>""").find(block)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            val mode = if (pos == 1) 1 else if (pos == 2) 2 else 0
            out.add(DanmakuRow(time, text, mode, color))
        }
        return out
    }

    private fun inflateToUtf8(bytes: ByteArray): String {
        if (bytes.isEmpty()) return ""
        val plain = String(bytes, Charsets.UTF_8)
        if (plain.contains("<d ") || plain.contains("<bulletInfo>") || plain.contains("<i>")) {
            return plain
        }
        // Try zlib inflate
        try {
            return inflateWith(bytes, nowrap = false)
        } catch (_: Exception) {}
        // Try raw deflate (Bilibili)
        try {
            return inflateWith(bytes, nowrap = true)
        } catch (_: Exception) {}
        // Try gzip
        try {
            GZIPInputStream(ByteArrayInputStream(bytes)).use { gz ->
                return String(gz.readBytes(), Charsets.UTF_8)
            }
        } catch (_: Exception) {}
        return ""
    }

    private fun inflateWith(bytes: ByteArray, nowrap: Boolean): String {
        val inflater = Inflater(nowrap)
        try {
            inflater.setInput(bytes)
            val baos = ByteArrayOutputStream(bytes.size * 2)
            val buf = ByteArray(4096)
            while (!inflater.finished()) {
                val n = inflater.inflate(buf)
                if (n <= 0) break
                baos.write(buf, 0, n)
            }
            return String(baos.toByteArray(), Charsets.UTF_8)
        } finally {
            inflater.end()
        }
    }

    private fun getJson(url: String, referer: String): JSONObject? {
        return try {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", TvOkHttp.DEFAULT_UA)
                .header("Referer", referer)
                .get()
                .build()
            TvOkHttp.apiClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val txt = resp.body?.string().orEmpty()
                if (txt.isBlank()) null else JSONObject(txt)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun getBytes(url: String, referer: String): ByteArray? {
        return try {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", TvOkHttp.DEFAULT_UA)
                .header("Referer", referer)
                .get()
                .build()
            TvOkHttp.apiClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) null else resp.body?.bytes()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun extractQqVid(str: String?): String {
        val s = str.orEmpty()
        qqVidRegex1.find(s)?.let { return it.groupValues[1] }
        qqVidRegex2.find(s)?.let { return it.groupValues[1] }
        return ""
    }

    private fun extractYoukuVid(str: String?): String {
        return youkuVidRegex.find(str.orEmpty())?.groupValues?.get(1).orEmpty()
    }

    private fun normalizeHexColor(raw: String): String {
        val s = raw.trim()
        if (Regex("^#[0-9a-fA-F]{6}$").matches(s)) return s.lowercase(Locale.US)
        if (Regex("^[0-9a-fA-F]{6}$").matches(s)) return "#${s.lowercase(Locale.US)}"
        val dec = s.toLongOrNull()
        if (dec != null && dec in 0..0xFFFFFF) {
            return String.format(Locale.US, "#%06x", dec)
        }
        return "#ffffff"
    }

    private fun unescapeXml(s: String): String {
        return s.replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
    }

    private fun cleanNorm(s: String): String {
        return s.lowercase(Locale.US).replace(Regex("""[《》【】\[\]()（）「」『』·•:：\-—_\s.,，。!?！？'"]+"""), "")
    }

    private fun titleMatchScore(candidate: String, query: String): Int {
        val a = cleanNorm(candidate)
        val b = cleanNorm(query)
        if (a.isEmpty() || b.isEmpty()) return 0
        if (a == b) return 100
        if (a.startsWith(b)) return 85
        if (a.contains(b)) return 70
        if (b.contains(a) && a.length >= 2) return 55
        return 0
    }

    private fun <T> sampleList(src: List<T>, maxCount: Int): List<T> {
        if (src.size <= maxCount) return src
        val step = src.size.toDouble() / maxCount
        return List(maxCount) { i -> src[floor(i * step).toInt().coerceIn(0, src.lastIndex)] }
    }

    private fun capAndSort(items: List<DanmakuRow>, maxCount: Int): List<DanmakuRow> {
        val sorted = items.sortedBy { it.time }
        return sampleList(sorted, maxCount)
    }
}

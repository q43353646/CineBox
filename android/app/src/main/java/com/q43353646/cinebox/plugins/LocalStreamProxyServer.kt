package com.q43353646.cinebox.plugins

import okhttp3.Request
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt

data class AdFilterStats(
    val removedSegments: Int,
    val totalSegments: Int,
    val removedDurationSec: Int
)

/**
 * 轻量本地 127.0.0.1 HTTP 代理服务：
 * - /proxy/image : 豆瓣防盗链图片透传
 * - /proxy/m3u8  : HLS 索引抓取 + #EXT-X-DISCONTINUITY 插播广告智能剥离 + URI 重写
 * - /proxy/ts & /proxy/key : 切片与密钥透传（支持 Range 拖拽）
 */
object LocalStreamProxyServer {
    private const val DEFAULT_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private val executor = Executors.newCachedThreadPool()
    private val adStatsMap = ConcurrentHashMap<String, AdFilterStats>()
    private val adUrlRegex = Regex("""(/ad/|/ads/|/advert|/commercial|/promo/|guanggao|ad_ts|_ad\.ts)""", RegexOption.IGNORE_CASE)

    @Volatile
    private var serverSocket: ServerSocket? = null

    @Volatile
    var port: Int = 0
        private set

    fun getBaseUrl(): String = if (port > 0) "http://127.0.0.1:$port" else ""

    fun getAdStats(url: String): AdFilterStats? = adStatsMap[url]

    @Synchronized
    fun start(): Int {
        if (serverSocket != null && !serverSocket!!.isClosed && port > 0) return port
        val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        serverSocket = socket
        port = socket.localPort

        executor.execute {
            while (!socket.isClosed) {
                try {
                    val client = socket.accept()
                    executor.execute {
                        try {
                            handleClient(client)
                        } catch (_: Throwable) {
                            // Client disconnect / Broken pipe must never crash the app process
                        }
                    }
                } catch (_: Throwable) {
                    if (socket.isClosed) break
                }
            }
        }
        return port
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 20000
            val input = BufferedInputStream(sock.getInputStream())
            val output = sock.getOutputStream()
            val reader = BufferedReader(InputStreamReader(input, Charsets.UTF_8))

            val requestLine = reader.readLine() ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val rawTarget = parts[1]

            val reqHeaders = mutableMapOf<String, String>()
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    reqHeaders[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                }
            }

            if (method == "OPTIONS") {
                writeHeaders(output, 204, "No Content", "text/plain", 0)
                return
            }

            val qIdx = rawTarget.indexOf('?')
            val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
            val query = parseQuery(if (qIdx >= 0) rawTarget.substring(qIdx + 1) else "")

            val targetUrl = query["url"] ?: ""
            if (!targetUrl.startsWith("http://", ignoreCase = true) && !targetUrl.startsWith("https://", ignoreCase = true)) {
                writeText(output, 400, "Bad Request", "Missing url")
                return
            }
            val referer = query["referer"] ?: ""
            val adFilter = query["adFilter"] != "0"

            try {
                when (path) {
                    "/proxy/m3u8", "/proxy/index.m3u8" -> handleM3u8(output, targetUrl, adFilter, referer)
                    "/proxy/image" -> handleBinary(output, targetUrl, referer.ifBlank { "https://movie.douban.com/" }, reqHeaders["range"])
                    "/proxy/ts", "/proxy/key" -> handleBinary(output, targetUrl, referer, reqHeaders["range"])
                    else -> writeText(output, 404, "Not Found", "Unknown proxy endpoint")
                }
            } catch (e: java.io.IOException) {
                // Client closed socket (e.g. ExoPlayer stopped/seeked) - exit silently
            } catch (e: Exception) {
                writeText(output, 502, "Bad Gateway", "Proxy error: ${e.message}")
            }
        }
    }

    private fun handleM3u8(output: OutputStream, targetUrl: String, adFilter: Boolean, referer: String) {
        val reqBuilder = Request.Builder()
            .url(targetUrl)
            .header("User-Agent", DEFAULT_UA)
        if (referer.isNotBlank()) reqBuilder.header("Referer", referer)

        SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
            val raw = resp.body?.string() ?: ""
            if (!resp.isSuccessful || !raw.contains("#EXTM3U", ignoreCase = true)) {
                writeText(output, 502, "Bad Gateway", "Upstream did not return a valid HLS playlist (HTTP ${resp.code})")
                return
            }
            val finalUrl = resp.request.url.toString()
            val (filtered, stats) = filterM3u8(raw, finalUrl, adFilter, referer)
            adStatsMap[targetUrl] = stats
            val bytes = filtered.toByteArray(Charsets.UTF_8)
            writeHeaders(output, 200, "OK", "application/vnd.apple.mpegurl; charset=utf-8", bytes.size.toLong())
            output.write(bytes)
            output.flush()
        }
    }

    private fun handleBinary(output: OutputStream, targetUrl: String, referer: String, rangeHeader: String?) {
        val reqBuilder = Request.Builder()
            .url(targetUrl)
            .header("User-Agent", DEFAULT_UA)
        if (referer.isNotBlank()) reqBuilder.header("Referer", referer)
        if (!rangeHeader.isNullOrBlank()) reqBuilder.header("Range", rangeHeader)

        SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
            val contentType = resp.header("Content-Type") ?: "application/octet-stream"
            val body = resp.body ?: run {
                writeText(output, 502, "Bad Gateway", "Empty body")
                return
            }
            val length = body.contentLength()
            val contentRange = resp.header("Content-Range")
            val sb = StringBuilder()
            sb.append("HTTP/1.1 ${resp.code} ${if (resp.code == 206) "Partial Content" else "OK"}\r\n")
            sb.append("Content-Type: $contentType\r\n")
            sb.append("Access-Control-Allow-Origin: *\r\n")
            sb.append("Accept-Ranges: bytes\r\n")
            if (!contentRange.isNullOrBlank()) sb.append("Content-Range: $contentRange\r\n")
            if (length >= 0) sb.append("Content-Length: $length\r\n")
            sb.append("Connection: close\r\n\r\n")
            output.write(sb.toString().toByteArray(Charsets.UTF_8))

            body.byteStream().use { stream ->
                val buf = ByteArray(16384)
                while (true) {
                    val read = stream.read(buf)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                }
            }
            output.flush()
        }
    }

    private data class Seg(
        val headers: List<String>,
        val uriLine: String,
        val absUrl: String,
        val duration: Double,
        val isDisc: Boolean,
        val key: String
    )

    private data class Block(
        val segs: List<Seg>,
        val totalDur: Double,
        val hasDisc: Boolean,
        val key: String
    )

    private fun filterM3u8(
        content: String,
        baseUrl: String,
        adFilter: Boolean,
        referer: String
    ): Pair<String, AdFilterStats> {
        val lines = content.replace("\r\n", "\n").split("\n")
        val isMaster = lines.any { it.startsWith("#EXT-X-STREAM-INF") }

        fun resolve(raw: String): String = try {
            URI(baseUrl).resolve(raw).toString()
        } catch (_: Exception) {
            raw
        }

        fun wrap(url: String, kind: String): String {
            val encUrl = URLEncoder.encode(url, "UTF-8")
            val refPart = if (referer.isNotBlank()) "&referer=${URLEncoder.encode(referer, "UTF-8")}" else ""
            val route = if (kind == "m3u8") "index.m3u8" else kind
            return "${getBaseUrl()}/proxy/$route?url=$encUrl&adFilter=${if (adFilter) "1" else "0"}$refPart"
        }

        if (isMaster) {
            val out = mutableListOf<String>()
            val uriRegex = Regex("""URI="([^"]+)"""")
            for (rawLine in lines) {
                val line = rawLine.trim()
                if (line.isEmpty()) continue
                if (line.startsWith("#")) {
                    out.add(
                        if (line.contains("URI=\"")) {
                            uriRegex.replace(line) { m -> "URI=\"${wrap(resolve(m.groupValues[1]), "m3u8")}\"" }
                        } else line
                    )
                } else {
                    out.add(wrap(resolve(line), "m3u8"))
                }
            }
            return (out.joinToString("\n") + "\n") to AdFilterStats(0, 0, 0)
        }

        val preamble = mutableListOf<String>()
        val trailer = mutableListOf<String>()
        val segments = mutableListOf<Seg>()
        val pending = mutableListOf<String>()
        var pendingDur = 0.0
        var pendingDisc = false
        var seenFirst = false
        val uriRegex = Regex("""URI="([^"]+)"""")
        val extInfRegex = Regex("""#EXTINF:([0-9.]+)""")

        for (rawLine in lines) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            when {
                line.startsWith("#EXT-X-ENDLIST") -> trailer.add(line)
                line.startsWith("#EXT-X-DISCONTINUITY") -> {
                    pendingDisc = true
                    pending.add(line)
                }
                line.startsWith("#EXT-X-KEY") -> {
                    val rw = uriRegex.replace(line) { m -> "URI=\"${wrap(resolve(m.groupValues[1]), "key")}\"" }
                    if (!seenFirst) preamble.add(rw) else pending.add(rw)
                }
                line.startsWith("#EXT-X-MAP") -> {
                    val rw = uriRegex.replace(line) { m -> "URI=\"${wrap(resolve(m.groupValues[1]), "ts")}\"" }
                    if (!seenFirst) preamble.add(rw) else pending.add(rw)
                }
                line.startsWith("#EXTINF:") -> {
                    seenFirst = true
                    pendingDur = extInfRegex.find(line)?.groupValues?.getOrNull(1)?.toDoubleOrNull() ?: 0.0
                    pending.add(line)
                }
                line.startsWith("#") -> {
                    if (!seenFirst) preamble.add(line) else pending.add(line)
                }
                else -> {
                    seenFirst = true
                    val absUrl = resolve(line)
                    val key = try {
                        val u = URI(absUrl)
                        val p = u.path ?: ""
                        val idx = p.lastIndexOf('/')
                        "${u.host ?: ""}|${if (idx >= 0) p.substring(0, idx) else ""}"
                    } catch (_: Exception) {
                        ""
                    }
                    segments.add(Seg(pending.toList(), line, absUrl, pendingDur, pendingDisc, key))
                    pending.clear()
                    pendingDur = 0.0
                    pendingDisc = false
                }
            }
        }

        val blocks = mutableListOf<Block>()
        val cur = mutableListOf<Seg>()
        for (s in segments) {
            if (s.isDisc && cur.isNotEmpty()) {
                blocks.add(Block(cur.toList(), cur.sumOf { it.duration }, cur.first().isDisc, cur.first().key))
                cur.clear()
            }
            cur.add(s)
        }
        if (cur.isNotEmpty()) {
            blocks.add(Block(cur.toList(), cur.sumOf { it.duration }, cur.first().isDisc, cur.first().key))
        }

        val keyDur = mutableMapOf<String, Double>()
        var totalDur = 0.0
        for (b in blocks) {
            totalDur += b.totalDur
            keyDur[b.key] = (keyDur[b.key] ?: 0.0) + b.totalDur
        }
        val mainKey = keyDur.maxByOrNull { it.value }?.key ?: ""

        fun isAd(b: Block, idx: Int): Boolean {
            if (!adFilter) return false
            if (blocks.size <= 1) return b.segs.all { adUrlRegex.containsMatchIn(it.absUrl) }
            if (b.segs.any { adUrlRegex.containsMatchIn(it.absUrl) } && b.totalDur <= 90.0) return true
            if (b.key != mainKey && b.totalDur > 0 && b.totalDur <= 60.0 && totalDur > 180.0) return true
            val prevMain = idx > 0 && blocks[idx - 1].key == mainKey
            val nextMain = idx < blocks.size - 1 && blocks[idx + 1].key == mainKey
            if (prevMain && nextMain && b.hasDisc && b.totalDur > 0 && b.totalDur <= 40.0 && b.segs.size <= 15) {
                val mainLen = blocks[idx - 1].segs.firstOrNull()?.uriLine?.length ?: 0
                val curLen = b.segs.firstOrNull()?.uriLine?.length ?: 0
                if (abs(mainLen - curLen) >= 6) return true
            }
            return false
        }

        var removedSegs = 0
        var removedDur = 0.0
        val kept = mutableListOf<Block>()
        blocks.forEachIndexed { idx, b ->
            if (isAd(b, idx)) {
                removedSegs += b.segs.size
                removedDur += b.totalDur
            } else {
                kept.add(b)
            }
        }
        if (totalDur > 0 && removedDur > totalDur * 0.5) {
            kept.clear()
            kept.addAll(blocks)
            removedSegs = 0
            removedDur = 0.0
        }

        val out = mutableListOf<String>()
        out.addAll(preamble)
        kept.forEachIndexed { bIdx, b ->
            b.segs.forEachIndexed { sIdx, s ->
                for (h in s.headers) {
                    if (bIdx == 0 && sIdx == 0 && h.startsWith("#EXT-X-DISCONTINUITY")) continue
                    out.add(h)
                }
                out.add(wrap(s.absUrl, "ts"))
            }
        }
        out.addAll(trailer)
        return (out.joinToString("\n") + "\n") to AdFilterStats(removedSegs, segments.size, removedDur.roundToInt())
    }

    private fun parseQuery(qs: String): Map<String, String> {
        val map = mutableMapOf<String, String>()
        if (qs.isBlank()) return map
        for (pair in qs.split("&")) {
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                map[k] = v
            }
        }
        return map
    }

    private fun writeHeaders(output: OutputStream, code: Int, reason: String, contentType: String, contentLength: Long) {
        try {
            val header = buildString {
                append("HTTP/1.1 $code $reason\r\n")
                append("Content-Type: $contentType\r\n")
                append("Access-Control-Allow-Origin: *\r\n")
                append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                append("Access-Control-Allow-Headers: *\r\n")
                if (contentLength >= 0) append("Content-Length: $contentLength\r\n")
                append("Connection: close\r\n\r\n")
            }
            output.write(header.toByteArray(Charsets.UTF_8))
        } catch (_: Exception) {
            // ignore broken pipe
        }
    }

    private fun writeText(output: OutputStream, code: Int, reason: String, body: String) {
        try {
            val bytes = body.toByteArray(Charsets.UTF_8)
            writeHeaders(output, code, reason, "text/plain; charset=utf-8", bytes.size.toLong())
            output.write(bytes)
            output.flush()
        } catch (_: Exception) {
            // ignore broken pipe
        }
    }
}

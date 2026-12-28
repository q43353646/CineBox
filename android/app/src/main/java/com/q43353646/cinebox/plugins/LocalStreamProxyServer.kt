package com.q43353646.cinebox.plugins

import okhttp3.Request
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.LinkedHashMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

data class AdFilterStats(
    val removedSegments: Int,
    val totalSegments: Int,
    val removedDurationSec: Int
)

data class RuntimeStreamStats(
    val recentKbps: Double,
    val lastHost: String,
    val sampleSeq: Long,
    val lastUpdatedAt: Long
)

data class StreamProbeCandidateItem(
    val lineKey: String,
    val sourceId: String,
    val url: String,
    val referer: String
)

data class StreamProbeOutcome(
    val ok: Boolean,
    val ttfbMs: Int,
    val kbps: Double,
    val sampleHost: String
)

private data class FilteredM3u8Result(
    val content: String,
    val stats: AdFilterStats,
    val segmentUrls: List<String>
)

private data class CachedTsSegment(
    val data: ByteArray,
    val contentType: String,
    val code: Int
)

private data class CachedRangeChunk(
    val start: Long,
    val end: Long,
    val totalLength: Long,
    val contentType: String,
    val data: ByteArray
)

private class InflightSegmentSlot {
    val latch = CountDownLatch(1)
    @Volatile
    var result: CachedTsSegment? = null
    @Volatile
    var error: Throwable? = null

    fun complete(seg: CachedTsSegment) {
        result = seg
        latch.countDown()
    }

    fun fail(err: Throwable) {
        error = err
        latch.countDown()
    }

    fun awaitResult(): CachedTsSegment? {
        latch.await(26, TimeUnit.SECONDS)
        return result
    }
}

/**
 * 轻量本地 127.0.0.1 HTTP 代理服务（纯直连零代理，HTTP/1.1 Keep-Alive）：
 * - /proxy/image : 豆瓣防盗链图片透传
 * - /proxy/m3u8  : HLS 索引抓取 + #EXT-X-DISCONTINUITY 插播广告智能剥离 + URI 重写 + 切片序列登记
 * - /proxy/ts    : Cache-MISS 流式直通（零首包阻塞）+ 4 路并发预取（后 6 片）+ 48MB LRU + 在途合流 + 429/503 自动降级
 * - /proxy/media : MP4/直连流 1MB Range 块预取缓存（16MB LRU）+ 实时吞吐统计
 * - /proxy/key   : 密钥透传
 */
object LocalStreamProxyServer {
    private const val DEFAULT_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private const val MAX_CACHE_BYTES = 48L * 1024L * 1024L
    private const val MAX_SINGLE_SEGMENT_BYTES = 16L * 1024L * 1024L
    private const val PREFETCH_AHEAD = 6
    private const val DEFAULT_MAX_CONCURRENCY = 4
    private const val THROTTLE_COOLDOWN_MS = 120_000L

    private const val MP4_CHUNK_BYTES = 1024L * 1024L
    private const val MP4_CACHE_MAX_BYTES = 16L * 1024L * 1024L
    private const val PROBE_MAX_BYTES = 256 * 1024

    private val executor = Executors.newCachedThreadPool()
    private val prefetchPool = Executors.newFixedThreadPool(DEFAULT_MAX_CONCURRENCY)
    private val probePool = Executors.newFixedThreadPool(2)
    private val adStatsMap = ConcurrentHashMap<String, AdFilterStats>()
    private val adUrlRegex = Regex("""(/ad/|/ads/|/advert|/commercial|/promo/|guanggao|ad_ts|_ad\.ts)""", RegexOption.IGNORE_CASE)
    private val rangeHeaderRegex = Regex("""^bytes=(\d+)-(\d*)$""", RegexOption.IGNORE_CASE)
    private val contentRangeRegex = Regex("""^bytes\s+(\d+)-(\d+)/(\d+|\*)$""", RegexOption.IGNORE_CASE)

    // LRU 内存缓存与预取状态（全部 API 23 安全）
    private val cacheLock = Any()
    private val tsCache = object : LinkedHashMap<String, CachedTsSegment>(48, 0.75f, true) {}
    private var cacheTotalBytes = 0L
    private val inflightSlots = ConcurrentHashMap<String, InflightSegmentSlot>()

    // MP4 1MB Range 分片预取 LRU
    private val mp4CacheLock = Any()
    private val mp4ChunkCache = object : LinkedHashMap<String, CachedRangeChunk>(16, 0.75f, true) {}
    private var mp4CacheBytes = 0L
    private val mp4Inflight = ConcurrentHashMap.newKeySet<String>()

    private val playlistSessionId = AtomicInteger(0)
    @Volatile
    private var activePlaylistSegments: List<String> = emptyList()
    private val urlToSegmentIndex = ConcurrentHashMap<String, Int>()
    private val hostBackoffUntil = ConcurrentHashMap<String, Long>()
    private val hostConsecutiveErrors = ConcurrentHashMap<String, AtomicInteger>()
    private val activePrefetchCount = AtomicInteger(0)

    // 实时下载吞吐统计（供 NativePlayerActivity 低速锯齿卡顿检测器采样）
    @Volatile
    private var recentKbps: Double = 0.0
    @Volatile
    private var lastMeasuredHost: String = ""
    @Volatile
    private var lastMeasuredAt: Long = 0L
    private val throughputSampleSeq = AtomicLong(0L)

    @Volatile
    private var serverSocket: ServerSocket? = null

    @Volatile
    var port: Int = 0
        private set

    @Volatile
    private var lanServerSocket: ServerSocket? = null

    @Volatile
    var lanPort: Int = 0
        private set

    @Volatile
    private var lanBaseUrl: String = ""

    fun getBaseUrl(): String = if (port > 0) "http://127.0.0.1:$port" else ""

    fun getLanBaseUrl(): String = lanBaseUrl

    fun getAdStats(url: String): AdFilterStats? = adStatsMap[url]

    fun getRuntimeStats(): RuntimeStreamStats = RuntimeStreamStats(
        recentKbps = recentKbps,
        lastHost = lastMeasuredHost,
        sampleSeq = throughputSampleSeq.get(),
        lastUpdatedAt = lastMeasuredAt
    )

    private fun recordThroughput(url: String, bytes: Long, elapsedMs: Long) {
        if (bytes < 24L * 1024L || elapsedMs <= 0L) return
        val sec = elapsedMs.coerceAtLeast(1L) / 1000.0
        val kbps = (bytes / 1024.0) / sec
        if (!kbps.isFinite() || kbps <= 0.0) return
        val now = System.currentTimeMillis()
        recentKbps = if (recentKbps > 0.0 && now - lastMeasuredAt < 20_000L) {
            recentKbps * 0.45 + kbps * 0.55
        } else {
            kbps
        }
        lastMeasuredHost = extractHost(url)
        lastMeasuredAt = now
        throughputSampleSeq.incrementAndGet()
    }

    /**
     * 查找当前设备可用的局域网私有 IPv4 地址（优先 Wi-Fi / 有线网卡，跳过回环、蜂窝与 VPN 虚拟网卡）。
     */
    fun getLanIpAddress(): String? {
        return try {
            var bestIp: String? = null
            var bestScore = -1
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return null
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
                val name = iface.name.lowercase()
                if (
                    name.startsWith("tun") ||
                    name.startsWith("tap") ||
                    name.startsWith("ppp") ||
                    name.startsWith("rmnet") ||
                    name.startsWith("ccmni") ||
                    name.startsWith("pdp") ||
                    name.startsWith("dummy")
                ) continue

                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr.isLoopbackAddress || addr !is Inet4Address) continue
                    val ip = addr.hostAddress ?: continue
                    var score = 10
                    if (name.startsWith("wlan") || name.startsWith("wifi")) score += 50
                    else if (name.startsWith("eth") || name.startsWith("en")) score += 35
                    if (ip.startsWith("192.168.")) score += 30
                    else if (ip.startsWith("10.")) score += 20
                    else if (ip.startsWith("172.")) score += 15
                    if (score > bestScore) {
                        bestScore = score
                        bestIp = ip
                    }
                }
            }
            bestIp
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * 仅在 DLNA 代理投屏时按需开启局域网 0.0.0.0 临时中转端口，退出投屏后立即关闭。
     */
    @Synchronized
    fun startLanServer(): String? {
        val ip = getLanIpAddress() ?: return null
        val existing = lanServerSocket
        if (existing != null && !existing.isClosed && lanPort > 0) {
            lanBaseUrl = "http://$ip:$lanPort"
            return lanBaseUrl
        }
        return try {
            val sock = ServerSocket(0, 50, InetAddress.getByName("0.0.0.0"))
            lanServerSocket = sock
            lanPort = sock.localPort
            val base = "http://$ip:$lanPort"
            lanBaseUrl = base
            executor.execute {
                while (!sock.isClosed) {
                    try {
                        val client = sock.accept()
                        val reqBase = lanBaseUrl.ifBlank { base }
                        executor.execute {
                            try {
                                handleClient(client, reqBase)
                            } catch (_: Throwable) {
                                // ignore TV disconnect / broken pipe
                            }
                        }
                    } catch (_: Throwable) {
                        if (sock.isClosed) break
                    }
                }
            }
            base
        } catch (_: Throwable) {
            stopLanServer()
            null
        }
    }

    @Synchronized
    fun stopLanServer() {
        try {
            lanServerSocket?.close()
        } catch (_: Throwable) {
            // ignore
        } finally {
            lanServerSocket = null
            lanPort = 0
            lanBaseUrl = ""
        }
    }

    /**
     * 构造供同局域网电视拉流的代理地址（自动区分 HLS 索引去广告预取与 MP4 直连 Range 中转）。
     */
    fun buildLanProxyUrl(rawUrl: String, adFilter: Boolean, referer: String): String? {
        val base = startLanServer() ?: return null
        val encUrl = URLEncoder.encode(rawUrl, "UTF-8")
        val refPart = if (referer.isNotBlank()) "&referer=${URLEncoder.encode(referer, "UTF-8")}" else ""
        val isHls = rawUrl.contains(".m3u8", ignoreCase = true) || rawUrl.contains("m3u8", ignoreCase = true)
        return if (isHls) {
            "$base/proxy/index.m3u8?url=$encUrl&adFilter=${if (adFilter) "1" else "0"}$refPart"
        } else {
            "$base/proxy/media?url=$encUrl$refPart"
        }
    }

    fun clearPrefetchCache() {
        playlistSessionId.incrementAndGet()
        activePlaylistSegments = emptyList()
        urlToSegmentIndex.clear()
        synchronized(cacheLock) {
            tsCache.clear()
            cacheTotalBytes = 0L
        }
        synchronized(mp4CacheLock) {
            mp4ChunkCache.clear()
            mp4CacheBytes = 0L
        }
        mp4Inflight.clear()
        recentKbps = 0.0
        lastMeasuredHost = ""
        lastMeasuredAt = 0L
    }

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

    private fun extractHost(url: String): String = try {
        URI(url).host?.lowercase().orEmpty()
    } catch (_: Exception) {
        ""
    }

    private fun effectiveConcurrencyFor(url: String): Int {
        val host = extractHost(url)
        if (host.isEmpty()) return DEFAULT_MAX_CONCURRENCY
        val until = hostBackoffUntil[host] ?: 0L
        return if (System.currentTimeMillis() < until) 1 else DEFAULT_MAX_CONCURRENCY
    }

    private fun recordHostOutcome(url: String, ok: Boolean, httpCode: Int = 0) {
        val host = extractHost(url)
        if (host.isEmpty()) return
        if (ok) {
            hostConsecutiveErrors[host]?.set(0)
            return
        }
        if (httpCode == 429 || httpCode == 503) {
            hostBackoffUntil[host] = System.currentTimeMillis() + THROTTLE_COOLDOWN_MS
            return
        }
        val counter = hostConsecutiveErrors.getOrPut(host) { AtomicInteger(0) }
        if (counter.incrementAndGet() >= 3) {
            hostBackoffUntil[host] = System.currentTimeMillis() + THROTTLE_COOLDOWN_MS
            counter.set(0)
        }
    }

    private fun registerPlaylist(segmentUrls: List<String>) {
        if (segmentUrls.isEmpty()) return
        val prev = activePlaylistSegments
        if (prev.size == segmentUrls.size && prev.firstOrNull() == segmentUrls.firstOrNull() && prev.lastOrNull() == segmentUrls.lastOrNull()) {
            return
        }
        playlistSessionId.incrementAndGet()
        activePlaylistSegments = segmentUrls
        urlToSegmentIndex.clear()
        segmentUrls.forEachIndexed { idx, u -> urlToSegmentIndex[u] = idx }
    }

    private fun getCachedSegment(url: String): CachedTsSegment? = synchronized(cacheLock) {
        tsCache[url]
    }

    private fun putCachedSegment(url: String, seg: CachedTsSegment) {
        val sz = seg.data.size.toLong()
        if (sz <= 0L || sz > MAX_SINGLE_SEGMENT_BYTES) return
        synchronized(cacheLock) {
            tsCache.remove(url)?.let { old -> cacheTotalBytes -= old.data.size.toLong() }
            tsCache[url] = seg
            cacheTotalBytes += sz
            val it = tsCache.entries.iterator()
            while (cacheTotalBytes > MAX_CACHE_BYTES && tsCache.size > 1 && it.hasNext()) {
                val oldest = it.next()
                cacheTotalBytes -= oldest.value.data.size.toLong()
                it.remove()
            }
        }
    }

    private fun fetchSegmentWithRetry(targetUrl: String, referer: String): CachedTsSegment {
        var lastError: Throwable? = null
        for (attempt in 0 until 3) {
            try {
                val reqBuilder = Request.Builder()
                    .url(targetUrl)
                    .header("User-Agent", DEFAULT_UA)
                    .header("Accept", "*/*")
                if (referer.isNotBlank() && attempt != 1) {
                    reqBuilder.header("Referer", referer)
                }
                SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
                    val code = resp.code
                    if (code == 429 || code == 503) {
                        recordHostOutcome(targetUrl, ok = false, httpCode = code)
                        if (attempt < 2) {
                            Thread.sleep(350L * (attempt + 1))
                            return@use
                        }
                        throw RuntimeException("HTTP $code throttled")
                    }
                    if (!resp.isSuccessful) {
                        recordHostOutcome(targetUrl, ok = false, httpCode = code)
                        throw RuntimeException("HTTP $code")
                    }
                    val startAt = System.nanoTime()
                    val bytes = resp.body?.bytes() ?: ByteArray(0)
                    val elapsedMs = ((System.nanoTime() - startAt) / 1_000_000L).coerceAtLeast(1L)
                    val contentType = resp.header("Content-Type") ?: "video/mp2t"
                    recordHostOutcome(targetUrl, ok = true, httpCode = code)
                    recordThroughput(targetUrl, bytes.size.toLong(), elapsedMs)
                    return CachedTsSegment(bytes, contentType, code)
                }
            } catch (e: Throwable) {
                lastError = e
                recordHostOutcome(targetUrl, ok = false)
                if (attempt < 2) {
                    try {
                        Thread.sleep(180L * (attempt + 1))
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }
        throw lastError ?: RuntimeException("Segment fetch failed")
    }

    private fun getOrFetchCachedSegment(targetUrl: String, referer: String): Pair<CachedTsSegment, Boolean> {
        getCachedSegment(targetUrl)?.let { hit ->
            schedulePrefetchAfter(targetUrl, referer)
            return hit to true
        }

        val mySession = playlistSessionId.get()
        val newSlot = InflightSegmentSlot()
        val existing = inflightSlots.putIfAbsent(targetUrl, newSlot)
        if (existing != null) {
            schedulePrefetchAfter(targetUrl, referer)
            val waited = existing.awaitResult()
            if (waited != null) return waited to true
            throw existing.error ?: RuntimeException("In-flight segment failed")
        }

        schedulePrefetchAfter(targetUrl, referer)
        return try {
            val seg = fetchSegmentWithRetry(targetUrl, referer)
            if (mySession == playlistSessionId.get()) {
                putCachedSegment(targetUrl, seg)
            }
            newSlot.complete(seg)
            seg to false
        } catch (e: Throwable) {
            newSlot.fail(e)
            throw e
        } finally {
            inflightSlots.remove(targetUrl, newSlot)
        }
    }

    private fun schedulePrefetchAfter(currentUrl: String, referer: String) {
        val idx = urlToSegmentIndex[currentUrl] ?: return
        val segments = activePlaylistSegments
        if (segments.isEmpty()) return

        val limit = effectiveConcurrencyFor(currentUrl)
        val ahead = if (limit <= 1) 2 else PREFETCH_AHEAD
        val mySession = playlistSessionId.get()

        for (step in 1..ahead) {
            val nextUrl = segments.getOrNull(idx + step) ?: break
            if (getCachedSegment(nextUrl) != null) continue
            if (inflightSlots.containsKey(nextUrl)) continue
            if (activePrefetchCount.get() >= limit) break

            val slot = InflightSegmentSlot()
            if (inflightSlots.putIfAbsent(nextUrl, slot) != null) continue

            activePrefetchCount.incrementAndGet()
            prefetchPool.execute {
                try {
                    if (mySession != playlistSessionId.get()) {
                        slot.fail(RuntimeException("Cancelled stale prefetch"))
                        return@execute
                    }
                    val seg = fetchSegmentWithRetry(nextUrl, referer)
                    if (mySession == playlistSessionId.get()) {
                        putCachedSegment(nextUrl, seg)
                    }
                    slot.complete(seg)
                } catch (e: Throwable) {
                    slot.fail(e)
                } finally {
                    inflightSlots.remove(nextUrl, slot)
                    activePrefetchCount.decrementAndGet()
                }
            }
        }
    }

    private fun handleClient(socket: Socket, publicBaseUrl: String = getBaseUrl()) {
        val isLocalLoopback = publicBaseUrl.startsWith("http://127.0.0.1:")
        socket.use { sock ->
            sock.soTimeout = 30000
            try {
                sock.tcpNoDelay = true
            } catch (_: Throwable) {
                // ignore
            }
            val input = BufferedInputStream(sock.getInputStream())
            val output = sock.getOutputStream()
            val reader = BufferedReader(InputStreamReader(input, Charsets.UTF_8))

            var requestsServed = 0
            while (!sock.isClosed && requestsServed < 200) {
                val requestLine = try {
                    reader.readLine()
                } catch (_: SocketTimeoutException) {
                    break
                } catch (_: java.io.IOException) {
                    break
                } ?: break

                if (requestLine.isBlank()) continue
                requestsServed += 1

                val parts = requestLine.split(" ")
                if (parts.size < 2) break
                val method = parts[0].uppercase()
                val rawTarget = parts[1]
                val httpVersion = parts.getOrNull(2)?.uppercase() ?: "HTTP/1.1"

                val reqHeaders = mutableMapOf<String, String>()
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        reqHeaders[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                    }
                }

                val wantKeepAlive = httpVersion != "HTTP/1.0" &&
                    !reqHeaders["connection"].equals("close", ignoreCase = true)

                if (method == "OPTIONS") {
                    writeHeaders(output, 204, "No Content", "text/plain", 0, keepAlive = wantKeepAlive)
                    output.flush()
                    if (!wantKeepAlive) break
                    continue
                }

                val qIdx = rawTarget.indexOf('?')
                val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
                val query = parseQuery(if (qIdx >= 0) rawTarget.substring(qIdx + 1) else "")

                val targetUrl = query["url"] ?: ""
                if (!targetUrl.startsWith("http://", ignoreCase = true) && !targetUrl.startsWith("https://", ignoreCase = true)) {
                    writeText(output, 400, "Bad Request", "Missing url", keepAlive = false)
                    break
                }
                val referer = query["referer"] ?: ""
                val adFilter = query["adFilter"] != "0"

                // 国产电视 DLNA 播放器在正式拉流前经常发送 HEAD 探测 Content-Type
                if (method == "HEAD") {
                    val headCt = when (path) {
                        "/proxy/m3u8", "/proxy/index.m3u8" -> "application/vnd.apple.mpegurl; charset=utf-8"
                        "/proxy/ts" -> "video/mp2t"
                        "/proxy/media" -> "video/mp4"
                        else -> "application/octet-stream"
                    }
                    writeHeaders(output, 200, "OK", headCt, -1, keepAlive = false)
                    output.flush()
                    break
                }

                val canKeepAlive = try {
                    when (path) {
                        "/proxy/m3u8", "/proxy/index.m3u8" ->
                            handleM3u8(output, targetUrl, adFilter, referer, publicBaseUrl, wantKeepAlive)
                        "/proxy/image" ->
                            handleBinary(output, targetUrl, referer.ifBlank { "https://movie.douban.com/" }, reqHeaders["range"], wantKeepAlive, measureSpeed = false)
                        "/proxy/media" ->
                            handleMediaRange(output, targetUrl, referer, reqHeaders["range"], wantKeepAlive, allowChunkCache = isLocalLoopback)
                        "/proxy/ts" -> {
                            val range = reqHeaders["range"]
                            if (range.isNullOrBlank()) {
                                handleCachedTs(output, targetUrl, referer, wantKeepAlive)
                            } else {
                                handleBinary(output, targetUrl, referer, range, wantKeepAlive, measureSpeed = true)
                            }
                        }
                        "/proxy/key" ->
                            handleBinary(output, targetUrl, referer, reqHeaders["range"], wantKeepAlive, measureSpeed = false)
                        else -> {
                            writeText(output, 404, "Not Found", "Unknown proxy endpoint", keepAlive = false)
                            false
                        }
                    }
                } catch (_: java.io.IOException) {
                    // Client closed socket (e.g. ExoPlayer/TV stopped/seeked) - exit silently
                    false
                } catch (e: Exception) {
                    writeText(output, 502, "Bad Gateway", "Proxy error: ${e.message}", keepAlive = false)
                    false
                }

                if (!canKeepAlive || !wantKeepAlive) break
            }
        }
    }

    private fun handleM3u8(
        output: OutputStream,
        targetUrl: String,
        adFilter: Boolean,
        referer: String,
        publicBaseUrl: String,
        keepAlive: Boolean
    ): Boolean {
        val reqBuilder = Request.Builder()
            .url(targetUrl)
            .header("User-Agent", DEFAULT_UA)
        if (referer.isNotBlank()) reqBuilder.header("Referer", referer)

        SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
            val raw = resp.body?.string() ?: ""
            if (!resp.isSuccessful || !raw.contains("#EXTM3U", ignoreCase = true)) {
                writeText(output, 502, "Bad Gateway", "Upstream did not return a valid HLS playlist (HTTP ${resp.code})", keepAlive = false)
                return false
            }
            val finalUrl = resp.request.url.toString()
            val result = filterM3u8(raw, finalUrl, adFilter, referer, publicBaseUrl)
            adStatsMap[targetUrl] = result.stats
            if (result.segmentUrls.isNotEmpty()) {
                registerPlaylist(result.segmentUrls)
            }
            val bytes = result.content.toByteArray(Charsets.UTF_8)
            writeHeaders(output, 200, "OK", "application/vnd.apple.mpegurl; charset=utf-8", bytes.size.toLong(), keepAlive = keepAlive)
            output.write(bytes)
            output.flush()
            return keepAlive
        }
    }

    private fun writeCachedTsResponse(output: OutputStream, seg: CachedTsSegment, cacheTag: String, keepAlive: Boolean): Boolean {
        val connHeader = if (keepAlive) "keep-alive" else "close"
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ${seg.code} OK\r\n")
        sb.append("Content-Type: ${seg.contentType}\r\n")
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("X-CineBox-Prefetch: $cacheTag\r\n")
        sb.append("Content-Length: ${seg.data.size}\r\n")
        sb.append("Connection: $connHeader\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.UTF_8))
        output.write(seg.data)
        output.flush()
        return keepAlive
    }

    private fun handleCachedTs(output: OutputStream, targetUrl: String, referer: String, keepAlive: Boolean): Boolean {
        // 1. LRU 内存缓存命中：零延迟直接下发，同时调度后 6 片并发预取
        getCachedSegment(targetUrl)?.let { hit ->
            schedulePrefetchAfter(targetUrl, referer)
            return writeCachedTsResponse(output, hit, "HIT", keepAlive)
        }

        // 2. 命中后台在途预取：合流等待复用，不重复建连
        inflightSlots[targetUrl]?.let { existing ->
            schedulePrefetchAfter(targetUrl, referer)
            val waited = existing.awaitResult()
            if (waited != null) {
                return writeCachedTsResponse(output, waited, "HIT", keepAlive)
            }
        }

        // 3. Cache-MISS 流式直通：先立刻拉起后续 6 片后台预取，同时边读边写给 ExoPlayer（零首包阻塞）
        val mySession = playlistSessionId.get()
        schedulePrefetchAfter(targetUrl, referer)

        var lastError: Throwable? = null
        for (attempt in 0 until 3) {
            try {
                val reqBuilder = Request.Builder()
                    .url(targetUrl)
                    .header("User-Agent", DEFAULT_UA)
                    .header("Accept", "*/*")
                if (referer.isNotBlank() && attempt != 1) {
                    reqBuilder.header("Referer", referer)
                }
                val reqStartNs = System.nanoTime()
                SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
                    val code = resp.code
                    if (code == 429 || code == 503) {
                        recordHostOutcome(targetUrl, ok = false, httpCode = code)
                        if (attempt < 2) {
                            Thread.sleep(350L * (attempt + 1))
                            return@use
                        }
                        throw RuntimeException("HTTP $code throttled")
                    }
                    if (!resp.isSuccessful) {
                        recordHostOutcome(targetUrl, ok = false, httpCode = code)
                        throw RuntimeException("HTTP $code")
                    }
                    val body = resp.body ?: throw RuntimeException("Empty body")
                    val contentType = resp.header("Content-Type") ?: "video/mp2t"
                    val contentLength = body.contentLength()
                    val canKeepAlive = keepAlive && contentLength >= 0L

                    val sb = StringBuilder()
                    sb.append("HTTP/1.1 $code OK\r\n")
                    sb.append("Content-Type: $contentType\r\n")
                    sb.append("Access-Control-Allow-Origin: *\r\n")
                    sb.append("X-CineBox-Prefetch: STREAM\r\n")
                    if (contentLength >= 0L) sb.append("Content-Length: $contentLength\r\n")
                    sb.append("Connection: ${if (canKeepAlive) "keep-alive" else "close"}\r\n\r\n")
                    output.write(sb.toString().toByteArray(Charsets.UTF_8))
                    output.flush()

                    val capture = if (contentLength <= MAX_SINGLE_SEGMENT_BYTES) {
                        ByteArrayOutputStream(if (contentLength in 1..4_194_304L) contentLength.toInt() else 262_144)
                    } else null
                    var capturing = capture != null
                    var totalBytes = 0L
                    val buf = ByteArray(16384)
                    body.byteStream().use { stream ->
                        while (true) {
                            val read = stream.read(buf)
                            if (read <= 0) break
                            output.write(buf, 0, read)
                            totalBytes += read
                            if (capturing && capture != null) {
                                if (totalBytes <= MAX_SINGLE_SEGMENT_BYTES) {
                                    capture.write(buf, 0, read)
                                } else {
                                    capturing = false
                                }
                            }
                        }
                    }
                    output.flush()

                    val elapsedMs = ((System.nanoTime() - reqStartNs) / 1_000_000L).coerceAtLeast(1L)
                    recordHostOutcome(targetUrl, ok = true, httpCode = code)
                    recordThroughput(targetUrl, totalBytes, elapsedMs)

                    val complete = contentLength < 0L || totalBytes == contentLength
                    if (complete && capturing && capture != null && totalBytes > 0L && mySession == playlistSessionId.get()) {
                        putCachedSegment(targetUrl, CachedTsSegment(capture.toByteArray(), contentType, code))
                    }
                    return canKeepAlive && complete
                }
            } catch (e: java.io.IOException) {
                throw e
            } catch (e: Throwable) {
                lastError = e
                recordHostOutcome(targetUrl, ok = false)
                if (attempt < 2) {
                    try {
                        Thread.sleep(180L * (attempt + 1))
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }
        throw lastError ?: RuntimeException("Segment stream failed")
    }

    private fun mp4ChunkKey(url: String, chunkStart: Long): String = "$url#$chunkStart"

    private fun getCachedMp4Chunk(url: String, reqStart: Long): CachedRangeChunk? = synchronized(mp4CacheLock) {
        val alignedStart = (reqStart / MP4_CHUNK_BYTES) * MP4_CHUNK_BYTES
        mp4ChunkCache[mp4ChunkKey(url, alignedStart)]?.takeIf {
            reqStart in it.start..it.end
        }
    }

    private fun putCachedMp4Chunk(url: String, chunk: CachedRangeChunk) {
        val sz = chunk.data.size.toLong()
        if (sz <= 0L || sz > MP4_CHUNK_BYTES * 2) return
        val key = mp4ChunkKey(url, chunk.start)
        synchronized(mp4CacheLock) {
            mp4ChunkCache.remove(key)?.let { old -> mp4CacheBytes -= old.data.size.toLong() }
            mp4ChunkCache[key] = chunk
            mp4CacheBytes += sz
            val it = mp4ChunkCache.entries.iterator()
            while (mp4CacheBytes > MP4_CACHE_MAX_BYTES && mp4ChunkCache.size > 1 && it.hasNext()) {
                val oldest = it.next()
                mp4CacheBytes -= oldest.value.data.size.toLong()
                it.remove()
            }
        }
    }

    private fun scheduleMp4ChunkPrefetch(targetUrl: String, referer: String, nextStart: Long, totalLength: Long) {
        val mySession = playlistSessionId.get()
        for (step in 0 until 2) {
            val start = nextStart + step * MP4_CHUNK_BYTES
            if (totalLength > 0L && start >= totalLength) break
            val end = if (totalLength > 0L) min(start + MP4_CHUNK_BYTES - 1L, totalLength - 1L) else start + MP4_CHUNK_BYTES - 1L
            val key = mp4ChunkKey(targetUrl, start)
            if (getCachedMp4Chunk(targetUrl, start) != null) continue
            if (!mp4Inflight.add(key)) continue
            prefetchPool.execute {
                try {
                    if (mySession != playlistSessionId.get()) return@execute
                    val reqBuilder = Request.Builder()
                        .url(targetUrl)
                        .header("User-Agent", DEFAULT_UA)
                        .header("Range", "bytes=$start-$end")
                    if (referer.isNotBlank()) reqBuilder.header("Referer", referer)
                    val t0 = System.nanoTime()
                    SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
                        if (resp.code != 206 && resp.code != 200) return@use
                        val bytes = resp.body?.bytes() ?: return@use
                        if (bytes.isEmpty() || mySession != playlistSessionId.get()) return@use
                        val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                        recordThroughput(targetUrl, bytes.size.toLong(), elapsedMs)
                        val ct = resp.header("Content-Type") ?: "video/mp4"
                        val cr = resp.header("Content-Range")
                        var realStart = start
                        var realEnd = start + bytes.size - 1L
                        var realTotal = totalLength
                        if (!cr.isNullOrBlank()) {
                            contentRangeRegex.matchEntire(cr.trim())?.let { m ->
                                realStart = m.groupValues[1].toLongOrNull() ?: realStart
                                realEnd = m.groupValues[2].toLongOrNull() ?: realEnd
                                realTotal = m.groupValues[3].toLongOrNull() ?: realTotal
                            }
                        } else if (resp.code == 200 && start == 0L) {
                            realTotal = bytes.size.toLong()
                        }
                        if (realStart == start) {
                            putCachedMp4Chunk(targetUrl, CachedRangeChunk(realStart, realEnd, realTotal, ct, bytes))
                        }
                    }
                } catch (_: Throwable) {
                    // ignore background prefetch failure
                } finally {
                    mp4Inflight.remove(key)
                }
            }
        }
    }

    private fun handleMediaRange(
        output: OutputStream,
        targetUrl: String,
        referer: String,
        rangeHeader: String?,
        keepAlive: Boolean,
        allowChunkCache: Boolean
    ): Boolean {
        val parsedRange = if (allowChunkCache && !rangeHeader.isNullOrBlank()) {
            rangeHeaderRegex.matchEntire(rangeHeader.trim())
        } else null

        if (parsedRange != null) {
            val reqStart = parsedRange.groupValues[1].toLongOrNull() ?: -1L
            val reqEnd = parsedRange.groupValues[2].toLongOrNull()
            if (reqStart >= 0L) {
                val cached = getCachedMp4Chunk(targetUrl, reqStart)
                if (cached != null) {
                    val sliceEnd = if (reqEnd != null && reqEnd < cached.end) reqEnd else cached.end
                    val offset = (reqStart - cached.start).toInt()
                    val len = (sliceEnd - reqStart + 1L).toInt()
                    if (offset >= 0 && len > 0 && offset + len <= cached.data.size) {
                        val totalPart = if (cached.totalLength > 0L) cached.totalLength.toString() else "*"
                        val sb = StringBuilder()
                        sb.append("HTTP/1.1 206 Partial Content\r\n")
                        sb.append("Content-Type: ${cached.contentType}\r\n")
                        sb.append("Access-Control-Allow-Origin: *\r\n")
                        sb.append("Accept-Ranges: bytes\r\n")
                        sb.append("X-CineBox-Prefetch: MEDIA-HIT\r\n")
                        sb.append("Content-Range: bytes $reqStart-$sliceEnd/$totalPart\r\n")
                        sb.append("Content-Length: $len\r\n")
                        sb.append("Connection: ${if (keepAlive) "keep-alive" else "close"}\r\n\r\n")
                        output.write(sb.toString().toByteArray(Charsets.UTF_8))
                        output.write(cached.data, offset, len)
                        output.flush()
                        scheduleMp4ChunkPrefetch(targetUrl, referer, cached.end + 1L, cached.totalLength)
                        return keepAlive
                    }
                }
                // 未命中时直接透传，同时触发下一块 1MB 后台预取
                val alignedNext = ((reqStart / MP4_CHUNK_BYTES) + 1L) * MP4_CHUNK_BYTES
                scheduleMp4ChunkPrefetch(targetUrl, referer, alignedNext, -1L)
            }
        }

        return handleBinary(output, targetUrl, referer, rangeHeader, keepAlive, measureSpeed = true)
    }

    private fun handleBinary(
        output: OutputStream,
        targetUrl: String,
        referer: String,
        rangeHeader: String?,
        keepAlive: Boolean,
        measureSpeed: Boolean
    ): Boolean {
        val reqBuilder = Request.Builder()
            .url(targetUrl)
            .header("User-Agent", DEFAULT_UA)
        if (referer.isNotBlank()) reqBuilder.header("Referer", referer)
        if (!rangeHeader.isNullOrBlank()) reqBuilder.header("Range", rangeHeader)

        val t0 = System.nanoTime()
        SharedOkHttp.client.newCall(reqBuilder.build()).execute().use { resp ->
            val contentType = resp.header("Content-Type") ?: "application/octet-stream"
            val body = resp.body ?: run {
                writeText(output, 502, "Bad Gateway", "Empty body", keepAlive = false)
                return false
            }
            val length = body.contentLength()
            val canKeepAlive = keepAlive && length >= 0L
            val contentRange = resp.header("Content-Range")
            val sb = StringBuilder()
            sb.append("HTTP/1.1 ${resp.code} ${if (resp.code == 206) "Partial Content" else "OK"}\r\n")
            sb.append("Content-Type: $contentType\r\n")
            sb.append("Access-Control-Allow-Origin: *\r\n")
            sb.append("Accept-Ranges: bytes\r\n")
            if (!contentRange.isNullOrBlank()) sb.append("Content-Range: $contentRange\r\n")
            if (length >= 0) sb.append("Content-Length: $length\r\n")
            sb.append("Connection: ${if (canKeepAlive) "keep-alive" else "close"}\r\n\r\n")
            output.write(sb.toString().toByteArray(Charsets.UTF_8))

            var totalBytes = 0L
            body.byteStream().use { stream ->
                val buf = ByteArray(16384)
                while (true) {
                    val read = stream.read(buf)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    totalBytes += read
                }
            }
            output.flush()
            if (measureSpeed && resp.isSuccessful) {
                val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                recordThroughput(targetUrl, totalBytes, elapsedMs)
            }
            return canKeepAlive && (length < 0L || totalBytes == length)
        }
    }

    /**
     * 后台低开销真实视频流测速探针（最多读 256KB / 默认 3.5s 超时）：
     * - HLS：解析 master -> media m3u8 的首个非广告切片，实测 CDN 下载吞吐（KB/s）与 TTFB
     * - MP4/直链：直接 Range 0-262143 实测吞吐，读满立刻 cancel 省流量
     */
    fun probeStreamSpeed(rawUrl: String, referer: String = "", timeoutMs: Long = 3500L): StreamProbeOutcome {
        if (rawUrl.isBlank()) return StreamProbeOutcome(false, timeoutMs.toInt(), 0.0, "")
        val probeClient = SharedOkHttp.client.newBuilder()
            .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .connectTimeout(min(2200L, timeoutMs), TimeUnit.MILLISECONDS)
            .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .build()

        fun resolveRelative(base: String, target: String): String = try {
            URI(base).resolve(target).toString()
        } catch (_: Exception) {
            target
        }

        fun resolveProbeMediaTarget(url: String, depth: Int = 0): String {
            if (depth > 2) return url
            val looksHls = url.contains(".m3u8", ignoreCase = true) || url.contains("m3u8", ignoreCase = true)
            if (!looksHls) return url
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", DEFAULT_UA)
                .apply { if (referer.isNotBlank()) header("Referer", referer) }
                .build()
            probeClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return url
                val text = resp.body?.string().orEmpty()
                if (!text.contains("#EXTM3U", ignoreCase = true)) return url
                val finalUrl = resp.request.url.toString()
                val lines = text.replace("\r\n", "\n").split("\n").map { it.trim() }.filter { it.isNotEmpty() }
                val isMaster = lines.any { it.startsWith("#EXT-X-STREAM-INF") }
                if (isMaster) {
                    val sub = lines.firstOrNull { !it.startsWith("#") } ?: return url
                    return resolveProbeMediaTarget(resolveRelative(finalUrl, sub), depth + 1)
                }
                val segs = lines.filter { !it.startsWith("#") }.map { resolveRelative(finalUrl, it) }
                val nonAd = segs.firstOrNull { !adUrlRegex.containsMatchIn(it) }
                return nonAd ?: segs.firstOrNull() ?: url
            }
        }

        return try {
            val sampleUrl = resolveProbeMediaTarget(rawUrl)
            val host = extractHost(sampleUrl)
            var useRange = true
            for (attempt in 0 until 2) {
                val reqBuilder = Request.Builder()
                    .url(sampleUrl)
                    .header("User-Agent", DEFAULT_UA)
                    .header("Accept", "*/*")
                if (referer.isNotBlank()) reqBuilder.header("Referer", referer)
                if (useRange) reqBuilder.header("Range", "bytes=0-${PROBE_MAX_BYTES - 1}")

                val call = probeClient.newCall(reqBuilder.build())
                val t0 = System.nanoTime()
                call.execute().use { resp ->
                    if (resp.code == 416 && useRange && attempt == 0) {
                        useRange = false
                        return@use
                    }
                    val ttfbMs = ((System.nanoTime() - t0) / 1_000_000L).toInt().coerceAtLeast(1)
                    if (!resp.isSuccessful) {
                        return StreamProbeOutcome(false, ttfbMs, 0.0, host)
                    }
                    val body = resp.body ?: return StreamProbeOutcome(false, ttfbMs, 0.0, host)
                    var bytesRead = 0
                    val buf = ByteArray(16384)
                    val readStart = System.nanoTime()
                    try {
                        body.byteStream().use { stream ->
                            while (bytesRead < PROBE_MAX_BYTES) {
                                val r = stream.read(buf, 0, min(buf.size, PROBE_MAX_BYTES - bytesRead))
                                if (r <= 0) break
                                bytesRead += r
                            }
                        }
                    } catch (_: Throwable) {
                        // 超时或取消时使用已读字节计算真实速度
                    } finally {
                        call.cancel()
                    }
                    val totalMs = ((System.nanoTime() - readStart) / 1_000_000L).coerceAtLeast(1L)
                    val kbps = (bytesRead / 1024.0) / (totalMs / 1000.0)
                    return StreamProbeOutcome(
                        ok = bytesRead >= 16_384,
                        ttfbMs = ttfbMs,
                        kbps = if (kbps.isFinite()) kbps else 0.0,
                        sampleHost = host
                    )
                }
            }
            StreamProbeOutcome(false, timeoutMs.toInt(), 0.0, host)
        } catch (_: Throwable) {
            StreamProbeOutcome(false, timeoutMs.toInt(), 0.0, extractHost(rawUrl))
        }
    }

    /**
     * 后台 2 路低并发测速候选备源（每个完成立即回调），不抢占当前播放带宽。
     */
    fun probeCandidatesAsync(
        candidates: List<StreamProbeCandidateItem>,
        timeoutMs: Long = 3500L,
        isCancelled: () -> Boolean,
        onResult: (StreamProbeCandidateItem, StreamProbeOutcome) -> Unit
    ) {
        for (item in candidates) {
            probePool.execute {
                if (isCancelled()) return@execute
                val outcome = probeStreamSpeed(item.url, item.referer, timeoutMs)
                if (!isCancelled()) {
                    onResult(item, outcome)
                }
            }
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
        referer: String,
        publicBaseUrl: String
    ): FilteredM3u8Result {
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
            val effectiveBase = publicBaseUrl.ifBlank { getBaseUrl() }
            return "$effectiveBase/proxy/$route?url=$encUrl&adFilter=${if (adFilter) "1" else "0"}$refPart"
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
            return FilteredM3u8Result(out.joinToString("\n") + "\n", AdFilterStats(0, 0, 0), emptyList())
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
        val keptSegUrls = mutableListOf<String>()
        out.addAll(preamble)
        kept.forEachIndexed { bIdx, b ->
            b.segs.forEachIndexed { sIdx, s ->
                for (h in s.headers) {
                    if (bIdx == 0 && sIdx == 0 && h.startsWith("#EXT-X-DISCONTINUITY")) continue
                    out.add(h)
                }
                keptSegUrls.add(s.absUrl)
                out.add(wrap(s.absUrl, "ts"))
            }
        }
        out.addAll(trailer)
        return FilteredM3u8Result(
            out.joinToString("\n") + "\n",
            AdFilterStats(removedSegs, segments.size, removedDur.roundToInt()),
            keptSegUrls
        )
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

    private fun writeHeaders(
        output: OutputStream,
        code: Int,
        reason: String,
        contentType: String,
        contentLength: Long,
        keepAlive: Boolean = false
    ) {
        try {
            val canKeep = keepAlive && contentLength >= 0L
            val header = buildString {
                append("HTTP/1.1 $code $reason\r\n")
                append("Content-Type: $contentType\r\n")
                append("Access-Control-Allow-Origin: *\r\n")
                append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                append("Access-Control-Allow-Headers: *\r\n")
                if (contentLength >= 0) append("Content-Length: $contentLength\r\n")
                append("Connection: ${if (canKeep) "keep-alive" else "close"}\r\n\r\n")
            }
            output.write(header.toByteArray(Charsets.UTF_8))
        } catch (_: Exception) {
            // ignore broken pipe
        }
    }

    private fun writeText(
        output: OutputStream,
        code: Int,
        reason: String,
        body: String,
        keepAlive: Boolean = false
    ) {
        try {
            val bytes = body.toByteArray(Charsets.UTF_8)
            writeHeaders(output, code, reason, "text/plain; charset=utf-8", bytes.size.toLong(), keepAlive = keepAlive)
            output.write(bytes)
            output.flush()
        } catch (_: Exception) {
            // ignore broken pipe
        }
    }
}

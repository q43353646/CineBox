package com.q43353646.cinebox.tv

import android.app.ActivityManager
import android.content.Context
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.LinkedHashMap
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlin.math.abs
import kotlin.math.min

/**
 * TV 端纯直连 IPv4 优先 OkHttp 单例（对标手机端抗卡顿网络配置）
 */
object TvOkHttp {
    const val DEFAULT_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    val edgeDns = TvDohEdgeDns()

    private fun buildClient(connectSec: Long, readSec: Long): OkHttpClient {
        val trustAll = arrayOf<TrustManager>(object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
        })
        val sslContext = SSLContext.getInstance("TLS").apply {
            init(null, trustAll, SecureRandom())
        }
        val dispatcher = Dispatcher().apply {
            maxRequests = 96
            maxRequestsPerHost = 16
        }
        return OkHttpClient.Builder()
            .dns(edgeDns)
            .dispatcher(dispatcher)
            .connectionPool(ConnectionPool(24, 5, TimeUnit.MINUTES))
            .sslSocketFactory(sslContext.socketFactory, trustAll[0] as X509TrustManager)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(connectSec, TimeUnit.SECONDS)
            .readTimeout(readSec, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .retryOnConnectionFailure(true)
            .build()
    }

    val mediaClient: OkHttpClient by lazy { buildClient(connectSec = 8, readSec = 25) }
    val apiClient: OkHttpClient by lazy { buildClient(connectSec = 6, readSec = 10) }
}

data class TvMemoryProfile(
    val memoryClassMb: Int,
    val lowRamMode: Boolean,
    val ramCacheMaxBytes: Long,
    val diskCacheMaxBytes: Long,
    val prefetchConcurrency: Int,
    val prefetchAhead: Int
)

fun resolveTvMemoryProfile(memoryClassMb: Int): TvMemoryProfile {
    return if (memoryClassMb in 1..191) {
        TvMemoryProfile(
            memoryClassMb = memoryClassMb,
            lowRamMode = true,
            ramCacheMaxBytes = 8L * 1024L * 1024L,
            diskCacheMaxBytes = 40L * 1024L * 1024L,
            prefetchConcurrency = 2,
            prefetchAhead = 3
        )
    } else {
        TvMemoryProfile(
            memoryClassMb = memoryClassMb.coerceAtLeast(192),
            lowRamMode = false,
            ramCacheMaxBytes = 32L * 1024L * 1024L,
            diskCacheMaxBytes = 80L * 1024L * 1024L,
            prefetchConcurrency = 4,
            prefetchAhead = 6
        )
    }
}

data class TvRuntimeStreamStats(
    val recentKbps: Double,
    val lastHost: String,
    val sampleSeq: Long,
    val lastUpdatedAt: Long
)

data class TvAdFilterStats(
    val removedSegments: Int,
    val totalSegments: Int,
    val removedDurationSec: Int
)

private data class TvStreamHeaders(
    val referer: String,
    val userAgent: String,
    val cookie: String
)

private data class TvCachedSegment(
    val data: ByteArray,
    val contentType: String,
    val code: Int
)

private data class TvDiskEntry(
    val file: File,
    val sizeBytes: Long,
    val contentType: String
)

private data class TvCachedRangeChunk(
    val start: Long,
    val end: Long,
    val totalLength: Long,
    val contentType: String,
    val data: ByteArray
)

private class TvInflightSlot {
    val latch = CountDownLatch(1)
    @Volatile
    var result: TvCachedSegment? = null

    fun complete(seg: TvCachedSegment?) {
        result = seg
        latch.countDown()
    }

    fun awaitResult(): TvCachedSegment? {
        latch.await(24, TimeUnit.SECONDS)
        return result
    }
}

/**
 * TV 端本地 127.0.0.1 HTTP/1.1 抗卡顿流媒体代理：
 * - 自适应低内存盒子 OOM 防护（<192MB 切 8MB RAM + 16MB 磁盘环缓存 + 2 路预取；>=192MB 用 32MB RAM LRU + 4 路 6 片预取）
 * - Cache-MISS 零首包延迟流式直通 + 边播边写缓存
 * - HLS #EXT-X-DISCONTINUITY 广告剥离 + MP4 1MB Range 预取 + 完整 Referer/UA/Cookie 透传
 */
object TvStreamProxyServer {
    private const val MAX_SINGLE_SEGMENT_BYTES = 12L * 1024L * 1024L
    private const val MP4_CHUNK_BYTES = 1024L * 1024L
    private const val MP4_CACHE_MAX_BYTES = 12L * 1024L * 1024L
    private const val THROTTLE_COOLDOWN_MS = 120_000L

    private val adUrlRegex = Regex("""(/ad/|/ads/|/advert|/commercial|/promo/|guanggao|ad_ts|_ad\.ts)""", RegexOption.IGNORE_CASE)
    private val rangeHeaderRegex = Regex("""^bytes=(\d+)-(\d*)$""", RegexOption.IGNORE_CASE)
    private val contentRangeRegex = Regex("""^bytes\s+(\d+)-(\d+)/(\d+|\*)$""", RegexOption.IGNORE_CASE)

    private val clientPool = Executors.newCachedThreadPool()
    private val prefetchPool = Executors.newFixedThreadPool(4)

    @Volatile
    var memoryProfile: TvMemoryProfile = resolveTvMemoryProfile(256)
        private set

    @Volatile
    private var diskRingDir: File? = null

    private val headerLock = Any()
    private val headerSessions = object : LinkedHashMap<String, TvStreamHeaders>(32, 0.75f, true) {}
    private val headerSeq = AtomicLong(1L)

    // 内存分片缓存
    private val cacheLock = Any()
    private val ramCache = object : LinkedHashMap<String, TvCachedSegment>(48, 0.75f, true) {}
    private var ramCacheBytes = 0L

    // 磁盘环形缓存（低配 40 MB / 标准 80 MB，冷启动自洁、支持暂停偷缓冲与拖拽零重下）
    private val diskLock = Any()
    private val diskCache = object : LinkedHashMap<String, TvDiskEntry>(64, 0.75f, true) {}
    private var diskCacheBytes = 0L

    private val inflightSlots = ConcurrentHashMap<String, TvInflightSlot>()
    private val rangePartPool = Executors.newCachedThreadPool()
    private val pauseStealPool = Executors.newFixedThreadPool(2)
    private val hostRangeSupport = ConcurrentHashMap<String, Boolean>()
    private val hostLargeTsObserved = ConcurrentHashMap.newKeySet<String>()
    private val hostActiveConns = ConcurrentHashMap<String, AtomicInteger>()
    @Volatile
    private var pauseStealEnabled = false
    @Volatile
    private var lastAccessedIdx = 0
    @Volatile
    private var lastActiveSid = ""
    private val pauseStealErrorStreak = AtomicInteger(0)
    private val pauseStealFetchedCount = AtomicInteger(0)

    // MP4 1MB Range 缓存
    private val mp4Lock = Any()
    private val mp4Cache = object : LinkedHashMap<String, TvCachedRangeChunk>(16, 0.75f, true) {}
    private var mp4CacheBytes = 0L
    private val mp4Inflight = ConcurrentHashMap.newKeySet<String>()

    private val playlistSessionId = AtomicInteger(0)
    @Volatile
    private var activePlaylistSegments: List<String> = emptyList()
    private val urlToSegmentIndex = ConcurrentHashMap<String, Int>()
    private val hostBackoffUntil = ConcurrentHashMap<String, Long>()
    private val hostErrors = ConcurrentHashMap<String, AtomicInteger>()
    private val activePrefetchCount = AtomicInteger(0)
    private val adStatsMap = ConcurrentHashMap<String, TvAdFilterStats>()

    @Volatile
    private var recentKbps: Double = 0.0
    @Volatile
    private var lastHost: String = ""
    @Volatile
    private var lastMeasuredAt: Long = 0L
    private val sampleSeq = AtomicLong(0L)

    @Volatile
    private var serverSocket: ServerSocket? = null
    @Volatile
    var port: Int = 0
        private set

    fun configureForContext(context: Context) {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memClass = try {
            am?.memoryClass ?: 256
        } catch (_: Exception) {
            256
        }
        configureForMemoryClass(memClass, context.cacheDir)
    }

    fun configureForMemoryClass(memoryClassMb: Int, cacheDir: File?) {
        val profile = resolveTvMemoryProfile(memoryClassMb)
        memoryProfile = profile
        if (profile.diskCacheMaxBytes > 0L && cacheDir != null) {
            val dir = File(cacheDir, "ts_ring")
            if (!dir.exists()) dir.mkdirs()
            // 冷启动清扫历史异常退出残留分片
            dir.listFiles()?.forEach { f ->
                if (f.isFile && f.name.endsWith(".ts")) {
                    try { f.delete() } catch (_: Exception) {}
                }
            }
            diskRingDir = dir
        } else {
            diskRingDir = null
        }
    }

    fun setPausedStealMode(paused: Boolean) {
        if (!paused) {
            pauseStealEnabled = false
            return
        }
        if (activePlaylistSegments.isEmpty()) return
        pauseStealEnabled = true
        pauseStealErrorStreak.set(0)
        pauseStealFetchedCount.set(0)
        schedulePauseStealBurst()
    }

    private fun tryAcquireHostSlots(host: String, count: Int): Boolean {
        if (host.isEmpty()) return true
        val counter = hostActiveConns.getOrPut(host) { AtomicInteger(0) }
        while (true) {
            val cur = counter.get()
            if (cur + count > 6) return false
            if (counter.compareAndSet(cur, cur + count)) return true
        }
    }

    private fun releaseHostSlots(host: String, count: Int) {
        if (host.isEmpty()) return
        val counter = hostActiveConns[host] ?: return
        counter.addAndGet(-count)
        if (counter.get() < 0) counter.set(0)
    }

    private fun schedulePauseStealBurst() {
        val mySession = playlistSessionId.get()
        val segs = activePlaylistSegments
        if (segs.isEmpty()) return
        val headers = getHeaders(lastActiveSid)
        val startIdx = lastAccessedIdx.coerceAtLeast(0)
        val endIdx = min(segs.lastIndex, startIdx + 24)
        val diskLimit = memoryProfile.diskCacheMaxBytes

        for (worker in 0 until 2) {
            pauseStealPool.execute {
                for (i in (startIdx + 1 + worker)..endIdx step 2) {
                    if (!pauseStealEnabled || mySession != playlistSessionId.get()) return@execute
                    if (pauseStealErrorStreak.get() >= 3 || pauseStealFetchedCount.get() >= 24) {
                        pauseStealEnabled = false
                        return@execute
                    }
                    if (diskLimit > 0L && diskCacheBytes >= (diskLimit * 92L) / 100L) {
                        pauseStealEnabled = false
                        return@execute
                    }
                    val segUrl = segs.getOrNull(i) ?: break
                    val host = TvProtocolUtils.extractMediaHost(segUrl)
                    if (isHostThrottled(host)) continue
                    if (getSegmentCache(segUrl) != null) continue
                    val slot = TvInflightSlot()
                    if (inflightSlots.putIfAbsent(segUrl, slot) != null) continue
                    try {
                        val seg = fetchPrefetchSegment(segUrl, headers, host)
                        if (seg != null && mySession == playlistSessionId.get()) {
                            putSegmentCache(segUrl, seg)
                            pauseStealErrorStreak.set(0)
                            pauseStealFetchedCount.incrementAndGet()
                        } else if (seg == null && pauseStealErrorStreak.incrementAndGet() >= 3) {
                            pauseStealEnabled = false
                        }
                        slot.complete(seg)
                    } catch (_: Exception) {
                        slot.complete(null)
                        if (pauseStealErrorStreak.incrementAndGet() >= 3) pauseStealEnabled = false
                    } finally {
                        inflightSlots.remove(segUrl)
                    }
                }
            }
        }
    }

    @Synchronized
    fun ensureStarted(context: Context? = null): Int {
        if (context != null) {
            configureForContext(context)
        }
        if (port > 0 && serverSocket != null && !serverSocket!!.isClosed) {
            return port
        }
        val ss = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        port = ss.localPort
        clientPool.execute {
            while (!ss.isClosed) {
                try {
                    val sock = ss.accept()
                    clientPool.execute { handleSocket(sock) }
                } catch (_: Exception) {
                    if (ss.isClosed) break
                }
            }
        }
        return port
    }

    fun registerHeaders(referer: String, userAgent: String, cookie: String): String {
        val sid = "h${headerSeq.getAndIncrement()}"
        synchronized(headerLock) {
            headerSessions[sid] = TvStreamHeaders(referer.trim(), userAgent.trim(), cookie.trim())
            while (headerSessions.size > 40) {
                val oldest = headerSessions.entries.iterator().next().key
                headerSessions.remove(oldest)
            }
        }
        return sid
    }

    private fun getHeaders(sid: String): TvStreamHeaders {
        if (sid.isEmpty()) return TvStreamHeaders("", "", "")
        synchronized(headerLock) {
            return headerSessions[sid] ?: TvStreamHeaders("", "", "")
        }
    }

    fun buildPlayUrl(
        rawUrl: String,
        referer: String = "",
        userAgent: String = "",
        cookie: String = "",
        adFilter: Boolean = true
    ): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty() || port <= 0) return trimmed
        if (trimmed.startsWith("http://127.0.0.1:$port/")) return trimmed
        val sid = registerHeaders(referer, userAgent, cookie)
        val encUrl = URLEncoder.encode(trimmed, "UTF-8")
        val lower = trimmed.lowercase(Locale.US)
        val isHls = lower.contains(".m3u8") || lower.contains("m3u8")
        return if (isHls) {
            "http://127.0.0.1:$port/proxy/index.m3u8?url=$encUrl&sid=$sid&ad=${if (adFilter) "1" else "0"}"
        } else {
            "http://127.0.0.1:$port/proxy/media?url=$encUrl&sid=$sid"
        }
    }

    fun getRuntimeStreamStats(): TvRuntimeStreamStats {
        return TvRuntimeStreamStats(recentKbps, lastHost, sampleSeq.get(), lastMeasuredAt)
    }

    fun getAdStats(rawUrl: String): TvAdFilterStats? = adStatsMap[rawUrl]

    fun clearSessionCaches() {
        playlistSessionId.incrementAndGet()
        pauseStealEnabled = false
        pauseStealErrorStreak.set(0)
        pauseStealFetchedCount.set(0)
        lastAccessedIdx = 0
        activePlaylistSegments = emptyList()
        urlToSegmentIndex.clear()
        synchronized(cacheLock) {
            ramCache.clear()
            ramCacheBytes = 0L
        }
        synchronized(diskLock) {
            for (entry in diskCache.values) {
                try { entry.file.delete() } catch (_: Exception) {}
            }
            diskCache.clear()
            diskCacheBytes = 0L
        }
        diskRingDir?.listFiles()?.forEach { f ->
            if (f.isFile && f.name.endsWith(".ts")) {
                try { f.delete() } catch (_: Exception) {}
            }
        }
        synchronized(mp4Lock) {
            mp4Cache.clear()
            mp4CacheBytes = 0L
        }
        recentKbps = 0.0
    }

    private fun recordThroughput(url: String, bytes: Long, elapsedMs: Long) {
        if (bytes < 16 * 1024 || elapsedMs <= 0L) return
        val secs = (elapsedMs / 1000.0).coerceAtLeast(0.015)
        val kbps = (bytes / 1024.0) / secs
        if (!kbps.isFinite() || kbps <= 0.0) return
        val prev = recentKbps
        recentKbps = if (prev > 0.0) prev * 0.45 + kbps * 0.55 else kbps
        lastHost = TvProtocolUtils.extractMediaHost(url)
        lastMeasuredAt = System.currentTimeMillis()
        sampleSeq.incrementAndGet()
    }

    private fun putSegmentCache(url: String, seg: TvCachedSegment) {
        if (seg.code != 200 || seg.data.isEmpty() || seg.data.size > MAX_SINGLE_SEGMENT_BYTES) return
        val profile = memoryProfile
        if (profile.diskCacheMaxBytes > 0L && diskRingDir != null) {
            putDiskSegment(url, seg, profile.diskCacheMaxBytes)
        }
        synchronized(cacheLock) {
            ramCache.remove(url)?.let { ramCacheBytes -= it.data.size }
            ramCache[url] = seg
            ramCacheBytes += seg.data.size
            val iter = ramCache.entries.iterator()
            while (ramCacheBytes > profile.ramCacheMaxBytes && iter.hasNext()) {
                val removed = iter.next().value
                ramCacheBytes -= removed.data.size
                iter.remove()
            }
        }
    }

    private fun getSegmentCache(url: String): TvCachedSegment? {
        synchronized(cacheLock) {
            ramCache[url]?.let { return it }
        }
        if (memoryProfile.diskCacheMaxBytes > 0L) {
            val diskEntry = synchronized(diskLock) { diskCache[url] }
            if (diskEntry != null && diskEntry.file.exists()) {
                try {
                    val bytes = diskEntry.file.readBytes()
                    if (bytes.isNotEmpty()) {
                        return TvCachedSegment(bytes, diskEntry.contentType, 200)
                    }
                } catch (_: Exception) {
                    // ignore corrupt disk entry
                }
            }
        }
        return null
    }

    private fun putDiskSegment(url: String, seg: TvCachedSegment, maxBytes: Long) {
        val dir = diskRingDir ?: return
        if (maxBytes <= 0L) return
        val hash = sha1Hex(url)
        val file = File(dir, "$hash.ts")
        try {
            file.writeBytes(seg.data)
            synchronized(diskLock) {
                diskCache.remove(url)?.let {
                    diskCacheBytes -= it.sizeBytes
                    if (it.file != file) it.file.delete()
                }
                diskCache[url] = TvDiskEntry(file, seg.data.size.toLong(), seg.contentType)
                diskCacheBytes += seg.data.size.toLong()
                val iter = diskCache.entries.iterator()
                while (diskCacheBytes > maxBytes && iter.hasNext()) {
                    val oldest = iter.next().value
                    diskCacheBytes -= oldest.sizeBytes
                    try { oldest.file.delete() } catch (_: Exception) {}
                    iter.remove()
                }
            }
        } catch (_: Exception) {
            // ignore disk write error
        }
    }

    private fun sha1Hex(text: String): String {
        val md = MessageDigest.getInstance("SHA-1")
        val digest = md.digest(text.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            sb.append(String.format(Locale.US, "%02x", b))
        }
        return sb.toString()
    }

    private fun handleSocket(socket: Socket) {
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = 25_000
            val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
            val output = socket.getOutputStream()

            while (!socket.isClosed) {
                val requestLine = try {
                    reader.readLine()
                } catch (_: SocketTimeoutException) {
                    break
                } ?: break
                if (requestLine.isBlank()) continue

                val headers = mutableMapOf<String, String>()
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        headers[line.substring(0, colon).trim().lowercase(Locale.US)] =
                            line.substring(colon + 1).trim()
                    }
                }

                val parts = requestLine.split(" ")
                if (parts.size < 2) break
                val method = parts[0].uppercase(Locale.US)
                val fullPath = parts[1]
                val qIdx = fullPath.indexOf('?')
                val path = if (qIdx >= 0) fullPath.substring(0, qIdx) else fullPath
                val query = if (qIdx >= 0) parseQuery(fullPath.substring(qIdx + 1)) else emptyMap()
                val keepAlive = headers["connection"]?.lowercase(Locale.US) != "close"

                val handledKeepAlive = when (path) {
                    "/proxy/m3u8", "/proxy/index.m3u8" -> handleM3u8(query, output, keepAlive)
                    "/proxy/ts" -> handleTs(query, method, output, keepAlive)
                    "/proxy/key" -> handleKey(query, output, keepAlive)
                    "/proxy/media" -> handleMedia(query, headers["range"], method, output, keepAlive)
                    else -> {
                        writeSimpleResponse(output, 404, "text/plain", "Not Found".toByteArray(), keepAlive)
                        keepAlive
                    }
                }
                if (!handledKeepAlive) break
            }
        } catch (_: Exception) {
            // client disconnected
        } finally {
            try { socket.close() } catch (_: Exception) {}
        }
    }

    private fun buildUpstreamRequest(
        url: String,
        streamHeaders: TvStreamHeaders,
        rangeHeader: String? = null,
        isHead: Boolean = false
    ): Request {
        val ua = streamHeaders.userAgent.ifBlank { TvOkHttp.DEFAULT_UA }
        val builder = Request.Builder()
            .url(url)
            .header("User-Agent", ua)
            .header("Accept", "*/*")
        if (streamHeaders.referer.isNotBlank()) {
            builder.header("Referer", streamHeaders.referer)
        }
        if (streamHeaders.cookie.isNotBlank()) {
            builder.header("Cookie", streamHeaders.cookie)
        }
        if (!rangeHeader.isNullOrBlank()) {
            builder.header("Range", rangeHeader)
        }
        if (isHead) builder.head() else builder.get()
        return builder.build()
    }

    private fun handleM3u8(query: Map<String, String>, output: OutputStream, keepAlive: Boolean): Boolean {
        val rawUrl = query["url"].orEmpty()
        val sid = query["sid"].orEmpty()
        val adFilter = query["ad"] != "0"
        if (rawUrl.isBlank()) {
            writeSimpleResponse(output, 400, "text/plain", "Missing url".toByteArray(), keepAlive)
            return keepAlive
        }
        val streamHeaders = getHeaders(sid)
        try {
            val req = buildUpstreamRequest(rawUrl, streamHeaders)
            TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    writeSimpleResponse(output, resp.code, "text/plain", "Upstream ${resp.code}".toByteArray(), keepAlive)
                    return keepAlive
                }
                val finalUrl = resp.request.url.toString()
                val rawText = resp.body?.string().orEmpty()
                if (!rawText.contains("#EXTM3U")) {
                    val bytes = rawText.toByteArray(Charsets.UTF_8)
                    val ct = resp.header("Content-Type") ?: "application/vnd.apple.mpegurl"
                    writeSimpleResponse(output, 200, ct, bytes, keepAlive)
                    return keepAlive
                }

                val rewritten = rewriteAndFilterM3u8(rawText, finalUrl, sid, adFilter)
                if (rewritten.stats.totalSegments > 0) {
                    adStatsMap[rawUrl] = rewritten.stats
                }
                if (rewritten.segmentUrls.isNotEmpty()) {
                    val nextSession = playlistSessionId.incrementAndGet()
                    activePlaylistSegments = rewritten.segmentUrls
                    urlToSegmentIndex.clear()
                    rewritten.segmentUrls.forEachIndexed { idx, segUrl ->
                        urlToSegmentIndex[segUrl] = idx
                    }
                    schedulePrefetchFrom(0, sid, nextSession)
                }
                val outBytes = rewritten.content.toByteArray(Charsets.UTF_8)
                writeSimpleResponse(output, 200, "application/vnd.apple.mpegurl; charset=utf-8", outBytes, keepAlive)
                return keepAlive
            }
        } catch (e: Exception) {
            writeSimpleResponse(output, 502, "text/plain", "M3U8 error: ${e.message}".toByteArray(), keepAlive)
            return keepAlive
        }
    }

    private fun handleTs(
        query: Map<String, String>,
        method: String,
        output: OutputStream,
        keepAlive: Boolean
    ): Boolean {
        val rawUrl = query["url"].orEmpty()
        val sid = query["sid"].orEmpty()
        if (rawUrl.isBlank()) {
            writeSimpleResponse(output, 400, "text/plain", "Missing url".toByteArray(), keepAlive)
            return keepAlive
        }
        val streamHeaders = getHeaders(sid)

        val segIdx = urlToSegmentIndex[rawUrl]
        if (segIdx != null) {
            schedulePrefetchFrom(segIdx + 1, sid, playlistSessionId.get())
        }

        // 1. Cache HIT（内存或低配磁盘环）
        val cached = getSegmentCache(rawUrl)
        if (cached != null) {
            if (method == "HEAD") {
                writeHeadResponse(output, 200, cached.contentType, cached.data.size.toLong(), keepAlive)
            } else {
                writeSimpleResponse(output, 200, cached.contentType, cached.data, keepAlive)
            }
            return keepAlive
        }

        // 2. 在途预取合流
        val inflight = inflightSlots[rawUrl]
        if (inflight != null) {
            val awaited = inflight.awaitResult()
            if (awaited != null) {
                writeSimpleResponse(output, 200, awaited.contentType, awaited.data, keepAlive)
                return keepAlive
            }
        }

        // 3. Cache-MISS 零首包延迟流式直通（边吐给 ExoPlayer 边写缓存）
        val t0 = System.currentTimeMillis()
        try {
            val req = buildUpstreamRequest(rawUrl, streamHeaders, isHead = (method == "HEAD"))
            TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                val code = resp.code
                val host = TvProtocolUtils.extractMediaHost(rawUrl)
                if (code == 429 || code == 503) {
                    markHostThrottled(host)
                }
                val ct = resp.header("Content-Type") ?: "video/mp2t"
                val contentLen = resp.body?.contentLength() ?: -1L
                if (!resp.isSuccessful) {
                    val errBytes = "Upstream $code".toByteArray()
                    writeSimpleResponse(output, code, "text/plain", errBytes, keepAlive)
                    return keepAlive
                }
                if (method == "HEAD") {
                    writeHeadResponse(output, 200, ct, contentLen, keepAlive)
                    return keepAlive
                }
                val bodyStream = resp.body?.byteStream()
                if (bodyStream == null) {
                    writeSimpleResponse(output, 502, "text/plain", "Empty body".toByteArray(), keepAlive)
                    return keepAlive
                }

                if (contentLen > 0) {
                    val header = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: $ct\r\n" +
                        "Content-Length: $contentLen\r\n" +
                        "Connection: ${if (keepAlive) "keep-alive" else "close"}\r\n\r\n"
                    output.write(header.toByteArray(Charsets.ISO_8859_1))
                    val cacheBuf = if (contentLen <= MAX_SINGLE_SEGMENT_BYTES) {
                        ByteArrayOutputStream(contentLen.toInt())
                    } else null
                    val buf = ByteArray(16 * 1024)
                    var total = 0L
                    while (true) {
                        val n = bodyStream.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        cacheBuf?.write(buf, 0, n)
                        total += n
                    }
                    output.flush()
                    recordThroughput(rawUrl, total, System.currentTimeMillis() - t0)
                    clearHostErrors(host)
                    if (cacheBuf != null && total == contentLen) {
                        putSegmentCache(rawUrl, TvCachedSegment(cacheBuf.toByteArray(), ct, 200))
                    }
                    return keepAlive
                } else {
                    // 未知长度：HTTP/1.1 close 流式直通
                    val header = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: $ct\r\n" +
                        "Connection: close\r\n\r\n"
                    output.write(header.toByteArray(Charsets.ISO_8859_1))
                    val cacheBuf = ByteArrayOutputStream(64 * 1024)
                    var cacheOverflow = false
                    val buf = ByteArray(16 * 1024)
                    var total = 0L
                    while (true) {
                        val n = bodyStream.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        total += n
                        if (!cacheOverflow) {
                            if (cacheBuf.size() + n <= MAX_SINGLE_SEGMENT_BYTES) {
                                cacheBuf.write(buf, 0, n)
                            } else {
                                cacheOverflow = true
                            }
                        }
                    }
                    output.flush()
                    recordThroughput(rawUrl, total, System.currentTimeMillis() - t0)
                    clearHostErrors(host)
                    if (!cacheOverflow && total > 0L) {
                        putSegmentCache(rawUrl, TvCachedSegment(cacheBuf.toByteArray(), ct, 200))
                    }
                    return false
                }
            }
        } catch (e: Exception) {
            val host = TvProtocolUtils.extractMediaHost(rawUrl)
            recordHostError(host)
            writeSimpleResponse(output, 502, "text/plain", "TS error: ${e.message}".toByteArray(), false)
            return false
        }
    }

    private fun handleKey(query: Map<String, String>, output: OutputStream, keepAlive: Boolean): Boolean {
        val rawUrl = query["url"].orEmpty()
        val sid = query["sid"].orEmpty()
        if (rawUrl.isBlank()) {
            writeSimpleResponse(output, 400, "text/plain", "Missing url".toByteArray(), keepAlive)
            return keepAlive
        }
        try {
            val req = buildUpstreamRequest(rawUrl, getHeaders(sid))
            TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                val bytes = resp.body?.bytes() ?: ByteArray(0)
                val ct = resp.header("Content-Type") ?: "application/octet-stream"
                writeSimpleResponse(output, resp.code, ct, bytes, keepAlive)
                return keepAlive
            }
        } catch (e: Exception) {
            writeSimpleResponse(output, 502, "text/plain", "Key error: ${e.message}".toByteArray(), keepAlive)
            return keepAlive
        }
    }

    private fun handleMedia(
        query: Map<String, String>,
        rangeHeader: String?,
        method: String,
        output: OutputStream,
        keepAlive: Boolean
    ): Boolean {
        val rawUrl = query["url"].orEmpty()
        val sid = query["sid"].orEmpty()
        if (rawUrl.isBlank()) {
            writeSimpleResponse(output, 400, "text/plain", "Missing url".toByteArray(), keepAlive)
            return keepAlive
        }
        val streamHeaders = getHeaders(sid)

        // 检查 MP4 1MB Range 块缓存命中
        if (method == "GET" && !rangeHeader.isNullOrBlank()) {
            val m = rangeHeaderRegex.matchEntire(rangeHeader.trim())
            if (m != null) {
                val reqStart = m.groupValues[1].toLongOrNull() ?: 0L
                val reqEnd = m.groupValues[2].toLongOrNull()
                val chunkIdx = reqStart / MP4_CHUNK_BYTES
                val hit = synchronized(mp4Lock) { mp4Cache["$rawUrl#$chunkIdx"] }
                if (hit != null && reqStart >= hit.start && reqStart <= hit.end) {
                    val sliceEnd = if (reqEnd != null) min(reqEnd, hit.end) else hit.end
                    val offset = (reqStart - hit.start).toInt()
                    val length = (sliceEnd - reqStart + 1).toInt().coerceAtLeast(0)
                    if (offset >= 0 && offset + length <= hit.data.size) {
                        val header = "HTTP/1.1 206 Partial Content\r\n" +
                            "Content-Type: ${hit.contentType}\r\n" +
                            "Accept-Ranges: bytes\r\n" +
                            "Content-Range: bytes $reqStart-$sliceEnd/${hit.totalLength}\r\n" +
                            "Content-Length: $length\r\n" +
                            "Connection: ${if (keepAlive) "keep-alive" else "close"}\r\n\r\n"
                        output.write(header.toByteArray(Charsets.ISO_8859_1))
                        output.write(hit.data, offset, length)
                        output.flush()
                        scheduleMp4Prefetch(rawUrl, sid, chunkIdx + 1, hit.totalLength)
                        return keepAlive
                    }
                }
            }
        }

        val t0 = System.currentTimeMillis()
        try {
            val req = buildUpstreamRequest(rawUrl, streamHeaders, rangeHeader, isHead = (method == "HEAD"))
            TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                val code = resp.code
                val ct = resp.header("Content-Type") ?: "video/mp4"
                val contentRange = resp.header("Content-Range")
                val acceptRanges = resp.header("Accept-Ranges") ?: "bytes"
                val contentLen = resp.body?.contentLength() ?: -1L
                val statusText = if (code == 206) "Partial Content" else if (code == 200) "OK" else "Error"

                val sb = StringBuilder()
                sb.append("HTTP/1.1 ").append(code).append(' ').append(statusText).append("\r\n")
                sb.append("Content-Type: ").append(ct).append("\r\n")
                sb.append("Accept-Ranges: ").append(acceptRanges).append("\r\n")
                if (!contentRange.isNullOrBlank()) {
                    sb.append("Content-Range: ").append(contentRange).append("\r\n")
                }
                val canKeepAlive = keepAlive && contentLen >= 0
                if (contentLen >= 0) {
                    sb.append("Content-Length: ").append(contentLen).append("\r\n")
                }
                sb.append("Connection: ").append(if (canKeepAlive) "keep-alive" else "close").append("\r\n\r\n")
                output.write(sb.toString().toByteArray(Charsets.ISO_8859_1))

                if (method == "HEAD") {
                    output.flush()
                    return canKeepAlive
                }

                // 若上游支持 Range，异步预取后续 1MB 块
                if (!contentRange.isNullOrBlank()) {
                    val crm = contentRangeRegex.matchEntire(contentRange.trim())
                    if (crm != null) {
                        val rangeStart = crm.groupValues[1].toLongOrNull() ?: 0L
                        val totalLen = crm.groupValues[3].toLongOrNull() ?: 0L
                        if (totalLen > MP4_CHUNK_BYTES) {
                            val nextIdx = (rangeStart / MP4_CHUNK_BYTES) + 1
                            scheduleMp4Prefetch(rawUrl, sid, nextIdx, totalLen)
                        }
                    }
                }

                val bodyStream = resp.body?.byteStream()
                if (bodyStream != null) {
                    val buf = ByteArray(16 * 1024)
                    var total = 0L
                    while (true) {
                        val n = bodyStream.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        total += n
                    }
                    output.flush()
                    recordThroughput(rawUrl, total, System.currentTimeMillis() - t0)
                }
                return canKeepAlive
            }
        } catch (e: Exception) {
            writeSimpleResponse(output, 502, "text/plain", "Media error: ${e.message}".toByteArray(), false)
            return false
        }
    }

    private fun scheduleMp4Prefetch(rawUrl: String, sid: String, startChunkIdx: Long, totalLength: Long) {
        val count = if (memoryProfile.lowRamMode) 1 else 2
        val headers = getHeaders(sid)
        for (offset in 0 until count) {
            val idx = startChunkIdx + offset
            val start = idx * MP4_CHUNK_BYTES
            if (start >= totalLength) break
            val end = min(start + MP4_CHUNK_BYTES - 1, totalLength - 1)
            val key = "$rawUrl#$idx"
            val alreadyCached = synchronized(mp4Lock) { mp4Cache.containsKey(key) }
            if (alreadyCached) continue
            if (!mp4Inflight.add(key)) continue
            prefetchPool.execute {
                try {
                    val req = buildUpstreamRequest(rawUrl, headers, "bytes=$start-$end")
                    val t0 = System.currentTimeMillis()
                    TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                        if (resp.code == 206 || resp.code == 200) {
                            val data = resp.body?.bytes() ?: return@use
                            if (data.isNotEmpty() && data.size <= MP4_CHUNK_BYTES + 4096) {
                                val ct = resp.header("Content-Type") ?: "video/mp4"
                                recordThroughput(rawUrl, data.size.toLong(), System.currentTimeMillis() - t0)
                                synchronized(mp4Lock) {
                                    mp4Cache.remove(key)?.let { mp4CacheBytes -= it.data.size }
                                    mp4Cache[key] = TvCachedRangeChunk(start, start + data.size - 1, totalLength, ct, data)
                                    mp4CacheBytes += data.size
                                    val it = mp4Cache.entries.iterator()
                                    while (mp4CacheBytes > MP4_CACHE_MAX_BYTES && it.hasNext()) {
                                        mp4CacheBytes -= it.next().value.data.size
                                        it.remove()
                                    }
                                }
                            }
                        }
                    }
                } catch (_: Exception) {
                    // ignore prefetch failure
                } finally {
                    mp4Inflight.remove(key)
                }
            }
        }
    }

    private fun tryFetchLargeSegmentRanged(segUrl: String, headers: TvStreamHeaders, host: String): TvCachedSegment? {
        if (host.isEmpty() || hostRangeSupport[host] == false || host !in hostLargeTsObserved || isHostThrottled(host)) {
            return null
        }
        var totalLen = 0L
        var ct = "video/mp2t"
        try {
            val headReq = buildUpstreamRequest(segUrl, headers, isHead = true)
            TvOkHttp.mediaClient.newCall(headReq).execute().use { resp ->
                if (!resp.isSuccessful) return null
                if (resp.header("Accept-Ranges").orEmpty().equals("none", ignoreCase = true)) {
                    hostRangeSupport[host] = false
                    return null
                }
                totalLen = resp.header("Content-Length")?.toLongOrNull() ?: 0L
                ct = resp.header("Content-Type") ?: "video/mp2t"
            }
        } catch (_: Exception) {
            return null
        }
        if (totalLen < 2L * 1024L * 1024L || totalLen > MAX_SINGLE_SEGMENT_BYTES) return null
        val parts = if (totalLen >= 4L * 1024L * 1024L) 3 else 2
        if (!tryAcquireHostSlots(host, parts)) return null

        val t0 = System.currentTimeMillis()
        return try {
            val partSize = (totalLen + parts - 1L) / parts
            val ranges = (0 until parts).mapNotNull { i ->
                val s = i * partSize
                val e = min(totalLen - 1L, (i + 1) * partSize - 1L)
                if (s <= e) s to e else null
            }
            if (ranges.size < 2) return null

            fun fetchPart(range: Pair<Long, Long>): Pair<Int, ByteArray?> {
                val req = buildUpstreamRequest(segUrl, headers, "bytes=${range.first}-${range.second}")
                TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                    val code = resp.code
                    if (code == 429 || code == 503) {
                        markHostThrottled(host)
                        hostRangeSupport[host] = false
                        return code to null
                    }
                    return code to resp.body?.bytes()
                }
            }

            val (firstCode, firstBytes) = fetchPart(ranges[0])
            if (firstCode != 206) {
                hostRangeSupport[host] = false
                if (firstCode == 200 && firstBytes != null && firstBytes.size >= totalLen) {
                    recordThroughput(segUrl, firstBytes.size.toLong(), System.currentTimeMillis() - t0)
                    return TvCachedSegment(firstBytes, ct, 200)
                }
                return null
            }
            if (firstBytes == null) return null
            hostRangeSupport[host] = true

            val futures = ranges.drop(1).map { r -> rangePartPool.submit(Callable { fetchPart(r) }) }
            val baos = ByteArrayOutputStream(totalLen.toInt())
            baos.write(firstBytes)
            for (f in futures) {
                val (c, b) = f.get(16, TimeUnit.SECONDS)
                if (c != 206 || b == null) return null
                baos.write(b)
            }
            val merged = baos.toByteArray()
            if (merged.size < totalLen) return null
            recordThroughput(segUrl, merged.size.toLong(), System.currentTimeMillis() - t0)
            clearHostErrors(host)
            TvCachedSegment(merged, ct, 200)
        } catch (_: Exception) {
            null
        } finally {
            releaseHostSlots(host, parts)
        }
    }

    private fun fetchPrefetchSegment(segUrl: String, headers: TvStreamHeaders, host: String): TvCachedSegment? {
        tryFetchLargeSegmentRanged(segUrl, headers, host)?.let { return it }
        val t0 = System.currentTimeMillis()
        val req = buildUpstreamRequest(segUrl, headers)
        return try {
            TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                val code = resp.code
                if (code == 429 || code == 503) {
                    markHostThrottled(host)
                    return null
                }
                if (!resp.isSuccessful) {
                    recordHostError(host)
                    return null
                }
                val bytes = resp.body?.bytes()
                if (bytes != null && bytes.isNotEmpty()) {
                    if (bytes.size >= 2L * 1024L * 1024L && host.isNotEmpty()) {
                        hostLargeTsObserved.add(host)
                    }
                    val ct = resp.header("Content-Type") ?: "video/mp2t"
                    recordThroughput(segUrl, bytes.size.toLong(), System.currentTimeMillis() - t0)
                    clearHostErrors(host)
                    TvCachedSegment(bytes, ct, 200)
                } else null
            }
        } catch (_: Exception) {
            if (host.isNotEmpty()) TvOkHttp.edgeDns.reportFailure(host)
            recordHostError(host)
            null
        }
    }

    private fun schedulePrefetchFrom(startIndex: Int, sid: String, sessionId: Int) {
        val segs = activePlaylistSegments
        if (segs.isEmpty() || startIndex >= segs.size) return
        lastAccessedIdx = (startIndex - 1).coerceAtLeast(0)
        lastActiveSid = sid
        val profile = memoryProfile
        val maxConcurrent = profile.prefetchConcurrency
        val ahead = profile.prefetchAhead
        val endIndex = min(segs.size, startIndex + ahead)
        val headers = getHeaders(sid)

        for (i in startIndex until endIndex) {
            if (sessionId != playlistSessionId.get()) return
            val segUrl = segs[i]
            val host = TvProtocolUtils.extractMediaHost(segUrl)
            if (isHostThrottled(host)) continue
            if (getSegmentCache(segUrl) != null) continue
            if (inflightSlots.containsKey(segUrl)) continue
            if (activePrefetchCount.get() >= maxConcurrent) break

            val slot = TvInflightSlot()
            if (inflightSlots.putIfAbsent(segUrl, slot) != null) continue
            activePrefetchCount.incrementAndGet()
            prefetchPool.execute {
                try {
                    if (sessionId != playlistSessionId.get()) {
                        slot.complete(null)
                        return@execute
                    }
                    val seg = fetchPrefetchSegment(segUrl, headers, host)
                    if (seg != null && sessionId == playlistSessionId.get()) {
                        putSegmentCache(segUrl, seg)
                    }
                    slot.complete(seg)
                } catch (_: Exception) {
                    recordHostError(host)
                    slot.complete(null)
                } finally {
                    inflightSlots.remove(segUrl)
                    activePrefetchCount.decrementAndGet()
                }
            }
        }
    }

    private fun isHostThrottled(host: String): Boolean {
        if (host.isEmpty()) return false
        val until = hostBackoffUntil[host] ?: return false
        if (until > System.currentTimeMillis()) return true
        hostBackoffUntil.remove(host)
        return false
    }

    private fun markHostThrottled(host: String) {
        if (host.isEmpty()) return
        hostBackoffUntil[host] = System.currentTimeMillis() + THROTTLE_COOLDOWN_MS
    }

    private fun recordHostError(host: String) {
        if (host.isEmpty()) return
        val count = hostErrors.computeIfAbsent(host) { AtomicInteger(0) }.incrementAndGet()
        if (count >= 3) {
            markHostThrottled(host)
            hostErrors[host]?.set(0)
        }
    }

    private fun clearHostErrors(host: String) {
        if (host.isNotEmpty()) hostErrors[host]?.set(0)
    }

    private data class RewrittenM3u8(
        val content: String,
        val stats: TvAdFilterStats,
        val segmentUrls: List<String>
    )

    private data class SegBlock(
        val headerLines: List<String>,
        val absUrl: String,
        val duration: Double,
        val groupIdx: Int,
        val dirKey: String
    )

    private fun rewriteAndFilterM3u8(
        rawText: String,
        baseUrl: String,
        sid: String,
        adFilter: Boolean
    ): RewrittenM3u8 {
        val lines = rawText.replace("\r\n", "\n").split("\n")
        val isMaster = lines.any { it.startsWith("#EXT-X-STREAM-INF") }

        if (isMaster) {
            val out = StringBuilder()
            for (rawLine in lines) {
                val line = rawLine.trim()
                if (line.isEmpty()) continue
                if (line.startsWith("#")) {
                    out.append(rewriteTagUri(line, baseUrl, sid, "/proxy/index.m3u8")).append('\n')
                } else {
                    val abs = resolveUrl(baseUrl, line)
                    val enc = URLEncoder.encode(abs, "UTF-8")
                    out.append("http://127.0.0.1:$port/proxy/index.m3u8?url=$enc&sid=$sid&ad=${if (adFilter) "1" else "0"}\n")
                }
            }
            return RewrittenM3u8(out.toString(), TvAdFilterStats(0, 0, 0), emptyList())
        }

        // Media playlist: 解析分组，剥离 #EXT-X-DISCONTINUITY 夹杂短广告段
        val preamble = mutableListOf<String>()
        val blocks = mutableListOf<SegBlock>()
        var pendingHeaders = mutableListOf<String>()
        var curDuration = 0.0
        var groupIdx = 0
        var seenSegment = false
        var hasEndList = false

        for (rawLine in lines) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#EXT-X-ENDLIST")) {
                hasEndList = true
                continue
            }
            if (line.startsWith("#EXT-X-DISCONTINUITY")) {
                if (seenSegment) groupIdx++
                pendingHeaders.add(line)
                continue
            }
            if (line.startsWith("#")) {
                val fixed = if (line.startsWith("#EXT-X-KEY") || line.startsWith("#EXT-X-MAP")) {
                    rewriteTagUri(line, baseUrl, sid, "/proxy/key")
                } else line
                if (line.startsWith("#EXTINF:")) {
                    curDuration = line.removePrefix("#EXTINF:").substringBefore(",").trim().toDoubleOrNull() ?: 0.0
                    pendingHeaders.add(fixed)
                } else if (!seenSegment && !line.startsWith("#EXT-X-KEY") && !line.startsWith("#EXT-X-BYTERANGE")) {
                    preamble.add(fixed)
                } else {
                    pendingHeaders.add(fixed)
                }
            } else {
                seenSegment = true
                val abs = resolveUrl(baseUrl, line)
                val dirKey = abs.substringBefore("?").substringBeforeLast("/")
                blocks.add(SegBlock(pendingHeaders.toList(), abs, curDuration, groupIdx, dirKey))
                pendingHeaders = mutableListOf()
                curDuration = 0.0
            }
        }

        var removedCount = 0
        var removedDur = 0.0
        val keptBlocks = if (adFilter && blocks.size >= 6) {
            // 统计主片目录前缀（占绝大多数切片的目录）
            val dirCounts = blocks.groupingBy { it.dirKey }.eachCount()
            val mainDir = dirCounts.maxByOrNull { it.value }?.key.orEmpty()
            val groups = blocks.groupBy { it.groupIdx }
            val adGroups = mutableSetOf<Int>()
            for ((gIdx, gBlocks) in groups) {
                val gDur = gBlocks.sumOf { it.duration }
                val gDir = gBlocks.firstOrNull()?.dirKey.orEmpty()
                val looksLikeAdUrl = gBlocks.any { adUrlRegex.containsMatchIn(it.absUrl) }
                val differentDirShortInsert = (groups.size >= 2 && gDir != mainDir && gBlocks.size <= 15 && gDur <= 75.0)
                if (looksLikeAdUrl || differentDirShortInsert) {
                    adGroups.add(gIdx)
                }
            }
            blocks.filter { b ->
                val drop = b.groupIdx in adGroups || adUrlRegex.containsMatchIn(b.absUrl)
                if (drop) {
                    removedCount++
                    removedDur += b.duration
                }
                !drop
            }
        } else {
            blocks
        }

        val finalBlocks = if (keptBlocks.isEmpty()) blocks else keptBlocks
        val out = StringBuilder()
        preamble.forEach { out.append(it).append('\n') }
        val segUrls = mutableListOf<String>()
        for (b in finalBlocks) {
            b.headerLines.forEach { h ->
                if (!h.startsWith("#EXT-X-DISCONTINUITY") || removedCount == 0) {
                    out.append(h).append('\n')
                }
            }
            segUrls.add(b.absUrl)
            val enc = URLEncoder.encode(b.absUrl, "UTF-8")
            out.append("http://127.0.0.1:$port/proxy/ts?url=$enc&sid=$sid\n")
        }
        if (hasEndList) out.append("#EXT-X-ENDLIST\n")

        return RewrittenM3u8(
            content = out.toString(),
            stats = TvAdFilterStats(removedCount, blocks.size, abs(removedDur).toInt()),
            segmentUrls = segUrls
        )
    }

    private fun rewriteTagUri(line: String, baseUrl: String, sid: String, route: String): String {
        val m = Regex("""URI="([^"]+)"""").find(line) ?: return line
        val orig = m.groupValues[1]
        val abs = resolveUrl(baseUrl, orig)
        val enc = URLEncoder.encode(abs, "UTF-8")
        val rewritten = "http://127.0.0.1:$port$route?url=$enc&sid=$sid"
        return line.replaceRange(m.range, """URI="$rewritten"""")
    }

    private fun resolveUrl(baseUrl: String, relative: String): String {
        if (relative.startsWith("http://") || relative.startsWith("https://")) return relative
        return try {
            URI(baseUrl).resolve(relative).toString()
        } catch (_: Exception) {
            relative
        }
    }

    private fun parseQuery(qs: String): Map<String, String> {
        val map = mutableMapOf<String, String>()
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

    private fun writeHeadResponse(
        output: OutputStream,
        code: Int,
        contentType: String,
        contentLength: Long,
        keepAlive: Boolean
    ) {
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ").append(code).append(" OK\r\n")
        sb.append("Content-Type: ").append(contentType).append("\r\n")
        if (contentLength >= 0) sb.append("Content-Length: ").append(contentLength).append("\r\n")
        sb.append("Connection: ").append(if (keepAlive) "keep-alive" else "close").append("\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
        output.flush()
    }

    private fun writeSimpleResponse(
        output: OutputStream,
        code: Int,
        contentType: String,
        body: ByteArray,
        keepAlive: Boolean
    ) {
        val reason = if (code == 200) "OK" else "Error"
        val headers = "HTTP/1.1 $code $reason\r\n" +
            "Content-Type: $contentType\r\n" +
            "Content-Length: ${body.size}\r\n" +
            "Connection: ${if (keepAlive) "keep-alive" else "close"}\r\n\r\n"
        output.write(headers.toByteArray(Charsets.ISO_8859_1))
        output.write(body)
        output.flush()
    }
}

enum class TvStallReason {
    SAWTOOTH,
    LONG_STALL,
    LOW_SPEED
}

/**
 * TV 端独立锯齿卡顿检测器（与手机/PC 端 1:1 阈值对齐）
 */
class TvStallDetector(
    private val windowMs: Long = 30_000L,
    private val sawtoothCount: Int = 2,
    private val singleStallMs: Long = 6_000L,
    private val lowSpeedKbps: Double = 180.0,
    private val lowBufferSec: Double = 5.0,
    private val lowSpeedConsecutive: Int = 2,
    private val cooldownMs: Long = 25_000L,
    private val startupGraceMs: Long = 4_000L
) {
    private val stallTimestamps = ArrayDeque<Long>()
    private var bufferingSince: Long? = null
    private var lowSpeedStreak = 0
    private var lastTriggerAt = 0L
    private var startedAt = System.currentTimeMillis()
    private var hasPlayedOnce = false

    fun reset(now: Long = System.currentTimeMillis()) {
        stallTimestamps.clear()
        bufferingSince = null
        lowSpeedStreak = 0
        startedAt = now
        hasPlayedOnce = false
    }

    private fun canTrigger(now: Long): Boolean {
        return lastTriggerAt <= 0L || now - lastTriggerAt >= cooldownMs
    }

    private fun markTriggered(now: Long) {
        lastTriggerAt = now
        stallTimestamps.clear()
        bufferingSince = null
        lowSpeedStreak = 0
    }

    private fun pruneWindow(now: Long) {
        while (stallTimestamps.isNotEmpty() && now - stallTimestamps.first() > windowMs) {
            stallTimestamps.removeFirst()
        }
    }

    fun onBufferingStart(now: Long = System.currentTimeMillis()): TvStallReason? {
        if (bufferingSince == null) bufferingSince = now
        if (!hasPlayedOnce && now - startedAt < startupGraceMs) return null
        if (!canTrigger(now)) return null
        pruneWindow(now)
        val last = stallTimestamps.lastOrNull()
        if (last == null || now - last >= 1200L) {
            stallTimestamps.addLast(now)
        }
        if (stallTimestamps.size >= sawtoothCount) {
            markTriggered(now)
            return TvStallReason.SAWTOOTH
        }
        return null
    }

    fun onPlaying(now: Long = System.currentTimeMillis()) {
        hasPlayedOnce = true
        bufferingSince = null
        pruneWindow(now)
    }

    fun onPaused() {
        bufferingSince = null
        lowSpeedStreak = 0
    }

    fun evaluateSingleStall(now: Long = System.currentTimeMillis()): TvStallReason? {
        val since = bufferingSince ?: return null
        if (now - since >= singleStallMs && canTrigger(now)) {
            markTriggered(now)
            return TvStallReason.LONG_STALL
        }
        return null
    }

    fun onThroughputSample(
        kbps: Double,
        bufferedAheadSec: Double,
        now: Long = System.currentTimeMillis()
    ): TvStallReason? {
        if (!kbps.isFinite() || kbps <= 0.0) return null
        if (kbps < lowSpeedKbps && bufferedAheadSec < lowBufferSec) {
            lowSpeedStreak++
            if (lowSpeedStreak >= lowSpeedConsecutive && canTrigger(now)) {
                markTriggered(now)
                return TvStallReason.LOW_SPEED
            }
        } else {
            lowSpeedStreak = 0
        }
        return null
    }
}

/**
 * TV 端 30 分钟慢源惩罚记忆 + 流畅度优先备选线路打分
 */
class TvLineHealthTracker(
    private val penaltyTtlMs: Long = 30L * 60L * 1000L
) {
    private val lock = Any()
    private val sourcePenaltyUntil = mutableMapOf<String, Long>()
    private val hostPenaltyUntil = mutableMapOf<String, Long>()

    fun markSlow(sourceId: String?, mediaUrl: String? = null, now: Long = System.currentTimeMillis()) {
        synchronized(lock) {
            val until = now + penaltyTtlMs
            if (!sourceId.isNullOrBlank()) sourcePenaltyUntil[sourceId] = until
            val host = TvProtocolUtils.extractMediaHost(mediaUrl)
            if (host.isNotEmpty()) hostPenaltyUntil[host] = until
        }
    }

    fun isPenalized(sourceId: String?, mediaUrl: String? = null, now: Long = System.currentTimeMillis()): Boolean {
        synchronized(lock) {
            if (!sourceId.isNullOrBlank()) {
                val u = sourcePenaltyUntil[sourceId]
                if (u != null) {
                    if (u > now) return true
                    sourcePenaltyUntil.remove(sourceId)
                }
            }
            val host = TvProtocolUtils.extractMediaHost(mediaUrl)
            if (host.isNotEmpty()) {
                val u = hostPenaltyUntil[host]
                if (u != null) {
                    if (u > now) return true
                    hostPenaltyUntil.remove(host)
                }
            }
            return false
        }
    }

    fun pickBestBackupLine(
        lines: List<TvBackupLine>,
        currentSourceId: String,
        targetEpName: String?,
        targetEpIndex: Int,
        triedKeys: Set<String>,
        now: Long = System.currentTimeMillis()
    ): Pair<TvBackupLine, Int>? {
        var best: Pair<TvBackupLine, Int>? = null
        var bestScore = Double.NEGATIVE_INFINITY
        for (line in lines) {
            if (line.lineKey in triedKeys) continue
            if (line.sourceId.isNotEmpty() && line.sourceId == currentSourceId && line.lineKey.isEmpty()) continue
            val epIdx = TvProtocolUtils.matchEpisodeIndex(line.episodes, targetEpName, targetEpIndex)
            if (epIdx < 0) continue
            val ep = line.episodes[epIdx]
            if (ep.needsSniff) continue

            var score = 0.0
            if (line.measuredKbps >= 2000.0) score += 45.0
            else if (line.measuredKbps >= 1000.0) score += 32.0
            else if (line.measuredKbps >= 450.0) score += 16.0
            else if (line.measuredKbps > 0.0 && line.measuredKbps < 200.0) score -= 35.0

            if (line.latencyMs in 1..400) score += 22.0
            else if (line.latencyMs in 401..1000) score += 12.0
            else if (line.latencyMs > 2000) score -= 20.0

            if (isPenalized(line.sourceId, ep.url, now)) score -= 70.0
            if (score > bestScore) {
                bestScore = score
                best = line to epIdx
            }
        }
        return best
    }
}

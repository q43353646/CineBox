package com.q43353646.cinebox.plugins

import okhttp3.Request
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.LinkedHashMap
import java.util.Locale
import java.util.concurrent.Callable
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
    val sampleHost: String,
    val videoHeight: Int = 0
)

private data class FilteredM3u8Result(
    val content: String,
    val stats: AdFilterStats,
    val segmentUrls: List<String>,
    val keyUrls: List<String> = emptyList()
)

private data class DlnaShortSession(
    val token: String,
    val rawUrl: String,
    val referer: String,
    val adFilter: Boolean,
    val isHls: Boolean,
    val playlistBytes: ByteArray?,
    val segmentUrls: List<String>,
    val keyUrls: List<String>,
    val contentType: String,
    val contentLength: Long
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

private data class DiskRingSegmentEntry(
    val file: File,
    val sizeBytes: Long,
    val contentType: String,
    val code: Int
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
    private const val DEFAULT_DISK_CACHE_BYTES = 80L * 1024L * 1024L
    private const val MAX_SINGLE_SEGMENT_BYTES = 16L * 1024L * 1024L
    private const val PREFETCH_AHEAD = 6
    private const val CELLULAR_PREFETCH_AHEAD = 3
    private const val CELLULAR_MAX_CONCURRENCY = 2
    private const val PAUSE_STEAL_MAX_AHEAD = 24
    private const val PAUSE_STEAL_CONCURRENCY = 2
    private const val MAX_HOST_TOTAL_CONCURRENCY = 4
    private const val LARGE_TS_RANGE_MIN_BYTES = 2L * 1024L * 1024L
    private const val DEFAULT_MAX_CONCURRENCY = 4
    private const val THROTTLE_COOLDOWN_MS = 120_000L

    private const val MP4_CHUNK_BYTES = 1024L * 1024L
    private const val MP4_CACHE_MAX_BYTES = 16L * 1024L * 1024L
    private const val PROBE_MAX_BYTES = 256 * 1024
    private const val LAN_DLNA_PREFETCH_AHEAD = 3
    private const val LAN_DLNA_MAX_CONCURRENCY = 2
    private const val DLNA_CONTENT_FEATURES = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000"

    private val dlnaSessions = object : LinkedHashMap<String, DlnaShortSession>(8, 0.75f, true) {}
    private val dlnaSessionLock = Any()
    private val dlnaTokenSeq = AtomicLong(1L)
    private val dlnaPathRegex = Regex("""^/dlna/([a-zA-Z0-9_-]+)/([a-zA-Z0-9_.-]+)$""")

    // 漫画图片代理：L1 40MB 内存 LRU + L2 300MB 磁盘 LRU + 请求合流 + 8 路原生并发预拉
    private const val COMIC_IMG_CACHE_MAX_BYTES = 40L * 1024L * 1024L
    private const val COMIC_IMG_DISK_MAX_BYTES = 300L * 1024L * 1024L
    private val comicImgCache = object : LinkedHashMap<String, CachedTsSegment>(48, 0.75f, true) {}
    private val comicImgCacheLock = Any()
    private var comicImgCacheBytes = 0L

    private val comicDiskLock = Any()
    private val comicDiskIndex = object : LinkedHashMap<String, DiskRingSegmentEntry>(128, 0.75f, true) {}
    private var comicDiskBytes = 0L
    @Volatile
    private var comicDiskDir: File? = null

    private val comicImgInflight = ConcurrentHashMap<String, InflightSegmentSlot>()
    private val comicPrefetchPool = Executors.newFixedThreadPool(8)
    @Volatile
    private var activeComicPrefetchToken: String = ""

    // 独立封面高速缓存池：L1 24MB 内存 LRU + L2 120MB 持久化磁盘 LRU + 8 路并发预热（与用户离线目录严格隔离）
    private const val COVER_IMG_CACHE_MAX_BYTES = 24L * 1024L * 1024L
    private const val COVER_IMG_DISK_MAX_BYTES = 120L * 1024L * 1024L
    private val coverImgCache = object : LinkedHashMap<String, CachedTsSegment>(64, 0.75f, true) {}
    private val coverImgCacheLock = Any()
    private var coverImgCacheBytes = 0L

    private val coverDiskLock = Any()
    private val coverDiskIndex = object : LinkedHashMap<String, DiskRingSegmentEntry>(160, 0.75f, true) {}
    private var coverDiskBytes = 0L
    @Volatile
    private var coverDiskDir: File? = null

    private val coverImgInflight = ConcurrentHashMap<String, InflightSegmentSlot>()
    private val coverPrefetchPool = Executors.newFixedThreadPool(8)
    @Volatile
    private var activeCoverPrefetchToken: String = ""

    // 用户主动离线下载文件伺服根目录（仅 /offline/ 静态路由读取，位于 filesDir 下永不随临时缓存清除）
    @Volatile
    private var offlineRootDir: File? = null

    fun setOfflineRootDir(dir: File?) {
        if (dir != null && !dir.exists()) {
            try { dir.mkdirs() } catch (_: Exception) {}
        }
        offlineRootDir = dir?.canonicalFile
    }

    private fun comicHashKey(key: String): String {
        val md = MessageDigest.getInstance("SHA-1")
        return md.digest(key.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    private fun initComicDiskCache(baseCacheDir: File?) {
        synchronized(comicDiskLock) {
            comicDiskIndex.clear()
            comicDiskBytes = 0L
            if (baseCacheDir == null) {
                comicDiskDir = null
                return
            }
            val dir = File(baseCacheDir, "comic_img_cache")
            if (!dir.exists()) dir.mkdirs()
            comicDiskDir = dir
            val files = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".bin") }?.sortedBy { it.lastModified() } ?: emptyList()
            for (f in files) {
                val hash = f.name.removeSuffix(".bin")
                val meta = File(dir, "$hash.ct")
                val ct = try {
                    if (meta.exists()) meta.readText(Charsets.UTF_8).trim().ifBlank { "image/jpeg" } else "image/jpeg"
                } catch (_: Exception) { "image/jpeg" }
                val len = f.length()
                if (len > 0L) {
                    comicDiskIndex[hash] = DiskRingSegmentEntry(f, len, ct, 200)
                    comicDiskBytes += len
                }
            }
            evictComicDiskLocked()
        }
    }

    private fun evictComicDiskLocked() {
        val it = comicDiskIndex.entries.iterator()
        while (comicDiskBytes > COMIC_IMG_DISK_MAX_BYTES && it.hasNext()) {
            val eldest = it.next()
            comicDiskBytes = (comicDiskBytes - eldest.value.sizeBytes).coerceAtLeast(0L)
            try { eldest.value.file.delete() } catch (_: Exception) {}
            try { File(eldest.value.file.parentFile, "${eldest.key}.ct").delete() } catch (_: Exception) {}
            it.remove()
        }
    }

    private fun getCachedComicImage(key: String): Pair<CachedTsSegment, String>? {
        synchronized(comicImgCacheLock) {
            comicImgCache[key]?.let { return Pair(it, "HIT-MEM") }
        }
        val hash = comicHashKey(key)
        val entry = synchronized(comicDiskLock) { comicDiskIndex[hash] } ?: return null
        return try {
            val data = entry.file.readBytes()
            if (data.isEmpty()) return null
            val seg = CachedTsSegment(data, entry.contentType, 200)
            putCachedComicMemoryOnly(key, seg)
            Pair(seg, "HIT-DISK")
        } catch (_: Exception) {
            synchronized(comicDiskLock) {
                comicDiskIndex.remove(hash)?.let { comicDiskBytes = (comicDiskBytes - it.sizeBytes).coerceAtLeast(0L) }
            }
            null
        }
    }

    private fun hasComicImageCached(key: String): Boolean {
        synchronized(comicImgCacheLock) {
            if (comicImgCache.containsKey(key)) return true
        }
        val hash = comicHashKey(key)
        return synchronized(comicDiskLock) { comicDiskIndex.containsKey(hash) }
    }

    private fun putCachedComicMemoryOnly(key: String, seg: CachedTsSegment) {
        if (seg.data.size > 8 * 1024 * 1024) return
        synchronized(comicImgCacheLock) {
            comicImgCache.remove(key)?.let { comicImgCacheBytes -= it.data.size }
            comicImgCache[key] = seg
            comicImgCacheBytes += seg.data.size
            val it = comicImgCache.entries.iterator()
            while (comicImgCacheBytes > COMIC_IMG_CACHE_MAX_BYTES && it.hasNext()) {
                val eldest = it.next()
                comicImgCacheBytes -= eldest.value.data.size
                it.remove()
            }
        }
    }

    private fun putCachedComicImage(key: String, seg: CachedTsSegment) {
        putCachedComicMemoryOnly(key, seg)
        val dir = comicDiskDir ?: return
        if (seg.data.isEmpty() || seg.data.size > 12 * 1024 * 1024) return
        val hash = comicHashKey(key)
        val binFile = File(dir, "$hash.bin")
        val ctFile = File(dir, "$hash.ct")
        try {
            binFile.writeBytes(seg.data)
            ctFile.writeText(seg.contentType, Charsets.UTF_8)
            synchronized(comicDiskLock) {
                comicDiskIndex.remove(hash)?.let { comicDiskBytes = (comicDiskBytes - it.sizeBytes).coerceAtLeast(0L) }
                comicDiskIndex[hash] = DiskRingSegmentEntry(binFile, seg.data.size.toLong(), seg.contentType, 200)
                comicDiskBytes += seg.data.size.toLong()
                evictComicDiskLocked()
            }
        } catch (_: Exception) {
            // ignore disk write failure
        }
    }

    fun clearComicImageCache(): Long {
        activeComicPrefetchToken = ""
        var cleared = 0L
        synchronized(comicImgCacheLock) {
            cleared += comicImgCacheBytes
            comicImgCache.clear()
            comicImgCacheBytes = 0L
        }
        synchronized(comicDiskLock) {
            cleared += comicDiskBytes
            for ((hash, entry) in comicDiskIndex) {
                try { entry.file.delete() } catch (_: Exception) {}
                try { File(entry.file.parentFile, "$hash.ct").delete() } catch (_: Exception) {}
            }
            comicDiskIndex.clear()
            comicDiskBytes = 0L
        }
        return cleared
    }

    private fun fetchComicImageCoalesced(
        targetUrl: String,
        referer: String,
        origin: String,
        ua: String,
        useProxy: Boolean,
        manualProxyUrl: String,
        fast: Boolean = false,
        forceBypass: Boolean = false
    ): CachedTsSegment? {
        val cacheKey = "${if (useProxy) "P" else "D"}::$referer::$targetUrl"
        if (!forceBypass) {
            getCachedComicImage(cacheKey)?.let { return it.first }
        }

        val newSlot = InflightSegmentSlot()
        val existing = comicImgInflight.putIfAbsent(cacheKey, newSlot)
        if (existing != null) {
            return existing.awaitResult()
        }

        try {
            val fastClient = SharedOkHttp.buildClient(
                timeoutMs = if (fast) 4200L else 6500L,
                manualProxyUrl = manualProxyUrl.takeIf { it.isNotBlank() },
                useComicCookies = true,
                bypassDoh = useProxy
            )
            val fallbackClient = SharedOkHttp.buildClient(
                timeoutMs = if (fast) 5200L else 12000L,
                manualProxyUrl = manualProxyUrl.takeIf { it.isNotBlank() },
                useComicCookies = true,
                bypassDoh = useProxy
            )

            fun buildReq(includeReferer: Boolean, freshConn: Boolean): Request {
                val rb = Request.Builder()
                    .url(targetUrl)
                    .header("User-Agent", ua.ifBlank { SharedComicCookieStore.userAgent })
                    .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
                if (freshConn) rb.header("Connection", "close")
                if (includeReferer && referer.isNotBlank() && referer != "none") {
                    rb.header("Referer", referer)
                }
                if (includeReferer && origin.isNotBlank()) {
                    rb.header("Origin", origin)
                }
                val cookieHeader = SharedComicCookieStore.getCookieHeader(targetUrl)
                if (cookieHeader.isNotBlank()) {
                    rb.header("Cookie", cookieHeader)
                }
                return rb.build()
            }

            var finalSeg: CachedTsSegment? = null
            var lastCode = 502
            for (attempt in 0 until 2) {
                try {
                    val cli = if (attempt == 0) fastClient else fallbackClient
                    val includeRef = attempt == 0 || (lastCode != 403 && lastCode != 401 && lastCode != 400)
                    cli.newCall(buildReq(includeReferer = includeRef, freshConn = attempt > 0)).execute().use { resp ->
                        lastCode = resp.code
                        if (resp.isSuccessful) {
                            val data = resp.body?.bytes()
                            if (data != null && data.isNotEmpty()) {
                                val ct = resp.header("Content-Type") ?: "image/jpeg"
                                finalSeg = CachedTsSegment(data, ct, 200)
                                return@use
                            }
                        }
                    }
                    if (finalSeg != null) break
                } catch (_: Exception) {
                    if (attempt == 1) break
                }
            }

            val seg = finalSeg
            if (seg != null) {
                putCachedComicImage(cacheKey, seg)
                newSlot.complete(seg)
            } else {
                newSlot.fail(RuntimeException("HTTP $lastCode"))
            }
            return seg
        } finally {
            comicImgInflight.remove(cacheKey, newSlot)
        }
    }

    private fun scheduleComicPrefetch(bodyJson: String): Int {
        val obj = JSONObject(bodyJson)
        val token = obj.optString("token", System.currentTimeMillis().toString())
        activeComicPrefetchToken = token
        val arr = obj.optJSONArray("items") ?: return 0
        val count = min(arr.length(), 32)
        for (i in 0 until count) {
            val it = arr.optJSONObject(i) ?: continue
            val url = it.optString("url", "")
            if (!url.startsWith("http://", true) && !url.startsWith("https://", true)) continue
            val referer = it.optString("referer", "")
            val origin = it.optString("origin", "")
            val ua = it.optString("ua", "")
            val useProxy = it.optBoolean("useProxy", false)
            val proxy = it.optString("proxy", "")
            val fast = it.optBoolean("fast", false)
            comicPrefetchPool.execute {
                if (activeComicPrefetchToken != token) return@execute
                val cacheKey = "${if (useProxy) "P" else "D"}::$referer::$url"
                if (hasComicImageCached(cacheKey)) return@execute
                fetchComicImageCoalesced(url, referer, origin, ua, useProxy, proxy, fast = fast)
            }
        }
        return count
    }

    // ---- 独立影视封面高速缓存池（L1 24MB 内存 + L2 120MB 持久化磁盘 + 8 路预热 + 豆瓣镜像容灾）----

    private fun initCoverDiskCache(baseCacheDir: File?) {
        synchronized(coverDiskLock) {
            coverDiskIndex.clear()
            coverDiskBytes = 0L
            if (baseCacheDir == null) {
                coverDiskDir = null
                return
            }
            val dir = File(baseCacheDir, "cover_img_cache")
            if (!dir.exists()) dir.mkdirs()
            coverDiskDir = dir
            val files = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".bin") }?.sortedBy { it.lastModified() } ?: emptyList()
            for (f in files) {
                val hash = f.name.removeSuffix(".bin")
                val meta = File(dir, "$hash.ct")
                val ct = try {
                    if (meta.exists()) meta.readText(Charsets.UTF_8).trim().ifBlank { "image/jpeg" } else "image/jpeg"
                } catch (_: Exception) { "image/jpeg" }
                val len = f.length()
                if (len > 0L) {
                    coverDiskIndex[hash] = DiskRingSegmentEntry(f, len, ct, 200)
                    coverDiskBytes += len
                }
            }
            evictCoverDiskLocked()
        }
    }

    private fun evictCoverDiskLocked() {
        val it = coverDiskIndex.entries.iterator()
        while (coverDiskBytes > COVER_IMG_DISK_MAX_BYTES && it.hasNext()) {
            val eldest = it.next()
            coverDiskBytes = (coverDiskBytes - eldest.value.sizeBytes).coerceAtLeast(0L)
            try { eldest.value.file.delete() } catch (_: Exception) {}
            try { File(eldest.value.file.parentFile, "${eldest.key}.ct").delete() } catch (_: Exception) {}
            it.remove()
        }
    }

    private fun putCoverMemoryOnly(key: String, seg: CachedTsSegment) {
        if (seg.data.size > 4 * 1024 * 1024) return
        synchronized(coverImgCacheLock) {
            coverImgCache.remove(key)?.let { coverImgCacheBytes = (coverImgCacheBytes - it.data.size).coerceAtLeast(0L) }
            coverImgCache[key] = seg
            coverImgCacheBytes += seg.data.size
            val it = coverImgCache.entries.iterator()
            while (coverImgCacheBytes > COVER_IMG_CACHE_MAX_BYTES && coverImgCache.size > 1 && it.hasNext()) {
                val eldest = it.next()
                coverImgCacheBytes = (coverImgCacheBytes - eldest.value.data.size).coerceAtLeast(0L)
                it.remove()
            }
        }
    }

    private fun getCachedCoverImage(key: String): Pair<CachedTsSegment, String>? {
        synchronized(coverImgCacheLock) {
            coverImgCache[key]?.let { return Pair(it, "HIT-MEM") }
        }
        val hash = comicHashKey(key)
        val entry = synchronized(coverDiskLock) { coverDiskIndex[hash] } ?: return null
        return try {
            val data = entry.file.readBytes()
            if (data.isEmpty()) return null
            val seg = CachedTsSegment(data, entry.contentType, 200)
            putCoverMemoryOnly(key, seg)
            Pair(seg, "HIT-DISK")
        } catch (_: Exception) {
            synchronized(coverDiskLock) {
                coverDiskIndex.remove(hash)?.let { coverDiskBytes = (coverDiskBytes - it.sizeBytes).coerceAtLeast(0L) }
            }
            null
        }
    }

    private fun hasCoverImageCached(key: String): Boolean {
        synchronized(coverImgCacheLock) {
            if (coverImgCache.containsKey(key)) return true
        }
        val hash = comicHashKey(key)
        return synchronized(coverDiskLock) { coverDiskIndex.containsKey(hash) }
    }

    private fun putCachedCoverImage(key: String, seg: CachedTsSegment) {
        putCoverMemoryOnly(key, seg)
        val dir = coverDiskDir ?: return
        if (seg.data.isEmpty() || seg.data.size > 6 * 1024 * 1024) return
        val hash = comicHashKey(key)
        val file = File(dir, "$hash.bin")
        val meta = File(dir, "$hash.ct")
        try {
            file.writeBytes(seg.data)
            meta.writeText(seg.contentType, Charsets.UTF_8)
            synchronized(coverDiskLock) {
                coverDiskIndex.remove(hash)?.let { coverDiskBytes = (coverDiskBytes - it.sizeBytes).coerceAtLeast(0L) }
                coverDiskIndex[hash] = DiskRingSegmentEntry(file, seg.data.size.toLong(), seg.contentType, 200)
                coverDiskBytes += seg.data.size.toLong()
                evictCoverDiskLocked()
            }
        } catch (_: Exception) {
            // ignore disk write error
        }
    }

    private fun inferSmartCoverReferer(targetUrl: String, explicitReferer: String): String {
        val clean = explicitReferer.trim()
        if (clean.isNotBlank() && !clean.equals("none", ignoreCase = true)) {
            if (clean.contains("douban.com", ignoreCase = true) && !targetUrl.contains("douban", ignoreCase = true)) {
                return ""
            }
            return clean
        }
        return if (targetUrl.contains("douban", ignoreCase = true)) "https://movie.douban.com/" else ""
    }

    private fun buildDoubanMirrorCandidates(targetUrl: String): List<String> {
        val list = mutableListOf(targetUrl)
        val m = Regex("""^(https?://img)([1239])(\.doubanio\.com/.*)$""", RegexOption.IGNORE_CASE).matchEntire(targetUrl)
        if (m != null) {
            val sub = m.groupValues[2]
            val alt = if (sub == "9") "2" else if (sub == "2") "9" else "2"
            list.add("${m.groupValues[1]}$alt${m.groupValues[3]}")
        }
        return list
    }

    private fun fetchCoverImageCoalesced(
        targetUrl: String,
        explicitReferer: String,
        forceBypass: Boolean = false
    ): Pair<CachedTsSegment, String>? {
        val ref = inferSmartCoverReferer(targetUrl, explicitReferer)
        val cacheKey = "COVER::$ref::$targetUrl"
        if (!forceBypass) {
            getCachedCoverImage(cacheKey)?.let { return it }
        }

        val newSlot = InflightSegmentSlot()
        val existing = coverImgInflight.putIfAbsent(cacheKey, newSlot)
        if (existing != null) {
            val awaited = existing.awaitResult()
            return if (awaited != null) Pair(awaited, "MISS") else null
        }

        try {
            val fastClient = SharedOkHttp.buildClient(timeoutMs = 4500L, manualProxyUrl = null, useComicCookies = false, bypassDoh = false)
            val retryClient = SharedOkHttp.buildClient(timeoutMs = 5200L, manualProxyUrl = null, useComicCookies = false, bypassDoh = false)
            val candidates = buildDoubanMirrorCandidates(targetUrl)
            var resultSeg: CachedTsSegment? = null

            for (urlToTry in candidates) {
                if (resultSeg != null) break
                val rb = Request.Builder()
                    .url(urlToTry)
                    .header("User-Agent", DEFAULT_UA)
                    .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
                if (ref.isNotBlank()) rb.header("Referer", ref)
                var code = 502
                try {
                    fastClient.newCall(rb.build()).execute().use { resp ->
                        code = resp.code
                        if (resp.isSuccessful) {
                            val ct = resp.header("Content-Type") ?: "image/jpeg"
                            val data = resp.body?.bytes()
                            if (data != null && data.isNotEmpty() && !ct.contains("text/html", ignoreCase = true)) {
                                resultSeg = CachedTsSegment(data, ct, 200)
                            }
                        }
                    }
                } catch (_: Exception) {
                    // fall through to retry
                }
                if (resultSeg == null && (!urlToTry.contains("douban", ignoreCase = true) || code == 403 || code == 401)) {
                    try {
                        val rb2 = Request.Builder()
                            .url(urlToTry)
                            .header("User-Agent", DEFAULT_UA)
                            .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
                            .header("Connection", "close")
                        retryClient.newCall(rb2.build()).execute().use { resp ->
                            if (resp.isSuccessful) {
                                val ct = resp.header("Content-Type") ?: "image/jpeg"
                                val data = resp.body?.bytes()
                                if (data != null && data.isNotEmpty() && !ct.contains("text/html", ignoreCase = true)) {
                                    resultSeg = CachedTsSegment(data, ct, 200)
                                }
                            }
                        }
                    } catch (_: Exception) {
                        // try next mirror
                    }
                }
            }

            val seg = resultSeg
            if (seg != null) {
                putCachedCoverImage(cacheKey, seg)
                newSlot.complete(seg)
                return Pair(seg, "MISS")
            }
            newSlot.fail(RuntimeException("Cover fetch failed"))
            return null
        } finally {
            coverImgInflight.remove(cacheKey, newSlot)
        }
    }

    private fun scheduleCoverPrefetch(bodyJson: String): Int {
        val obj = JSONObject(bodyJson)
        val token = obj.optString("token", System.currentTimeMillis().toString())
        activeCoverPrefetchToken = token
        val arr = obj.optJSONArray("items") ?: return 0
        val count = min(arr.length(), 24)
        for (i in 0 until count) {
            val it = arr.optJSONObject(i) ?: continue
            val url = it.optString("url", "")
            if (!url.startsWith("http://", true) && !url.startsWith("https://", true)) continue
            val referer = it.optString("referer", "")
            coverPrefetchPool.execute {
                if (activeCoverPrefetchToken != token) return@execute
                val ref = inferSmartCoverReferer(url, referer)
                val cacheKey = "COVER::$ref::$url"
                if (hasCoverImageCached(cacheKey)) return@execute
                fetchCoverImageCoalesced(url, referer, forceBypass = false)
            }
        }
        return count
    }

    private fun handleCoverImage(
        output: OutputStream,
        targetUrl: String,
        referer: String,
        forceBypass: Boolean,
        keepAlive: Boolean
    ): Boolean {
        val res = fetchCoverImageCoalesced(targetUrl, referer, forceBypass)
        if (res == null) {
            writeText(output, 502, "Cover Fetch Failed", "Cover image fetch failed", keepAlive = false)
            return false
        }
        val (seg, tier) = res
        val connHeader = if (keepAlive) "keep-alive" else "close"
        val sb = StringBuilder()
        sb.append("HTTP/1.1 200 OK\r\n")
        sb.append("Content-Type: ${seg.contentType}\r\n")
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("Cache-Control: public, max-age=604800\r\n")
        sb.append("X-CineBox-Cover-Cache: $tier\r\n")
        sb.append("Content-Length: ${seg.data.size}\r\n")
        sb.append("Connection: $connHeader\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.UTF_8))
        output.write(seg.data)
        output.flush()
        return keepAlive
    }

    private fun handleOfflineStaticRequest(
        output: OutputStream,
        method: String,
        rawPath: String,
        rangeHeader: String?,
        keepAlive: Boolean
    ): Boolean {
        val root = offlineRootDir
        if (root == null) {
            writeText(output, 404, "Not Found", "Offline root not configured", keepAlive = false)
            return false
        }
        val relDecoded = try {
            URLDecoder.decode(rawPath.removePrefix("/offline/"), "UTF-8")
        } catch (_: Exception) {
            writeText(output, 400, "Bad Request", "Invalid offline path", keepAlive = false)
            return false
        }.replace('\\', '/').trimStart('/')

        if (relDecoded.isBlank() || relDecoded.contains("..")) {
            writeText(output, 403, "Forbidden", "Invalid path", keepAlive = false)
            return false
        }
        val targetFile = File(root, relDecoded).canonicalFile
        if (!targetFile.path.startsWith(root.path + File.separator) && targetFile.path != root.path) {
            writeText(output, 403, "Forbidden", "Path traversal blocked", keepAlive = false)
            return false
        }
        if (!targetFile.exists() || !targetFile.isFile) {
            writeText(output, 404, "Not Found", "Offline file missing", keepAlive = false)
            return false
        }

        val ext = targetFile.extension.lowercase(Locale.US)
        val contentType = when (ext) {
            "m3u8" -> "application/vnd.apple.mpegurl; charset=utf-8"
            "ts" -> "video/mp2t"
            "mp4" -> "video/mp4"
            "key" -> "application/octet-stream"
            "json" -> "application/json; charset=utf-8"
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "avif" -> "image/avif"
            else -> "application/octet-stream"
        }
        val totalLen = targetFile.length()
        val connHeader = if (keepAlive) "keep-alive" else "close"

        if (method == "HEAD") {
            val sb = StringBuilder()
            sb.append("HTTP/1.1 200 OK\r\n")
            sb.append("Access-Control-Allow-Origin: *\r\n")
            sb.append("Content-Type: $contentType\r\n")
            sb.append("Accept-Ranges: bytes\r\n")
            sb.append("Content-Length: $totalLen\r\n")
            sb.append("Connection: $connHeader\r\n\r\n")
            output.write(sb.toString().toByteArray(Charsets.UTF_8))
            output.flush()
            return keepAlive
        }

        var start = 0L
        var end = (totalLen - 1L).coerceAtLeast(0L)
        var isPartial = false
        if (!rangeHeader.isNullOrBlank()) {
            val m = rangeHeaderRegex.find(rangeHeader.trim())
            if (m != null) {
                start = m.groupValues[1].toLongOrNull() ?: 0L
                val rawEnd = m.groupValues[2].toLongOrNull()
                end = if (rawEnd != null) min(totalLen - 1L, rawEnd) else (totalLen - 1L)
                isPartial = true
            }
        }
        if (totalLen > 0L && (start >= totalLen || start > end)) {
            val sb = StringBuilder()
            sb.append("HTTP/1.1 416 Range Not Satisfiable\r\n")
            sb.append("Access-Control-Allow-Origin: *\r\n")
            sb.append("Content-Range: bytes */$totalLen\r\n")
            sb.append("Content-Length: 0\r\n")
            sb.append("Connection: close\r\n\r\n")
            output.write(sb.toString().toByteArray(Charsets.UTF_8))
            output.flush()
            return false
        }

        val sendLen = if (totalLen == 0L) 0L else (end - start + 1L)
        val sb = StringBuilder()
        sb.append(if (isPartial) "HTTP/1.1 206 Partial Content\r\n" else "HTTP/1.1 200 OK\r\n")
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("Content-Type: $contentType\r\n")
        sb.append("Accept-Ranges: bytes\r\n")
        if (isPartial) sb.append("Content-Range: bytes $start-$end/$totalLen\r\n")
        sb.append("Content-Length: $sendLen\r\n")
        sb.append("Cache-Control: ${if (ext == "m3u8") "no-cache" else "public, max-age=604800"}\r\n")
        sb.append("Connection: $connHeader\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.UTF_8))

        if (sendLen > 0L) {
            RandomAccessFile(targetFile, "r").use { raf ->
                raf.seek(start)
                val buf = ByteArray(32768)
                var remaining = sendLen
                while (remaining > 0L) {
                    val toRead = min(buf.size.toLong(), remaining).toInt()
                    val n = raf.read(buf, 0, toRead)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                    remaining -= n
                }
            }
        }
        output.flush()
        return keepAlive
    }

    private val executor = Executors.newCachedThreadPool()
    private val prefetchPool = Executors.newFixedThreadPool(DEFAULT_MAX_CONCURRENCY)
    private val probePool = Executors.newFixedThreadPool(2)
    private val adStatsMap = ConcurrentHashMap<String, AdFilterStats>()
    private val adUrlRegex = Regex("""(/ad/|/ads/|/advert|/commercial|/promo/|guanggao|ad_ts|_ad\.ts)""", RegexOption.IGNORE_CASE)
    private val rangeHeaderRegex = Regex("""^bytes=(\d+)-(\d*)$""", RegexOption.IGNORE_CASE)
    private val contentRangeRegex = Regex("""^bytes\s+(\d+)-(\d+)/(\d+|\*)$""", RegexOption.IGNORE_CASE)

    // LRU 内存缓存 + 自洁磁盘环形缓存（默认 80 MB）与蜂窝流量/暂停偷缓冲护栏
    private val cacheLock = Any()
    private val tsCache = object : LinkedHashMap<String, CachedTsSegment>(48, 0.75f, true) {}
    private var cacheTotalBytes = 0L
    private val diskLock = Any()
    private val diskRingCache = object : LinkedHashMap<String, DiskRingSegmentEntry>(64, 0.75f, true) {}
    private var diskCacheBytes = 0L
    @Volatile
    private var diskCacheDir: File? = null
    @Volatile
    private var maxDiskCacheBytes: Long = DEFAULT_DISK_CACHE_BYTES
    @Volatile
    private var isMeteredCellular: Boolean = false
    @Volatile
    private var pauseStealEnabled: Boolean = false
    @Volatile
    private var lastAccessedSegmentIdx: Int = 0
    @Volatile
    private var lastActiveReferer: String = ""
    private val pauseStealErrorStreak = AtomicInteger(0)
    private val pauseStealFetchedCount = AtomicInteger(0)
    private val pauseStealPool = Executors.newFixedThreadPool(PAUSE_STEAL_CONCURRENCY)
    private val rangePartPool = Executors.newCachedThreadPool()
    private val hostRangeSupport = ConcurrentHashMap<String, Boolean>()
    private val hostLargeTsObserved = ConcurrentHashMap.newKeySet<String>()
    private val hostActiveConns = ConcurrentHashMap<String, AtomicInteger>()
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
     * 构造供同局域网电视拉流的短路径伪静态代理地址（根治国产电视不认超长 ?url= 串导致的数分钟加载）：
     * - HLS：预展开双层 Master m3u8 并去广告，切片全部重写为 /dlna/<token>/s0000.ts，同步预热前 3 片进缓存；
     * - MP4：探测真实 Content-Length 并映射为 /dlna/<token>/video.mp4。
     */
    fun buildLanProxyUrl(rawUrl: String, adFilter: Boolean, referer: String): String? {
        val base = startLanServer() ?: return null
        val isHls = rawUrl.contains(".m3u8", ignoreCase = true) || rawUrl.contains("m3u8", ignoreCase = true)
        val token = "c${dlnaTokenSeq.getAndIncrement()}_${(System.currentTimeMillis() and 0xFFFF).toString(16)}"

        if (isHls) {
            val prepared = prepareShortDlnaHlsSession(token, rawUrl, adFilter, referer, base)
            if (prepared != null) {
                putDlnaSession(prepared)
                warmUpDlnaFirstSegments(prepared)
                return "$base/dlna/$token/playlist.m3u8"
            }
            // 预展开失败时仍回退标准路由兜底
            val encUrl = URLEncoder.encode(rawUrl, "UTF-8")
            val refPart = if (referer.isNotBlank()) "&referer=${URLEncoder.encode(referer, "UTF-8")}" else ""
            return "$base/proxy/index.m3u8?url=$encUrl&adFilter=${if (adFilter) "1" else "0"}$refPart"
        }

        // MP4 / 直链流：快速探测长度并映射为干净短路径 /dlna/<token>/video.mp4
        var probedLen = -1L
        var probedCt = "video/mp4"
        try {
            val probeClient = SharedOkHttp.client.newBuilder()
                .callTimeout(2500L, TimeUnit.MILLISECONDS)
                .connectTimeout(2000L, TimeUnit.MILLISECONDS)
                .build()
            val req = Request.Builder()
                .url(rawUrl)
                .head()
                .header("User-Agent", DEFAULT_UA)
                .apply { if (referer.isNotBlank()) header("Referer", referer) }
                .build()
            probeClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    probedLen = resp.header("Content-Length")?.toLongOrNull() ?: -1L
                    probedCt = resp.header("Content-Type")?.takeIf { it.isNotBlank() } ?: "video/mp4"
                }
            }
        } catch (_: Throwable) {
            // ignore optional HEAD probe timeout
        }

        val mp4Session = DlnaShortSession(
            token = token,
            rawUrl = rawUrl,
            referer = referer,
            adFilter = false,
            isHls = false,
            playlistBytes = null,
            segmentUrls = emptyList(),
            keyUrls = emptyList(),
            contentType = probedCt,
            contentLength = probedLen
        )
        putDlnaSession(mp4Session)
        // 提前预热首块 1MB 帮助电视瞬时解析 moov/起播
        scheduleMp4ChunkPrefetch(rawUrl, referer, 0L, probedLen)
        return "$base/dlna/$token/video.mp4"
    }

    private fun putDlnaSession(session: DlnaShortSession) {
        synchronized(dlnaSessionLock) {
            dlnaSessions[session.token] = session
            while (dlnaSessions.size > 6) {
                val oldestKey = dlnaSessions.entries.firstOrNull()?.key ?: break
                dlnaSessions.remove(oldestKey)
            }
        }
    }

    private fun getDlnaSession(token: String): DlnaShortSession? = synchronized(dlnaSessionLock) {
        dlnaSessions[token]
    }

    private fun prepareShortDlnaHlsSession(
        token: String,
        rawUrl: String,
        adFilter: Boolean,
        referer: String,
        lanBase: String
    ): DlnaShortSession? {
        return try {
            val client = SharedOkHttp.client.newBuilder()
                .callTimeout(8000L, TimeUnit.MILLISECONDS)
                .build()
            var currentUrl = rawUrl
            var finalText = ""
            var finalUrl = rawUrl

            // 最多展开两层 Master Playlist，直接给电视最终媒体分片列表，减少二次跳转等待
            for (depth in 0 until 3) {
                val req = Request.Builder()
                    .url(currentUrl)
                    .header("User-Agent", DEFAULT_UA)
                    .apply { if (referer.isNotBlank()) header("Referer", referer) }
                    .build()
                client.newCall(req).execute().use { resp ->
                    val text = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful || !text.contains("#EXTM3U", ignoreCase = true)) {
                        return null
                    }
                    finalUrl = resp.request.url.toString()
                    val lines = text.replace("\r\n", "\n").split("\n").map { it.trim() }.filter { it.isNotEmpty() }
                    val isMaster = lines.any { it.startsWith("#EXT-X-STREAM-INF") }
                    if (isMaster && depth < 2) {
                        val sub = lines.firstOrNull { !it.startsWith("#") } ?: return null
                        currentUrl = try { URI(finalUrl).resolve(sub).toString() } catch (_: Exception) { sub }
                    } else {
                        finalText = text
                        return@use
                    }
                }
                if (finalText.isNotEmpty()) break
            }
            if (finalText.isEmpty()) return null

            val segList = mutableListOf<String>()
            val keyList = mutableListOf<String>()
            val res = filterM3u8(
                content = finalText,
                baseUrl = finalUrl,
                adFilter = adFilter,
                referer = referer,
                publicBaseUrl = lanBase,
                shortUrlBuilder = { absUrl, kind ->
                    when (kind) {
                        "ts" -> {
                            val idx = segList.size
                            segList.add(absUrl)
                            String.format(java.util.Locale.US, "%s/dlna/%s/s%04d.ts", lanBase, token, idx)
                        }
                        "key" -> {
                            val idx = keyList.size
                            keyList.add(absUrl)
                            String.format(java.util.Locale.US, "%s/dlna/%s/k%03d.key", lanBase, token, idx)
                        }
                        else -> absUrl
                    }
                }
            )
            adStatsMap[rawUrl] = res.stats
            if (res.segmentUrls.isNotEmpty()) {
                registerPlaylist(res.segmentUrls)
            }
            val bytes = res.content.toByteArray(Charsets.UTF_8)
            DlnaShortSession(
                token = token,
                rawUrl = rawUrl,
                referer = referer,
                adFilter = adFilter,
                isHls = true,
                playlistBytes = bytes,
                segmentUrls = segList,
                keyUrls = keyList,
                contentType = "application/vnd.apple.mpegurl; charset=utf-8",
                contentLength = bytes.size.toLong()
            )
        } catch (_: Throwable) {
            null
        }
    }

    private fun warmUpDlnaFirstSegments(session: DlnaShortSession) {
        if (session.segmentUrls.isEmpty()) return
        val mySession = playlistSessionId.get()
        val warmCount = min(3, session.segmentUrls.size)
        for (i in 0 until warmCount) {
            val segUrl = session.segmentUrls[i]
            if (getCachedSegment(segUrl) != null || inflightSlots.containsKey(segUrl)) continue
            val slot = InflightSegmentSlot()
            if (inflightSlots.putIfAbsent(segUrl, slot) != null) continue
            activePrefetchCount.incrementAndGet()
            prefetchPool.execute {
                try {
                    if (mySession != playlistSessionId.get()) {
                        slot.fail(RuntimeException("Cancelled stale warm-up"))
                        return@execute
                    }
                    val seg = fetchSegmentWithRetry(segUrl, session.referer)
                    if (mySession == playlistSessionId.get()) {
                        putCachedSegment(segUrl, seg)
                    }
                    slot.complete(seg)
                } catch (e: Throwable) {
                    slot.fail(e)
                } finally {
                    inflightSlots.remove(segUrl, slot)
                    activePrefetchCount.decrementAndGet()
                }
            }
        }
    }

    fun configureDiskCache(baseCacheDir: File?, maxBytes: Long = DEFAULT_DISK_CACHE_BYTES) {
        clearDiskRingFiles()
        if (baseCacheDir == null || maxBytes <= 0L) {
            diskCacheDir = null
            maxDiskCacheBytes = 0L
            return
        }
        val dir = File(baseCacheDir, "stream_ring")
        if (!dir.exists()) dir.mkdirs()
        // 冷启动清扫历史强杀/异常退出残留分片
        dir.listFiles()?.forEach { f ->
            if (f.isFile && f.name.endsWith(".seg")) {
                try { f.delete() } catch (_: Exception) {}
            }
        }
        diskCacheDir = dir
        maxDiskCacheBytes = maxBytes
        initComicDiskCache(baseCacheDir)
        initCoverDiskCache(baseCacheDir)
    }

    fun setMeteredNetwork(metered: Boolean) {
        isMeteredCellular = metered
        if (metered) {
            pauseStealEnabled = false
        }
    }

    fun setPausedStealMode(paused: Boolean) {
        if (!paused || isMeteredCellular) {
            pauseStealEnabled = false
            return
        }
        if (activePlaylistSegments.isEmpty()) return
        pauseStealEnabled = true
        pauseStealErrorStreak.set(0)
        pauseStealFetchedCount.set(0)
        schedulePauseStealBurst()
    }

    private fun clearDiskRingFiles() {
        synchronized(diskLock) {
            for (entry in diskRingCache.values) {
                try { entry.file.delete() } catch (_: Exception) {}
            }
            diskRingCache.clear()
            diskCacheBytes = 0L
        }
        diskCacheDir?.listFiles()?.forEach { f ->
            if (f.isFile && f.name.endsWith(".seg")) {
                try { f.delete() } catch (_: Exception) {}
            }
        }
    }

    private fun sha1Hex(text: String): String {
        val md = MessageDigest.getInstance("SHA-1")
        val digest = md.digest(text.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) sb.append(String.format(Locale.US, "%02x", b))
        return sb.toString()
    }

    private fun tryAcquireHostSlots(host: String, count: Int): Boolean {
        if (host.isEmpty()) return true
        val counter = hostActiveConns.getOrPut(host) { AtomicInteger(0) }
        while (true) {
            val cur = counter.get()
            if (cur + count > MAX_HOST_TOTAL_CONCURRENCY) return false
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
        val referer = lastActiveReferer
        if (segs.isEmpty()) return
        val startIdx = lastAccessedSegmentIdx.coerceAtLeast(0)
        val endIdx = min(segs.lastIndex, startIdx + PAUSE_STEAL_MAX_AHEAD)

        for (worker in 0 until PAUSE_STEAL_CONCURRENCY) {
            pauseStealPool.execute {
                for (i in (startIdx + 1 + worker)..endIdx step PAUSE_STEAL_CONCURRENCY) {
                    if (!pauseStealEnabled || isMeteredCellular) return@execute
                    if (mySession != playlistSessionId.get()) return@execute
                    if (pauseStealErrorStreak.get() >= 3) {
                        pauseStealEnabled = false
                        return@execute
                    }
                    if (pauseStealFetchedCount.get() >= PAUSE_STEAL_MAX_AHEAD) {
                        pauseStealEnabled = false
                        return@execute
                    }
                    val diskLimit = maxDiskCacheBytes
                    if (diskLimit > 0L && diskCacheBytes >= (diskLimit * 92L) / 100L) {
                        pauseStealEnabled = false
                        return@execute
                    }
                    val segUrl = segs.getOrNull(i) ?: break
                    if (getCachedSegment(segUrl) != null) continue
                    val slot = InflightSegmentSlot()
                    if (inflightSlots.putIfAbsent(segUrl, slot) != null) continue
                    try {
                        val seg = fetchSegmentWithRetry(segUrl, referer)
                        if (mySession == playlistSessionId.get()) {
                            putCachedSegment(segUrl, seg)
                            pauseStealErrorStreak.set(0)
                            pauseStealFetchedCount.incrementAndGet()
                        }
                        slot.complete(seg)
                    } catch (e: Throwable) {
                        slot.fail(e)
                        if (pauseStealErrorStreak.incrementAndGet() >= 3) {
                            pauseStealEnabled = false
                        }
                    } finally {
                        inflightSlots.remove(segUrl, slot)
                    }
                }
            }
        }
    }

    fun clearPrefetchCache() {
        playlistSessionId.incrementAndGet()
        pauseStealEnabled = false
        pauseStealErrorStreak.set(0)
        pauseStealFetchedCount.set(0)
        activePlaylistSegments = emptyList()
        urlToSegmentIndex.clear()
        lastAccessedSegmentIdx = 0
        synchronized(cacheLock) {
            tsCache.clear()
            cacheTotalBytes = 0L
        }
        clearDiskRingFiles()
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
        pauseStealEnabled = false
        pauseStealErrorStreak.set(0)
        pauseStealFetchedCount.set(0)
        clearDiskRingFiles()
        activePlaylistSegments = segmentUrls
        urlToSegmentIndex.clear()
        lastAccessedSegmentIdx = 0
        segmentUrls.forEachIndexed { idx, u -> urlToSegmentIndex[u] = idx }
    }

    private fun getCachedSegment(url: String): CachedTsSegment? {
        synchronized(cacheLock) {
            tsCache[url]?.let { return it }
        }
        val diskHit = synchronized(diskLock) { diskRingCache[url] }
        if (diskHit != null && diskHit.file.exists()) {
            try {
                val bytes = diskHit.file.readBytes()
                if (bytes.isNotEmpty()) {
                    return CachedTsSegment(bytes, diskHit.contentType, diskHit.code)
                }
            } catch (_: Exception) {
                // ignore corrupt disk entry
            }
        }
        return null
    }

    private fun putDiskRingSegment(url: String, seg: CachedTsSegment) {
        val dir = diskCacheDir ?: return
        val maxBytes = maxDiskCacheBytes
        if (maxBytes <= 0L || seg.code != 200 || seg.data.isEmpty() || seg.data.size > MAX_SINGLE_SEGMENT_BYTES) return
        val file = File(dir, "${sha1Hex(url)}.seg")
        try {
            file.writeBytes(seg.data)
            synchronized(diskLock) {
                diskRingCache.remove(url)?.let { old ->
                    diskCacheBytes -= old.sizeBytes
                    if (old.file != file) old.file.delete()
                }
                diskRingCache[url] = DiskRingSegmentEntry(file, seg.data.size.toLong(), seg.contentType, seg.code)
                diskCacheBytes += seg.data.size.toLong()
                val it = diskRingCache.entries.iterator()
                while (diskCacheBytes > maxBytes && diskRingCache.size > 1 && it.hasNext()) {
                    val oldest = it.next().value
                    diskCacheBytes -= oldest.sizeBytes
                    try { oldest.file.delete() } catch (_: Exception) {}
                    it.remove()
                }
            }
        } catch (_: Exception) {
            // ignore disk I/O error
        }
    }

    private fun putCachedSegment(url: String, seg: CachedTsSegment) {
        val sz = seg.data.size.toLong()
        if (sz <= 0L || sz > MAX_SINGLE_SEGMENT_BYTES) return
        putDiskRingSegment(url, seg)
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

    private fun tryFetchLargeSegmentRanged(targetUrl: String, referer: String): CachedTsSegment? {
        val host = extractHost(targetUrl)
        if (host.isEmpty()) return null
        if (hostRangeSupport[host] == false) return null
        if (host !in hostLargeTsObserved) return null
        if (effectiveConcurrencyFor(targetUrl) <= 1) return null

        val headReq = Request.Builder()
            .url(targetUrl)
            .header("User-Agent", DEFAULT_UA)
            .header("Accept", "*/*")
            .apply { if (referer.isNotBlank()) header("Referer", referer) }
            .head()
            .build()
        var totalLength = 0L
        var contentType = "video/mp2t"
        try {
            SharedOkHttp.client.newCall(headReq).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val acceptRanges = resp.header("Accept-Ranges").orEmpty().lowercase(Locale.US)
                if (acceptRanges == "none") {
                    hostRangeSupport[host] = false
                    return null
                }
                totalLength = resp.header("Content-Length")?.toLongOrNull() ?: 0L
                contentType = resp.header("Content-Type") ?: "video/mp2t"
            }
        } catch (_: Throwable) {
            return null
        }

        if (totalLength < LARGE_TS_RANGE_MIN_BYTES || totalLength > MAX_SINGLE_SEGMENT_BYTES) return null
        val parts = if (totalLength >= 4L * 1024L * 1024L) 3 else 2
        if (!tryAcquireHostSlots(host, parts)) return null

        val t0 = System.nanoTime()
        return try {
            val partSize = (totalLength + parts - 1L) / parts
            val ranges = (0 until parts).mapNotNull { i ->
                val s = i * partSize
                val e = min(totalLength - 1L, (i + 1) * partSize - 1L)
                if (s <= e) s to e else null
            }
            if (ranges.size < 2) return null

            fun fetchPart(range: Pair<Long, Long>): Pair<Int, ByteArray?> {
                val req = Request.Builder()
                    .url(targetUrl)
                    .header("User-Agent", DEFAULT_UA)
                    .header("Accept", "*/*")
                    .header("Range", "bytes=${range.first}-${range.second}")
                    .apply { if (referer.isNotBlank()) header("Referer", referer) }
                    .get()
                    .build()
                SharedOkHttp.client.newCall(req).execute().use { resp ->
                    val code = resp.code
                    if (code == 429 || code == 503) {
                        recordHostOutcome(targetUrl, ok = false, httpCode = code)
                        hostRangeSupport[host] = false
                        return code to null
                    }
                    val bytes = resp.body?.bytes()
                    return code to bytes
                }
            }

            // 先验首块 206，若上游无视 Range 返回 200 立即标记不支持并直接复用整片数据
            val (firstCode, firstBytes) = fetchPart(ranges[0])
            if (firstCode != 206) {
                hostRangeSupport[host] = false
                if (firstCode == 200 && firstBytes != null && firstBytes.size >= totalLength) {
                    val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
                    recordThroughput(targetUrl, firstBytes.size.toLong(), elapsedMs)
                    return CachedTsSegment(firstBytes, contentType, 200)
                }
                return null
            }
            if (firstBytes == null) return null
            hostRangeSupport[host] = true

            val futures = ranges.drop(1).map { r ->
                rangePartPool.submit(Callable { fetchPart(r) })
            }
            val out = ByteArrayOutputStream(totalLength.toInt())
            out.write(firstBytes)
            for (f in futures) {
                val (c, b) = f.get(16, TimeUnit.SECONDS)
                if (c != 206 || b == null) return null
                out.write(b)
            }
            val merged = out.toByteArray()
            if (merged.size < totalLength) return null
            val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
            recordHostOutcome(targetUrl, ok = true, httpCode = 200)
            recordThroughput(targetUrl, merged.size.toLong(), elapsedMs)
            CachedTsSegment(merged, contentType, 200)
        } catch (_: Throwable) {
            null
        } finally {
            releaseHostSlots(host, parts)
        }
    }

    private fun fetchSegmentWithRetry(targetUrl: String, referer: String): CachedTsSegment {
        tryFetchLargeSegmentRanged(targetUrl, referer)?.let { return it }
        val host = extractHost(targetUrl)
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
                    if (bytes.size >= LARGE_TS_RANGE_MIN_BYTES && host.isNotEmpty()) {
                        hostLargeTsObserved.add(host)
                    }
                    recordHostOutcome(targetUrl, ok = true, httpCode = code)
                    recordThroughput(targetUrl, bytes.size.toLong(), elapsedMs)
                    return CachedTsSegment(bytes, contentType, code)
                }
            } catch (e: Throwable) {
                lastError = e
                if (host.isNotEmpty()) SharedDohEdgeDns.instance.reportFailure(host)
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

    private fun schedulePrefetchAfter(currentUrl: String, referer: String, isLanDlna: Boolean = false) {
        val idx = urlToSegmentIndex[currentUrl] ?: return
        lastAccessedSegmentIdx = idx
        lastActiveReferer = referer
        val segments = activePlaylistSegments
        if (segments.isEmpty()) return

        val baseLimit = effectiveConcurrencyFor(currentUrl)
        // 局域网 DLNA 投屏或 4G/5G 蜂窝流量下收敛为 2 路后 3 片
        val limit = when {
            isLanDlna -> min(baseLimit, LAN_DLNA_MAX_CONCURRENCY)
            isMeteredCellular -> min(baseLimit, CELLULAR_MAX_CONCURRENCY)
            else -> baseLimit
        }
        val ahead = when {
            limit <= 1 -> 2
            isLanDlna -> LAN_DLNA_PREFETCH_AHEAD
            isMeteredCellular -> CELLULAR_PREFETCH_AHEAD
            else -> PREFETCH_AHEAD
        }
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
                    val sb = StringBuilder()
                    sb.append("HTTP/1.1 204 No Content\r\n")
                    sb.append("Access-Control-Allow-Origin: *\r\n")
                    sb.append("Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\n")
                    sb.append("Access-Control-Allow-Headers: *\r\n")
                    sb.append("Content-Length: 0\r\n")
                    sb.append("Connection: ${if (wantKeepAlive) "keep-alive" else "close"}\r\n\r\n")
                    output.write(sb.toString().toByteArray(Charsets.UTF_8))
                    output.flush()
                    if (!wantKeepAlive) break
                    continue
                }

                val qIdx = rawTarget.indexOf('?')
                val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget

                // 离线缓存本地静态伺服路由：/offline/<relPath>
                if (path.startsWith("/offline/")) {
                    val okKeep = try {
                        handleOfflineStaticRequest(output, method, path, reqHeaders["range"], wantKeepAlive)
                    } catch (_: java.io.IOException) {
                        false
                    } catch (e: Exception) {
                        writeText(output, 502, "Bad Gateway", "Offline error: ${e.message}", keepAlive = false)
                        false
                    }
                    if (!okKeep || !wantKeepAlive) break
                    continue
                }

                // 封面高速并发预热路由
                if (path == "/proxy/image-prefetch" && method == "POST") {
                    val clen = reqHeaders["content-length"]?.toIntOrNull() ?: 0
                    val bodyStr = if (clen in 1..262144) {
                        val buf = CharArray(clen)
                        var offset = 0
                        while (offset < clen) {
                            val n = reader.read(buf, offset, clen - offset)
                            if (n <= 0) break
                            offset += n
                        }
                        String(buf, 0, offset)
                    } else "{}"
                    val queued = try { scheduleCoverPrefetch(bodyStr) } catch (_: Exception) { 0 }
                    val json = """{"ok":true,"queued":$queued}"""
                    val bytes = json.toByteArray(Charsets.UTF_8)
                    val sb = StringBuilder()
                    sb.append("HTTP/1.1 202 Accepted\r\n")
                    sb.append("Access-Control-Allow-Origin: *\r\n")
                    sb.append("Content-Type: application/json; charset=utf-8\r\n")
                    sb.append("Content-Length: ${bytes.size}\r\n")
                    sb.append("Connection: ${if (wantKeepAlive) "keep-alive" else "close"}\r\n\r\n")
                    output.write(sb.toString().toByteArray(Charsets.UTF_8))
                    output.write(bytes)
                    output.flush()
                    if (!wantKeepAlive) break
                    continue
                }

                // 漫画专用管理/预拉路由（不依赖 query.url）
                if (path == "/proxy/comic-cache-clear") {
                    val cleared = clearComicImageCache()
                    val json = """{"ok":true,"clearedBytes":$cleared}"""
                    val bytes = json.toByteArray(Charsets.UTF_8)
                    val sb = StringBuilder()
                    sb.append("HTTP/1.1 200 OK\r\n")
                    sb.append("Access-Control-Allow-Origin: *\r\n")
                    sb.append("Content-Type: application/json; charset=utf-8\r\n")
                    sb.append("Content-Length: ${bytes.size}\r\n")
                    sb.append("Connection: ${if (wantKeepAlive) "keep-alive" else "close"}\r\n\r\n")
                    output.write(sb.toString().toByteArray(Charsets.UTF_8))
                    output.write(bytes)
                    output.flush()
                    if (!wantKeepAlive) break
                    continue
                }

                if (path == "/proxy/comic-prefetch" && method == "POST") {
                    val clen = reqHeaders["content-length"]?.toIntOrNull() ?: 0
                    val bodyStr = if (clen in 1..524288) {
                        val buf = CharArray(clen)
                        var offset = 0
                        while (offset < clen) {
                            val n = reader.read(buf, offset, clen - offset)
                            if (n <= 0) break
                            offset += n
                        }
                        String(buf, 0, offset)
                    } else "{}"
                    val queued = try { scheduleComicPrefetch(bodyStr) } catch (_: Exception) { 0 }
                    val json = """{"ok":true,"queued":$queued}"""
                    val bytes = json.toByteArray(Charsets.UTF_8)
                    val sb = StringBuilder()
                    sb.append("HTTP/1.1 202 Accepted\r\n")
                    sb.append("Access-Control-Allow-Origin: *\r\n")
                    sb.append("Content-Type: application/json; charset=utf-8\r\n")
                    sb.append("Content-Length: ${bytes.size}\r\n")
                    sb.append("Connection: ${if (wantKeepAlive) "keep-alive" else "close"}\r\n\r\n")
                    output.write(sb.toString().toByteArray(Charsets.UTF_8))
                    output.write(bytes)
                    output.flush()
                    if (!wantKeepAlive) break
                    continue
                }

                // 短路径伪静态 DLNA 路由：/dlna/<token>/playlist.m3u8 | s0000.ts | k000.key | video.mp4
                val dlnaMatch = dlnaPathRegex.matchEntire(path)
                if (dlnaMatch != null) {
                    val token = dlnaMatch.groupValues[1]
                    val fileName = dlnaMatch.groupValues[2]
                    val session = getDlnaSession(token)
                    if (session == null) {
                        writeText(output, 404, "Not Found", "DLNA session expired", keepAlive = false)
                        break
                    }
                    val okKeep = try {
                        handleDlnaShortRequest(output, method, session, fileName, reqHeaders["range"], wantKeepAlive)
                    } catch (_: java.io.IOException) {
                        false
                    } catch (e: Exception) {
                        writeText(output, 502, "Bad Gateway", "DLNA proxy error: ${e.message}", keepAlive = false)
                        false
                    }
                    if (!okKeep || !wantKeepAlive) break
                    continue
                }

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
                    writeDlnaHeaders(output, 200, "OK", headCt, -1, acceptRanges = path == "/proxy/media", keepAlive = false)
                    output.flush()
                    break
                }

                val canKeepAlive = try {
                    when (path) {
                        "/proxy/m3u8", "/proxy/index.m3u8" ->
                            handleM3u8(output, targetUrl, adFilter, referer, publicBaseUrl, wantKeepAlive)
                        "/proxy/image" ->
                            handleCoverImage(
                                output = output,
                                targetUrl = targetUrl,
                                referer = referer,
                                forceBypass = query.containsKey("_r"),
                                keepAlive = wantKeepAlive
                            )
                        "/proxy/comic-image" ->
                            handleComicImage(
                                output = output,
                                targetUrl = targetUrl,
                                referer = query["referer"] ?: "",
                                origin = query["origin"] ?: "",
                                ua = query["ua"] ?: "",
                                useProxy = query["useProxy"] == "1",
                                manualProxyUrl = query["proxy"] ?: "",
                                fast = query["fast"] == "1",
                                forceBypass = query.containsKey("_r"),
                                keepAlive = wantKeepAlive
                            )
                        "/proxy/media" ->
                            handleMediaRange(output, targetUrl, referer, reqHeaders["range"], wantKeepAlive, allowChunkCache = true)
                        "/proxy/ts" -> {
                            val range = reqHeaders["range"]
                            if (range.isNullOrBlank()) {
                                handleCachedTs(output, targetUrl, referer, wantKeepAlive, isLanDlna = !isLocalLoopback)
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

    private fun handleComicImage(
        output: OutputStream,
        targetUrl: String,
        referer: String,
        origin: String,
        ua: String,
        useProxy: Boolean,
        manualProxyUrl: String,
        fast: Boolean = false,
        forceBypass: Boolean = false,
        keepAlive: Boolean
    ): Boolean {
        val cacheKey = "${if (useProxy) "P" else "D"}::$referer::$targetUrl"
        if (!forceBypass) {
            val cached = getCachedComicImage(cacheKey)
            if (cached != null) {
                val (hit, tier) = cached
                val connHeader = if (keepAlive) "keep-alive" else "close"
                val sb = StringBuilder()
                sb.append("HTTP/1.1 200 OK\r\n")
                sb.append("Content-Type: ${hit.contentType}\r\n")
                sb.append("Access-Control-Allow-Origin: *\r\n")
                sb.append("Cache-Control: public, max-age=604800\r\n")
                sb.append("X-CineBox-Comic-Cache: $tier\r\n")
                sb.append("Content-Length: ${hit.data.size}\r\n")
                sb.append("Connection: $connHeader\r\n\r\n")
                output.write(sb.toString().toByteArray(Charsets.UTF_8))
                output.write(hit.data)
                output.flush()
                return keepAlive
            }
        }

        val fetched = fetchComicImageCoalesced(
            targetUrl = targetUrl,
            referer = referer,
            origin = origin,
            ua = ua,
            useProxy = useProxy,
            manualProxyUrl = manualProxyUrl,
            fast = fast,
            forceBypass = forceBypass
        )
        if (fetched == null) {
            writeText(output, 502, "Image Fetch Failed", "Comic image fetch failed", keepAlive = false)
            return false
        }

        val connHeader = if (keepAlive) "keep-alive" else "close"
        val sb = StringBuilder()
        sb.append("HTTP/1.1 200 OK\r\n")
        sb.append("Content-Type: ${fetched.contentType}\r\n")
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("Cache-Control: public, max-age=604800\r\n")
        sb.append("X-CineBox-Comic-Cache: MISS\r\n")
        sb.append("Content-Length: ${fetched.data.size}\r\n")
        sb.append("Connection: $connHeader\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.UTF_8))
        output.write(fetched.data)
        output.flush()
        return keepAlive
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

    private fun handleDlnaShortRequest(
        output: OutputStream,
        method: String,
        session: DlnaShortSession,
        fileName: String,
        rangeHeader: String?,
        wantKeepAlive: Boolean
    ): Boolean {
        if (fileName == "playlist.m3u8") {
            val bytes = session.playlistBytes ?: run {
                writeText(output, 404, "Not Found", "Playlist unavailable", keepAlive = false)
                return false
            }
            writeDlnaHeaders(
                output = output,
                code = 200,
                reason = "OK",
                contentType = session.contentType,
                contentLength = bytes.size.toLong(),
                acceptRanges = false,
                keepAlive = wantKeepAlive
            )
            if (method != "HEAD") {
                output.write(bytes)
            }
            output.flush()
            return wantKeepAlive
        }

        if (fileName == "video.mp4") {
            if (method == "HEAD") {
                writeDlnaHeaders(
                    output = output,
                    code = 200,
                    reason = "OK",
                    contentType = session.contentType,
                    contentLength = session.contentLength,
                    acceptRanges = true,
                    keepAlive = wantKeepAlive && session.contentLength >= 0L
                )
                output.flush()
                return wantKeepAlive && session.contentLength >= 0L
            }
            return handleMediaRange(output, session.rawUrl, session.referer, rangeHeader, wantKeepAlive, allowChunkCache = true)
        }

        if (fileName.startsWith("s") && fileName.endsWith(".ts")) {
            val idx = fileName.substring(1, fileName.length - 3).toIntOrNull()
            val segUrl = if (idx != null) session.segmentUrls.getOrNull(idx) else null
            if (segUrl.isNullOrBlank()) {
                writeText(output, 404, "Not Found", "Segment not found", keepAlive = false)
                return false
            }
            if (method == "HEAD") {
                val cached = getCachedSegment(segUrl)
                val len = cached?.data?.size?.toLong() ?: -1L
                writeDlnaHeaders(output, 200, "OK", "video/mp2t", len, acceptRanges = false, keepAlive = wantKeepAlive && len >= 0L)
                output.flush()
                return wantKeepAlive && len >= 0L
            }
            return if (rangeHeader.isNullOrBlank()) {
                handleCachedTs(output, segUrl, session.referer, wantKeepAlive, isLanDlna = true)
            } else {
                handleBinary(output, segUrl, session.referer, rangeHeader, wantKeepAlive, measureSpeed = true)
            }
        }

        if (fileName.startsWith("k") && fileName.endsWith(".key")) {
            val idx = fileName.substring(1, fileName.length - 4).toIntOrNull()
            val keyUrl = if (idx != null) session.keyUrls.getOrNull(idx) else null
            if (keyUrl.isNullOrBlank()) {
                writeText(output, 404, "Not Found", "Key not found", keepAlive = false)
                return false
            }
            if (method == "HEAD") {
                writeDlnaHeaders(output, 200, "OK", "application/octet-stream", -1L, acceptRanges = false, keepAlive = false)
                output.flush()
                return false
            }
            return handleBinary(output, keyUrl, session.referer, rangeHeader, wantKeepAlive, measureSpeed = false)
        }

        writeText(output, 404, "Not Found", "Unknown DLNA asset", keepAlive = false)
        return false
    }

    private fun handleCachedTs(
        output: OutputStream,
        targetUrl: String,
        referer: String,
        keepAlive: Boolean,
        isLanDlna: Boolean = false
    ): Boolean {
        // 1. LRU 内存缓存命中：零延迟直接下发，同时调度后续并发预取
        getCachedSegment(targetUrl)?.let { hit ->
            schedulePrefetchAfter(targetUrl, referer, isLanDlna)
            return writeCachedTsResponse(output, hit, "HIT", keepAlive)
        }

        // 2. 命中后台在途预取：合流等待复用，不重复建连
        inflightSlots[targetUrl]?.let { existing ->
            schedulePrefetchAfter(targetUrl, referer, isLanDlna)
            val waited = existing.awaitResult()
            if (waited != null) {
                return writeCachedTsResponse(output, waited, "HIT", keepAlive)
            }
        }

        // 3. Cache-MISS 流式直通：先立刻拉起后续预取，同时边读边写（零首包阻塞）
        val mySession = playlistSessionId.get()
        schedulePrefetchAfter(targetUrl, referer, isLanDlna)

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

        var masterHeight = 0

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
                val mh = VideoResolutionParser.parseHlsMasterResolution(text)
                if (mh > masterHeight) masterHeight = mh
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
                        return StreamProbeOutcome(false, ttfbMs, 0.0, host, masterHeight)
                    }
                    val body = resp.body ?: return StreamProbeOutcome(false, ttfbMs, 0.0, host, masterHeight)
                    var bytesRead = 0
                    val sampleBuf = ByteArray(PROBE_MAX_BYTES)
                    val buf = ByteArray(16384)
                    val readStart = System.nanoTime()
                    try {
                        body.byteStream().use { stream ->
                            while (bytesRead < PROBE_MAX_BYTES) {
                                val r = stream.read(buf, 0, min(buf.size, PROBE_MAX_BYTES - bytesRead))
                                if (r <= 0) break
                                System.arraycopy(buf, 0, sampleBuf, bytesRead, r)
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
                    val parsedHeight = if (bytesRead >= 16) {
                        VideoResolutionParser.parseVideoHeightFromBytes(sampleBuf, bytesRead)
                    } else 0
                    val finalHeight = if (parsedHeight > 0) parsedHeight else masterHeight
                    return StreamProbeOutcome(
                        ok = bytesRead >= 16_384,
                        ttfbMs = ttfbMs,
                        kbps = if (kbps.isFinite()) kbps else 0.0,
                        sampleHost = host,
                        videoHeight = finalHeight
                    )
                }
            }
            StreamProbeOutcome(false, timeoutMs.toInt(), 0.0, host, masterHeight)
        } catch (_: Throwable) {
            StreamProbeOutcome(false, timeoutMs.toInt(), 0.0, extractHost(rawUrl), masterHeight)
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
        publicBaseUrl: String,
        shortUrlBuilder: ((absUrl: String, kind: String) -> String)? = null
    ): FilteredM3u8Result {
        val lines = content.replace("\r\n", "\n").split("\n")
        val isMaster = lines.any { it.startsWith("#EXT-X-STREAM-INF") }

        fun resolve(raw: String): String = try {
            URI(baseUrl).resolve(raw).toString()
        } catch (_: Exception) {
            raw
        }

        fun wrap(url: String, kind: String): String {
            if (shortUrlBuilder != null && (kind == "ts" || kind == "key")) {
                return shortUrlBuilder(url, kind)
            }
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

    private fun writeDlnaHeaders(
        output: OutputStream,
        code: Int,
        reason: String,
        contentType: String,
        contentLength: Long,
        acceptRanges: Boolean,
        keepAlive: Boolean
    ) {
        try {
            val canKeep = keepAlive && contentLength >= 0L
            val header = buildString {
                append("HTTP/1.1 $code $reason\r\n")
                append("Content-Type: $contentType\r\n")
                append("Access-Control-Allow-Origin: *\r\n")
                append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                append("Access-Control-Allow-Headers: *\r\n")
                append("transferMode.dlna.org: Streaming\r\n")
                append("contentFeatures.dlna.org: $DLNA_CONTENT_FEATURES\r\n")
                append("Accept-Ranges: ${if (acceptRanges) "bytes" else "none"}\r\n")
                if (contentLength >= 0L) append("Content-Length: $contentLength\r\n")
                append("Connection: ${if (canKeep) "keep-alive" else "close"}\r\n\r\n")
            }
            output.write(header.toByteArray(Charsets.UTF_8))
        } catch (_: Exception) {
            // ignore broken pipe
        }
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

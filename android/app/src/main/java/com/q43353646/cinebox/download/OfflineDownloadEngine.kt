package com.q43353646.cinebox.download

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import com.q43353646.cinebox.plugins.AndroidStreamSniffer
import com.q43353646.cinebox.plugins.LocalStreamProxyServer
import com.q43353646.cinebox.plugins.SharedComicCookieStore
import com.q43353646.cinebox.plugins.SharedOkHttp
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.net.URI
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class AndroidNetworkStatus(
    val type: String, // wifi | cellular | none | unknown
    val isWifi: Boolean,
    val isMetered: Boolean
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("type", type)
        put("isWifi", isWifi)
        put("isMetered", isMetered)
    }
}

data class CompletedOfflineVideoHit(
    val taskId: String,
    val localPlayUrl: String,
    val isHls: Boolean,
    val danmakuJson: String?,
    val sourceName: String,
    val episodeName: String
)

/**
 * Android 原生离线缓存引擎（单例）：
 * - Vue 端 CineDownloadPlugin 与纯原生播放器 NativePlayerActivity 共享同一队列、同一持久化索引；
 * - 独立落盘至 filesDir/cinebox-offline，与临时缓存完全物理隔离；
 * - 支持 500MB 磁盘安全红线、Wi-Fi 断开切换蜂窝流量自动暂停保护、6 路并发拉切片/拉图与断点续传。
 */
object OfflineDownloadEngine {
    private const val DEFAULT_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    private const val MAX_CONCURRENT_TASKS = 2
    private const val TASK_ITEM_CONCURRENCY = 6
    const val LOW_DISK_THRESHOLD_BYTES = 500L * 1024L * 1024L

    private val adUrlRegex = Regex(
        """(/ad/|/ads/|/advert|/commercial|/promo/|guanggao|ad_ts|_ad\.ts)""",
        RegexOption.IGNORE_CASE
    )

    interface Listener {
        fun onStateUpdated(snapshot: JSONObject)
        fun onNetworkChanged(network: AndroidNetworkStatus, pausedByCellular: Boolean)
    }

    private class ActiveControl(val cancelled: AtomicBoolean = AtomicBoolean(false)) {
        @Volatile
        var future: Future<*>? = null
        fun abort() {
            cancelled.set(true)
            future?.cancel(true)
        }
    }

    private class Record(
        val task: JSONObject,
        val comicPages: JSONArray? = null,
        val requiresProxy: Boolean = false,
        val manualProxyUrl: String = ""
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private val taskExecutor = Executors.newFixedThreadPool(MAX_CONCURRENT_TASKS)
    private val lock = Any()
    private val records = LinkedHashMap<String, Record>()
    private val activeControls = ConcurrentHashMap<String, ActiveControl>()
    private val pausedReasonMap = ConcurrentHashMap<String, String>()
    private val cellularAllowedOnceIds = ConcurrentHashMap.newKeySet<String>()
    private val listeners = ConcurrentHashMap.newKeySet<Listener>()

    @Volatile
    private var appContext: Context? = null
    @Volatile
    private var activeActivityRef: WeakReference<Activity>? = null
    @Volatile
    private var rootDir: File? = null
    @Volatile
    private var indexFile: File? = null
    @Volatile
    private var allowCellularGlobal: Boolean = false
    @Volatile
    private var networkCallbackRegistered: Boolean = false
    @Volatile
    private var lastNetwork: AndroidNetworkStatus = AndroidNetworkStatus("unknown", false, false)

    private val emitScheduled = AtomicBoolean(false)
    private var lastNotifyUpdateMs = 0L

    fun init(context: Context, activity: Activity? = null) {
        if (activity != null) {
            activeActivityRef = WeakReference(activity)
        }
        val app = context.applicationContext
        synchronized(lock) {
            if (appContext == null) {
                appContext = app
                val dir = File(app.filesDir, "cinebox-offline")
                if (!dir.exists()) dir.mkdirs()
                rootDir = dir
                indexFile = File(dir, "index.json")
                LocalStreamProxyServer.setOfflineRootDir(dir)
                loadIndexLocked()
                lastNetwork = queryNetworkStatus()
                registerNetworkMonitor(app)
            }
        }
    }

    fun updateActiveActivity(activity: Activity?) {
        if (activity != null) {
            activeActivityRef = WeakReference(activity)
        }
    }

    fun addListener(listener: Listener) {
        listeners.add(listener)
    }

    fun removeListener(listener: Listener) {
        listeners.remove(listener)
    }

    fun setAllowCellularGlobal(allow: Boolean) {
        allowCellularGlobal = allow
    }

    fun isAllowCellularGlobal(): Boolean = allowCellularGlobal

    fun queryNetworkStatus(): AndroidNetworkStatus {
        val ctx = appContext ?: return AndroidNetworkStatus("unknown", false, false)
        return try {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return AndroidNetworkStatus("unknown", false, false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val net = cm.activeNetwork ?: return AndroidNetworkStatus("none", false, false)
                val caps = cm.getNetworkCapabilities(net) ?: return AndroidNetworkStatus("none", false, false)
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                    return AndroidNetworkStatus("none", false, false)
                }
                val isWifiOrEth =
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                val isCell = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                val metered = !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
                when {
                    isWifiOrEth -> AndroidNetworkStatus("wifi", true, false)
                    isCell -> AndroidNetworkStatus("cellular", false, true)
                    else -> AndroidNetworkStatus("unknown", !metered, metered)
                }
            } else {
                @Suppress("DEPRECATION")
                val info = cm.activeNetworkInfo
                if (info == null || !info.isConnected) {
                    AndroidNetworkStatus("none", false, false)
                } else {
                    @Suppress("DEPRECATION")
                    val isWifi = info.type == ConnectivityManager.TYPE_WIFI || info.type == ConnectivityManager.TYPE_ETHERNET
                    if (isWifi) AndroidNetworkStatus("wifi", true, false)
                    else AndroidNetworkStatus("cellular", false, true)
                }
            }
        } catch (_: Throwable) {
            AndroidNetworkStatus("unknown", false, false)
        }
    }

    private fun registerNetworkMonitor(ctx: Context) {
        if (networkCallbackRegistered || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
        try {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = handleNetworkChange()
                override fun onLost(network: Network) = handleNetworkChange()
                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = handleNetworkChange()
            })
            networkCallbackRegistered = true
        } catch (_: Throwable) {
            // ignore
        }
    }

    private fun handleNetworkChange() {
        val next = queryNetworkStatus()
        val prev = lastNetwork
        if (next == prev) return
        lastNetwork = next

        var pausedByCellular = false
        // Wi-Fi 断开切换至移动流量：自动暂停未获流量授权的进行中任务，杜绝偷跑流量
        if (next.type == "cellular" && !allowCellularGlobal) {
            val toPause = mutableListOf<String>()
            synchronized(lock) {
                for ((id, rec) in records) {
                    val st = rec.task.optString("status", "")
                    if ((st == "queued" || st == "resolving" || st == "downloading") && !cellularAllowedOnceIds.contains(id)) {
                        toPause.add(id)
                    }
                }
            }
            if (toPause.isNotEmpty()) {
                for (id in toPause) {
                    pauseTaskInternal(id, "cellular")
                }
                pausedByCellular = true
            }
        }

        mainHandler.post {
            for (l in listeners) {
                try {
                    l.onNetworkChanged(next, pausedByCellular)
                } catch (_: Throwable) {}
            }
        }
        emitSnapshot(immediate = true)
    }

    fun getFreeDiskBytes(): Long {
        val dir = rootDir ?: return Long.MAX_VALUE
        return try {
            val sf = StatFs(dir.absolutePath)
            sf.availableBytes
        } catch (_: Throwable) {
            Long.MAX_VALUE
        }
    }

    private fun isLowDisk(): Boolean = getFreeDiskBytes() < LOW_DISK_THRESHOLD_BYTES

    private fun hashDir(id: String): String {
        val md = MessageDigest.getInstance("SHA-1")
        return md.digest(id.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
            .take(16)
    }

    private fun getTaskDir(kind: String, taskId: String): File {
        val base = rootDir ?: throw IllegalStateException("OfflineDownloadEngine not initialized")
        val bucket = if (kind == "video") "video" else "comic"
        return File(File(base, bucket), hashDir(taskId))
    }

    private fun getTaskRelPrefix(kind: String, taskId: String): String {
        val bucket = if (kind == "video") "video" else "comic"
        return "$bucket/${hashDir(taskId)}"
    }

    private fun loadIndexLocked() {
        val f = indexFile ?: return
        if (!f.exists()) return
        try {
            val arr = JSONArray(f.readText(Charsets.UTF_8))
            val base = rootDir ?: return
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val task = item.optJSONObject("task") ?: continue
                val id = task.optString("id", "")
                if (id.isBlank()) continue
                val st = task.optString("status", "")
                if (st == "downloading" || st == "resolving" || st == "queued") {
                    task.put("status", "paused")
                    task.put("speedBytesPerSec", 0)
                    if (task.optString("pausedReason", "").isBlank()) {
                        task.put("pausedReason", "user")
                    }
                }
                if (st == "completed") {
                    val rel = task.optString("localRelPath", "")
                    if (rel.isNotBlank() && !File(base, rel).exists()) continue
                }
                records[id] = Record(
                    task = task,
                    comicPages = item.optJSONArray("comicPages"),
                    requiresProxy = item.optBoolean("requiresProxy", false),
                    manualProxyUrl = item.optString("manualProxyUrl", "")
                )
            }
        } catch (_: Throwable) {
            // ignore corrupted index
        }
    }

    private fun persistIndex() {
        val f = indexFile ?: return
        try {
            val arr = JSONArray()
            synchronized(lock) {
                for (rec in records.values) {
                    val obj = JSONObject()
                    obj.put("task", JSONObject(rec.task.toString()))
                    if (rec.comicPages != null) obj.put("comicPages", JSONArray(rec.comicPages.toString()))
                    obj.put("requiresProxy", rec.requiresProxy)
                    obj.put("manualProxyUrl", rec.manualProxyUrl)
                    arr.put(obj)
                }
            }
            val tmp = File(f.parentFile, "index.json.tmp")
            tmp.writeText(arr.toString(), Charsets.UTF_8)
            if (!tmp.renameTo(f)) {
                f.writeText(arr.toString(), Charsets.UTF_8)
                tmp.delete()
            }
        } catch (_: Throwable) {
            // ignore
        }
    }

    fun getSnapshot(): JSONObject {
        val tasksArr = JSONArray()
        var videoBytes = 0L
        var comicBytes = 0L
        val sorted: List<JSONObject>
        synchronized(lock) {
            sorted = records.values
                .map { JSONObject(it.task.toString()) }
                .sortedByDescending { it.optLong("createdAt", 0L) }
            for (t in sorted) {
                val sz = t.optLong("downloadedBytes", 0L).coerceAtLeast(0L)
                if (t.optString("kind") == "video") videoBytes += sz else comicBytes += sz
            }
        }
        for (t in sorted) tasksArr.put(t)

        val stats = JSONObject().apply {
            put("totalUsedBytes", videoBytes + comicBytes)
            put("videoUsedBytes", videoBytes)
            put("comicUsedBytes", comicBytes)
            put("freeDiskBytes", getFreeDiskBytes())
            put("lowDiskThresholdBytes", LOW_DISK_THRESHOLD_BYTES)
            put("offlineRootDir", rootDir?.absolutePath ?: "")
        }

        val net = queryNetworkStatus()
        lastNetwork = net
        return JSONObject().apply {
            put("tasks", tasksArr)
            put("stats", stats)
            put("network", net.toJson())
        }
    }

    /**
     * 供 NativePlayerActivity 直接查是否命中已完成离线缓存（实现手机端全局离线优先秒播）
     */
    fun findCompletedVideoEpisode(mediaKey: String, episodeIndex: Int): CompletedOfflineVideoHit? {
        val base = rootDir ?: return null
        val id = "video:$mediaKey:$episodeIndex"
        val task: JSONObject? = synchronized(lock) {
            records[id]?.task?.let { JSONObject(it.toString()) }
        }
        if (task == null || task.optString("status") != "completed") return null
        val rel = task.optString("localRelPath", "")
        if (rel.isBlank() || !File(base, rel).exists()) return null
        val proxyBase = LocalStreamProxyServer.getBaseUrl()
        if (proxyBase.isBlank()) return null

        val dmRel = task.optString("danmakuRelPath", "")
        val dmJson = if (dmRel.isNotBlank()) {
            val f = File(base, dmRel)
            if (f.exists()) try { f.readText(Charsets.UTF_8) } catch (_: Throwable) { null } else null
        } else null

        return CompletedOfflineVideoHit(
            taskId = id,
            localPlayUrl = "$proxyBase/offline/$rel",
            isHls = task.optBoolean("isHls", rel.endsWith(".m3u8", true)),
            danmakuJson = dmJson,
            sourceName = task.optString("sourceName", "本地离线"),
            episodeName = task.optString("subTitle", "")
        )
    }

    fun getVideoEpisodeStatuses(mediaKey: String): Map<Int, String> {
        val out = mutableMapOf<Int, String>()
        synchronized(lock) {
            for (rec in records.values) {
                val t = rec.task
                if (t.optString("kind") == "video" && t.optString("groupKey") == mediaKey) {
                    val idx = t.optJSONObject("meta")?.optInt("episodeIndex", -1) ?: -1
                    if (idx >= 0) out[idx] = t.optString("status", "")
                }
            }
        }
        return out
    }

    fun saveVideoDanmaku(taskId: String, danmakuJson: String): Boolean {
        if (danmakuJson.isBlank()) return false
        val relPrefix: String
        val dir: File
        synchronized(lock) {
            val rec = records[taskId] ?: return false
            if (rec.task.optString("kind") != "video") return false
            relPrefix = getTaskRelPrefix("video", taskId)
            dir = getTaskDir("video", taskId)
        }
        return try {
            if (!dir.exists()) dir.mkdirs()
            File(dir, "danmaku.json").writeText(danmakuJson, Charsets.UTF_8)
            synchronized(lock) {
                records[taskId]?.task?.put("danmakuRelPath", "$relPrefix/danmaku.json")
            }
            persistIndex()
            emitSnapshot(immediate = false)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun stripLocalProxyUrl(raw: String): String {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("http://127.0.0.1:", true)) return trimmed
        return try {
            val qIdx = trimmed.indexOf('?')
            if (qIdx < 0) return trimmed
            for (pair in trimmed.substring(qIdx + 1).split("&")) {
                val eq = pair.indexOf('=')
                if (eq > 0 && pair.substring(0, eq) == "url") {
                    return java.net.URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                }
            }
            trimmed
        } catch (_: Throwable) {
            trimmed
        }
    }

    fun enqueueVideos(requests: JSONArray): JSONObject {
        val lowDisk = isLowDisk()
        val now = System.currentTimeMillis()
        synchronized(lock) {
            for (i in 0 until requests.length()) {
                val req = requests.optJSONObject(i) ?: continue
                val mediaKey = req.optString("mediaKey", "")
                val epUrl = req.optString("episodeUrl", "")
                val epIdx = req.optInt("episodeIndex", 0)
                if (mediaKey.isBlank() || epUrl.isBlank()) continue

                val id = "video:$mediaKey:$epIdx"
                val existing = records[id]
                val existStatus = existing?.task?.optString("status", "") ?: ""
                if (existStatus == "completed" || existStatus == "downloading" || existStatus == "resolving" || existStatus == "queued") {
                    continue
                }

                if (req.optBoolean("allowCellular", false)) {
                    cellularAllowedOnceIds.add(id)
                }

                val meta = JSONObject().apply {
                    put("mediaKey", mediaKey)
                    put("episodeIndex", epIdx)
                    put("episodeName", req.optString("episodeName", "第 ${epIdx + 1} 集"))
                    put("episodeUrl", epUrl)
                    put("needsSniff", req.optBoolean("needsSniff", false))
                    put("requiresProxy", req.optBoolean("requiresProxy", false))
                    put("referer", req.optString("referer", ""))
                    put("adFilter", req.optBoolean("adFilter", true))
                    if (req.has("episodeNumber")) put("episodeNumber", req.optInt("episodeNumber", epIdx + 1))
                    val fb = req.optJSONArray("fallbackSources")
                    if (fb != null && fb.length() > 0) {
                        val copy = JSONArray()
                        val limit = minOf(fb.length(), 24)
                        for (k in 0 until limit) {
                            fb.optJSONObject(k)?.let { copy.put(it) }
                        }
                        put("fallbackSources", copy)
                    }
                }

                val task = JSONObject().apply {
                    put("id", id)
                    put("kind", "video")
                    put("groupKey", mediaKey)
                    put("title", req.optString("title", "未命名影片"))
                    put("subTitle", req.optString("episodeName", "第 ${epIdx + 1} 集"))
                    put("cover", stripLocalProxyUrl(req.optString("poster", "")))
                    put("sourceId", req.optString("sourceId", ""))
                    put("sourceName", req.optString("sourceName", ""))
                    put("sourceType", req.optString("sourceType", "api"))
                    put("status", if (lowDisk) "paused" else "queued")
                    put("progress", existing?.task?.optInt("progress", 0) ?: 0)
                    put("doneItems", existing?.task?.optInt("doneItems", 0) ?: 0)
                    put("totalItems", existing?.task?.optInt("totalItems", 0) ?: 0)
                    put("downloadedBytes", existing?.task?.optLong("downloadedBytes", 0L) ?: 0L)
                    put("speedBytesPerSec", 0L)
                    if (lowDisk) {
                        put("error", "设备剩余空间不足 500 MB，请先清理空间")
                        put("pausedReason", "low-disk")
                    }
                    put("createdAt", existing?.task?.optLong("createdAt", now + i) ?: (now + i))
                    put("updatedAt", now)
                    put("meta", meta)
                }
                records[id] = Record(task = task)
            }
        }
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    fun enqueueComics(requests: JSONArray): JSONObject {
        val lowDisk = isLowDisk()
        val now = System.currentTimeMillis()
        synchronized(lock) {
            for (i in 0 until requests.length()) {
                val req = requests.optJSONObject(i) ?: continue
                val sourceId = req.optString("sourceId", "")
                val comicId = req.optString("comicId", "")
                val chapterId = req.optString("chapterId", "")
                val pages = req.optJSONArray("pages")
                if (sourceId.isBlank() || comicId.isBlank() || chapterId.isBlank()) continue

                val id = "comic:$sourceId:$comicId:$chapterId"
                val existing = records[id]
                val existStatus = existing?.task?.optString("status", "") ?: ""
                if (existStatus == "completed" || existStatus == "downloading" || existStatus == "resolving" || existStatus == "queued") {
                    continue
                }

                if (req.optBoolean("allowCellular", false)) {
                    cellularAllowedOnceIds.add(id)
                }

                val chIdx = req.optInt("chapterIndex", 0)
                val comicKey = req.optString("comicKey", "$sourceId:$comicId")
                val meta = JSONObject().apply {
                    put("comicKey", comicKey)
                    put("comicId", comicId)
                    put("chapterId", chapterId)
                    put("chapterTitle", req.optString("chapterTitle", "第 ${chIdx + 1} 话"))
                    put("chapterIndex", chIdx)
                    if (req.has("totalChapters")) put("totalChapters", req.optInt("totalChapters", 0))
                    req.optJSONObject("extra")?.let { put("extra", it) }
                    put("pageCount", pages?.length() ?: 0)
                }

                val task = JSONObject().apply {
                    put("id", id)
                    put("kind", "comic")
                    put("groupKey", comicKey)
                    put("title", req.optString("title", "未命名漫画"))
                    put("subTitle", req.optString("chapterTitle", "第 ${chIdx + 1} 话"))
                    put("cover", stripLocalProxyUrl(req.optString("cover", "")))
                    put("coverReferer", req.optString("coverReferer", ""))
                    put("sourceId", sourceId)
                    put("sourceName", req.optString("sourceName", ""))
                    put("status", if (lowDisk) "paused" else "queued")
                    put("progress", existing?.task?.optInt("progress", 0) ?: 0)
                    put("doneItems", existing?.task?.optInt("doneItems", 0) ?: 0)
                    put("totalItems", pages?.length() ?: existing?.task?.optInt("totalItems", 0) ?: 0)
                    put("downloadedBytes", existing?.task?.optLong("downloadedBytes", 0L) ?: 0L)
                    put("speedBytesPerSec", 0L)
                    if (lowDisk) {
                        put("error", "设备剩余空间不足 500 MB，请先清理空间")
                        put("pausedReason", "low-disk")
                    }
                    put("createdAt", existing?.task?.optLong("createdAt", now + i) ?: (now + i))
                    put("updatedAt", now)
                    put("meta", meta)
                }
                records[id] = Record(
                    task = task,
                    comicPages = pages,
                    requiresProxy = req.optBoolean("requiresProxy", false),
                    manualProxyUrl = req.optString("manualProxyUrl", "")
                )
            }
        }
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    private fun pauseTaskInternal(taskId: String, reason: String) {
        pausedReasonMap[taskId] = reason
        activeControls.remove(taskId)?.abort()
        synchronized(lock) {
            val rec = records[taskId] ?: return
            if (rec.task.optString("status") == "completed") return
            rec.task.put("status", "paused")
            rec.task.put("pausedReason", reason)
            rec.task.put("speedBytesPerSec", 0L)
            rec.task.put("updatedAt", System.currentTimeMillis())
            if (reason == "low-disk") {
                rec.task.put("error", "设备剩余空间不足 500 MB，已自动暂停")
            } else if (reason == "cellular") {
                rec.task.put("error", "已切换至移动网络，已自动暂停，可手动继续用流量下载")
            }
        }
    }

    fun pauseTask(taskId: String, reason: String = "user"): JSONObject {
        pauseTaskInternal(taskId, reason)
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    fun pauseAll(reason: String = "user"): JSONObject {
        val ids = mutableListOf<String>()
        synchronized(lock) {
            for ((id, rec) in records) {
                val st = rec.task.optString("status")
                if (st == "queued" || st == "resolving" || st == "downloading") ids.add(id)
            }
        }
        for (id in ids) pauseTaskInternal(id, reason)
        persistIndex()
        updateForegroundService()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    fun resumeTask(taskId: String, allowCellular: Boolean = false): JSONObject {
        if (isLowDisk()) {
            pauseTaskInternal(taskId, "low-disk")
            persistIndex()
            emitSnapshot(immediate = true)
            return getSnapshot()
        }
        if (allowCellular) cellularAllowedOnceIds.add(taskId)
        pausedReasonMap.remove(taskId)
        synchronized(lock) {
            val rec = records[taskId] ?: return getSnapshot()
            if (rec.task.optString("status") == "completed") return getSnapshot()
            rec.task.put("status", "queued")
            rec.task.remove("pausedReason")
            rec.task.remove("error")
            rec.task.put("updatedAt", System.currentTimeMillis())
        }
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    fun resumeAll(allowCellular: Boolean = false): JSONObject {
        if (isLowDisk()) return getSnapshot()
        synchronized(lock) {
            for ((id, rec) in records) {
                val st = rec.task.optString("status")
                if (st == "paused" || st == "error") {
                    if (allowCellular) cellularAllowedOnceIds.add(id)
                    pausedReasonMap.remove(id)
                    rec.task.put("status", "queued")
                    rec.task.remove("pausedReason")
                    rec.task.remove("error")
                    rec.task.put("updatedAt", System.currentTimeMillis())
                }
            }
        }
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    fun removeTask(taskId: String): JSONObject {
        activeControls.remove(taskId)?.abort()
        pausedReasonMap.remove(taskId)
        cellularAllowedOnceIds.remove(taskId)
        val kind: String? = synchronized(lock) {
            records.remove(taskId)?.task?.optString("kind")
        }
        if (kind != null) {
            try {
                getTaskDir(kind, taskId).deleteRecursively()
            } catch (_: Throwable) {}
        }
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    fun removeGroup(kind: String, groupKey: String): JSONObject {
        val ids = synchronized(lock) {
            records.values
                .filter { it.task.optString("kind") == kind && it.task.optString("groupKey") == groupKey }
                .map { it.task.optString("id") }
        }
        for (id in ids) removeTask(id)
        return getSnapshot()
    }

    fun clearAll(kind: String? = null): JSONObject {
        val ids = synchronized(lock) {
            records.values
                .filter { kind.isNullOrBlank() || it.task.optString("kind") == kind }
                .map { it.task.optString("id") }
        }
        for (id in ids) removeTask(id)
        return getSnapshot()
    }

    /**
     * 原地切换视频任务线路（保留原 taskId / episodeIndex / groupKey，清理旧残片并立即重新入队下载）
     * 支持单集或同剧多集一键换源重下
     */
    fun switchVideoSources(requests: JSONArray): JSONObject {
        val lowDisk = isLowDisk()
        val now = System.currentTimeMillis()
        val dirsToClean = ArrayList<File>()
        synchronized(lock) {
            for (i in 0 until requests.length()) {
                val req = requests.optJSONObject(i) ?: continue
                val taskId = req.optString("taskId", "")
                val epUrl = req.optString("episodeUrl", "")
                if (taskId.isBlank() || epUrl.isBlank()) continue
                val rec = records[taskId] ?: continue
                if (rec.task.optString("kind") != "video") continue
                if (rec.task.optString("status") == "completed") continue

                activeControls.remove(taskId)?.abort()
                pausedReasonMap.remove(taskId)
                if (req.optBoolean("allowCellular", false)) {
                    cellularAllowedOnceIds.add(taskId)
                }

                dirsToClean.add(getTaskDir("video", taskId))

                val task = rec.task
                val newSourceId = req.optString("sourceId", "")
                val newSourceName = req.optString("sourceName", "")
                val newSourceType = req.optString("sourceType", "api")
                val newEpName = req.optString("episodeName", "")
                task.put("sourceId", newSourceId)
                task.put("sourceName", newSourceName)
                task.put("sourceType", newSourceType)
                if (newEpName.isNotBlank()) {
                    task.put("subTitle", newEpName)
                }
                task.put("status", if (lowDisk) "paused" else "queued")
                task.put("progress", 0)
                task.put("doneItems", 0)
                task.put("totalItems", 0)
                task.put("downloadedBytes", 0L)
                task.put("speedBytesPerSec", 0L)
                task.remove("localRelPath")
                task.remove("danmakuRelPath")
                task.remove("coverRelPath")
                task.remove("isHls")
                if (lowDisk) {
                    task.put("error", "设备剩余空间不足 500 MB，请先清理空间")
                    task.put("pausedReason", "low-disk")
                } else {
                    task.remove("error")
                    task.remove("pausedReason")
                }
                task.put("updatedAt", now)

                val meta = task.optJSONObject("meta") ?: JSONObject().also { task.put("meta", it) }
                if (newEpName.isNotBlank()) meta.put("episodeName", newEpName)
                meta.put("episodeUrl", epUrl)
                meta.put("needsSniff", req.optBoolean("needsSniff", false))
                meta.put("requiresProxy", req.optBoolean("requiresProxy", false))
                meta.put("referer", req.optString("referer", ""))
            }
        }
        for (d in dirsToClean) {
            try {
                d.deleteRecursively()
            } catch (_: Throwable) {}
        }
        persistIndex()
        pumpQueue()
        emitSnapshot(immediate = true)
        return getSnapshot()
    }

    private fun pumpQueue() {
        synchronized(lock) {
            while (activeControls.size < MAX_CONCURRENT_TASKS) {
                val nextRec = records.values
                    .filter {
                        val id = it.task.optString("id")
                        it.task.optString("status") == "queued" && !activeControls.containsKey(id)
                    }
                    .minByOrNull { it.task.optLong("createdAt", 0L) }
                    ?: break

                if (isLowDisk()) {
                    for (r in records.values) {
                        val st = r.task.optString("status")
                        if (st == "queued" || st == "resolving" || st == "downloading") {
                            r.task.put("status", "paused")
                            r.task.put("pausedReason", "low-disk")
                            r.task.put("error", "设备剩余空间不足 500 MB，已自动暂停")
                        }
                    }
                    break
                }

                val taskId = nextRec.task.optString("id")
                val meta = nextRec.task.optJSONObject("meta")
                val isResolving = nextRec.task.optString("kind") == "video" &&
                    (meta?.optBoolean("needsSniff", false) == true)
                nextRec.task.put("status", if (isResolving) "resolving" else "downloading")
                nextRec.task.put("updatedAt", System.currentTimeMillis())
                val ctrl = ActiveControl()
                activeControls[taskId] = ctrl
                ctrl.future = taskExecutor.submit { runTask(nextRec, ctrl) }
            }
        }
        updateForegroundService()
    }

    private fun updateForegroundService() {
        val ctx = appContext ?: return
        var activeTitle = ""
        var activeSub = ""
        var activeProgress = 0
        var activeCount = 0
        synchronized(lock) {
            for (rec in records.values) {
                val st = rec.task.optString("status")
                if (st == "downloading" || st == "resolving" || st == "queued") {
                    activeCount++
                    if (activeTitle.isBlank() || st == "downloading") {
                        activeTitle = rec.task.optString("title", "CineBox")
                        activeSub = rec.task.optString("subTitle", "")
                        activeProgress = rec.task.optInt("progress", 0)
                    }
                }
            }
        }
        if (activeCount == 0) {
            OfflineDownloadService.stop(ctx)
            return
        }
        val now = System.currentTimeMillis()
        if (now - lastNotifyUpdateMs < 900L && activeProgress in 1..99) return
        lastNotifyUpdateMs = now
        val notifTitle = "正在缓存：$activeTitle${if (activeCount > 1) " 等 $activeCount 项" else ""}"
        val notifText = "$activeSub · $activeProgress%"
        OfflineDownloadService.startOrUpdate(ctx, notifTitle, notifText, activeProgress)
    }

    private fun emitSnapshot(immediate: Boolean) {
        if (immediate) {
            emitScheduled.set(false)
            val snap = getSnapshot()
            updateForegroundService()
            mainHandler.post {
                for (l in listeners) {
                    try { l.onStateUpdated(snap) } catch (_: Throwable) {}
                }
            }
            return
        }
        if (emitScheduled.compareAndSet(false, true)) {
            mainHandler.postDelayed({
                emitScheduled.set(false)
                val snap = getSnapshot()
                updateForegroundService()
                for (l in listeners) {
                    try { l.onStateUpdated(snap) } catch (_: Throwable) {}
                }
            }, 320L)
        }
    }

    private fun runTask(rec: Record, ctrl: ActiveControl) {
        val taskId = rec.task.optString("id")
        val kind = rec.task.optString("kind")
        try {
            if (kind == "video") {
                executeVideoTask(rec, ctrl)
            } else {
                executeComicTask(rec, ctrl)
            }
            if (!ctrl.cancelled.get()) {
                synchronized(lock) {
                    rec.task.put("status", "completed")
                    rec.task.put("progress", 100)
                    rec.task.put("speedBytesPerSec", 0L)
                    rec.task.remove("error")
                    rec.task.remove("pausedReason")
                    val now = System.currentTimeMillis()
                    rec.task.put("completedAt", now)
                    rec.task.put("updatedAt", now)
                }
                persistIndex()
            }
        } catch (t: Throwable) {
            synchronized(lock) {
                if (ctrl.cancelled.get() || pausedReasonMap.containsKey(taskId)) {
                    val reason = pausedReasonMap[taskId] ?: "user"
                    rec.task.put("status", "paused")
                    rec.task.put("pausedReason", reason)
                    rec.task.put("speedBytesPerSec", 0L)
                    rec.task.put("updatedAt", System.currentTimeMillis())
                } else {
                    rec.task.put("status", "error")
                    rec.task.put("speedBytesPerSec", 0L)
                    rec.task.put("error", t.message ?: "下载失败")
                    rec.task.put("updatedAt", System.currentTimeMillis())
                }
            }
            persistIndex()
        } finally {
            activeControls.remove(taskId)
            emitSnapshot(immediate = true)
            pumpQueue()
        }
    }

    private fun fetchBytesRetry(
        url: String,
        headers: Map<String, String>,
        ctrl: ActiveControl,
        useComicCookies: Boolean = false,
        useProxy: Boolean = false,
        manualProxyUrl: String = ""
    ): Pair<ByteArray, String> {
        var lastErr: Throwable? = null
        val client = SharedOkHttp.buildClient(
            timeoutMs = 18000L,
            manualProxyUrl = manualProxyUrl.takeIf { it.isNotBlank() },
            useComicCookies = useComicCookies,
            bypassDoh = useProxy
        )
        for (attempt in 0 until 3) {
            if (ctrl.cancelled.get()) throw InterruptedException("Cancelled")
            try {
                val rb = Request.Builder().url(url)
                if (attempt < 2) {
                    for ((k, v) in headers) if (v.isNotBlank()) rb.header(k, v)
                } else {
                    rb.header("User-Agent", headers["User-Agent"] ?: DEFAULT_UA)
                    rb.header("Connection", "close")
                }
                if (useComicCookies) {
                    val ck = SharedComicCookieStore.getCookieHeader(url)
                    if (ck.isNotBlank()) rb.header("Cookie", ck)
                }
                client.newCall(rb.build()).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val bytes = resp.body?.bytes()
                        if (bytes != null && bytes.isNotEmpty()) {
                            return Pair(bytes, resp.header("Content-Type") ?: "")
                        }
                    }
                    lastErr = RuntimeException("HTTP ${resp.code}")
                }
            } catch (e: Throwable) {
                lastErr = e
                if (ctrl.cancelled.get()) throw e
                try { Thread.sleep(300L * (attempt + 1)) } catch (_: InterruptedException) { throw e }
            }
        }
        throw lastErr ?: RuntimeException("下载失败")
    }

    private fun downloadCover(coverUrl: String, referer: String, dir: File, relPrefix: String, ctrl: ActiveControl): String? {
        if (!coverUrl.startsWith("http://", true) && !coverUrl.startsWith("https://", true)) return null
        val outFile = File(dir, "cover.jpg")
        if (outFile.exists() && outFile.length() > 0L) return "$relPrefix/cover.jpg"
        return try {
            val hdrs = mutableMapOf("User-Agent" to DEFAULT_UA)
            if (referer.isNotBlank() && referer != "none") hdrs["Referer"] = referer
            else if (coverUrl.contains("douban", true)) hdrs["Referer"] = "https://movie.douban.com/"
            val (bytes, _) = fetchBytesRetry(coverUrl, hdrs, ctrl)
            outFile.writeBytes(bytes)
            "$relPrefix/cover.jpg"
        } catch (_: Throwable) {
            null
        }
    }

    private fun resolveRelUrl(raw: String, baseUrl: String): String {
        return try {
            URI(baseUrl).resolve(raw).toString()
        } catch (_: Throwable) {
            raw
        }
    }

    private fun pickBestVariant(rawM3u8: String, baseUrl: String): String? {
        val lines = rawM3u8.replace("\r\n", "\n").split("\n")
        var bestUrl: String? = null
        var bestScore = -1L
        var pendingScore = 0L
        for (raw in lines) {
            val line = raw.trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#EXT-X-STREAM-INF")) {
                val bw = Regex("""BANDWIDTH=(\d+)""", RegexOption.IGNORE_CASE).find(line)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
                val h = Regex("""RESOLUTION=(\d+)x(\d+)""", RegexOption.IGNORE_CASE).find(line)?.groupValues?.get(2)?.toLongOrNull() ?: 0L
                pendingScore = h * 1_000_000L + bw
                continue
            }
            if (line.startsWith("#")) continue
            val abs = resolveRelUrl(line, baseUrl)
            if (pendingScore >= bestScore) {
                bestScore = pendingScore
                bestUrl = abs
            }
            pendingScore = 0L
        }
        return bestUrl
    }

    private data class HlsOfflineManifest(
        val isMaster: Boolean,
        val bestVariant: String?,
        val localM3u8: String,
        val segments: List<Pair<String, String>>, // url -> fileName
        val extraAssets: List<Pair<String, String>> // keys & maps: url -> fileName
    )

    private fun buildOfflineM3u8(rawM3u8: String, baseUrl: String, adFilter: Boolean): HlsOfflineManifest {
        val lines = rawM3u8.replace("\r\n", "\n").split("\n")
        if (lines.any { it.trim().startsWith("#EXT-X-STREAM-INF") }) {
            return HlsOfflineManifest(true, pickBestVariant(rawM3u8, baseUrl), "", emptyList(), emptyList())
        }

        data class Seg(val headers: List<String>, val absUrl: String, val duration: Double, val isDisc: Boolean, val key: String)
        val preamble = mutableListOf<String>()
        val trailer = mutableListOf<String>()
        val segs = mutableListOf<Seg>()
        val pendingHeaders = mutableListOf<String>()
        var pendingDur = 0.0
        var pendingDisc = false
        var seenFirst = false

        val keyMap = LinkedHashMap<String, String>()
        val mapAssetMap = LinkedHashMap<String, String>()
        val extraAssets = mutableListOf<Pair<String, String>>()

        fun rewriteUriAttr(line: String, prefix: String, ext: String, table: LinkedHashMap<String, String>): String {
            return Regex("""URI="([^"]+)"""").replace(line) { m ->
                val abs = resolveRelUrl(m.groupValues[1], baseUrl)
                val localName = table.getOrPut(abs) {
                    val fn = "${prefix}_${table.size}.$ext"
                    extraAssets.add(abs to fn)
                    fn
                }
                """URI="$localName""""
            }
        }

        for (raw in lines) {
            val line = raw.trim()
            if (line.isEmpty()) continue
            when {
                line.startsWith("#EXT-X-ENDLIST") -> trailer.add(line)
                line.startsWith("#EXT-X-DISCONTINUITY") -> {
                    pendingDisc = true
                    pendingHeaders.add(line)
                }
                line.startsWith("#EXT-X-KEY") -> {
                    val rw = rewriteUriAttr(line, "key", "key", keyMap)
                    if (!seenFirst) preamble.add(rw) else pendingHeaders.add(rw)
                }
                line.startsWith("#EXT-X-MAP") -> {
                    val rw = rewriteUriAttr(line, "map", "mp4", mapAssetMap)
                    if (!seenFirst) preamble.add(rw) else pendingHeaders.add(rw)
                }
                line.startsWith("#EXTINF:") -> {
                    seenFirst = true
                    pendingDur = Regex("""#EXTINF:([0-9.]+)""").find(line)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0
                    pendingHeaders.add(line)
                }
                line.startsWith("#") -> {
                    if (!seenFirst) preamble.add(line) else pendingHeaders.add(line)
                }
                else -> {
                    seenFirst = true
                    val abs = resolveRelUrl(line, baseUrl)
                    val hostKey = try {
                        val u = URI(abs)
                        val p = u.path.orEmpty()
                        val idx = p.lastIndexOf('/')
                        "${u.host}|${if (idx >= 0) p.substring(0, idx) else ""}"
                    } catch (_: Throwable) { "" }
                    segs.add(Seg(pendingHeaders.toList(), abs, pendingDur, pendingDisc, hostKey))
                    pendingHeaders.clear()
                    pendingDur = 0.0
                    pendingDisc = false
                }
            }
        }

        // 去广告分块剥离（与 LocalStreamProxyServer / m3u8Filter 保持一致）
        data class Block(val items: List<Seg>, val dur: Double, val key: String)
        val blocks = mutableListOf<Block>()
        val cur = mutableListOf<Seg>()
        for (s in segs) {
            if (s.isDisc && cur.isNotEmpty()) {
                blocks.add(Block(cur.toList(), cur.sumOf { it.duration }, cur[0].key))
                cur.clear()
            }
            cur.add(s)
        }
        if (cur.isNotEmpty()) blocks.add(Block(cur.toList(), cur.sumOf { it.duration }, cur[0].key))

        val keyDur = mutableMapOf<String, Double>()
        var totalDur = 0.0
        for (b in blocks) {
            totalDur += b.dur
            keyDur[b.key] = (keyDur[b.key] ?: 0.0) + b.dur
        }
        val mainKey = keyDur.maxByOrNull { it.value }?.key ?: ""

        val kept = mutableListOf<Block>()
        var removedDur = 0.0
        for (b in blocks) {
            val isAd = adFilter && (
                (blocks.size == 1 && b.items.all { adUrlRegex.containsMatchIn(it.absUrl) }) ||
                    (blocks.size > 1 && b.items.any { adUrlRegex.containsMatchIn(it.absUrl) } && b.dur <= 90.0) ||
                    (blocks.size > 1 && b.key != mainKey && b.dur > 0.0 && b.dur <= 60.0 && totalDur > 180.0)
                )
            if (isAd) removedDur += b.dur else kept.add(b)
        }
        if (totalDur > 0.0 && removedDur > totalDur * 0.5) {
            kept.clear()
            kept.addAll(blocks)
        }

        val outLines = mutableListOf<String>()
        outLines.addAll(preamble)
        val segFiles = mutableListOf<Pair<String, String>>()
        kept.forEachIndexed { bIdx, b ->
            b.items.forEachIndexed { sIdx, seg ->
                for (h in seg.headers) {
                    if (bIdx == 0 && sIdx == 0 && h.startsWith("#EXT-X-DISCONTINUITY")) continue
                    outLines.add(h)
                }
                val fn = "seg_%05d.ts".format(Locale.US, segFiles.size)
                segFiles.add(seg.absUrl to fn)
                outLines.add(fn)
            }
        }
        if (trailer.isEmpty()) outLines.add("#EXT-X-ENDLIST") else outLines.addAll(trailer)
        return HlsOfflineManifest(false, null, outLines.joinToString("\n") + "\n", segFiles, extraAssets)
    }

    private fun executeVideoTask(rec: Record, ctrl: ActiveControl) {
        val taskId = rec.task.optString("id")
        val meta = rec.task.optJSONObject("meta") ?: JSONObject()
        val taskDir = getTaskDir("video", taskId)
        val relPrefix = getTaskRelPrefix("video", taskId)
        if (!taskDir.exists()) taskDir.mkdirs()

        var streamUrl = meta.optString("episodeUrl", "")
        var referer = meta.optString("referer", "")
        val needsSniff = meta.optBoolean("needsSniff", false) ||
            (!streamUrl.contains(".m3u8", true) && !streamUrl.contains(".mp4", true) && !streamUrl.contains("m3u8", true))

        if (needsSniff && !AndroidStreamSniffer.isRealMediaUrl(streamUrl)) {
            synchronized(lock) {
                rec.task.put("status", "resolving")
                rec.task.put("updatedAt", System.currentTimeMillis())
            }
            emitSnapshot(immediate = true)
            val act = activeActivityRef?.get()
                ?: throw RuntimeException("网页源需在前台打开该集或切换直连采集源缓存")
            val latch = CountDownLatch(1)
            var foundUrl: String? = null
            var foundRef = referer
            var sniffErr: String? = null
            AndroidStreamSniffer.sniff(act, streamUrl, referer.ifBlank { null }, 15000L) { u, ref, err ->
                foundUrl = u
                if (foundRef.isBlank()) foundRef = ref
                sniffErr = err
                latch.countDown()
            }
            latch.await(17, TimeUnit.SECONDS)
            if (ctrl.cancelled.get()) return
            if (foundUrl.isNullOrBlank()) {
                throw RuntimeException(sniffErr ?: "网页源嗅探超时，请直接在缓存页点击「换源重下」切换直连线路")
            }
            streamUrl = foundUrl!!
            referer = foundRef
        }

        synchronized(lock) {
            rec.task.put("status", "downloading")
            rec.task.put("updatedAt", System.currentTimeMillis())
        }
        emitSnapshot(immediate = true)

        val coverRel = downloadCover(rec.task.optString("cover", ""), "", taskDir, relPrefix, ctrl)
        if (coverRel != null) {
            synchronized(lock) { rec.task.put("coverRelPath", coverRel) }
        }

        val headers = mutableMapOf("User-Agent" to DEFAULT_UA)
        if (referer.isNotBlank()) headers["Referer"] = referer
        val adFilter = meta.optBoolean("adFilter", true)

        val isLikelyHls = streamUrl.contains(".m3u8", true) || streamUrl.contains("m3u8", true)
        if (isLikelyHls) {
            downloadHlsVideo(rec, taskDir, relPrefix, streamUrl, headers, adFilter, ctrl)
        } else {
            downloadDirectVideo(rec, taskDir, relPrefix, streamUrl, headers, ctrl)
        }
    }

    private fun downloadHlsVideo(
        rec: Record,
        taskDir: File,
        relPrefix: String,
        m3u8Url: String,
        headers: Map<String, String>,
        adFilter: Boolean,
        ctrl: ActiveControl
    ) {
        val taskId = rec.task.optString("id")
        var activeUrl = m3u8Url
        var manifest = HlsOfflineManifest(false, null, "", emptyList(), emptyList())
        for (depth in 0 until 3) {
            val (bytes, _) = fetchBytesRetry(activeUrl, headers, ctrl)
            val text = String(bytes, Charsets.UTF_8)
            if (!text.contains("#EXTM3U", true)) throw RuntimeException("上游返回的不是有效 HLS 列表")
            manifest = buildOfflineM3u8(text, activeUrl, adFilter)
            if (!manifest.isMaster) break
            activeUrl = manifest.bestVariant ?: throw RuntimeException("无法解析多码率子列表")
        }
        if (manifest.segments.isEmpty()) throw RuntimeException("未解析到可下载的视频分片")

        for ((assetUrl, fileName) in manifest.extraAssets) {
            if (ctrl.cancelled.get()) return
            val f = File(taskDir, fileName)
            if (!f.exists() || f.length() == 0L) {
                val (bytes, _) = fetchBytesRetry(assetUrl, headers, ctrl)
                f.writeBytes(bytes)
            }
        }

        val total = manifest.segments.size
        val doneCount = AtomicInteger(0)
        val totalBytes = AtomicLong(0L)
        val pending = mutableListOf<Pair<String, String>>()
        for (seg in manifest.segments) {
            val f = File(taskDir, seg.second)
            if (f.exists() && f.length() > 0L) {
                doneCount.incrementAndGet()
                totalBytes.addAndGet(f.length())
            } else {
                pending.add(seg)
            }
        }

        synchronized(lock) {
            rec.task.put("totalItems", total)
            rec.task.put("doneItems", doneCount.get())
            rec.task.put("downloadedBytes", totalBytes.get())
            rec.task.put("progress", ((doneCount.get() * 100) / total).coerceAtMost(99))
            rec.task.put("isHls", true)
        }
        emitSnapshot(immediate = false)

        val cursor = AtomicInteger(0)
        val firstErr = AtomicReference<Throwable?>(null)
        val windowBytes = AtomicLong(0L)
        val windowStart = AtomicLong(System.currentTimeMillis())
        val workerCount = minOf(TASK_ITEM_CONCURRENCY, maxOf(1, pending.size))
        val pool = Executors.newFixedThreadPool(workerCount)
        val latch = CountDownLatch(workerCount)

        for (w in 0 until workerCount) {
            pool.execute {
                try {
                    while (!ctrl.cancelled.get() && firstErr.get() == null) {
                        val idx = cursor.getAndIncrement()
                        if (idx >= pending.size) break
                        if (idx % 6 == 0 && isLowDisk()) {
                            pauseTaskInternal(taskId, "low-disk")
                            break
                        }
                        val (segUrl, fileName) = pending[idx]
                        val (bytes, _) = fetchBytesRetry(segUrl, headers, ctrl)
                        if (ctrl.cancelled.get()) break
                        File(taskDir, fileName).writeBytes(bytes)
                        val done = doneCount.incrementAndGet()
                        val bytesAll = totalBytes.addAndGet(bytes.size.toLong())
                        val wb = windowBytes.addAndGet(bytes.size.toLong())
                        val now = System.currentTimeMillis()
                        val ws = windowStart.get()
                        var spd = -1L
                        if (now - ws >= 800L && windowStart.compareAndSet(ws, now)) {
                            val consumed = windowBytes.getAndSet(0L)
                            spd = (consumed * 1000L) / (now - ws).coerceAtLeast(1L)
                        }
                        synchronized(lock) {
                            rec.task.put("doneItems", done)
                            rec.task.put("downloadedBytes", bytesAll)
                            rec.task.put("progress", ((done * 100) / total).coerceAtMost(99))
                            if (spd >= 0L) rec.task.put("speedBytesPerSec", spd)
                            rec.task.put("updatedAt", now)
                        }
                        emitSnapshot(immediate = false)
                    }
                } catch (e: Throwable) {
                    firstErr.compareAndSet(null, e)
                } finally {
                    latch.countDown()
                }
            }
        }
        latch.await()
        pool.shutdownNow()
        if (ctrl.cancelled.get()) return
        firstErr.get()?.let { throw it }

        File(taskDir, "index.m3u8").writeText(manifest.localM3u8, Charsets.UTF_8)
        synchronized(lock) {
            rec.task.put("localRelPath", "$relPrefix/index.m3u8")
            rec.task.put("isHls", true)
        }
    }

    private fun downloadDirectVideo(
        rec: Record,
        taskDir: File,
        relPrefix: String,
        videoUrl: String,
        headers: Map<String, String>,
        ctrl: ActiveControl
    ) {
        val taskId = rec.task.optString("id")
        val outFile = File(taskDir, "media.mp4")
        val existing = if (outFile.exists()) outFile.length() else 0L
        val rb = Request.Builder().url(videoUrl)
        for ((k, v) in headers) if (v.isNotBlank()) rb.header(k, v)
        if (existing > 0L) rb.header("Range", "bytes=$existing-")

        val client = SharedOkHttp.buildClient(timeoutMs = 25000L, manualProxyUrl = null)
        client.newCall(rb.build()).execute().use { resp ->
            if (!resp.isSuccessful) throw RuntimeException("HTTP ${resp.code}")
            val body = resp.body ?: throw RuntimeException("Empty media body")
            val isResume = resp.code == 206 && existing > 0L
            val contentLen = body.contentLength()
            val totalSize = if (contentLen > 0L) (if (isResume) existing + contentLen else contentLen) else 0L
            var downloaded = if (isResume) existing else 0L

            synchronized(lock) {
                rec.task.put("totalItems", if (totalSize > 0L) totalSize else 100L)
                rec.task.put("doneItems", downloaded)
                rec.task.put("downloadedBytes", downloaded)
                rec.task.put("isHls", false)
            }
            emitSnapshot(immediate = false)

            var windowBytes = 0L
            var windowStart = System.currentTimeMillis()
            var lastDiskCheck = windowStart

            FileOutputStream(outFile, isResume).use { fos ->
                body.byteStream().use { input ->
                    val buf = ByteArray(32768)
                    while (!ctrl.cancelled.get()) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        fos.write(buf, 0, n)
                        downloaded += n
                        windowBytes += n
                        val now = System.currentTimeMillis()
                        if (now - lastDiskCheck > 3000L) {
                            lastDiskCheck = now
                            if (isLowDisk()) {
                                pauseTaskInternal(taskId, "low-disk")
                                break
                            }
                        }
                        if (now - windowStart >= 800L) {
                            val spd = (windowBytes * 1000L) / (now - windowStart).coerceAtLeast(1L)
                            windowBytes = 0L
                            windowStart = now
                            synchronized(lock) {
                                rec.task.put("downloadedBytes", downloaded)
                                rec.task.put("doneItems", downloaded)
                                if (totalSize > 0L) {
                                    rec.task.put("progress", ((downloaded * 100L) / totalSize).toInt().coerceAtMost(99))
                                }
                                rec.task.put("speedBytesPerSec", spd)
                                rec.task.put("updatedAt", now)
                            }
                            emitSnapshot(immediate = false)
                        }
                    }
                }
            }
        }
        if (ctrl.cancelled.get()) return
        synchronized(lock) {
            rec.task.put("localRelPath", "$relPrefix/media.mp4")
            rec.task.put("isHls", false)
        }
    }

    private fun guessExt(contentType: String, url: String): String {
        val ct = contentType.lowercase(Locale.US)
        return when {
            ct.contains("webp") -> "webp"
            ct.contains("png") -> "png"
            ct.contains("gif") -> "gif"
            ct.contains("avif") -> "avif"
            else -> Regex("""\.(webp|png|jpe?g|gif|avif)(?:$|\?)""", RegexOption.IGNORE_CASE)
                .find(url)?.groupValues?.get(1)?.lowercase(Locale.US)?.replace("jpeg", "jpg") ?: "jpg"
        }
    }

    private fun executeComicTask(rec: Record, ctrl: ActiveControl) {
        val taskId = rec.task.optString("id")
        val pages = rec.comicPages
        if (pages == null || pages.length() == 0) {
            throw RuntimeException("章节图片列表为空")
        }
        val taskDir = getTaskDir("comic", taskId)
        val relPrefix = getTaskRelPrefix("comic", taskId)
        if (!taskDir.exists()) taskDir.mkdirs()

        val total = pages.length()
        synchronized(lock) {
            rec.task.put("status", "downloading")
            rec.task.put("totalItems", total)
            rec.task.put("updatedAt", System.currentTimeMillis())
        }
        emitSnapshot(immediate = true)

        val coverRel = downloadCover(
            rec.task.optString("cover", ""),
            rec.task.optString("coverReferer", ""),
            taskDir,
            relPrefix,
            ctrl
        )
        if (coverRel != null) {
            synchronized(lock) { rec.task.put("coverRelPath", coverRel) }
        }

        val manifestEntries = arrayOfNulls<JSONObject>(total)
        val doneCount = AtomicInteger(0)
        val totalBytes = AtomicLong(0L)
        val cursor = AtomicInteger(0)
        val firstErr = AtomicReference<Throwable?>(null)
        val windowBytes = AtomicLong(0L)
        val windowStart = AtomicLong(System.currentTimeMillis())
        val workerCount = minOf(TASK_ITEM_CONCURRENCY, total)
        val pool = Executors.newFixedThreadPool(workerCount)
        val latch = CountDownLatch(workerCount)

        for (w in 0 until workerCount) {
            pool.execute {
                try {
                    while (!ctrl.cancelled.get() && firstErr.get() == null) {
                        val idx = cursor.getAndIncrement()
                        if (idx >= total) break
                        if (idx % 6 == 0 && isLowDisk()) {
                            pauseTaskInternal(taskId, "low-disk")
                            break
                        }
                        val pageObj = pages.optJSONObject(idx) ?: continue
                        val imgUrl = pageObj.optString("url", "")
                        val modifyScript = pageObj.optString("modifyImageScript", "")
                        val prefix = "p_%04d".format(Locale.US, idx)

                        val existingFile = taskDir.listFiles()?.firstOrNull {
                            it.isFile && it.name.startsWith("$prefix.") && it.length() > 0L
                        }
                        if (existingFile != null) {
                            manifestEntries[idx] = JSONObject().apply {
                                put("fileName", existingFile.name)
                                put("originalUrl", imgUrl)
                                if (modifyScript.isNotBlank()) put("modifyImageScript", modifyScript)
                            }
                            val done = doneCount.incrementAndGet()
                            val bytesAll = totalBytes.addAndGet(existingFile.length())
                            synchronized(lock) {
                                rec.task.put("doneItems", done)
                                rec.task.put("downloadedBytes", bytesAll)
                                rec.task.put("progress", ((done * 100) / total).coerceAtMost(99))
                            }
                            emitSnapshot(immediate = false)
                            continue
                        }

                        val hdrs = mutableMapOf(
                            "User-Agent" to SharedComicCookieStore.userAgent,
                            "Accept" to "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
                        )
                        val pHeaders = pageObj.optJSONObject("headers")
                        if (pHeaders != null) {
                            val keys = pHeaders.keys()
                            while (keys.hasNext()) {
                                val k = keys.next()
                                val v = pHeaders.optString(k, "")
                                if (v.isNotBlank()) hdrs[k] = v
                            }
                        }
                        if (!hdrs.containsKey("Referer") && !hdrs.containsKey("referer")) {
                            val ref = rec.task.optString("coverReferer", "")
                            if (ref.isNotBlank() && ref != "none") hdrs["Referer"] = ref
                        }

                        val (bytes, ct) = fetchBytesRetry(
                            url = imgUrl,
                            headers = hdrs,
                            ctrl = ctrl,
                            useComicCookies = true,
                            useProxy = rec.requiresProxy,
                            manualProxyUrl = rec.manualProxyUrl
                        )
                        if (ctrl.cancelled.get()) break
                        val ext = guessExt(ct, imgUrl)
                        val fileName = "$prefix.$ext"
                        File(taskDir, fileName).writeBytes(bytes)
                        manifestEntries[idx] = JSONObject().apply {
                            put("fileName", fileName)
                            put("originalUrl", imgUrl)
                            if (modifyScript.isNotBlank()) put("modifyImageScript", modifyScript)
                        }

                        val done = doneCount.incrementAndGet()
                        val bytesAll = totalBytes.addAndGet(bytes.size.toLong())
                        windowBytes.addAndGet(bytes.size.toLong())
                        val now = System.currentTimeMillis()
                        val ws = windowStart.get()
                        var spd = -1L
                        if (now - ws >= 800L && windowStart.compareAndSet(ws, now)) {
                            val consumed = windowBytes.getAndSet(0L)
                            spd = (consumed * 1000L) / (now - ws).coerceAtLeast(1L)
                        }
                        synchronized(lock) {
                            rec.task.put("doneItems", done)
                            rec.task.put("downloadedBytes", bytesAll)
                            rec.task.put("progress", ((done * 100) / total).coerceAtMost(99))
                            if (spd >= 0L) rec.task.put("speedBytesPerSec", spd)
                            rec.task.put("updatedAt", now)
                        }
                        emitSnapshot(immediate = false)
                    }
                } catch (e: Throwable) {
                    firstErr.compareAndSet(null, e)
                } finally {
                    latch.countDown()
                }
            }
        }
        latch.await()
        pool.shutdownNow()
        if (ctrl.cancelled.get()) return
        firstErr.get()?.let { throw it }

        val pagesArr = JSONArray()
        for (entry in manifestEntries) {
            if (entry != null) pagesArr.put(entry)
        }
        val meta = rec.task.optJSONObject("meta") ?: JSONObject()
        val manifest = JSONObject().apply {
            put("comicKey", rec.task.optString("groupKey", ""))
            put("sourceId", rec.task.optString("sourceId", ""))
            put("sourceName", rec.task.optString("sourceName", ""))
            put("comicId", meta.optString("comicId", ""))
            put("title", rec.task.optString("title", ""))
            put("chapterId", meta.optString("chapterId", ""))
            put("chapterTitle", rec.task.optString("subTitle", ""))
            put("chapterIndex", meta.optInt("chapterIndex", 0))
            put("pages", pagesArr)
        }
        File(taskDir, "manifest.json").writeText(manifest.toString(), Charsets.UTF_8)
        synchronized(lock) {
            rec.task.put("localRelPath", "$relPrefix/manifest.json")
        }
    }

    private class AtomicReference<T>(initial: T) {
        @Volatile
        private var value: T = initial
        fun get(): T = value
        @Synchronized
        fun compareAndSet(expect: T, update: T): Boolean {
            if (value == expect) {
                value = update
                return true
            }
            return false
        }
    }
}

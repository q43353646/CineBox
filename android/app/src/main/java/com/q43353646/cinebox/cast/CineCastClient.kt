package com.q43353646.cinebox.cast

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.q43353646.cinebox.plugins.SharedOkHttp
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class CineCastDevice(
    val id: String,
    val name: String,
    val hostIp: String,
    val httpPort: Int = CineCastClient.DEFAULT_HTTP_PORT,
    val version: String = "",
    val state: String = "IDLE",
    val isManual: Boolean = false
)

data class CineCastRemoteStatus(
    val state: String,
    val title: String,
    val sourceName: String,
    val episodeIndex: Int,
    val episodeName: String,
    val positionSec: Double,
    val durationSec: Double,
    val speed: Float,
    val volume: Int,
    val danmakuEnabled: Boolean,
    val danmakuCount: Int,
    val measuredKbps: Double,
    val usingProxyFallback: Boolean,
    val needsPhoneNextEpisode: Boolean,
    val requestedNextEpisodeIndex: Int
)

object CineCastPrefs {
    private const val PREF_NAME = "cinebox_cast_prefs"
    private const val KEY_SAVED_HOSTS = "saved_tv_hosts"

    fun getSavedHosts(context: Context): List<String> {
        val raw = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getString(KEY_SAVED_HOSTS, "")
            .orEmpty()
        if (raw.isBlank()) return emptyList()
        return raw.split(",").map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    }

    fun saveHost(context: Context, hostPort: String) {
        val clean = hostPort.trim()
        if (clean.isEmpty()) return
        val existing = getSavedHosts(context).filterNot { it == clean }
        val updated = (listOf(clean) + existing).take(3)
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SAVED_HOSTS, updated.joinToString(","))
            .apply()
    }
}

/**
 * 手机端 CineBox TV 专属投屏客户端：
 * - UDP 19896 秒级局域网自动发现（多广播地址 + 本机回路探测）
 * - HTTP 19898 手动 IP 探测与已存地址自动重连
 * - 零中转极速推流、实时弹幕同步、倍速/音量/进度/弹幕开关全遥控
 */
object CineCastClient {
    const val UDP_DISCOVERY_PORT = 19896
    const val DEFAULT_HTTP_PORT = 19898
    const val DISCOVER_MAGIC = "CINEBOX_TV_DISCOVER_V1"
    const val EXPECTED_APP_ID = "CineBoxTV"

    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
    private val discoveryPool by lazy { Executors.newCachedThreadPool() }

    private val probeClient by lazy {
        SharedOkHttp.client.newBuilder()
            .connectTimeout(1800, TimeUnit.MILLISECONDS)
            .readTimeout(2200, TimeUnit.MILLISECONDS)
            .writeTimeout(2200, TimeUnit.MILLISECONDS)
            .build()
    }

    private val controlClient by lazy {
        SharedOkHttp.client.newBuilder()
            .connectTimeout(3500, TimeUnit.MILLISECONDS)
            .readTimeout(6000, TimeUnit.MILLISECONDS)
            .writeTimeout(6000, TimeUnit.MILLISECONDS)
            .build()
    }

    fun parseHostPortInput(raw: String, defaultPort: Int = DEFAULT_HTTP_PORT): Pair<String, Int>? {
        val cleaned = raw.trim()
            .removePrefix("http://")
            .removePrefix("https://")
            .substringBefore("/")
            .trim()
        if (cleaned.isEmpty()) return null
        val colon = cleaned.lastIndexOf(':')
        return if (colon > 0) {
            val host = cleaned.substring(0, colon).trim()
            val port = cleaned.substring(colon + 1).trim().toIntOrNull() ?: defaultPort
            if (host.isEmpty() || port !in 1..65535) null else host to port
        } else {
            cleaned to defaultPort
        }
    }

    fun parseDeviceInfoJson(rawJson: String, fallbackIp: String, isManual: Boolean = false): CineCastDevice? {
        return try {
            val obj = JSONObject(rawJson)
            val app = obj.optString("app", "").trim()
            if (app != EXPECTED_APP_ID) return null
            val ip = fallbackIp.ifBlank { obj.optString("ip", "").trim() }.ifBlank { return null }
            val port = obj.optInt("httpPort", DEFAULT_HTTP_PORT).takeIf { it in 1..65535 } ?: DEFAULT_HTTP_PORT
            val name = obj.optString("name", "CineBox TV").trim().ifEmpty { "CineBox TV" }
            val version = obj.optString("version", "").trim()
            val state = obj.optString("state", "IDLE").trim()
            CineCastDevice(
                id = "$ip:$port",
                name = name,
                hostIp = ip,
                httpPort = port,
                version = version,
                state = state,
                isManual = isManual
            )
        } catch (_: Exception) {
            null
        }
    }

    fun parseRemoteStatusJson(rawJson: String): CineCastRemoteStatus? {
        return try {
            val obj = JSONObject(rawJson)
            CineCastRemoteStatus(
                state = obj.optString("state", "IDLE"),
                title = obj.optString("title", ""),
                sourceName = obj.optString("sourceName", ""),
                episodeIndex = obj.optInt("episodeIndex", 0),
                episodeName = obj.optString("episodeName", ""),
                positionSec = obj.optDouble("positionSec", 0.0).takeIf { it.isFinite() } ?: 0.0,
                durationSec = obj.optDouble("durationSec", 0.0).takeIf { it.isFinite() } ?: 0.0,
                speed = obj.optDouble("speed", 1.0).toFloat().coerceIn(0.5f, 3.0f),
                volume = obj.optInt("volume", 50).coerceIn(0, 100),
                danmakuEnabled = obj.optBoolean("danmakuEnabled", true),
                danmakuCount = obj.optInt("danmakuCount", 0),
                measuredKbps = obj.optDouble("measuredKbps", 0.0).takeIf { it.isFinite() } ?: 0.0,
                usingProxyFallback = obj.optBoolean("usingProxyFallback", false),
                needsPhoneNextEpisode = obj.optBoolean("needsPhoneNextEpisode", false),
                requestedNextEpisodeIndex = obj.optInt("requestedNextEpisodeIndex", -1)
            )
        } catch (_: Exception) {
            null
        }
    }

    fun probeHost(rawInput: String): CineCastDevice? {
        val (host, port) = parseHostPortInput(rawInput) ?: return null
        return try {
            val req = Request.Builder()
                .url("http://$host:$port/api/info")
                .get()
                .build()
            probeClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val body = resp.body?.string().orEmpty()
                parseDeviceInfoJson(body, host, isManual = true)?.copy(httpPort = port)
            }
        } catch (_: Exception) {
            null
        }
    }

    fun discover(
        context: Context,
        timeoutMs: Long = 1800L,
        onFound: (CineCastDevice) -> Unit,
        onFinished: (List<CineCastDevice>) -> Unit
    ): () -> Unit {
        val cancelled = AtomicBoolean(false)
        val foundMap = ConcurrentHashMap<String, CineCastDevice>()
        val savedHosts = CineCastPrefs.getSavedHosts(context)

        fun reportDevice(dev: CineCastDevice) {
            if (cancelled.get()) return
            val existing = foundMap.putIfAbsent(dev.id, dev)
            if (existing == null) {
                mainHandler.post {
                    if (!cancelled.get()) onFound(dev)
                }
            }
        }

        // 1. 并行探测上次保存的手动 IP 以及 127.0.0.1（兼容路由器隔离广播 & 模拟器同机双开联调）
        val directTargets = (savedHosts + listOf("127.0.0.1:$DEFAULT_HTTP_PORT")).distinct()
        for (target in directTargets) {
            discoveryPool.execute {
                if (cancelled.get()) return@execute
                val dev = probeHost(target)
                if (dev != null) {
                    reportDevice(dev.copy(isManual = target in savedHosts))
                }
            }
        }

        // 2. UDP 19896 局域网广播发现
        discoveryPool.execute {
            var socket: DatagramSocket? = null
            try {
                socket = DatagramSocket().apply {
                    broadcast = true
                    soTimeout = 350
                }
                val payload = DISCOVER_MAGIC.toByteArray(StandardCharsets.UTF_8)
                val targets = buildBroadcastAddresses()
                for (addr in targets) {
                    if (cancelled.get()) break
                    try {
                        val packet = DatagramPacket(payload, payload.size, addr, UDP_DISCOVERY_PORT)
                        socket.send(packet)
                    } catch (_: Exception) {
                        // ignore unreachable interface
                    }
                }

                val deadline = System.currentTimeMillis() + timeoutMs
                val recvBuf = ByteArray(2048)
                while (!cancelled.get() && System.currentTimeMillis() < deadline) {
                    try {
                        val respPacket = DatagramPacket(recvBuf, recvBuf.size)
                        socket.receive(respPacket)
                        val txt = String(respPacket.data, respPacket.offset, respPacket.length, StandardCharsets.UTF_8)
                        val senderIp = respPacket.address?.hostAddress.orEmpty()
                        val dev = parseDeviceInfoJson(txt, senderIp, isManual = false)
                        if (dev != null) {
                            reportDevice(dev)
                        }
                    } catch (_: SocketTimeoutException) {
                        // continue until deadline
                    } catch (_: Exception) {
                        break
                    }
                }
            } catch (_: Exception) {
                // ignore udp error
            } finally {
                try { socket?.close() } catch (_: Exception) {}
                mainHandler.post {
                    if (!cancelled.get()) {
                        onFinished(foundMap.values.toList())
                    }
                }
            }
        }

        return { cancelled.set(true) }
    }

    private fun buildBroadcastAddresses(): List<InetAddress> {
        val addrs = LinkedHashSet<InetAddress>()
        try {
            addrs.add(InetAddress.getByName("255.255.255.255"))
            addrs.add(InetAddress.getByName("127.0.0.1"))
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces != null && ifaces.hasMoreElements()) {
                val nif = ifaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                for (ia in nif.interfaceAddresses) {
                    val bcast = ia.broadcast
                    if (bcast is Inet4Address) {
                        addrs.add(bcast)
                    }
                }
            }
        } catch (_: Exception) {
            // ignore
        }
        return addrs.toList()
    }

    fun castToTv(device: CineCastDevice, payload: JSONObject): Pair<Boolean, String> {
        return try {
            val req = Request.Builder()
                .url("http://${device.hostIp}:${device.httpPort}/api/cast")
                .post(payload.toString().toRequestBody(JSON_MEDIA_TYPE))
                .build()
            controlClient.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (resp.isSuccessful) {
                    true to "OK"
                } else {
                    false to "HTTP ${resp.code}: $text"
                }
            }
        } catch (e: Exception) {
            false to (e.message ?: "连接 CineBox TV 失败")
        }
    }

    fun sendControl(
        device: CineCastDevice,
        action: String,
        positionSec: Double? = null,
        speed: Float? = null,
        enabled: Boolean? = null,
        delta: Int? = null,
        volume: Int? = null,
        index: Int? = null,
        aspectMode: String? = null
    ): Boolean {
        return try {
            val body = JSONObject().apply {
                put("action", action)
                if (positionSec != null) put("positionSec", positionSec)
                if (speed != null) put("speed", speed.toDouble())
                if (enabled != null) put("enabled", enabled)
                if (delta != null) put("delta", delta)
                if (volume != null) put("volume", volume)
                if (index != null) put("index", index)
                if (aspectMode != null) put("aspectMode", aspectMode)
            }
            val req = Request.Builder()
                .url("http://${device.hostIp}:${device.httpPort}/api/control")
                .post(body.toString().toRequestBody(JSON_MEDIA_TYPE))
                .build()
            controlClient.newCall(req).execute().use { it.isSuccessful }
        } catch (_: Exception) {
            false
        }
    }

    fun pushDanmaku(device: CineCastDevice, danmakuItemsJson: String): Boolean {
        if (danmakuItemsJson.length <= 2) return false
        return try {
            val body = JSONObject().apply {
                put("danmakuItemsJson", danmakuItemsJson)
            }
            val req = Request.Builder()
                .url("http://${device.hostIp}:${device.httpPort}/api/danmaku")
                .post(body.toString().toRequestBody(JSON_MEDIA_TYPE))
                .build()
            controlClient.newCall(req).execute().use { it.isSuccessful }
        } catch (_: Exception) {
            false
        }
    }

    fun queryStatus(device: CineCastDevice): CineCastRemoteStatus? {
        return try {
            val req = Request.Builder()
                .url("http://${device.hostIp}:${device.httpPort}/api/status")
                .get()
                .build()
            probeClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                parseRemoteStatusJson(resp.body?.string().orEmpty())
            }
        } catch (_: Exception) {
            null
        }
    }
}

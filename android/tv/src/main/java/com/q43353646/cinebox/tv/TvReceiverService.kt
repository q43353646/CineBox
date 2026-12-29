package com.q43353646.cinebox.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * CineBox TV 极轻量后台待命服务：
 * - 常驻仅运行 UDP 19896 自动发现与 HTTP 19898 投屏指令监听（绝不预加载 ExoPlayer）
 * - 收到 /api/cast 自动同步代理前缀并唤醒 TvPlayerActivity
 * - 收到 /api/control 转发给播放器，音量指令直接调用系统 AudioManager
 */
class TvReceiverService : Service() {

    private val ioPool = Executors.newCachedThreadPool()
    @Volatile
    private var running = false
    @Volatile
    private var udpSocket: DatagramSocket? = null
    @Volatile
    private var httpServer: ServerSocket? = null
    private var multicastLock: WifiManager.MulticastLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
        startForeground(NOTIF_ID, buildStandbyNotification())
        acquireMulticastLock()
        startServers()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!running) {
            startServers()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        TvStateBus.isReceiverRunning = false
        try { udpSocket?.close() } catch (_: Exception) {}
        try { httpServer?.close() } catch (_: Exception) {}
        udpSocket = null
        httpServer = null
        try {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        } catch (_: Exception) {}
        super.onDestroy()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java) ?: return
            val standby = NotificationChannel(
                CHANNEL_STANDBY,
                "CineBox TV 投屏待命服务",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "保持投屏服务在线"
                setSound(null, null)
            }
            val wakeup = NotificationChannel(
                CHANNEL_WAKEUP,
                "CineBox TV 投屏唤醒",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "收到手机投屏请求时一键唤醒播放页面"
            }
            nm.createNotificationChannel(standby)
            nm.createNotificationChannel(wakeup)
        }
    }

    private fun buildStandbyNotification(): Notification {
        val openIntent = Intent(this, TvMainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val pi = PendingIntent.getActivity(
            this,
            1001,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_STANDBY)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("CineBox TV 待命中")
            .setContentText("本机地址 ${TvStateBus.getPrimaryLanIp()}:${TvProtocol.HTTP_CONTROL_PORT}")
            .setContentIntent(pi)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun acquireMulticastLock() {
        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
            multicastLock = wm.createMulticastLock("cinebox_tv_discovery").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun startServers() {
        if (running) return
        running = true
        TvStateBus.isReceiverRunning = true

        ioPool.execute { runUdpDiscoveryLoop() }
        ioPool.execute { runHttpControlLoop() }
    }

    private fun runUdpDiscoveryLoop() {
        try {
            val sock = DatagramSocket(null).apply {
                reuseAddress = true
                broadcast = true
                bind(InetSocketAddress(TvProtocol.UDP_DISCOVERY_PORT))
            }
            udpSocket = sock
            val buf = ByteArray(1024)
            while (running && !sock.isClosed) {
                try {
                    val packet = DatagramPacket(buf, buf.size)
                    sock.receive(packet)
                    val msg = String(packet.data, packet.offset, packet.length, StandardCharsets.UTF_8).trim()
                    if (msg.startsWith(TvProtocol.DISCOVER_MAGIC)) {
                        val replyBytes = buildInfoJson().toString().toByteArray(StandardCharsets.UTF_8)
                        val reply = DatagramPacket(replyBytes, replyBytes.size, packet.address, packet.port)
                        sock.send(reply)
                    }
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        } catch (_: Exception) {
            // UDP bind failed; HTTP manual IP still works
        }
    }

    private fun runHttpControlLoop() {
        try {
            val ss = ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress(TvProtocol.HTTP_CONTROL_PORT))
            }
            httpServer = ss
            while (running && !ss.isClosed) {
                try {
                    val client = ss.accept()
                    ioPool.execute { handleHttpClient(client) }
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        } catch (_: Exception) {
            TvStateBus.isReceiverRunning = false
        }
    }

    private fun handleHttpClient(socket: Socket) {
        try {
            socket.soTimeout = 10_000
            val input = BufferedInputStream(socket.getInputStream())
            val output = socket.getOutputStream()

            val headerBytes = readHeaderBlock(input) ?: return
            val headerText = String(headerBytes, StandardCharsets.ISO_8859_1)
            val lines = headerText.split("\r\n")
            val requestLine = lines.firstOrNull()?.trim().orEmpty()
            val parts = requestLine.split(" ")
            if (parts.size < 2) {
                writeJson(output, 400, """{"ok":false,"error":"bad request"}""")
                return
            }
            val method = parts[0].uppercase(Locale.US)
            val path = parts[1].substringBefore("?")
            var contentLength = 0
            for (i in 1 until lines.size) {
                val line = lines[i]
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val k = line.substring(0, colon).trim().lowercase(Locale.US)
                    val v = line.substring(colon + 1).trim()
                    if (k == "content-length") {
                        contentLength = v.toIntOrNull()?.coerceIn(0, 8 * 1024 * 1024) ?: 0
                    }
                }
            }

            if (method == "OPTIONS") {
                writeCorsPreflight(output)
                return
            }

            val bodyStr = if (contentLength > 0) {
                val bodyBuf = ByteArray(contentLength)
                var read = 0
                while (read < contentLength) {
                    val n = input.read(bodyBuf, read, contentLength - read)
                    if (n <= 0) break
                    read += n
                }
                String(bodyBuf, 0, read, StandardCharsets.UTF_8)
            } else {
                ""
            }

            when {
                method == "GET" && (path == "/api/info" || path == "/") -> {
                    writeJson(output, 200, buildInfoJson().toString())
                }
                method == "GET" && path == "/api/status" -> {
                    val snap = TvStateBus.status.copy(volume = readVolumePercent())
                    writeJson(output, 200, snap.toJson().toString())
                }
                method == "POST" && path == "/api/cast" -> {
                    val payload = TvCastPayload.fromJsonString(bodyStr)
                    if (payload == null) {
                        writeJson(output, 400, """{"ok":false,"error":"invalid cast payload"}""")
                        return
                    }
                    if (payload.githubProxyPrefix.isNotBlank()) {
                        TvPrefs.setGithubProxyPrefix(applicationContext, payload.githubProxyPrefix)
                    }
                    val handledInPlace = TvStateBus.dispatchCast(payload)
                    if (!handledInPlace) {
                        launchPlayerActivity()
                    }
                    writeJson(output, 200, JSONObject().apply {
                        put("ok", true)
                        put("handledInPlace", handledInPlace)
                        put("canBackgroundLaunch", canLaunchFromBackground())
                    }.toString())
                }
                method == "POST" && path == "/api/control" -> {
                    val cmd = TvControlCommand.fromJsonString(bodyStr)
                    if (cmd == null) {
                        writeJson(output, 400, """{"ok":false,"error":"invalid control command"}""")
                        return
                    }
                    if (cmd.action == "volume") {
                        val newVol = applySystemVolume(cmd)
                        TvStateBus.updateStatus(TvStateBus.status.copy(volume = newVol))
                        writeJson(output, 200, JSONObject().apply {
                            put("ok", true)
                            put("volume", newVol)
                        }.toString())
                    } else {
                        val ok = TvStateBus.dispatchControl(cmd)
                        writeJson(output, 200, JSONObject().apply {
                            put("ok", ok)
                            put("action", cmd.action)
                        }.toString())
                    }
                }
                method == "POST" && path == "/api/danmaku" -> {
                    val danmakuJson = try {
                        val trimmed = bodyStr.trim()
                        if (trimmed.startsWith("[")) {
                            trimmed
                        } else {
                            JSONObject(trimmed).optString("danmakuItemsJson", "[]")
                        }
                    } catch (_: Exception) {
                        "[]"
                    }
                    val ok = TvStateBus.dispatchDanmaku(danmakuJson)
                    writeJson(output, 200, JSONObject().apply { put("ok", ok) }.toString())
                }
                else -> {
                    writeJson(output, 404, """{"ok":false,"error":"not found"}""")
                }
            }
        } catch (_: Exception) {
            // ignore broken client socket
        } finally {
            try { socket.close() } catch (_: Exception) {}
        }
    }

    private fun readHeaderBlock(input: BufferedInputStream): ByteArray? {
        val baos = ByteArrayOutputStream(512)
        var prev3 = -1
        var prev2 = -1
        var prev1 = -1
        while (baos.size() < 32 * 1024) {
            val b = input.read()
            if (b == -1) return null
            baos.write(b)
            if (prev3 == '\r'.code && prev2 == '\n'.code && prev1 == '\r'.code && b == '\n'.code) {
                return baos.toByteArray()
            }
            prev3 = prev2
            prev2 = prev1
            prev1 = b
        }
        return null
    }

    private fun buildInfoJson(): JSONObject {
        val snap = TvStateBus.status
        return JSONObject().apply {
            put("app", TvProtocol.APP_ID)
            put("version", BuildConfig.VERSION_NAME)
            put("name", TvPrefs.getDeviceName(applicationContext))
            put("ip", TvStateBus.getPrimaryLanIp())
            put("httpPort", TvProtocol.HTTP_CONTROL_PORT)
            put("state", snap.state)
            put("title", snap.title)
            put("canBackgroundLaunch", canLaunchFromBackground())
        }
    }

    private fun canLaunchFromBackground(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Settings.canDrawOverlays(applicationContext)
    }

    private fun launchPlayerActivity() {
        val intent = Intent(applicationContext, TvPlayerActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            )
        }
        try {
            startActivity(intent)
        } catch (_: Exception) {
            // fallback to high-priority notification when Android 10+ restricts background BAL
        }
        if (!canLaunchFromBackground()) {
            try {
                val pi = PendingIntent.getActivity(
                    applicationContext,
                    1002,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                val title = TvStateBus.latestPayload?.title ?: "收到投屏请求"
                val notif = NotificationCompat.Builder(applicationContext, CHANNEL_WAKEUP)
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("CineBox TV · $title")
                    .setContentText("点击进入播放（开启悬浮窗权限可自动拉起）")
                    .setContentIntent(pi)
                    .setFullScreenIntent(pi, true)
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .build()
                val nm = getSystemService(NotificationManager::class.java)
                nm?.notify(NOTIF_WAKEUP_ID, notif)
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    private fun readVolumePercent(): Int {
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return 50
            val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC)
            ((curVol * 100f) / maxVol).roundToInt().coerceIn(0, 100)
        } catch (_: Exception) {
            50
        }
    }

    private fun applySystemVolume(cmd: TvControlCommand): Int {
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return 50
            val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC)
            val targetVol = when {
                cmd.volume in 0..100 -> ((cmd.volume / 100f) * maxVol).roundToInt().coerceIn(0, maxVol)
                cmd.delta != 0 -> {
                    val step = if (cmd.delta > 0) 1 else -1
                    (curVol + step).coerceIn(0, maxVol)
                }
                else -> curVol
            }
            am.setStreamVolume(AudioManager.STREAM_MUSIC, targetVol, AudioManager.FLAG_SHOW_UI)
            ((targetVol * 100f) / maxVol).roundToInt().coerceIn(0, 100)
        } catch (_: Exception) {
            50
        }
    }

    private fun writeCorsPreflight(output: OutputStream) {
        val headers = "HTTP/1.1 204 No Content\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
            "Access-Control-Allow-Headers: Content-Type\r\n" +
            "Connection: close\r\n\r\n"
        output.write(headers.toByteArray(StandardCharsets.ISO_8859_1))
        output.flush()
    }

    private fun writeJson(output: OutputStream, status: Int, body: String) {
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        val reason = when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            404 -> "Not Found"
            else -> "Error"
        }
        val headers = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Connection: close\r\n\r\n"
        output.write(headers.toByteArray(StandardCharsets.ISO_8859_1))
        output.write(bytes)
        output.flush()
    }

    companion object {
        private const val CHANNEL_STANDBY = "cinebox_tv_standby"
        private const val CHANNEL_WAKEUP = "cinebox_tv_wakeup"
        private const val NOTIF_ID = 4101
        private const val NOTIF_WAKEUP_ID = 4102

        fun start(context: Context) {
            val intent = Intent(context.applicationContext, TvReceiverService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.applicationContext.startForegroundService(intent)
                } else {
                    context.applicationContext.startService(intent)
                }
            } catch (_: Exception) {
                try {
                    context.applicationContext.startService(intent)
                } catch (_: Exception) {
                    // ignore
                }
            }
        }
    }
}

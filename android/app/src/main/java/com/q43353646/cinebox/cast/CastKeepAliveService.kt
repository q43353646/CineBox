package com.q43353646.cinebox.cast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.q43353646.cinebox.R
import com.q43353646.cinebox.player.NativePlayerActivity

/**
 * 轻量级 DLNA 局域网代理投屏前台保活服务：
 * - 仅在「投屏中且使用手机局域网代理中转」时按需启动；
 * - 持有 WifiLock 防止手机息屏后 Wi-Fi 休眠断流；
 * - 退出投屏、切换为电视直连或播放器销毁时立即停止并移除通知。
 */
class CastKeepAliveService : Service() {

    companion object {
        private const val CHANNEL_ID = "cinebox_dlna_cast"
        private const val NOTIFY_ID = 13109
        const val ACTION_START_OR_UPDATE = "com.q43353646.cinebox.cast.START"
        const val ACTION_STOP_CAST = "com.q43353646.cinebox.cast.STOP"
        private const val EXTRA_DEVICE_NAME = "device_name"
        private const val EXTRA_MEDIA_TITLE = "media_title"

        @Volatile
        var onStopRequestedFromNotification: (() -> Unit)? = null

        fun start(context: Context, deviceName: String, mediaTitle: String) {
            try {
                val intent = Intent(context, CastKeepAliveService::class.java).apply {
                    action = ACTION_START_OR_UPDATE
                    putExtra(EXTRA_DEVICE_NAME, deviceName)
                    putExtra(EXTRA_MEDIA_TITLE, mediaTitle)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Throwable) {
                // 部分定制 ROM 后台限制启动前台服务时静默降级，不影响局域网代理继续运行
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, CastKeepAliveService::class.java))
            } catch (_: Throwable) {
                // ignore
            }
        }
    }

    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_CAST) {
            onStopRequestedFromNotification?.invoke()
            stopSelf()
            return START_NOT_STICKY
        }

        val deviceName = intent?.getStringExtra(EXTRA_DEVICE_NAME).orEmpty().ifBlank { "电视设备" }
        val mediaTitle = intent?.getStringExtra(EXTRA_MEDIA_TITLE).orEmpty().ifBlank { "正在投屏" }

        ensureChannel()
        acquireWifiLock()

        val notification = buildNotification(deviceName, mediaTitle)
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFY_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIFY_ID, notification)
            }
        } catch (_: Throwable) {
            // 防止特殊机型 ForegroundService 权限校验异常导致崩溃
        }
        return START_NOT_STICKY
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "电视投屏保活",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "投屏期间保持局域网去广告与防盗链代理通道不断流"
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(deviceName: String, mediaTitle: String): Notification {
        val flagImmutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_IMMUTABLE
        } else {
            0
        }
        val openIntent = Intent(this, NativePlayerActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this,
            101,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or flagImmutable
        )

        val stopIntent = Intent(this, CastKeepAliveService::class.java).apply {
            action = ACTION_STOP_CAST
        }
        val stopPi = PendingIntent.getService(
            this,
            102,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or flagImmutable
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("正在投屏至 $deviceName")
            .setContentText("$mediaTitle · 局域网代理加速中")
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(contentPi)
            .addAction(0, "退出投屏", stopPi)
            .build()
    }

    @Suppress("DEPRECATION")
    private fun acquireWifiLock() {
        try {
            if (wifiLock?.isHeld == true) return
            val wm = applicationContext.getSystemService(WIFI_SERVICE) as? WifiManager ?: return
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm.createWifiLock(mode, "CineBox:CastWifiLock").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {
            // ignore
        }
    }

    private fun releaseWifiLock() {
        try {
            if (wifiLock?.isHeld == true) {
                wifiLock?.release()
            }
        } catch (_: Throwable) {
            // ignore
        } finally {
            wifiLock = null
        }
    }

    override fun onDestroy() {
        releaseWifiLock()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Throwable) {
            // ignore
        }
        super.onDestroy()
    }
}

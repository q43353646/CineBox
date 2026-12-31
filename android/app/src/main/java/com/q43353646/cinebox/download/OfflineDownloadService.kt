package com.q43353646.cinebox.download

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
import com.q43353646.cinebox.MainActivity
import com.q43353646.cinebox.R

/**
 * 离线缓存后台保活前台服务（严格适配 Android 14/15 dataSync 前台服务规范）：
 * - 仅在存在进行中下载任务时启动；
 * - 兼容用户拒绝通知权限或 ROM 后台限制（安全降级不崩溃）；
 * - 实现 Android 15 dataSync onTimeout() 优雅暂停并退出。
 */
class OfflineDownloadService : Service() {

    companion object {
        private const val CHANNEL_ID = "cinebox_offline_download"
        private const val NOTIFY_ID = 13208
        const val ACTION_UPDATE = "com.q43353646.cinebox.download.UPDATE"
        const val ACTION_PAUSE_ALL = "com.q43353646.cinebox.download.PAUSE_ALL"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_TEXT = "text"
        private const val EXTRA_PROGRESS = "progress"

        fun startOrUpdate(context: Context, title: String, text: String, progress: Int) {
            try {
                val intent = Intent(context, OfflineDownloadService::class.java).apply {
                    action = ACTION_UPDATE
                    putExtra(EXTRA_TITLE, title)
                    putExtra(EXTRA_TEXT, text)
                    putExtra(EXTRA_PROGRESS, progress.coerceIn(0, 100))
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Throwable) {
                // 用户拒绝通知或定制 ROM 限制后台起服务时静默降级，下载线程照常运行
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, OfflineDownloadService::class.java))
            } catch (_: Throwable) {
                // ignore
            }
        }
    }

    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_PAUSE_ALL) {
            OfflineDownloadEngine.pauseAll("user")
            stopSelf()
            return START_NOT_STICKY
        }

        val title = intent?.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "CineBox 正在离线缓存" }
        val text = intent?.getStringExtra(EXTRA_TEXT).orEmpty().ifBlank { "下载进行中..." }
        val progress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0

        ensureChannel()
        acquireWifiLock()

        val notification = buildNotification(title, text, progress)
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFY_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIFY_ID, notification)
            }
        } catch (_: Throwable) {
            // 权限降级兜底：绝不因通知或 FGS 限制闪退
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // Android 15 dataSync 服务达到系统时长上限前优雅暂停队列并停止服务，防崩溃
        OfflineDownloadEngine.pauseAll("user")
        stopSelf()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "离线缓存下载",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "显示影视与漫画离线缓存下载进度"
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(title: String, text: String, progress: Int): Notification {
        val flagImmutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_IMMUTABLE
        } else {
            0
        }
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this,
            201,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or flagImmutable
        )
        val pauseIntent = Intent(this, OfflineDownloadService::class.java).apply {
            action = ACTION_PAUSE_ALL
        }
        val pausePi = PendingIntent.getService(
            this,
            202,
            pauseIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or flagImmutable
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(text)
            .setProgress(100, progress.coerceIn(0, 100), progress <= 0)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(contentPi)
            .addAction(0, "全部暂停", pausePi)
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
            wifiLock = wm.createWifiLock(mode, "CineBox:OfflineWifiLock").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {
            // ignore
        }
    }

    private fun releaseWifiLock() {
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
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

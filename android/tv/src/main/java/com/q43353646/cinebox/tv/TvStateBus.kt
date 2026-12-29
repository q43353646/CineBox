package com.q43353646.cinebox.tv

import android.content.Context
import android.os.Build
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.CopyOnWriteArraySet

object TvPrefs {
    private const val PREF_NAME = "cinebox_tv_prefs"
    private const val KEY_AUTO_START = "auto_start_enabled"
    private const val KEY_GITHUB_PROXY = "github_proxy_prefix"
    private const val KEY_DEVICE_NAME = "tv_device_name"

    fun isAutoStartEnabled(context: Context): Boolean {
        return context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_AUTO_START, true)
    }

    fun setAutoStartEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_AUTO_START, enabled)
            .apply()
    }

    fun getGithubProxyPrefix(context: Context): String {
        return context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getString(KEY_GITHUB_PROXY, "")
            .orEmpty()
            .trim()
    }

    fun setGithubProxyPrefix(context: Context, prefix: String) {
        val clean = prefix.trim()
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_GITHUB_PROXY, clean)
            .apply()
    }

    fun getDeviceName(context: Context): String {
        val saved = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getString(KEY_DEVICE_NAME, "")
            .orEmpty()
            .trim()
        if (saved.isNotEmpty()) return saved
        val model = Build.MODEL?.trim().orEmpty()
        return if (model.isNotEmpty()) "CineBox TV ($model)" else "CineBox TV"
    }
}

interface TvPlayerListener {
    fun onCastReceived(payload: TvCastPayload)
    fun onControlReceived(cmd: TvControlCommand)
    fun onDanmakuPushed(danmakuJson: String)
}

interface TvStatusObserver {
    fun onStatusChanged(snapshot: TvStatusSnapshot)
}

object TvStateBus {
    @Volatile
    var latestPayload: TvCastPayload? = null

    @Volatile
    var status: TvStatusSnapshot = TvStatusSnapshot()
        private set

    @Volatile
    var activePlayerListener: TvPlayerListener? = null

    @Volatile
    var isReceiverRunning: Boolean = false

    private val statusObservers = CopyOnWriteArraySet<TvStatusObserver>()

    fun addStatusObserver(observer: TvStatusObserver) {
        statusObservers.add(observer)
    }

    fun removeStatusObserver(observer: TvStatusObserver) {
        statusObservers.remove(observer)
    }

    fun updateStatus(next: TvStatusSnapshot) {
        val stamped = next.copy(updatedAt = System.currentTimeMillis())
        status = stamped
        for (obs in statusObservers) {
            try {
                obs.onStatusChanged(stamped)
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    fun dispatchCast(payload: TvCastPayload): Boolean {
        latestPayload = payload
        val listener = activePlayerListener
        if (listener != null) {
            listener.onCastReceived(payload)
            return true
        }
        return false
    }

    fun dispatchControl(cmd: TvControlCommand): Boolean {
        val listener = activePlayerListener ?: return false
        listener.onControlReceived(cmd)
        return true
    }

    fun dispatchDanmaku(danmakuJson: String): Boolean {
        val current = latestPayload
        if (current != null) {
            latestPayload = current.copy(danmakuItemsJson = danmakuJson)
        }
        val listener = activePlayerListener ?: return false
        listener.onDanmakuPushed(danmakuJson)
        return true
    }

    fun getLocalIpv4Addresses(): List<String> {
        val preferred = mutableListOf<String>()
        val fallback = mutableListOf<String>()
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            while (ifaces.hasMoreElements()) {
                val nif = ifaces.nextElement()
                if (!nif.isUp || nif.isLoopback || nif.isVirtual) continue
                val name = nif.name.lowercase()
                val addrs = nif.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (ip.startsWith("169.254.")) continue
                        if (name.contains("wlan") || name.contains("eth") || name.contains("en")) {
                            preferred.add(ip)
                        } else {
                            fallback.add(ip)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // ignore
        }
        return (preferred + fallback).distinct()
    }

    fun getPrimaryLanIp(): String {
        val ips = getLocalIpv4Addresses()
        return ips.firstOrNull { it.startsWith("192.168.") || it.startsWith("10.") || it.startsWith("172.") }
            ?: ips.firstOrNull()
            ?: "127.0.0.1"
    }
}

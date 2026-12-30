package com.q43353646.cinebox.plugins

import android.webkit.CookieManager
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import java.util.concurrent.ConcurrentHashMap

/**
 * Android 端漫画全链路共享 Cookie 存储：
 * 统一绑定系统 WebView CookieManager <-> OkHttp CookieJar <-> LocalStreamProxyServer，
 * 确保可视过盾窗口获取的 cf_clearance Cookie 和 User-Agent 立即生效于接口与图片加载。
 */
object SharedComicCookieStore : CookieJar {
    private val memoryMap = ConcurrentHashMap<String, ConcurrentHashMap<String, String>>()

    @Volatile
    var userAgent: String =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private fun safeCookieManager(): CookieManager? {
        return try {
            CookieManager.getInstance()
        } catch (_: Throwable) {
            null
        }
    }

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (cookies.isEmpty()) return
        val cm = safeCookieManager()
        val host = url.host.lowercase()
        val bucket = memoryMap.computeIfAbsent(host) { ConcurrentHashMap() }
        for (c in cookies) {
            bucket[c.name] = c.value
            try {
                cm?.setCookie(url.toString(), "${c.name}=${c.value}; Domain=${c.domain}; Path=${c.path}")
            } catch (_: Throwable) {
            }
        }
        try {
            cm?.flush()
        } catch (_: Throwable) {
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val merged = LinkedHashMap<String, String>()
        val host = url.host.lowercase()

        // 1. 先读内存表（含根域后缀匹配）
        for ((dom, map) in memoryMap.entries) {
            val cleanDom = dom.removePrefix(".")
            if (host == cleanDom || host.endsWith(".$cleanDom")) {
                merged.putAll(map)
            }
        }

        // 2. 再合并 WebView CookieManager（过盾后的最新 cf_clearance 优先级更高）
        try {
            val raw = safeCookieManager()?.getCookie(url.toString()).orEmpty()
            if (raw.isNotBlank()) {
                for (pair in raw.split(";")) {
                    val eq = pair.indexOf('=')
                    if (eq > 0) {
                        val k = pair.substring(0, eq).trim()
                        val v = pair.substring(eq + 1).trim()
                        if (k.isNotEmpty()) merged[k] = v
                    }
                }
            }
        } catch (_: Throwable) {
        }

        return merged.entries.mapNotNull { (k, v) ->
            try {
                Cookie.Builder()
                    .name(k)
                    .value(v)
                    .domain(host)
                    .path("/")
                    .build()
            } catch (_: Throwable) {
                null
            }
        }
    }

    fun getCookieHeader(rawUrl: String): String {
        val merged = LinkedHashMap<String, String>()
        val host = try {
            java.net.URI(rawUrl).host?.lowercase().orEmpty()
        } catch (_: Throwable) {
            ""
        }
        if (host.isNotEmpty()) {
            for ((dom, map) in memoryMap.entries) {
                val cleanDom = dom.removePrefix(".")
                if (host == cleanDom || host.endsWith(".$cleanDom")) {
                    merged.putAll(map)
                }
            }
        }
        try {
            val raw = safeCookieManager()?.getCookie(rawUrl).orEmpty()
            if (raw.isNotBlank()) {
                for (pair in raw.split(";")) {
                    val eq = pair.indexOf('=')
                    if (eq > 0) {
                        val k = pair.substring(0, eq).trim()
                        val v = pair.substring(eq + 1).trim()
                        if (k.isNotEmpty()) merged[k] = v
                    }
                }
            }
        } catch (_: Throwable) {
        }
        return merged.entries.joinToString("; ") { "${it.key}=${it.value}" }
    }

    fun setCookies(rawUrl: String, pairs: List<Pair<String, String>>, domainOverride: String? = null) {
        val host = try {
            (domainOverride?.takeIf { it.isNotBlank() } ?: java.net.URI(rawUrl).host.orEmpty()).lowercase()
        } catch (_: Throwable) {
            ""
        }
        if (host.isBlank()) return
        val bucket = memoryMap.computeIfAbsent(host) { ConcurrentHashMap() }
        val cm = safeCookieManager()
        for ((k, v) in pairs) {
            if (k.isBlank()) continue
            bucket[k] = v
            try {
                cm?.setCookie(rawUrl, "$k=$v; Path=/")
            } catch (_: Throwable) {
            }
        }
        try {
            cm?.flush()
        } catch (_: Throwable) {
        }
    }

    fun deleteCookiesForUrl(rawUrl: String) {
        val host = try {
            java.net.URI(rawUrl).host?.lowercase().orEmpty()
        } catch (_: Throwable) {
            ""
        }
        if (host.isBlank()) return
        for (dom in memoryMap.keys.toList()) {
            val cleanDom = dom.removePrefix(".")
            if (host == cleanDom || host.endsWith(".$cleanDom")) {
                memoryMap.remove(dom)
            }
        }
    }
}

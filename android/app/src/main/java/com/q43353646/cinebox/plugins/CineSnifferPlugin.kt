package com.q43353646.cinebox.plugins

import android.annotation.SuppressLint
import android.net.Uri
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayInputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

object AndroidStreamSniffer {
    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    private const val CACHE_TTL_MS = 20L * 60L * 1000L

    private data class CachedSniff(
        val atMs: Long,
        val streamUrl: String,
        val referer: String
    )

    private val cache = ConcurrentHashMap<String, CachedSniff>()

    private val mediaPathSuffixRegex =
        Regex("""\.(m3u8|mp4|flv|webm)$""", RegexOption.IGNORE_CASE)
    private val mediaPathHintRegex =
        Regex("""/(index|playlist|master|hls|stream)\.m3u8$""", RegexOption.IGNORE_CASE)
    private val wrapperPathRegex =
        Regex("""/(jx|jiexi|parse|player|play|embed|iframe|share)/?$""", RegexOption.IGNORE_CASE)
    private val adHostRegex =
        Regex("""(googlesyndication|doubleclick|baidustatic|cnzz|umeng|51\.la|googletagmanager|adservice|hm\.baidu|pos\.baidu)""", RegexOption.IGNORE_CASE)
    private val fakeMediaRegex =
        Regex("""(/ad/|/ads/|preview\.mp4|loading\.mp4|logo\.mp4|poster\.mp4)""", RegexOption.IGNORE_CASE)
    private val staticAssetRegex =
        Regex("""\.(js|css|png|jpg|jpeg|webp|gif|svg|ico|woff|woff2|ttf|otf)$""", RegexOption.IGNORE_CASE)

    /**
     * 精确判定是否为真实音视频流地址，避免把类似 https://jx.xx/player/?url=https://.../index.m3u8 的壳页面误判为媒体流。
     */
    fun isRealMediaUrl(rawUrl: String?): Boolean {
        val url = rawUrl?.trim().orEmpty()
        if (!url.startsWith("http://", ignoreCase = true) && !url.startsWith("https://", ignoreCase = true)) {
            return false
        }
        if (adHostRegex.containsMatchIn(url) || fakeMediaRegex.containsMatchIn(url)) {
            return false
        }
        val path = try {
            Uri.parse(url).path.orEmpty()
        } catch (_: Exception) {
            ""
        }
        if (path.isBlank() || staticAssetRegex.containsMatchIn(path)) {
            return false
        }
        if (wrapperPathRegex.containsMatchIn(path)) {
            return false
        }
        return mediaPathSuffixRegex.containsMatchIn(path) || mediaPathHintRegex.containsMatchIn(path)
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun sniff(
        activity: android.app.Activity,
        pageUrl: String,
        referer: String?,
        timeoutMs: Long = 13000L,
        onDone: (streamUrl: String?, finalReferer: String, error: String?) -> Unit
    ) {
        val cleanPageUrl = pageUrl.trim()
        if (isRealMediaUrl(cleanPageUrl)) {
            onDone(cleanPageUrl, referer ?: cleanPageUrl, null)
            return
        }

        val hit = cache[cleanPageUrl]
        if (hit != null && System.currentTimeMillis() - hit.atMs < CACHE_TTL_MS) {
            onDone(hit.streamUrl, hit.referer, null)
            return
        }

        val mainHandler = Handler(Looper.getMainLooper())
        val finished = AtomicBoolean(false)

        mainHandler.post {
            val rootView = activity.window?.decorView as? ViewGroup
            if (rootView == null) {
                onDone(null, referer ?: cleanPageUrl, "Activity view unavailable")
                return@post
            }

            val webView = WebView(activity)
            webView.visibility = View.INVISIBLE
            webView.layoutParams = ViewGroup.LayoutParams(1, 1)
            val ws = webView.settings
            ws.javaScriptEnabled = true
            ws.domStorageEnabled = true
            ws.mediaPlaybackRequiresUserGesture = false
            ws.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            ws.blockNetworkImage = true
            ws.userAgentString = DESKTOP_UA

            fun cleanupAndFinish(foundUrl: String?, foundRef: String, err: String?) {
                if (!finished.compareAndSet(false, true)) return
                if (!foundUrl.isNullOrBlank()) {
                    cache[cleanPageUrl] = CachedSniff(
                        atMs = System.currentTimeMillis(),
                        streamUrl = foundUrl,
                        referer = foundRef
                    )
                }
                mainHandler.post {
                    try {
                        webView.stopLoading()
                        webView.webViewClient = WebViewClient()
                        rootView.removeView(webView)
                        webView.destroy()
                    } catch (_: Exception) {
                        // ignore
                    }
                    onDone(foundUrl, foundRef, err)
                }
            }

            webView.webViewClient = object : WebViewClient() {
                @SuppressLint("WebViewClientOnReceivedSslError")
                override fun onReceivedSslError(
                    view: WebView?,
                    handler: SslErrorHandler?,
                    error: SslError?
                ) {
                    // 常见第三方影视小站证书过期或自签，直接放行避免隐藏 WebView 白屏超时
                    handler?.proceed()
                }

                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val reqUrl = request?.url?.toString() ?: return null
                    if (adHostRegex.containsMatchIn(reqUrl)) {
                        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                    }
                    if (!finished.get() && isRealMediaUrl(reqUrl)) {
                        val ref = request.requestHeaders?.get("Referer") ?: referer ?: cleanPageUrl
                        cleanupAndFinish(reqUrl, ref, null)
                        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                    }
                    return super.shouldInterceptRequest(view, request)
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    if (finished.get() || view == null) return
                    // 兜底探测页面内动态注入的 <video src> 或 <source src>
                    mainHandler.postDelayed({
                        if (finished.get()) return@postDelayed
                        try {
                            view.evaluateJavascript(
                                """
                                (function(){
                                  var v = document.querySelector('video');
                                  if (v && v.currentSrc && /^https?:\/\//i.test(v.currentSrc)) return v.currentSrc;
                                  if (v && v.src && /^https?:\/\//i.test(v.src)) return v.src;
                                  var s = document.querySelector('video source');
                                  if (s && s.src && /^https?:\/\//i.test(s.src)) return s.src;
                                  return '';
                                })()
                                """.trimIndent()
                            ) { raw ->
                                if (finished.get() || raw.isNullOrBlank()) return@evaluateJavascript
                                val candidate = raw.trim().removeSurrounding("\"").replace("\\/", "/")
                                if (isRealMediaUrl(candidate)) {
                                    cleanupAndFinish(candidate, referer ?: cleanPageUrl, null)
                                }
                            }
                        } catch (_: Exception) {
                            // ignore evaluate errors
                        }
                    }, 600L)
                }
            }

            rootView.addView(webView)
            val extraHeaders = mutableMapOf<String, String>()
            if (!referer.isNullOrBlank()) extraHeaders["Referer"] = referer
            webView.loadUrl(cleanPageUrl, extraHeaders)

            mainHandler.postDelayed({
                cleanupAndFinish(null, referer ?: cleanPageUrl, "网页视频流采样超时，请尝试切换其他线路")
            }, timeoutMs.coerceIn(4000L, 20000L))
        }
    }
}

@CapacitorPlugin(name = "CineSniffer")
class CineSnifferPlugin : Plugin() {

    @PluginMethod
    fun sniff(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) {
            call.reject("Missing url")
            return
        }
        val referer = call.getString("referer")
        val timeoutMs = call.getInt("timeoutMs")?.toLong() ?: 13000L
        val act = activity ?: run {
            call.reject("No active activity")
            return
        }

        AndroidStreamSniffer.sniff(act, url, referer, timeoutMs) { streamUrl, finalRef, err ->
            if (!streamUrl.isNullOrBlank()) {
                val out = JSObject()
                out.put("streamUrl", streamUrl)
                out.put("referer", finalRef)
                call.resolve(out)
            } else {
                call.reject(err ?: "Sniff failed")
            }
        }
    }
}

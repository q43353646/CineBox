package com.q43353646.cinebox.plugins

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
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
import java.util.concurrent.atomic.AtomicBoolean

object AndroidStreamSniffer {
    private val mediaRegex = Regex("""(\.m3u8(\?|$)|\.mp4(\?|$)|\.flv(\?|$)|/index\.m3u8|m3u8\?)""", RegexOption.IGNORE_CASE)
    private val noiseRegex = Regex("""(\.js(\?|$)|\.css(\?|$)|\.png|\.jpg|\.jpeg|\.webp|\.gif|\.svg|google|baidu|cnzz|doubleclick|umeng|hm\.js)""", RegexOption.IGNORE_CASE)

    @SuppressLint("SetJavaScriptEnabled")
    fun sniff(
        activity: android.app.Activity,
        pageUrl: String,
        referer: String?,
        timeoutMs: Long = 13000L,
        onDone: (streamUrl: String?, finalReferer: String, error: String?) -> Unit
    ) {
        val mainHandler = Handler(Looper.getMainLooper())
        val finished = AtomicBoolean(false)

        mainHandler.post {
            val rootView = activity.window?.decorView as? ViewGroup
            if (rootView == null) {
                onDone(null, referer ?: pageUrl, "Activity view unavailable")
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
            ws.userAgentString =
                "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

            fun cleanupAndFinish(foundUrl: String?, foundRef: String, err: String?) {
                if (!finished.compareAndSet(false, true)) return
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
                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                    val reqUrl = request?.url?.toString() ?: return null
                    if (!finished.get() && mediaRegex.containsMatchIn(reqUrl) && !noiseRegex.containsMatchIn(reqUrl)) {
                        val ref = request.requestHeaders?.get("Referer") ?: referer ?: pageUrl
                        cleanupAndFinish(reqUrl, ref, null)
                    }
                    return super.shouldInterceptRequest(view, request)
                }
            }

            rootView.addView(webView)
            val extraHeaders = mutableMapOf<String, String>()
            if (!referer.isNullOrBlank()) extraHeaders["Referer"] = referer
            webView.loadUrl(pageUrl, extraHeaders)

            mainHandler.postDelayed({
                cleanupAndFinish(null, referer ?: pageUrl, "网页视频流嗅探超时，请尝试切换其他线路")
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

package com.q43353646.cinebox.plugins

import android.annotation.SuppressLint
import android.app.Dialog
import android.graphics.Color
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * 原生可视 Cloudflare / 人机验证过盾弹窗插件：
 * 用户点选校验完成后点「完成同步」，自动将 CookieManager 中的全部 Cookie 与真实 UA 写回 SharedComicCookieStore。
 */
@CapacitorPlugin(name = "CineWebBypass")
class CineWebBypassPlugin : Plugin() {

    @SuppressLint("SetJavaScriptEnabled")
    @PluginMethod
    fun openBypass(call: PluginCall) {
        val url = call.getString("url").orEmpty().trim()
        if (url.isBlank()) {
            call.reject("Missing url")
            return
        }
        val act = activity
        if (act == null || act.isFinishing) {
            call.reject("Activity unavailable")
            return
        }

        act.runOnUiThread {
            try {
                val dialog = Dialog(act, android.R.style.Theme_Material_Light_NoActionBar_Fullscreen)
                val root = LinearLayout(act).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    setBackgroundColor(Color.WHITE)
                }

                val topBar = LinearLayout(act).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(24, 24, 24, 24)
                    setBackgroundColor(Color.parseColor("#182420"))
                }

                val titleTv = TextView(act).apply {
                    text = "完成验证后点击右侧同步"
                    setTextColor(Color.WHITE)
                    textSize = 14f
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                }

                val doneBtn = Button(act).apply {
                    text = "完成同步"
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#2E6F5E"))
                }

                topBar.addView(titleTv)
                topBar.addView(doneBtn)

                val webView = WebView(act).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        0,
                        1f
                    )
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.databaseEnabled = true
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true
                    webChromeClient = WebChromeClient()
                    webViewClient = WebViewClient()
                }

                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)
                cm.setAcceptThirdPartyCookies(webView, true)

                val actualUa = webView.settings.userAgentString ?: SharedComicCookieStore.userAgent
                SharedComicCookieStore.userAgent = actualUa

                var settled = false
                fun finishAndSync() {
                    if (settled) return
                    settled = true
                    try {
                        cm.flush()
                        val rawCookie = cm.getCookie(url).orEmpty()
                        if (rawCookie.isNotBlank()) {
                            val pairs = rawCookie.split(";").mapNotNull { part ->
                                val eq = part.indexOf('=')
                                if (eq > 0) part.substring(0, eq).trim() to part.substring(eq + 1).trim() else null
                            }
                            SharedComicCookieStore.setCookies(url, pairs)
                        }
                        val out = JSObject()
                        out.put("ok", true)
                        out.put("cookies", rawCookie)
                        out.put("userAgent", actualUa)
                        call.resolve(out)
                    } catch (e: Exception) {
                        val out = JSObject()
                        out.put("ok", false)
                        out.put("cookies", "")
                        out.put("userAgent", actualUa)
                        out.put("error", e.message ?: "sync failed")
                        call.resolve(out)
                    } finally {
                        try {
                            webView.stopLoading()
                            webView.destroy()
                        } catch (_: Throwable) {
                        }
                    }
                }

                doneBtn.setOnClickListener {
                    dialog.dismiss()
                    finishAndSync()
                }
                dialog.setOnDismissListener {
                    finishAndSync()
                }

                root.addView(topBar)
                root.addView(webView)
                dialog.setContentView(root)
                dialog.show()
                webView.loadUrl(url)
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed to open bypass dialog", e)
            }
        }
    }
}

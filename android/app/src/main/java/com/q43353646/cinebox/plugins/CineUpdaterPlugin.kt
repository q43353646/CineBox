package com.q43353646.cinebox.plugins

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream

@CapacitorPlugin(name = "CineUpdater")
class CineUpdaterPlugin : Plugin() {

    @PluginMethod
    fun openUrl(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) {
            call.reject("Missing url")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            call.resolve()
        } catch (e: Exception) {
            call.reject(e.message ?: "Failed to open URL", e)
        }
    }

    @PluginMethod
    fun downloadAndInstall(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) {
            call.reject("Missing APK download url")
            return
        }
        val fileName = (call.getString("fileName") ?: "CineBox-update.apk").replace(Regex("[^a-zA-Z0-9._-]"), "_")

        Thread {
            try {
                val baseDir = context.externalCacheDir ?: context.cacheDir
                val updateDir = File(baseDir, "updates").apply { mkdirs() }
                val apkFile = File(updateDir, fileName)

                val req = Request.Builder()
                    .url(url)
                    .header("User-Agent", "CineBox-Android-Updater/1.3")
                    .build()

                SharedOkHttp.client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        val out = JSObject()
                        out.put("ok", false)
                        out.put("error", "下载失败（HTTP ${resp.code}）")
                        call.resolve(out)
                        return@Thread
                    }
                    val body = resp.body ?: run {
                        val out = JSObject()
                        out.put("ok", false)
                        out.put("error", "响应体为空")
                        call.resolve(out)
                        return@Thread
                    }
                    val total = body.contentLength()
                    var transferred = 0L
                    var lastEmit = 0L
                    var lastBytes = 0L

                    body.byteStream().use { input ->
                        FileOutputStream(apkFile).use { fos ->
                            val buf = ByteArray(16384)
                            while (true) {
                                val read = input.read(buf)
                                if (read <= 0) break
                                fos.write(buf, 0, read)
                                transferred += read
                                val now = System.currentTimeMillis()
                                if (now - lastEmit >= 200L) {
                                    val elapsedSec = ((now - lastEmit).coerceAtLeast(1L)) / 1000.0
                                    val bps = ((transferred - lastBytes) / elapsedSec).toLong()
                                    val pct = if (total > 0) (transferred * 100.0 / total) else 0.0
                                    val ev = JSObject()
                                    ev.put("percent", pct)
                                    ev.put("transferred", transferred)
                                    ev.put("total", total)
                                    ev.put("bytesPerSecond", bps)
                                    notifyListeners("downloadProgress", ev)
                                    lastEmit = now
                                    lastBytes = transferred
                                }
                            }
                        }
                    }
                }

                // 检查 Android 8+ 未知来源应用安装权限
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
                    val permIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${context.packageName}")
                    ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                    context.startActivity(permIntent)
                    val out = JSObject()
                    out.put("ok", false)
                    out.put("error", "请在系统设置中允许「安装未知应用」后，再次点击安装")
                    call.resolve(out)
                    return@Thread
                }

                val apkUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    apkFile
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(apkUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(installIntent)

                val out = JSObject()
                out.put("ok", true)
                call.resolve(out)
            } catch (e: Exception) {
                val out = JSObject()
                out.put("ok", false)
                out.put("error", e.message ?: "下载或安装异常")
                call.resolve(out)
            }
        }.start()
    }
}

package com.q43353646.cinebox.tv

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

data class TvUpdateCheckResult(
    val hasUpdate: Boolean,
    val currentVersion: String,
    val latestVersion: String,
    val releaseNotes: String,
    val asset: TvReleaseAsset?,
    val error: String = ""
)

/**
 * CineBox TV 应用内自动更新器：
 * - 自动复用手机端连接时同步过来的 GitHub 加速代理前缀
 * - 严格只匹配 Release 中的 CineBox-TV-*.apk，绝不误装手机版 APK
 */
object TvUpdater {
    private const val RELEASE_API = "https://api.github.com/repos/q43353646/CineBox/releases/latest"

    fun checkLatest(context: Context): TvUpdateCheckResult {
        val current = BuildConfig.VERSION_NAME
        val proxyPrefix = TvPrefs.getGithubProxyPrefix(context)
        val urls = mutableListOf(RELEASE_API)
        if (proxyPrefix.isNotEmpty()) {
            val proxied = TvProtocolUtils.applyGithubProxy(RELEASE_API, proxyPrefix)
            if (proxied != RELEASE_API) urls.add(proxied)
        }

        var lastErr = "无法连接到更新服务器"
        for (url in urls) {
            try {
                val req = Request.Builder()
                    .url(url)
                    .header("User-Agent", "CineBox-TV/$current")
                    .header("Accept", "application/vnd.github+json")
                    .get()
                    .build()
                TvOkHttp.apiClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        lastErr = "服务器返回 ${resp.code}"
                        return@use
                    }
                    val txt = resp.body?.string().orEmpty()
                    val json = JSONObject(txt)
                    val tagName = json.optString("tag_name", "").trim()
                    val latest = tagName.removePrefix("v").removePrefix("V").ifEmpty { current }
                    val notes = json.optString("body", "").trim()
                    val asset = TvProtocolUtils.pickTvReleaseApk(json.optJSONArray("assets"))
                    val hasNew = TvProtocolUtils.compareSemver(latest, current) > 0 && asset != null
                    return TvUpdateCheckResult(
                        hasUpdate = hasNew,
                        currentVersion = current,
                        latestVersion = latest,
                        releaseNotes = notes,
                        asset = asset
                    )
                }
            } catch (e: Exception) {
                lastErr = e.message ?: "网络请求异常"
            }
        }
        return TvUpdateCheckResult(
            hasUpdate = false,
            currentVersion = current,
            latestVersion = current,
            releaseNotes = "",
            asset = null,
            error = lastErr
        )
    }

    fun downloadAndInstall(
        context: Context,
        asset: TvReleaseAsset,
        onProgress: (Int) -> Unit
    ): Result<File> {
        val proxyPrefix = TvPrefs.getGithubProxyPrefix(context)
        val candidates = mutableListOf<String>()
        if (proxyPrefix.isNotEmpty()) {
            candidates.add(TvProtocolUtils.applyGithubProxy(asset.downloadUrl, proxyPrefix))
        }
        candidates.add(asset.downloadUrl)

        val updateDir = File(context.cacheDir, "updates").apply { mkdirs() }
        val targetFile = File(updateDir, asset.name.ifBlank { "cinebox-tv-update.apk" })
        var lastError: Exception = IllegalStateException("下载失败")

        for (downloadUrl in candidates.distinct()) {
            try {
                val req = Request.Builder()
                    .url(downloadUrl)
                    .header("User-Agent", "CineBox-TV/${BuildConfig.VERSION_NAME}")
                    .get()
                    .build()
                TvOkHttp.mediaClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        lastError = IllegalStateException("HTTP ${resp.code}")
                        return@use
                    }
                    val body = resp.body ?: throw IllegalStateException("响应体为空")
                    val total = body.contentLength().takeIf { it > 0 } ?: asset.sizeBytes
                    val input = body.byteStream()
                    FileOutputStream(targetFile).use { fos ->
                        val buf = ByteArray(16 * 1024)
                        var copied = 0L
                        var lastPct = -1
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            fos.write(buf, 0, n)
                            copied += n
                            if (total > 0) {
                                val pct = ((copied * 100L) / total).toInt().coerceIn(0, 100)
                                if (pct != lastPct) {
                                    lastPct = pct
                                    onProgress(pct)
                                }
                            }
                        }
                        fos.flush()
                    }
                    if (targetFile.length() > 100_000L) {
                        triggerInstall(context, targetFile)
                        return Result.success(targetFile)
                    }
                }
            } catch (e: Exception) {
                lastError = e
            }
        }
        return Result.failure(lastError)
    }

    private fun triggerInstall(context: Context, apkFile: File) {
        val uri = FileProvider.getUriForFile(
            context,
            "${BuildConfig.APPLICATION_ID}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(intent)
    }
}

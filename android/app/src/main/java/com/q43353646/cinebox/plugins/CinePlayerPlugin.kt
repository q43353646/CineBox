package com.q43353646.cinebox.plugins

import android.content.Intent
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.q43353646.cinebox.player.NativePlayerActivity
import java.io.File
import java.lang.ref.WeakReference

@CapacitorPlugin(name = "CinePlayer")
class CinePlayerPlugin : Plugin() {

    companion object {
        @Volatile
        private var currentPlugin: WeakReference<CinePlayerPlugin>? = null

        fun emitEpisodeChanged(lineIndex: Int, episodeIndex: Int, episodeName: String) {
            val plugin = currentPlugin?.get() ?: return
            val data = JSObject().apply {
                put("lineIndex", lineIndex)
                put("episodeIndex", episodeIndex)
                put("episodeName", episodeName)
            }
            plugin.notifyListeners("episodeChanged", data)
        }

        fun emitDanmakuSettingsChanged(patch: JSObject) {
            val plugin = currentPlugin?.get() ?: return
            plugin.notifyListeners("danmakuSettingsChanged", patch)
        }
    }

    override fun load() {
        super.load()
        currentPlugin = WeakReference(this)
    }

    @PluginMethod
    fun openPlayer(call: PluginCall) {
        currentPlugin = WeakReference(this)
        val payloadJson = call.getString("payloadJson")
        if (payloadJson.isNullOrBlank()) {
            call.reject("Missing payloadJson")
            return
        }
        try {
            // 写入临时文件传参，彻底规避 Android Intent 1MB Binder TransactionTooLargeException
            val payloadFile = File(context.cacheDir, "cinebox_player_payload.json")
            payloadFile.writeText(payloadJson, Charsets.UTF_8)

            val intent = Intent(context, NativePlayerActivity::class.java)
            intent.putExtra(NativePlayerActivity.EXTRA_PAYLOAD_FILE, payloadFile.absolutePath)
            startActivityForResult(call, intent, "handlePlayerResult")
        } catch (e: Exception) {
            call.reject(e.message ?: "Failed to open NativePlayerActivity", e)
        }
    }

    @ActivityCallback
    private fun handlePlayerResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val resJson = result.data?.getStringExtra(NativePlayerActivity.EXTRA_RESULT_JSON) ?: ""
        val out = JSObject()
        out.put("resultJson", resJson)
        call.resolve(out)
    }

    @PluginMethod
    fun pushDanmaku(call: PluginCall) {
        val itemsJson = call.getString("itemsJson") ?: "[]"
        NativePlayerActivity.deliverLiveDanmaku(itemsJson)
        call.resolve()
    }

    @PluginMethod
    fun pushLines(call: PluginCall) {
        val payloadJson = call.getString("payloadJson") ?: ""
        if (payloadJson.isNotBlank()) {
            NativePlayerActivity.deliverLiveLines(payloadJson)
        }
        call.resolve()
    }

    @PluginMethod
    fun pushDetail(call: PluginCall) {
        val detailJson = call.getString("detailJson") ?: ""
        if (detailJson.isNotBlank()) {
            NativePlayerActivity.deliverLiveDetail(detailJson)
        }
        call.resolve()
    }
}

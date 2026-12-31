package com.q43353646.cinebox.plugins

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.q43353646.cinebox.download.AndroidNetworkStatus
import com.q43353646.cinebox.download.OfflineDownloadEngine
import org.json.JSONArray
import org.json.JSONObject

@CapacitorPlugin(name = "CineDownload")
class CineDownloadPlugin : Plugin() {

    private val engineListener = object : OfflineDownloadEngine.Listener {
        override fun onStateUpdated(snapshot: JSONObject) {
            try {
                notifyListeners("offlineState", JSObject(snapshot.toString()))
            } catch (_: Throwable) {
                // ignore
            }
        }

        override fun onNetworkChanged(network: AndroidNetworkStatus, pausedByCellular: Boolean) {
            try {
                val payload = JSObject()
                payload.put("network", JSObject(network.toJson().toString()))
                payload.put("pausedByCellular", pausedByCellular)
                notifyListeners("networkChange", payload)
            } catch (_: Throwable) {
                // ignore
            }
        }
    }

    override fun load() {
        super.load()
        OfflineDownloadEngine.init(context, activity)
        OfflineDownloadEngine.addListener(engineListener)
    }

    override fun handleOnResume() {
        super.handleOnResume()
        OfflineDownloadEngine.updateActiveActivity(activity)
    }

    override fun handleOnDestroy() {
        OfflineDownloadEngine.removeListener(engineListener)
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getState(call: PluginCall) {
        OfflineDownloadEngine.init(context, activity)
        val snap = OfflineDownloadEngine.getSnapshot()
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun getNetworkStatus(call: PluginCall) {
        OfflineDownloadEngine.init(context, activity)
        val net = OfflineDownloadEngine.queryNetworkStatus()
        call.resolve(JSObject(net.toJson().toString()))
    }

    @PluginMethod
    fun setAllowCellular(call: PluginCall) {
        val allow = call.getBoolean("allow") ?: false
        OfflineDownloadEngine.setAllowCellularGlobal(allow)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun enqueueVideos(call: PluginCall) {
        OfflineDownloadEngine.init(context, activity)
        val arr = call.getArray("requests") ?: JSONArray()
        val snap = OfflineDownloadEngine.enqueueVideos(arr)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun enqueueComics(call: PluginCall) {
        OfflineDownloadEngine.init(context, activity)
        val arr = call.getArray("requests") ?: JSONArray()
        val snap = OfflineDownloadEngine.enqueueComics(arr)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun saveVideoDanmaku(call: PluginCall) {
        val taskId = call.getString("taskId").orEmpty()
        val danmakuJson = call.getString("danmakuJson").orEmpty()
        val ok = OfflineDownloadEngine.saveVideoDanmaku(taskId, danmakuJson)
        call.resolve(JSObject().put("ok", ok))
    }

    @PluginMethod
    fun pauseTask(call: PluginCall) {
        val taskId = call.getString("taskId").orEmpty()
        val reason = call.getString("reason") ?: "user"
        val snap = OfflineDownloadEngine.pauseTask(taskId, reason)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun pauseAll(call: PluginCall) {
        val reason = call.getString("reason") ?: "user"
        val snap = OfflineDownloadEngine.pauseAll(reason)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun resumeTask(call: PluginCall) {
        val taskId = call.getString("taskId").orEmpty()
        val allowCellular = call.getBoolean("allowCellular") ?: false
        val snap = OfflineDownloadEngine.resumeTask(taskId, allowCellular)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun resumeAll(call: PluginCall) {
        val allowCellular = call.getBoolean("allowCellular") ?: false
        val snap = OfflineDownloadEngine.resumeAll(allowCellular)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun removeTask(call: PluginCall) {
        val taskId = call.getString("taskId").orEmpty()
        val snap = OfflineDownloadEngine.removeTask(taskId)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun removeGroup(call: PluginCall) {
        val kind = call.getString("kind").orEmpty()
        val groupKey = call.getString("groupKey").orEmpty()
        val snap = OfflineDownloadEngine.removeGroup(kind, groupKey)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun clearAll(call: PluginCall) {
        val kind = call.getString("kind")
        val snap = OfflineDownloadEngine.clearAll(kind)
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun switchVideoSources(call: PluginCall) {
        OfflineDownloadEngine.init(context, activity)
        val arr = call.getArray("requests") ?: JSONArray()
        val snap = OfflineDownloadEngine.switchVideoSources(arr)
        call.resolve(JSObject(snap.toString()))
    }
}

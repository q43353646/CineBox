package com.q43353646.cinebox.plugins

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "CineProxy")
class CineProxyPlugin : Plugin() {

    override fun load() {
        super.load()
        try {
            LocalStreamProxyServer.start()
        } catch (_: Exception) {
            // lazy retry in start()
        }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        try {
            val port = LocalStreamProxyServer.start()
            val out = JSObject()
            out.put("port", port)
            out.put("baseUrl", LocalStreamProxyServer.getBaseUrl())
            call.resolve(out)
        } catch (e: Exception) {
            call.reject(e.message ?: "Failed to start local proxy", e)
        }
    }

    @PluginMethod
    fun getBaseUrl(call: PluginCall) {
        val out = JSObject()
        out.put("port", LocalStreamProxyServer.port)
        out.put("baseUrl", LocalStreamProxyServer.getBaseUrl())
        call.resolve(out)
    }

    @PluginMethod
    fun getAdStats(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val stats = LocalStreamProxyServer.getAdStats(url)
        if (stats == null) {
            call.resolve(JSObject())
            return
        }
        val out = JSObject()
        out.put("removedSegments", stats.removedSegments)
        out.put("totalSegments", stats.totalSegments)
        out.put("removedDurationSec", stats.removedDurationSec)
        call.resolve(out)
    }
}

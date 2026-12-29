package com.q43353646.cinebox.cast

import com.q43353646.cinebox.plugins.SharedOkHttp
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * 纯 Kotlin UPnP / DLNA SOAP 1.1 遥控器：
 * 支持推流（含国产电视 DIDL-Lite 兼容与空元数据自动兜底）、播放、暂停、停止、进度拖拽与音量调节。
 */
object DlnaController {
    private const val AV_TRANSPORT = "urn:schemas-upnp-org:service:AVTransport:1"
    private const val RENDERING_CONTROL = "urn:schemas-upnp-org:service:RenderingControl:1"
    private val XML_MEDIA_TYPE = "text/xml; charset=utf-8".toMediaType()

    private fun buildSoapEnvelope(serviceType: String, action: String, innerBody: String): String {
        return buildString {
            append("""<?xml version="1.0" encoding="utf-8"?>""")
            append("""<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" """)
            append("""s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">""")
            append("<s:Body>")
            append("""<u:$action xmlns:u="$serviceType">""")
            append(innerBody)
            append("</u:$action>")
            append("</s:Body></s:Envelope>")
        }
    }

    private fun sendSoap(
        controlUrl: String,
        serviceType: String,
        action: String,
        innerBody: String
    ): Pair<Boolean, String> {
        return try {
            val xml = buildSoapEnvelope(serviceType, action, innerBody)
            val req = Request.Builder()
                .url(controlUrl)
                .header("SOAPACTION", "\"$serviceType#$action\"")
                .header("Content-Type", "text/xml; charset=\"utf-8\"")
                .post(xml.toRequestBody(XML_MEDIA_TYPE))
                .build()
            SharedOkHttp.client.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                resp.isSuccessful to text
            }
        } catch (e: Throwable) {
            false to (e.message ?: "SOAP request failed")
        }
    }

    fun stop(device: DlnaDevice): Boolean {
        val (ok, _) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "Stop",
            "<InstanceID>0</InstanceID>"
        )
        return ok
    }

    fun play(device: DlnaDevice): Boolean {
        val (ok, _) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "Play",
            "<InstanceID>0</InstanceID><Speed>1</Speed>"
        )
        return ok
    }

    fun pause(device: DlnaDevice): Boolean {
        val (ok, _) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "Pause",
            "<InstanceID>0</InstanceID>"
        )
        return ok
    }

    fun seek(device: DlnaDevice, targetSec: Long): Boolean {
        val t = DlnaProtocolUtils.formatDlnaTime(targetSec)
        val (ok, _) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "Seek",
            "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>$t</Target>"
        )
        return ok
    }

    /**
     * 推送视频流到电视：
     * 1. Stop 旧播放会话；
     * 2. SetAVTransportURI（先带 DIDL-Lite 元数据，若电视拒收则自动降级为空元数据重试）；
     * 3. Play 起播；
     * 4. 若需续播进度（>3s），延时后自动 Seek。
     */
    fun castMedia(
        device: DlnaDevice,
        mediaUrl: String,
        title: String,
        isHls: Boolean,
        seekSec: Long = 0L
    ): Pair<Boolean, String> {
        stop(device)
        try {
            Thread.sleep(120)
        } catch (_: InterruptedException) {
            // ignore
        }

        val safeUri = DlnaProtocolUtils.xmlEscape(mediaUrl)
        val escapedMeta = DlnaProtocolUtils.buildEscapedDidlLite(title, mediaUrl, isHls)
        var (setOk, setResp) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "SetAVTransportURI",
            "<InstanceID>0</InstanceID><CurrentURI>$safeUri</CurrentURI><CurrentURIMetaData>$escapedMeta</CurrentURIMetaData>"
        )
        if (!setOk) {
            // 部分老电视或极简接收端不接受 DIDL-Lite，降级为空元数据重试
            val retry = sendSoap(
                device.avTransportControlUrl,
                AV_TRANSPORT,
                "SetAVTransportURI",
                "<InstanceID>0</InstanceID><CurrentURI>$safeUri</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>"
            )
            setOk = retry.first
            setResp = retry.second
        }
        if (!setOk) {
            return false to "电视拒绝接收播放链接（${setResp.take(80)}）"
        }

        val played = play(device)
        if (!played) {
            return false to "推送成功但电视启动播放失败"
        }

        if (seekSec > 3L) {
            // 等待电视进入 PLAYING 状态后再执行续播 Seek（最多等 12s），避免在缓冲/加载中途盲发 Seek 导致电视重头重载
            try {
                val deadline = System.currentTimeMillis() + 12_000L
                var ready = false
                var unknownPolls = 0
                while (System.currentTimeMillis() < deadline) {
                    Thread.sleep(600L)
                    val (okState, stateXml) = sendSoap(
                        device.avTransportControlUrl,
                        AV_TRANSPORT,
                        "GetTransportInfo",
                        "<InstanceID>0</InstanceID>"
                    )
                    if (!okState) {
                        unknownPolls++
                        if (unknownPolls >= 5) {
                            ready = true
                            break
                        }
                        continue
                    }
                    val curState = DlnaProtocolUtils.extractTagValue(stateXml, "CurrentTransportState").uppercase()
                    if (curState == "PLAYING") {
                        ready = true
                        break
                    }
                    if (curState == "STOPPED" || curState == "NO_MEDIA_PRESENT") {
                        break
                    }
                }
                if (ready) {
                    Thread.sleep(300L)
                    seek(device, seekSec)
                }
            } catch (_: Throwable) {
                // ignore optional seek failure on devices that don't support early seek
            }
        }
        return true to "OK"
    }

    fun queryPlaybackStatus(device: DlnaDevice): DlnaPlaybackStatus? {
        val (posOk, posXml) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "GetPositionInfo",
            "<InstanceID>0</InstanceID>"
        )
        val (stateOk, stateXml) = sendSoap(
            device.avTransportControlUrl,
            AV_TRANSPORT,
            "GetTransportInfo",
            "<InstanceID>0</InstanceID>"
        )
        if (!posOk && !stateOk) return null

        val durationSec = if (posOk) DlnaProtocolUtils.parseDlnaTime(DlnaProtocolUtils.extractTagValue(posXml, "TrackDuration")) else 0L
        val relTimeSec = if (posOk) DlnaProtocolUtils.parseDlnaTime(DlnaProtocolUtils.extractTagValue(posXml, "RelTime")) else 0L
        val state = if (stateOk) {
            DlnaProtocolUtils.extractTagValue(stateXml, "CurrentTransportState").ifBlank { "PLAYING" }
        } else {
            "PLAYING"
        }
        return DlnaPlaybackStatus(
            transportState = state,
            positionSec = relTimeSec,
            durationSec = durationSec
        )
    }

    fun getVolume(device: DlnaDevice): Int? {
        val ctrl = device.renderingControlUrl ?: return null
        val (ok, xml) = sendSoap(
            ctrl,
            RENDERING_CONTROL,
            "GetVolume",
            "<InstanceID>0</InstanceID><Channel>Master</Channel>"
        )
        if (!ok) return null
        return DlnaProtocolUtils.extractTagValue(xml, "CurrentVolume").toIntOrNull()?.coerceIn(0, 100)
    }

    fun setVolume(device: DlnaDevice, volume: Int): Boolean {
        val ctrl = device.renderingControlUrl ?: return false
        val v = volume.coerceIn(0, 100)
        val (ok, _) = sendSoap(
            ctrl,
            RENDERING_CONTROL,
            "SetVolume",
            "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>$v</DesiredVolume>"
        )
        return ok
    }
}

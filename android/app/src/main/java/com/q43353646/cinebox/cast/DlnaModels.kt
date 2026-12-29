package com.q43353646.cinebox.cast

import java.net.URI

data class DlnaDevice(
    val udn: String,
    val friendlyName: String,
    val manufacturer: String,
    val locationUrl: String,
    val avTransportControlUrl: String,
    val renderingControlUrl: String?,
    val hostIp: String
)

data class DlnaPlaybackStatus(
    val transportState: String, // PLAYING, PAUSED_PLAYBACK, TRANSITIONING, STOPPED, NO_MEDIA_PRESENT
    val positionSec: Long,
    val durationSec: Long
)

object DlnaProtocolUtils {
    fun xmlEscape(raw: String): String {
        val sb = StringBuilder(raw.length + 16)
        for (c in raw) {
            when (c) {
                '&' -> sb.append("&amp;")
                '<' -> sb.append("&lt;")
                '>' -> sb.append("&gt;")
                '"' -> sb.append("&quot;")
                '\'' -> sb.append("&apos;")
                else -> sb.append(c)
            }
        }
        return sb.toString()
    }

    fun formatDlnaTime(sec: Long): String {
        val s = sec.coerceAtLeast(0L)
        val h = s / 3600L
        val m = (s % 3600L) / 60L
        val r = s % 60L
        return String.format("%02d:%02d:%02d", h, m, r)
    }

    fun parseDlnaTime(raw: String?): Long {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty() || text.equals("NOT_IMPLEMENTED", ignoreCase = true)) return 0L
        val clean = text.substringBefore('.')
        val parts = clean.split(":")
        return try {
            when (parts.size) {
                3 -> parts[0].toLong() * 3600L + parts[1].toLong() * 60L + parts[2].toLong()
                2 -> parts[0].toLong() * 60L + parts[1].toLong()
                1 -> parts[0].toLong()
                else -> 0L
            }.coerceAtLeast(0L)
        } catch (_: NumberFormatException) {
            0L
        }
    }

    /**
     * 构造兼容国产电视（小米/海信/TCL/创维/乐播/Kodi）的 DIDL-Lite 元数据（返回已做一层 XML 转义的字符串）。
     */
    fun buildEscapedDidlLite(title: String, mediaUrl: String, isHls: Boolean): String {
        val safeTitle = xmlEscape(title.ifBlank { "CineBox" })
        val safeUrl = xmlEscape(mediaUrl)
        val mime = if (isHls) "application/vnd.apple.mpegurl" else "video/mp4"
        val dlnaFlags = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000"
        val didl = buildString {
            append("""<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" """)
            append("""xmlns:dc="http://purl.org/dc/elements/1.1/" """)
            append("""xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">""")
            append("""<item id="cinebox-1" parentID="0" restricted="1">""")
            append("""<dc:title>$safeTitle</dc:title>""")
            append("""<upnp:class>object.item.videoItem</upnp:class>""")
            append("""<res protocolInfo="http-get:*:$mime:$dlnaFlags">$safeUrl</res>""")
            append("""</item></DIDL-Lite>""")
        }
        return xmlEscape(didl)
    }

    fun extractTagValue(xml: String, tagName: String): String {
        val regex = Regex(
            """<(?:[a-zA-Z0-9_.-]+:)?$tagName(?:\s[^>]*)?>([\s\S]*?)</(?:[a-zA-Z0-9_.-]+:)?$tagName>""",
            RegexOption.IGNORE_CASE
        )
        val raw = regex.find(xml)?.groupValues?.getOrNull(1)?.trim().orEmpty()
        return raw
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
    }

    fun resolveControlUrl(locationUrl: String, urlBase: String, controlUrl: String): String {
        val raw = controlUrl.trim()
        if (raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)) {
            return raw
        }
        val base = urlBase.trim().ifBlank { locationUrl }
        return try {
            URI(base).resolve(raw).toString()
        } catch (_: Exception) {
            raw
        }
    }

    /**
     * 解析 UPnP 设备描述 XML，提取 AVTransport 与 RenderingControl 端点。
     */
    fun parseDeviceDescriptionXml(xml: String, locationUrl: String): DlnaDevice? {
        if (xml.isBlank()) return null
        val urlBase = extractTagValue(xml, "URLBase")
        val serviceRegex = Regex("""<(?:[a-zA-Z0-9_.-]+:)?service\b[^>]*>([\s\S]*?)</(?:[a-zA-Z0-9_.-]+:)?service>""", RegexOption.IGNORE_CASE)

        var avControl: String? = null
        var renderControl: String? = null
        for (m in serviceRegex.findAll(xml)) {
            val block = m.groupValues[1]
            val sType = extractTagValue(block, "serviceType")
            val ctrl = extractTagValue(block, "controlURL")
            if (ctrl.isBlank()) continue
            if (sType.contains("AVTransport", ignoreCase = true) && avControl == null) {
                avControl = resolveControlUrl(locationUrl, urlBase, ctrl)
            } else if (sType.contains("RenderingControl", ignoreCase = true) && renderControl == null) {
                renderControl = resolveControlUrl(locationUrl, urlBase, ctrl)
            }
        }
        if (avControl.isNullOrBlank()) return null

        val hostIp = try {
            URI(locationUrl).host.orEmpty()
        } catch (_: Exception) {
            ""
        }
        val friendlyName = extractTagValue(xml, "friendlyName").ifBlank { "电视设备 ($hostIp)" }
        val manufacturer = extractTagValue(xml, "manufacturer")
        val udn = extractTagValue(xml, "UDN").ifBlank { "$hostIp|$avControl" }

        return DlnaDevice(
            udn = udn,
            friendlyName = friendlyName,
            manufacturer = manufacturer,
            locationUrl = locationUrl,
            avTransportControlUrl = avControl,
            renderingControlUrl = renderControl,
            hostIp = hostIp
        )
    }

    fun extractLocationHeader(ssdpPacket: String): String? {
        for (line in ssdpPacket.split("\r\n", "\n")) {
            val colon = line.indexOf(':')
            if (colon <= 0) continue
            val key = line.substring(0, colon).trim()
            if (key.equals("LOCATION", ignoreCase = true)) {
                val v = line.substring(colon + 1).trim()
                if (v.startsWith("http://", ignoreCase = true) || v.startsWith("https://", ignoreCase = true)) {
                    return v
                }
            }
        }
        return null
    }
}

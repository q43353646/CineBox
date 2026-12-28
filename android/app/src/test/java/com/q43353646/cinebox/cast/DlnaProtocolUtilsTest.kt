package com.q43353646.cinebox.cast

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DlnaProtocolUtilsTest {

    @Test
    fun parsesStandardUpnpDeviceXml() {
        val xml = """
            <?xml version="1.0" encoding="utf-8"?>
            <root xmlns="urn:schemas-upnp-org:device-1-0">
              <device>
                <friendlyName>客厅小米电视</friendlyName>
                <manufacturer>Xiaomi</manufacturer>
                <UDN>uuid:xiaomi-tv-001</UDN>
                <serviceList>
                  <service>
                    <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                    <controlURL>/upnp/control/AVTransport1</controlURL>
                  </service>
                  <service>
                    <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
                    <controlURL>upnp/control/RenderingControl1</controlURL>
                  </service>
                </serviceList>
              </device>
            </root>
        """.trimIndent()

        val dev = DlnaProtocolUtils.parseDeviceDescriptionXml(xml, "http://192.168.1.88:49152/description.xml")
        assertNotNull(dev)
        assertEquals("客厅小米电视", dev!!.friendlyName)
        assertEquals("Xiaomi", dev.manufacturer)
        assertEquals("192.168.1.88", dev.hostIp)
        assertEquals("http://192.168.1.88:49152/upnp/control/AVTransport1", dev.avTransportControlUrl)
        assertEquals("http://192.168.1.88:49152/upnp/control/RenderingControl1", dev.renderingControlUrl)
    }

    @Test
    fun formatsAndParsesDlnaTimes() {
        assertEquals("00:00:00", DlnaProtocolUtils.formatDlnaTime(0))
        assertEquals("01:02:09", DlnaProtocolUtils.formatDlnaTime(3729))
        assertEquals(3729L, DlnaProtocolUtils.parseDlnaTime("01:02:09"))
        assertEquals(125L, DlnaProtocolUtils.parseDlnaTime("0:02:05.420"))
        assertEquals(0L, DlnaProtocolUtils.parseDlnaTime("NOT_IMPLEMENTED"))
    }

    @Test
    fun buildsEscapedDidlLiteWithHlsProtocolInfo() {
        val meta = DlnaProtocolUtils.buildEscapedDidlLite(
            title = "明日乐园 & 第1集",
            mediaUrl = "http://192.168.1.10:54321/proxy/index.m3u8?url=https://a.com/1.m3u8&adFilter=1",
            isHls = true
        )
        assertTrue(meta.contains("application/vnd.apple.mpegurl"))
        assertTrue(meta.contains("&amp;amp;"))
        assertTrue(meta.contains("DIDL-Lite"))
    }

    @Test
    fun extractsSsdpLocationHeaderCaseInsensitively() {
        val pkt = "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nlocation: http://192.168.1.66:9000/dev.xml\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n"
        assertEquals("http://192.168.1.66:9000/dev.xml", DlnaProtocolUtils.extractLocationHeader(pkt))
    }
}

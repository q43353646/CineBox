package com.q43353646.cinebox.cast

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import com.q43353646.cinebox.plugins.SharedOkHttp
import okhttp3.Request
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 纯 Kotlin 原生 SSDP / UPnP 局域网 DLNA 双通道设备扫描器（零第三方 SDK）：
 * 1. 自动申请 WifiManager.MulticastLock，确保国产手机 ROM 不拦截 UDP 组播回包；
 * 2. 通道 A（主动 M-SEARCH）：优先显式绑定 Wi-Fi 局域网网卡发出多 ST 探测，规避 5G/VPN 路由干扰；
 * 3. 通道 B（被动 NOTIFY）：并行加入 239.255.255.250:1900 监听设备主动广播的 ssdp:alive，
 *    即使目标设备（如 Windows Macast 被 SSDPSRV 占端口）无法回复 M-SEARCH 也能快速发现。
 */
class DlnaDiscovery(private val context: Context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val pool = Executors.newCachedThreadPool()
    private val scanning = AtomicBoolean(false)
    @Volatile
    private var activeSocket: DatagramSocket? = null
    @Volatile
    private var notifySocket: MulticastSocket? = null

    private fun findBestLanInterface(): NetworkInterface? {
        return try {
            var best: NetworkInterface? = null
            var bestScore = -1
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return null
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
                val name = iface.name.lowercase()
                if (
                    name.startsWith("tun") ||
                    name.startsWith("tap") ||
                    name.startsWith("ppp") ||
                    name.startsWith("rmnet") ||
                    name.startsWith("ccmni") ||
                    name.startsWith("pdp") ||
                    name.startsWith("dummy")
                ) continue
                var hasIpv4 = false
                var ipScore = 0
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (!addr.isLoopbackAddress && addr is Inet4Address) {
                        hasIpv4 = true
                        val ip = addr.hostAddress.orEmpty()
                        ipScore = when {
                            ip.startsWith("192.168.") -> 30
                            ip.startsWith("10.") -> 20
                            ip.startsWith("172.") -> 15
                            else -> 5
                        }
                        break
                    }
                }
                if (!hasIpv4) continue
                var score = ipScore
                if (name.startsWith("wlan") || name.startsWith("wifi")) score += 50
                else if (name.startsWith("eth") || name.startsWith("en")) score += 35
                if (score > bestScore) {
                    bestScore = score
                    best = iface
                }
            }
            best
        } catch (_: Throwable) {
            null
        }
    }

    fun startScan(
        timeoutMs: Long = 4200L,
        onDeviceFound: (DlnaDevice) -> Unit,
        onFinished: (List<DlnaDevice>) -> Unit
    ) {
        stopScan()
        scanning.set(true)

        pool.execute {
            val seenLocations = ConcurrentHashMap.newKeySet<String>()
            val foundMap = ConcurrentHashMap<String, DlnaDevice>()
            var multicastLock: WifiManager.MulticastLock? = null

            fun handlePacketText(text: String) {
                val loc = DlnaProtocolUtils.extractLocationHeader(text) ?: return
                if (!seenLocations.add(loc)) return
                pool.execute {
                    val dev = fetchDeviceDescription(loc) ?: return@execute
                    if (foundMap.putIfAbsent(dev.udn, dev) == null && scanning.get()) {
                        mainHandler.post { onDeviceFound(dev) }
                    }
                }
            }

            try {
                try {
                    val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                    multicastLock = wm?.createMulticastLock("CineBox:SsdpLock")?.apply {
                        setReferenceCounted(false)
                        acquire()
                    }
                } catch (_: Throwable) {
                    // ignore lock error on devices without Wi-Fi multicast lock permission
                }

                val lanIface = findBestLanInterface()
                val group = InetAddress.getByName("239.255.255.250")

                // 通道 B：并行监听 239.255.255.250:1900 的 NOTIFY ssdp:alive 广播
                pool.execute {
                    var ms: MulticastSocket? = null
                    try {
                        ms = MulticastSocket(null).apply {
                            reuseAddress = true
                            bind(InetSocketAddress(1900))
                            soTimeout = 500
                        }
                        if (lanIface != null) {
                            try {
                                ms.joinGroup(InetSocketAddress(group, 1900), lanIface)
                            } catch (_: Throwable) {
                                @Suppress("DEPRECATION")
                                ms.joinGroup(group)
                            }
                        } else {
                            @Suppress("DEPRECATION")
                            ms.joinGroup(group)
                        }
                        notifySocket = ms
                        val nBuf = ByteArray(4096)
                        val deadline = System.currentTimeMillis() + timeoutMs
                        while (scanning.get() && System.currentTimeMillis() < deadline) {
                            try {
                                val pkt = DatagramPacket(nBuf, nBuf.size)
                                ms.receive(pkt)
                                val txt = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                                if (txt.contains("ssdp:byebye", ignoreCase = true)) continue
                                handlePacketText(txt)
                            } catch (_: SocketTimeoutException) {
                                // continue
                            } catch (_: Throwable) {
                                break
                            }
                        }
                    } catch (_: Throwable) {
                        // 某些设备不允许非 root 绑定 1900 时静默降级为纯主动 M-SEARCH
                    } finally {
                        try {
                            ms?.close()
                        } catch (_: Throwable) {
                            // ignore
                        }
                        if (notifySocket === ms) notifySocket = null
                    }
                }

                // 通道 A：主动发送多 ST M-SEARCH（显式绑定 Wi-Fi 网卡发包，避免走 5G/VPN）
                val socket = MulticastSocket().apply {
                    reuseAddress = true
                    soTimeout = 450
                    if (lanIface != null) {
                        try {
                            networkInterface = lanIface
                        } catch (_: Throwable) {
                            // fallback to default route
                        }
                    }
                }
                activeSocket = socket

                val targets = listOf(
                    "urn:schemas-upnp-org:device:MediaRenderer:1",
                    "urn:schemas-upnp-org:service:AVTransport:1",
                    "ssdp:all"
                )

                fun sendProbeRound() {
                    for (st in targets) {
                        val msg = buildString {
                            append("M-SEARCH * HTTP/1.1\r\n")
                            append("HOST: 239.255.255.250:1900\r\n")
                            append("MAN: \"ssdp:discover\"\r\n")
                            append("MX: 2\r\n")
                            append("ST: $st\r\n")
                            append("\r\n")
                        }
                        val bytes = msg.toByteArray(Charsets.UTF_8)
                        try {
                            socket.send(DatagramPacket(bytes, bytes.size, group, 1900))
                        } catch (_: Throwable) {
                            // ignore single probe error
                        }
                    }
                }

                sendProbeRound()
                val startTime = System.currentTimeMillis()
                var sentSecondRound = false
                val buf = ByteArray(4096)

                while (scanning.get() && System.currentTimeMillis() - startTime < timeoutMs) {
                    if (!sentSecondRound && System.currentTimeMillis() - startTime > 1000L) {
                        sentSecondRound = true
                        sendProbeRound()
                    }
                    try {
                        val pkt = DatagramPacket(buf, buf.size)
                        socket.receive(pkt)
                        val text = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                        handlePacketText(text)
                    } catch (_: SocketTimeoutException) {
                        // continue loop until timeoutMs
                    } catch (_: Throwable) {
                        break
                    }
                }

                try {
                    Thread.sleep(350)
                } catch (_: InterruptedException) {
                    // ignore
                }
            } finally {
                try {
                    activeSocket?.close()
                } catch (_: Throwable) {
                    // ignore
                }
                activeSocket = null
                try {
                    notifySocket?.close()
                } catch (_: Throwable) {
                    // ignore
                }
                notifySocket = null
                try {
                    if (multicastLock?.isHeld == true) multicastLock.release()
                } catch (_: Throwable) {
                    // ignore
                }
                val wasActive = scanning.getAndSet(false)
                if (wasActive) {
                    val result = foundMap.values.sortedBy { it.friendlyName.lowercase() }
                    mainHandler.post { onFinished(result) }
                }
            }
        }
    }

    fun stopScan() {
        scanning.set(false)
        try {
            activeSocket?.close()
        } catch (_: Throwable) {
            // ignore
        }
        activeSocket = null
        try {
            notifySocket?.close()
        } catch (_: Throwable) {
            // ignore
        }
        notifySocket = null
    }

    private fun fetchDeviceDescription(locationUrl: String): DlnaDevice? {
        return try {
            val req = Request.Builder()
                .url(locationUrl)
                .header("User-Agent", "CineBox/DLNA UPnP/1.1")
                .build()
            SharedOkHttp.client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val xml = resp.body?.string().orEmpty()
                DlnaProtocolUtils.parseDeviceDescriptionXml(xml, locationUrl)
            }
        } catch (_: Throwable) {
            null
        }
    }
}

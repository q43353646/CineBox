package com.q43353646.cinebox.plugins

import okhttp3.Dns
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class EdgeRaceRecord(
    val ip: String,
    val rttMs: Int,
    val expiresAt: Long,
    @Volatile var failures: Int = 0
)

/**
 * 异步零阻塞 DoH 多边缘 IP 竞速 DNS（对齐 PC 端 dohEdgeRacer.ts）：
 * - 首包绝不阻塞：缓存未命中时立即走系统 IPv4 优先 DNS 秒发，同时后台异步查阿里/腾讯 DoH + TCP 竞速；
 * - 命中缓存时把最快边缘公网 IPv4 排在首位，同时保留系统备选 IP 让 OkHttp 自动容错；
 * - 自动跳过回环/私网/纯 IP/Fake-IP (198.18-19.*)，连续失败自动剔除重竞速。
 */
class DohEdgeDns(
    private val ttlMs: Long = 10L * 60L * 1000L,
    private val tcpTimeoutMs: Int = 1500,
    private val dohTimeoutMs: Int = 2200,
    private val maxCandidates: Int = 8,
    private val customDohFetcher: ((String) -> List<String>)? = null,
    private val customTcpProbe: ((String, Int, Int) -> Int)? = null
) : Dns {

    private val cache = ConcurrentHashMap<String, EdgeRaceRecord>()
    private val inflight = ConcurrentHashMap.newKeySet<String>()
    private val lastAttemptAt = ConcurrentHashMap<String, Long>()
    private val racePool by lazy { Executors.newCachedThreadPool() }

    companion object {
        private val IPV4_RE = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""")

        fun isPublicIpv4(ip: String?): Boolean {
            val s = ip?.trim().orEmpty()
            val m = IPV4_RE.matchEntire(s) ?: return false
            val a = m.groupValues[1].toIntOrNull() ?: return false
            val b = m.groupValues[2].toIntOrNull() ?: return false
            val c = m.groupValues[3].toIntOrNull() ?: return false
            val d = m.groupValues[4].toIntOrNull() ?: return false
            if (a > 255 || b > 255 || c > 255 || d > 255) return false
            if (a == 0 || a == 10 || a == 127 || a >= 224) return false
            if (a == 169 && b == 254) return false
            if (a == 172 && b in 16..31) return false
            if (a == 192 && b == 168) return false
            if (a == 100 && b in 64..127) return false
            if (a == 198 && (b == 18 || b == 19)) return false
            return true
        }

        fun isPublicRaceableHost(hostname: String?): Boolean {
            val h = hostname?.trim()?.lowercase(Locale.US).orEmpty()
            if (h.isEmpty() || h == "localhost" || !h.contains('.')) return false
            if (IPV4_RE.matches(h) || h.contains(':')) return false
            if (h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal") || h.endsWith(".home")) {
                return false
            }
            return true
        }
    }

    fun getCachedBestIp(hostname: String, now: Long = System.currentTimeMillis()): String? {
        val key = hostname.trim().lowercase(Locale.US)
        val rec = cache[key] ?: return null
        if (rec.expiresAt <= now) {
            cache.remove(key)
            return null
        }
        return rec.ip
    }

    fun reportFailure(hostname: String, ip: String? = null) {
        val key = hostname.trim().lowercase(Locale.US)
        val rec = cache[key] ?: return
        if (ip != null && rec.ip != ip) return
        rec.failures += 1
        if (rec.failures >= 2) {
            cache.remove(key)
            lastAttemptAt.remove(key)
        }
    }

    fun raceHostBlocking(hostname: String, port: Int = 443): EdgeRaceRecord? {
        val key = hostname.trim().lowercase(Locale.US)
        if (!isPublicRaceableHost(key)) return null
        val candidates = collectCandidates(key)
        if (candidates.isEmpty()) return null
        if (candidates.size == 1) {
            val rec = EdgeRaceRecord(candidates[0], 0, System.currentTimeMillis() + ttlMs)
            cache[key] = rec
            return rec
        }
        val picked = candidates.take(maxCandidates)
        val probeFn = customTcpProbe ?: ::defaultTcpProbe
        val results = if (customTcpProbe != null) {
            picked.map { ip -> ip to probeFn(ip, port, tcpTimeoutMs) }
        } else {
            val futures = picked.map { ip ->
                racePool.submit(Callable { ip to probeFn(ip, port, tcpTimeoutMs) })
            }
            futures.mapNotNull { f ->
                try {
                    f.get((tcpTimeoutMs + 400).toLong(), TimeUnit.MILLISECONDS)
                } catch (_: Exception) {
                    null
                }
            }
        }
        val winner = results.filter { it.second > 0 }.minByOrNull { it.second } ?: return null
        val rec = EdgeRaceRecord(winner.first, winner.second, System.currentTimeMillis() + ttlMs)
        cache[key] = rec
        return rec
    }

    private fun triggerBackgroundRace(hostname: String) {
        val key = hostname.trim().lowercase(Locale.US)
        if (!isPublicRaceableHost(key)) return
        val now = System.currentTimeMillis()
        if (getCachedBestIp(key, now) != null) return
        val prev = lastAttemptAt[key] ?: 0L
        if (now - prev < 45_000L) return
        if (!inflight.add(key)) return
        lastAttemptAt[key] = now
        racePool.execute {
            try {
                raceHostBlocking(key, 443)
            } catch (_: Exception) {
                // ignore background race failure
            } finally {
                inflight.remove(key)
            }
        }
    }

    private fun collectCandidates(hostname: String): List<String> {
        if (customDohFetcher != null) {
            return customDohFetcher.invoke(hostname).filter { isPublicIpv4(it) }.distinct()
        }
        val enc = URLEncoder.encode(hostname, "UTF-8")
        val f1 = racePool.submit(Callable { queryDohJson("https://223.5.5.5/resolve?name=$enc&type=A") })
        val f2 = racePool.submit(Callable { queryDohJson("https://doh.pub/dns-query?name=$enc&type=A") })
        val sys = try {
            Dns.SYSTEM.lookup(hostname)
                .filterIsInstance<Inet4Address>()
                .mapNotNull { it.hostAddress }
                .filter { isPublicIpv4(it) }
        } catch (_: Exception) {
            emptyList()
        }
        val ali = try { f1.get((dohTimeoutMs + 300).toLong(), TimeUnit.MILLISECONDS) } catch (_: Exception) { emptyList() }
        val tencent = try { f2.get((dohTimeoutMs + 300).toLong(), TimeUnit.MILLISECONDS) } catch (_: Exception) { emptyList() }
        return (ali + tencent + sys).distinct()
    }

    private fun queryDohJson(urlStr: String): List<String> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = dohTimeoutMs
                readTimeout = dohTimeoutMs
                setRequestProperty("Accept", "application/dns-json")
                setRequestProperty("User-Agent", "CineBox/1.3")
            }
            if (conn.responseCode !in 200..299) return emptyList()
            val body = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
            val answers = JSONObject(body).optJSONArray("Answer") ?: return emptyList()
            val ips = mutableListOf<String>()
            for (i in 0 until answers.length()) {
                val obj = answers.optJSONObject(i) ?: continue
                if (obj.optInt("type", 0) == 1) {
                    val data = obj.optString("data", "").trim()
                    if (isPublicIpv4(data)) ips.add(data)
                }
            }
            ips
        } catch (_: Exception) {
            emptyList()
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    private fun defaultTcpProbe(ip: String, port: Int, timeoutMs: Int): Int {
        val t0 = System.nanoTime()
        return try {
            Socket().use { sock ->
                sock.connect(InetSocketAddress(ip, port), timeoutMs)
            }
            ((System.nanoTime() - t0) / 1_000_000L).toInt().coerceAtLeast(1)
        } catch (_: Exception) {
            -1
        }
    }

    override fun lookup(hostname: String): List<InetAddress> {
        val sysAll = Dns.SYSTEM.lookup(hostname)
        val v4 = sysAll.filterIsInstance<Inet4Address>()
        val others = sysAll.filterNot { it is Inet4Address }
        val orderedSys = if (v4.isNotEmpty()) v4 + others else sysAll

        if (!isPublicRaceableHost(hostname)) return orderedSys

        val bestIp = getCachedBestIp(hostname)
        if (bestIp != null) {
            return try {
                val bestAddr = InetAddress.getByName(bestIp)
                val rest = orderedSys.filterNot { it.hostAddress == bestIp }
                listOf(bestAddr) + rest
            } catch (_: Exception) {
                orderedSys
            }
        }

        // 首包零阻塞：立即返回系统 IPv4 优先列表，后台异步完成 DoH 竞速
        triggerBackgroundRace(hostname)
        return orderedSys
    }

    fun clear() {
        cache.clear()
        inflight.clear()
        lastAttemptAt.clear()
    }
}

object SharedDohEdgeDns {
    val instance = DohEdgeDns()
}

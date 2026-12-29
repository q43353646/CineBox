package com.q43353646.cinebox.plugins

import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URI
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

object SharedOkHttp {
    private val trustAllManager = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
    }

    private val ipv4FirstDns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val all = Dns.SYSTEM.lookup(hostname)
            if (all.size <= 1) return all
            val v4 = all.filterIsInstance<Inet4Address>()
            if (v4.isEmpty()) return all
            val others = all.filterNot { it is Inet4Address }
            return v4 + others
        }
    }

    val client: OkHttpClient by lazy {
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(trustAllManager), SecureRandom())
        val dispatcher = Dispatcher().apply {
            maxRequests = 96
            maxRequestsPerHost = 16
        }
        OkHttpClient.Builder()
            .dns(SharedDohEdgeDns.instance)
            .dispatcher(dispatcher)
            .connectionPool(ConnectionPool(24, 5, TimeUnit.MINUTES))
            .retryOnConnectionFailure(true)
            .sslSocketFactory(sslContext.socketFactory, trustAllManager)
            .hostnameVerifier { _, _ -> true }
            .followRedirects(true)
            .followSslRedirects(true)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    fun buildClient(timeoutMs: Long, manualProxyUrl: String?): OkHttpClient {
        val builder = client.newBuilder()
            .connectTimeout(timeoutMs.coerceAtLeast(3000L), TimeUnit.MILLISECONDS)
            .readTimeout(timeoutMs.coerceAtLeast(3000L), TimeUnit.MILLISECONDS)
            .writeTimeout(timeoutMs.coerceAtLeast(3000L), TimeUnit.MILLISECONDS)

        if (!manualProxyUrl.isNullOrBlank()) {
            try {
                val uri = URI(if (manualProxyUrl.contains("://")) manualProxyUrl else "http://$manualProxyUrl")
                val host = uri.host
                val port = if (uri.port > 0) uri.port else 7890
                if (!host.isNullOrBlank()) {
                    val proxyType = if (uri.scheme.equals("socks5", ignoreCase = true)) Proxy.Type.SOCKS else Proxy.Type.HTTP
                    builder.proxy(Proxy(proxyType, InetSocketAddress(host, port)))
                }
            } catch (_: Exception) {
                // ignore malformed proxy
            }
        }
        return builder.build()
    }
}

@CapacitorPlugin(name = "CineHttp")
class CineHttpPlugin : Plugin() {

    @PluginMethod
    fun request(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) {
            call.reject("Missing url")
            return
        }
        val method = (call.getString("method") ?: "GET").uppercase()
        val responseType = call.getString("responseType") ?: "text"
        val timeoutMs = call.getInt("timeoutMs")?.toLong() ?: 10000L
        val manualProxyUrl = call.getString("manualProxyUrl")
        val headersObj = call.getObject("headers")
        val bodyStr = call.getString("body")

        Thread {
            try {
                val httpClient = SharedOkHttp.buildClient(timeoutMs, manualProxyUrl)
                val reqBuilder = Request.Builder().url(url)

                var contentType = "text/plain; charset=utf-8"
                if (headersObj != null) {
                    val keys = headersObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = headersObj.optString(k, "")
                        if (v.isNotEmpty()) {
                            reqBuilder.header(k, v)
                            if (k.equals("Content-Type", ignoreCase = true)) {
                                contentType = v
                            }
                        }
                    }
                }

                val requestBody = when {
                    method == "GET" || method == "HEAD" || method == "DELETE" || method == "OPTIONS" -> null
                    bodyStr != null -> bodyStr.toRequestBody(contentType.toMediaTypeOrNull())
                    method == "POST" || method == "PUT" || method == "PATCH" -> ByteArray(0).toRequestBody(contentType.toMediaTypeOrNull())
                    else -> null
                }
                reqBuilder.method(method, requestBody)

                httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                    val out = JSObject()
                    out.put("status", resp.code)

                    val respHeaders = JSObject()
                    for (name in resp.headers.names()) {
                        respHeaders.put(name.lowercase(), resp.headers.values(name).joinToString("; "))
                    }
                    out.put("headers", respHeaders)

                    val bytes = resp.body?.bytes() ?: ByteArray(0)
                    if (responseType == "base64") {
                        out.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                        out.put("text", "")
                    } else {
                        out.put("text", String(bytes, Charsets.UTF_8))
                    }
                    call.resolve(out)
                }
            } catch (e: Exception) {
                call.reject(e.message ?: "HTTP request failed", e)
            }
        }.start()
    }
}

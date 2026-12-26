package com.anonlink.app

import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean

object LanDiscovery {
    const val DISCOVERY_PORT = 8788
    private const val DISCOVER_MAGIC = "ANONLINK_DISCOVER"

    data class DiscoveredHost(
        val name: String,
        val groupName: String,
        val serverIp: String,
        val platform: String,
        val primaryUrl: String,
        val port: Int,
        val passwordRequired: Boolean
    )

    fun getLocalIpv4Set(): Set<String> {
        val set = mutableSetOf("127.0.0.1")
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return set
            while (interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                val addrs = nif.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address) addr.hostAddress?.let { set.add(it) }
                }
            }
        } catch (_: Exception) {}
        return set
    }

    fun getLanEntries(port: Int): List<Pair<String, String>> {
        val list = mutableListOf<Triple<Int, String, String>>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            while (interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                if (!nif.isUp || nif.isLoopback || nif.isVirtual) continue
                val nName = nif.name.lowercase()
                val addrs = nif.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr !is Inet4Address || addr.isLoopbackAddress) continue
                    val ip = addr.hostAddress ?: continue
                    if (ip.startsWith("169.254.") || ip.startsWith("127.")) continue
                    var score = when {
                        ip.startsWith("192.168.") -> 30
                        ip.startsWith("10.") -> 20
                        else -> 10
                    }
                    if (nName.startsWith("wlan") || nName.startsWith("en") || nName.startsWith("eth")) score += 15
                    if (nName.startsWith("rmnet") || nName.startsWith("ccmni") || nName.startsWith("tun")) score -= 25
                    list.add(Triple(score, ip, "http://$ip:$port"))
                }
            }
        } catch (_: Exception) {}
        return list.sortedByDescending { it.first }.map { it.second to it.third }.distinctBy { it.second }
    }

    fun getLanUrls(port: Int): List<String> = getLanEntries(port).map { it.second }
    fun getPrimaryIp(port: Int): String = getLanEntries(port).firstOrNull()?.first ?: "127.0.0.1"
    fun getPrimaryUrl(port: Int): String = getLanEntries(port).firstOrNull()?.second ?: "http://127.0.0.1:$port"

    fun startBeacon(getInfo: () -> JSONObject): () -> Unit {
        val running = AtomicBoolean(true)
        var socket: DatagramSocket? = null
        val thread = Thread({
            try {
                val s = DatagramSocket(null).apply {
                    reuseAddress = true
                    bind(InetSocketAddress("0.0.0.0", DISCOVERY_PORT))
                    soTimeout = 1000
                }
                socket = s
                val buf = ByteArray(1024)
                while (running.get()) {
                    try {
                        val pkt = DatagramPacket(buf, buf.size)
                        s.receive(pkt)
                        val msg = String(pkt.data, pkt.offset, pkt.length, StandardCharsets.UTF_8).trim()
                        if (msg == DISCOVER_MAGIC) {
                            val info = getInfo()
                            val reply = JSONObject()
                                .put("type", "ANONLINK_HOST")
                                .put("name", info.optString("hostName"))
                                .put("groupName", info.optString("groupName"))
                                .put("serverIp", info.optString("serverIp"))
                                .put("platform", info.optString("platform"))
                                .put("port", info.optInt("port"))
                                .put("primaryUrl", info.optString("primaryUrl"))
                                .put("passwordRequired", info.optBoolean("passwordRequired"))
                                .put("version", info.optString("version"))
                                .toString()
                                .toByteArray(StandardCharsets.UTF_8)
                            s.send(DatagramPacket(reply, reply.size, pkt.address, pkt.port))
                        }
                    } catch (_: java.net.SocketTimeoutException) {}
                }
            } catch (_: Exception) {
            } finally {
                try { socket?.close() } catch (_: Exception) {}
            }
        }, "AnonLink-UDP-Beacon")
        thread.isDaemon = true
        thread.start()
        return {
            running.set(false)
            try { socket?.close() } catch (_: Exception) {}
        }
    }

    fun discoverHosts(timeoutMs: Int = 1200): List<DiscoveredHost> {
        val found = linkedMapOf<String, DiscoveredHost>()
        var socket: DatagramSocket? = null
        try {
            val s = DatagramSocket().apply {
                broadcast = true
                soTimeout = 250
            }
            socket = s
            val payload = DISCOVER_MAGIC.toByteArray(StandardCharsets.UTF_8)
            val targets = mutableSetOf("255.255.255.255")
            try {
                val nifs = NetworkInterface.getNetworkInterfaces()
                while (nifs != null && nifs.hasMoreElements()) {
                    val nif = nifs.nextElement()
                    if (!nif.isUp || nif.isLoopback) continue
                    for (ia in nif.interfaceAddresses) ia.broadcast?.hostAddress?.let { targets.add(it) }
                }
            } catch (_: Exception) {}

            for (t in targets) {
                try { s.send(DatagramPacket(payload, payload.size, InetAddress.getByName(t), DISCOVERY_PORT)) } catch (_: Exception) {}
            }

            val deadline = System.currentTimeMillis() + timeoutMs
            val buf = ByteArray(4096)
            while (System.currentTimeMillis() < deadline) {
                try {
                    val pkt = DatagramPacket(buf, buf.size)
                    s.receive(pkt)
                    val text = String(pkt.data, pkt.offset, pkt.length, StandardCharsets.UTF_8)
                    val j = JSONObject(text)
                    if (j.optString("type") != "ANONLINK_HOST") continue
                    val port = j.optInt("port", 8787)
                    val senderIp = pkt.address.hostAddress ?: continue
                    val serverIp = j.optString("serverIp").ifBlank { senderIp }
                    val primaryUrl = j.optString("primaryUrl").ifBlank { "http://$serverIp:$port" }
                    found[primaryUrl] = DiscoveredHost(
                        name = j.optString("name", "AnonLink Server"),
                        groupName = j.optString("groupName", j.optString("name", "AnonLink Group")),
                        serverIp = serverIp,
                        platform = j.optString("platform", "LAN"),
                        primaryUrl = primaryUrl,
                        port = port,
                        passwordRequired = j.optBoolean("passwordRequired", j.optBoolean("pinRequired", false))
                    )
                } catch (_: java.net.SocketTimeoutException) {
                } catch (_: Exception) {}
            }
        } catch (_: Exception) {
        } finally {
            try { socket?.close() } catch (_: Exception) {}
        }
        return found.values.toList()
    }
}

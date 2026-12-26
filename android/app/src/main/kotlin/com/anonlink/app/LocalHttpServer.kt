package com.anonlink.app

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Pure Kotlin embedded LAN HTTP/1.1 + SSE + chunked upload + Range 206 + streaming ZIP server.
 * Implements the exact same /api/... contract as server/server.js.
 */
class LocalHttpServer(
    private val context: Context,
    val port: Int = 8787
) {
    val store = LocalStore(context)
    private val VERSION = "1.2.0"
    private val CHUNK_SIZE = 8 * 1024 * 1024

    @Volatile private var running = false
    private var serverSocket: ServerSocket? = null
    private val pool = Executors.newCachedThreadPool()
    private val pinger: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

    private class SseClient(
        val id: Int,
        val deviceId: String,
        val deviceName: String,
        val ip: String,
        val role: String,
        val out: OutputStream,
        val socket: Socket
    )

    private val sseClients = ConcurrentHashMap<Int, SseClient>()
    private val nextSseId = AtomicInteger(1)

    fun start() {
        if (running) return
        running = true
        val ss = ServerSocket().apply {
            reuseAddress = true
            bind(InetSocketAddress("0.0.0.0", port))
        }
        serverSocket = ss
        pinger.scheduleAtFixedRate({
            broadcastEvent("ping", JSONObject().put("ts", System.currentTimeMillis()))
        }, 20, 20, TimeUnit.SECONDS)

        pool.execute {
            while (running) {
                try {
                    val client = ss.accept()
                    client.tcpNoDelay = true
                    pool.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        }
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) {}
        for (c in sseClients.values) try { c.socket.close() } catch (_: Exception) {}
        sseClients.clear()
        pinger.shutdownNow()
        pool.shutdownNow()
    }

    private fun clientIp(socket: Socket): String {
        val raw = socket.inetAddress?.hostAddress ?: "127.0.0.1"
        return if (raw.startsWith("::ffff:")) raw.substring(7) else raw
    }

    private fun isServerLocal(socket: Socket): Boolean {
        val ip = clientIp(socket)
        if (ip == "127.0.0.1" || ip == "::1" || ip == "0:0:0:0:0:0:0:1") return true
        return ip in LanDiscovery.getLocalIpv4Set()
    }

    private fun isAuthorized(socket: Socket, headers: Map<String, String>, query: Map<String, String>): Pair<Boolean, String> {
        if (isServerLocal(socket)) return true to "server"
        if (!store.isPasswordRequired()) return true to "client"
        val token = headers["x-anonlink-token"] ?: query["token"] ?: headers["x-anonlink-pin"] ?: query["pin"].orEmpty()
        return (store.verifyClientToken(token) != null) to "client"
    }

    fun getInfoJson(socket: Socket? = null, headers: Map<String, String> = emptyMap(), query: Map<String, String> = emptyMap()): JSONObject {
        val urls = LanDiscovery.getLanUrls(port)
        val serverIp = LanDiscovery.getPrimaryIp(port)
        val primary = urls.firstOrNull() ?: "http://127.0.0.1:$port"
        val urlArr = JSONArray().apply { for (u in urls) put(u) }
        val local = socket?.let { isServerLocal(it) } ?: true
        val authed = socket?.let { isAuthorized(it, headers, query).first } ?: true
        val pwReq = store.isPasswordRequired()

        val obj = JSONObject()
            .put("name", "AnonLink")
            .put("version", VERSION)
            .put("groupName", store.getGroupName())
            .put("hostName", Build.MODEL ?: "Android Phone")
            .put("platform", "android")
            .put("port", port)
            .put("serverIp", serverIp)
            .put("primaryUrl", primary)
            .put("urls", urlArr)
            .put("localhostUrl", "http://127.0.0.1:$port")
            .put("passwordRequired", pwReq)
            .put("pinRequired", pwReq)
            .put("isServer", local)
            .put("clientIp", socket?.let { clientIp(it) } ?: serverIp)
            .put("authenticated", authed)
        if (authed) {
            obj.put("storageRoot", store.dataDir.name)
            obj.put("storagePath", store.dataDir.absolutePath)
            obj.put("subfolders", store.getSubfolderStats())
            obj.put("storageBytes", store.computeStorageBytes())
            obj.put("itemCount", store.getItemCount())
            obj.put("connectedDevices", getConnectedDevicesJson())
        }
        return obj
    }

    private fun getConnectedDevicesJson(): JSONArray {
        val unique = linkedMapOf<String, SseClient>()
        for (c in sseClients.values) unique[c.deviceId] = c
        val sorted = unique.values.sortedWith(compareBy<SseClient> { if (it.role == "server") 0 else 1 }.thenBy { it.deviceName })
        val arr = JSONArray()
        for (c in sorted) {
            arr.put(JSONObject().put("deviceId", c.deviceId).put("deviceName", c.deviceName).put("ip", c.ip).put("role", c.role))
        }
        return arr
    }

    private fun broadcastEvent(eventName: String, data: JSONObject) {
        val frame = "event: $eventName\ndata: $data\n\n".toByteArray(StandardCharsets.UTF_8)
        for ((id, client) in sseClients) {
            try {
                synchronized(client.out) {
                    client.out.write(frame)
                    client.out.flush()
                }
            } catch (_: Exception) {
                sseClients.remove(id)
                try { client.socket.close() } catch (_: Exception) {}
            }
        }
    }

    private fun disconnectClients(onlyDeviceId: String?, reason: String) {
        val frame = "event: auth:reset\ndata: ${JSONObject().put("reason", reason)}\n\n".toByteArray(StandardCharsets.UTF_8)
        for ((id, c) in sseClients) {
            if (onlyDeviceId != null && (c.deviceId != onlyDeviceId || c.role == "server")) continue
            if (onlyDeviceId == null && c.role == "server") continue
            try {
                synchronized(c.out) { c.out.write(frame); c.out.flush() }
                c.socket.close()
            } catch (_: Exception) {}
            sseClients.remove(id)
        }
    }

    private fun readLineAscii(input: InputStream): String? {
        val buf = ByteArrayOutputStream(128)
        var gotAny = false
        while (true) {
            val b = input.read()
            if (b < 0) return if (gotAny) buf.toString("ISO-8859-1") else null
            gotAny = true
            if (b == '\n'.code) return buf.toString("ISO-8859-1").trimEnd('\r')
            if (buf.size() < 32768) buf.write(b)
        }
    }

    private fun readFixedBytes(input: InputStream, length: Long): ByteArray {
        if (length <= 0L) return ByteArray(0)
        val out = ByteArrayOutputStream(minOf(length, 10L * 1024 * 1024).toInt())
        val buf = ByteArray(16384)
        var remaining = length
        while (remaining > 0L) {
            val n = input.read(buf, 0, minOf(remaining, buf.size.toLong()).toInt())
            if (n <= 0) break
            out.write(buf, 0, n)
            remaining -= n
        }
        return out.toByteArray()
    }

    private fun readChunkedToBytes(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16384)
        while (true) {
            val sizeLine = readLineAscii(input) ?: break
            val chunkSize = sizeLine.substringBefore(';').trim().toLongOrNull(16) ?: break
            if (chunkSize == 0L) { readLineAscii(input); break }
            var rem = chunkSize
            while (rem > 0L) {
                val n = input.read(buf, 0, minOf(rem, buf.size.toLong()).toInt())
                if (n <= 0) break
                out.write(buf, 0, n)
                rem -= n
            }
            readLineAscii(input)
        }
        return out.toByteArray()
    }

    private fun readBodyJson(input: InputStream, headers: Map<String, String>): JSONObject {
        val bytes = if (headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true) {
            readChunkedToBytes(input)
        } else {
            readFixedBytes(input, headers["content-length"]?.toLongOrNull() ?: 0L)
        }
        return if (bytes.isEmpty()) JSONObject() else JSONObject(String(bytes, StandardCharsets.UTF_8))
    }

    private fun streamBodyToFile(input: InputStream, headers: Map<String, String>, target: File, offset: Long): Long {
        val safeOffset = maxOf(0L, offset)
        val ioBuf = ByteArray(65536)
        var written = 0L
        RandomAccessFile(target, "rw").use { raf ->
            raf.seek(safeOffset)
            if (headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true) {
                while (true) {
                    val sizeLine = readLineAscii(input) ?: break
                    val chunkSize = sizeLine.substringBefore(';').trim().toLongOrNull(16) ?: break
                    if (chunkSize == 0L) { readLineAscii(input); break }
                    var rem = chunkSize
                    while (rem > 0L) {
                        val n = input.read(ioBuf, 0, minOf(rem, ioBuf.size.toLong()).toInt())
                        if (n <= 0) break
                        raf.write(ioBuf, 0, n); written += n; rem -= n
                    }
                    readLineAscii(input)
                }
            } else {
                var remaining = headers["content-length"]?.toLongOrNull() ?: 0L
                while (remaining > 0L) {
                    val n = input.read(ioBuf, 0, minOf(remaining, ioBuf.size.toLong()).toInt())
                    if (n <= 0) break
                    raf.write(ioBuf, 0, n); written += n; remaining -= n
                }
            }
        }
        return safeOffset + written
    }

    private fun parseQuery(queryString: String): Map<String, String> {
        val map = linkedMapOf<String, String>()
        if (queryString.isEmpty()) return map
        for (pair in queryString.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val k = if (idx >= 0) pair.substring(0, idx) else pair
            val v = if (idx >= 0) pair.substring(idx + 1) else ""
            try { map[URLDecoder.decode(k, "UTF-8")] = URLDecoder.decode(v, "UTF-8") } catch (_: Exception) { map[k] = v }
        }
        return map
    }

    private fun writeHeaders(
        out: OutputStream, status: Int, reason: String, contentType: String,
        contentLength: Long? = null, extra: Map<String, String> = emptyMap()
    ) {
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
        sb.append("Content-Type: ").append(contentType).append("\r\n")
        if (contentLength != null) sb.append("Content-Length: ").append(contentLength).append("\r\n")
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD\r\n")
        sb.append("Access-Control-Allow-Headers: Content-Type, X-AnonLink-Token, X-AnonLink-Pin, Range\r\n")
        sb.append("Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length, Content-Disposition\r\n")
        sb.append("Connection: close\r\n")
        for ((k, v) in extra) sb.append(k).append(": ").append(v).append("\r\n")
        sb.append("\r\n")
        out.write(sb.toString().toByteArray(StandardCharsets.ISO_8859_1))
        out.flush()
    }

    private fun sendJson(out: OutputStream, status: Int, obj: JSONObject) {
        val body = obj.toString().toByteArray(StandardCharsets.UTF_8)
        val reason = when (status) {
            200 -> "OK"; 201 -> "Created"; 204 -> "No Content"; 400 -> "Bad Request"
            401 -> "Unauthorized"; 403 -> "Forbidden"; 404 -> "Not Found"; 416 -> "Range Not Satisfiable"
            else -> "Error"
        }
        writeHeaders(out, status, reason, "application/json; charset=utf-8", body.size.toLong(), mapOf("Cache-Control" to "no-store"))
        out.write(body)
        out.flush()
    }

    private fun safeHeaderFilename(name: String): String =
        name.replace(Regex("[\\r\\n\"\\\\/:*?<>|]"), "_").replace(Regex("[^\\x20-\\x7E]"), "_")

    private fun parseRange(rangeHeader: String?, fileSize: Long): Pair<Long, Long>? {
        if (rangeHeader == null || !rangeHeader.startsWith("bytes=")) return null
        val spec = rangeHeader.substring(6).substringBefore(',').trim()
        val dash = spec.indexOf('-')
        if (dash < 0) return null
        val sStr = spec.substring(0, dash).trim()
        val eStr = spec.substring(dash + 1).trim()
        return if (sStr.isEmpty() && eStr.isNotEmpty()) {
            val suffix = eStr.toLongOrNull() ?: return -1L to -1L
            if (suffix <= 0) return -1L to -1L
            maxOf(0L, fileSize - suffix) to (fileSize - 1L)
        } else {
            val start = sStr.toLongOrNull() ?: return -1L to -1L
            val end = if (eStr.isEmpty()) fileSize - 1L else (eStr.toLongOrNull() ?: return -1L to -1L)
            if (start < 0 || start >= fileSize || end < start) return -1L to -1L
            start to minOf(end, fileSize - 1L)
        }
    }

    private fun buildBatchZipEntries(ids: List<String>): List<Pair<String, File>> {
        val entries = mutableListOf<Pair<String, File>>()
        val used = mutableSetOf<String>()
        fun unique(raw: String): String {
            var candidate = raw
            var n = 1
            while (candidate.lowercase(Locale.ROOT) in used) {
                val dot = raw.lastIndexOf('.')
                val slash = raw.lastIndexOf('/')
                candidate = if (dot > slash && dot > 0) "${raw.substring(0, dot)} ($n)${raw.substring(dot)}" else "$raw ($n)"
                n++
            }
            used.add(candidate.lowercase(Locale.ROOT))
            return candidate
        }
        for (id in ids) {
            val item = store.getItemById(id) ?: continue
            if (item.optString("kind") == "folder") {
                val root = store.resolveSafePath(item.optString("folderRelPath")) ?: continue
                val fArr = item.optJSONArray("files") ?: continue
                val folderName = item.optString("folderName", "Folder")
                for (i in 0 until fArr.length()) {
                    val rel = fArr.optJSONObject(i)?.optString("relativePath").orEmpty().replace('\\', '/').trimStart('/')
                    if (rel.isEmpty()) continue
                    val target = File(root, rel).canonicalFile
                    if (!target.path.startsWith(root.canonicalFile.path + File.separator) || !target.isFile) continue
                    entries.add(unique("$folderName/$rel") to target)
                }
            } else {
                val rel = item.optString("storageRelPath")
                val target = if (rel.isNotEmpty()) store.resolveSafePath(rel) else null
                if (target != null && target.isFile) {
                    entries.add(unique(item.optString("fileName", target.name)) to target)
                }
            }
        }
        return entries
    }

    private fun generateAndroidImageThumb(source: File, dest: File): Boolean {
        return try {
            val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeFile(source.absolutePath, opts)
            if (opts.outWidth <= 0 || opts.outHeight <= 0) return false
            var sample = 1
            while (opts.outWidth / sample > 840 || opts.outHeight / sample > 840) sample *= 2
            val decodeOpts = android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }
            val bmp = android.graphics.BitmapFactory.decodeFile(source.absolutePath, decodeOpts) ?: return false
            val maxDim = 420f
            val scale = minOf(1f, maxDim / maxOf(bmp.width, bmp.height).toFloat())
            val outW = maxOf(1, (bmp.width * scale).toInt())
            val outH = maxOf(1, (bmp.height * scale).toInt())
            val scaled = if (scale < 1f) android.graphics.Bitmap.createScaledBitmap(bmp, outW, outH, true) else bmp
            dest.outputStream().use { scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, 78, it) }
            if (scaled != bmp) scaled.recycle()
            bmp.recycle()
            true
        } catch (_: Exception) { false }
    }

    private fun streamFile(method: String, headers: Map<String, String>, out: OutputStream, file: File, mimeType: String, downloadName: String, forceDownload: Boolean, cacheControl: String = "") {
        if (!file.isFile) { sendJson(out, 404, JSONObject().put("error", "File not found")); return }
        val fileSize = file.length()
        val extra = linkedMapOf("Accept-Ranges" to "bytes", "X-Content-Type-Options" to "nosniff")
        if (cacheControl.isNotEmpty()) extra["Cache-Control"] = cacheControl
        if (forceDownload) {
            val ascii = safeHeaderFilename(downloadName)
            val utf8 = URLEncoder.encode(downloadName, "UTF-8").replace("+", "%20")
            extra["Content-Disposition"] = "attachment; filename=\"$ascii\"; filename*=UTF-8''$utf8"
        }
        if (fileSize == 0L) { writeHeaders(out, 200, "OK", mimeType, 0L, extra); return }
        val range = parseRange(headers["range"], fileSize)
        if (range != null && range.first < 0L) {
            extra["Content-Range"] = "bytes */$fileSize"
            writeHeaders(out, 416, "Range Not Satisfiable", mimeType, 0L, extra); return
        }
        val ioBuf = ByteArray(65536)
        if (range != null) {
            val (start, end) = range
            val len = end - start + 1L
            extra["Content-Range"] = "bytes $start-$end/$fileSize"
            writeHeaders(out, 206, "Partial Content", mimeType, len, extra)
            if (method == "HEAD") return
            RandomAccessFile(file, "r").use { raf ->
                raf.seek(start)
                var rem = len
                while (rem > 0L) {
                    val n = raf.read(ioBuf, 0, minOf(rem, ioBuf.size.toLong()).toInt())
                    if (n <= 0) break
                    out.write(ioBuf, 0, n); rem -= n
                }
            }
            out.flush(); return
        }
        writeHeaders(out, 200, "OK", mimeType, fileSize, extra)
        if (method == "HEAD") return
        file.inputStream().use { fis ->
            while (true) {
                val n = fis.read(ioBuf)
                if (n <= 0) break
                out.write(ioBuf, 0, n)
            }
        }
        out.flush()
    }

    private fun serveStaticAsset(method: String, pathname: String, out: OutputStream) {
        val decoded = try { URLDecoder.decode(pathname, "UTF-8") } catch (_: Exception) { pathname }
        var rel = if (decoded == "/") "index.html" else decoded.trimStart('/')
        if (rel.contains("..") || rel.contains('\u0000')) { sendJson(out, 403, JSONObject().put("error", "Forbidden")); return }
        val bytes = try {
            context.assets.open("webapp/$rel").use { it.readBytes() }
        } catch (_: Exception) {
            if (!rel.contains('.')) {
                try { context.assets.open("webapp/index.html").use { it.readBytes() }.also { rel = "index.html" } } catch (_: Exception) { null }
            } else null
        }
        if (bytes == null) { sendJson(out, 404, JSONObject().put("error", "Not found")); return }
        writeHeaders(out, 200, "OK", LocalStore.guessMime(rel), bytes.size.toLong(), mapOf("Cache-Control" to "no-cache"))
        if (method != "HEAD") { out.write(bytes); out.flush() }
    }

    private fun handleClient(socket: Socket) {
        var keepOpenForSse = false
        try {
            socket.soTimeout = 0
            val input = BufferedInputStream(socket.getInputStream(), 65536)
            val out = BufferedOutputStream(socket.getOutputStream(), 65536)

            val reqLine = readLineAscii(input) ?: return
            val parts = reqLine.split(' ')
            if (parts.size < 2) return
            val method = parts[0].uppercase(Locale.ROOT)
            val target = parts[1]

            val headers = linkedMapOf<String, String>()
            while (true) {
                val line = readLineAscii(input) ?: break
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx > 0) headers[line.substring(0, idx).trim().lowercase(Locale.ROOT)] = line.substring(idx + 1).trim()
            }

            if (method == "OPTIONS") { writeHeaders(out, 204, "No Content", "text/plain", 0L); return }

            val qIdx = target.indexOf('?')
            val rawPath = if (qIdx >= 0) target.substring(0, qIdx) else target
            val query = if (qIdx >= 0) parseQuery(target.substring(qIdx + 1)) else emptyMap()
            val pathname = try { URLDecoder.decode(rawPath, "UTF-8") } catch (_: Exception) { rawPath }

            if (pathname == "/api/info" && method == "GET") {
                sendJson(out, 200, getInfoJson(socket, headers, query))
                return
            }

            if ((pathname == "/api/auth/join" || pathname == "/api/auth/verify") && method == "POST") {
                val body = readBodyJson(input, headers)
                val pw = body.optString("password", body.optString("pin", ""))
                if (store.isPasswordRequired() && !store.verifyPassword(pw)) {
                    sendJson(out, 401, JSONObject().put("ok", false).put("error", "Incorrect group password").put("passwordRequired", true))
                    return
                }
                val deviceId = body.optString("deviceId", "dev-${System.currentTimeMillis()}")
                store.unkickDevice(deviceId)
                val token = store.issueClientToken(deviceId)
                sendJson(
                    out, 200,
                    JSONObject()
                        .put("ok", true)
                        .put("token", token)
                        .put("role", if (isServerLocal(socket)) "server" else "client")
                        .put("groupName", store.getGroupName())
                        .put("serverIp", LanDiscovery.getPrimaryIp(port))
                        .put("passwordRequired", store.isPasswordRequired())
                )
                return
            }

            if (pathname.startsWith("/api/")) {
                val (authed, role) = isAuthorized(socket, headers, query)
                if (!authed) {
                    sendJson(out, 401, JSONObject().put("error", "Group password required").put("passwordRequired", true))
                    return
                }

                if (pathname == "/api/server/config" && method == "POST") {
                    if (!isServerLocal(socket)) {
                        sendJson(out, 403, JSONObject().put("error", "Only the server device can change group settings"))
                        return
                    }
                    val body = readBodyJson(input, headers)
                    val res = store.setGroupConfig(
                        newName = if (body.has("groupName")) body.optString("groupName") else null,
                        newPassword = if (body.has("newPassword")) body.optString("newPassword") else null,
                        clearPassword = body.optBoolean("clearPassword", false)
                    )
                    broadcastEvent("server:config", JSONObject().put("groupName", res.groupName).put("passwordRequired", res.passwordRequired))
                    if (res.passwordChanged) {
                        disconnectClients(null, if (res.passwordRequired) "Server changed the group password." else "Server removed the group password.")
                    }
                    sendJson(out, 200, JSONObject().put("groupName", res.groupName).put("passwordRequired", res.passwordRequired).put("passwordChanged", res.passwordChanged))
                    return
                }

                if (pathname == "/api/server/kick" && method == "POST") {
                    if (!isServerLocal(socket)) {
                        sendJson(out, 403, JSONObject().put("error", "Only the server device can remove members"))
                        return
                    }
                    val body = readBodyJson(input, headers)
                    val devId = body.optString("deviceId").trim()
                    if (devId.isEmpty()) { sendJson(out, 400, JSONObject().put("error", "deviceId required")); return }
                    store.kickDevice(devId)
                    disconnectClients(devId, "Removed from the group by the server.")
                    broadcastEvent("devices", JSONObject().put("connectedDevices", getConnectedDevicesJson()))
                    sendJson(out, 200, JSONObject().put("ok", true))
                    return
                }

                if (pathname == "/api/events" && method == "GET") {
                    val id = nextSseId.getAndIncrement()
                    val deviceId = query["deviceId"] ?: "device-$id"
                    val deviceName = query["deviceName"] ?: "Device"
                    val ip = clientIp(socket)
                    val sb = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache, no-transform\r\nConnection: keep-alive\r\nAccess-Control-Allow-Origin: *\r\n\r\n"
                    out.write(sb.toByteArray(StandardCharsets.ISO_8859_1))
                    out.write("event: connected\ndata: ${JSONObject().put("id", id).put("deviceId", deviceId).put("role", role).put("groupName", store.getGroupName())}\n\n".toByteArray(StandardCharsets.UTF_8))
                    out.flush()
                    val client = SseClient(id, deviceId, deviceName, ip, role, out, socket)
                    sseClients[id] = client
                    keepOpenForSse = true
                    broadcastEvent("devices", JSONObject().put("connectedDevices", getConnectedDevicesJson()))
                    try {
                        while (running && !socket.isClosed) { if (input.read() == -1) break }
                    } catch (_: Exception) {
                    } finally {
                        sseClients.remove(id)
                        broadcastEvent("devices", JSONObject().put("connectedDevices", getConnectedDevicesJson()))
                        try { socket.close() } catch (_: Exception) {}
                    }
                    return
                }

                if (pathname == "/api/items" && method == "GET") {
                    sendJson(out, 200, store.listItems(query["date"], query["type"], query["q"], query["pinned"] == "1" || query["pinned"] == "true"))
                    return
                }

                if (pathname == "/api/chat" && method == "POST") {
                    val body = readBodyJson(input, headers)
                    val text = body.optString("text")
                    val title = body.optString("title")
                    if (text.isEmpty() && title.isEmpty()) { sendJson(out, 400, JSONObject().put("error", "Message text is required")); return }
                    val item = store.addChatOrNote(body.optString("kind", "chat"), title, text, body.optString("deviceName", "Device"), if (body.isNull("replyToId")) null else body.optString("replyToId"), role)
                    broadcastEvent("item:add", JSONObject().put("item", item).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats()))
                    sendJson(out, 201, JSONObject().put("item", item))
                    return
                }

                Regex("^/api/items/([^/]+)$").matchEntire(pathname)?.let { m ->
                    val id = m.groupValues[1]
                    if (method == "PATCH") {
                        val item = store.updateItem(id, readBodyJson(input, headers))
                        if (item == null) sendJson(out, 404, JSONObject().put("error", "Item not found"))
                        else {
                            broadcastEvent("item:update", JSONObject().put("item", item).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats()))
                            sendJson(out, 200, JSONObject().put("item", item))
                        }
                        return
                    }
                    if (method == "DELETE") {
                        if (!store.deleteItem(id)) sendJson(out, 404, JSONObject().put("error", "Item not found"))
                        else {
                            broadcastEvent("item:delete", JSONObject().put("id", id).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats()))
                            sendJson(out, 200, JSONObject().put("ok", true))
                        }
                        return
                    }
                }

                if (pathname == "/api/batch/zip" && (method == "GET" || method == "POST")) {
                    val ids = if (method == "GET") {
                        query["ids"].orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
                    } else {
                        val arr = readBodyJson(input, headers).optJSONArray("itemIds") ?: JSONArray()
                        (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
                    }
                    val entries = buildBatchZipEntries(ids)
                    if (entries.isEmpty()) { sendJson(out, 404, JSONObject().put("error", "No files selected")); return }
                    val zipName = "AnonLink-Batch-${LocalStore.dateKey(System.currentTimeMillis())}.zip"
                    writeHeaders(out, 200, "OK", "application/zip", null, mapOf("Content-Disposition" to "attachment; filename=\"$zipName\"", "Cache-Control" to "no-store"))
                    ZipStreamer.streamEntries(out, entries)
                    return
                }

                if (pathname == "/api/batch/delete" && method == "POST") {
                    val arr = readBodyJson(input, headers).optJSONArray("itemIds") ?: JSONArray()
                    val ids = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
                    val deleted = store.deleteItemsBatch(ids)
                    val sb = store.computeStorageBytes()
                    val subs = store.getSubfolderStats()
                    for (id in deleted) broadcastEvent("item:delete", JSONObject().put("id", id).put("storageBytes", sb).put("subfolders", subs))
                    sendJson(out, 200, JSONObject().put("deletedIds", JSONArray(deleted)).put("storageBytes", sb).put("subfolders", subs))
                    return
                }

                Regex("^/api/thumb/([^/]+)$").matchEntire(pathname)?.let { m ->
                    val id = m.groupValues[1]
                    if (method == "PUT") {
                        val cl = headers["content-length"]?.toLongOrNull() ?: 0L
                        val raw = if (cl in 1L..(512L * 1024L)) readFixedBytes(input, cl) else ByteArray(0)
                        if (!store.saveThumb(id, raw)) { sendJson(out, 400, JSONObject().put("error", "Could not save thumbnail")); return }
                        store.getItemById(id)?.let { broadcastEvent("item:update", JSONObject().put("item", it).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats())) }
                        sendJson(out, 200, JSONObject().put("ok", true))
                        return
                    }
                    if (method == "GET" || method == "HEAD") {
                        val tf = store.getThumbFile(id)
                        if (tf != null && tf.isFile) {
                            streamFile(method, headers, out, tf, "image/jpeg", "$id.jpg", false, "public, max-age=31536000, immutable")
                            return
                        }
                        val item = store.getItemById(id)
                        if (item != null && item.optString("kind") == "image") {
                            val orig = store.resolveSafePath(item.optString("storageRelPath"))
                            if (orig != null && orig.isFile) {
                                if (tf != null && generateAndroidImageThumb(orig, tf)) {
                                    streamFile(method, headers, out, tf, "image/jpeg", "$id.jpg", false, "public, max-age=31536000, immutable")
                                } else {
                                    streamFile(method, headers, out, orig, item.optString("mimeType", "image/jpeg"), item.optString("fileName", orig.name), false, "public, max-age=3600")
                                }
                                return
                            }
                        }
                        sendJson(out, 404, JSONObject().put("error", "Thumbnail not found"))
                        return
                    }
                }

                if (pathname == "/api/upload/init" && method == "POST") {
                    val body = readBodyJson(input, headers)
                    val s = store.createUploadSession(
                        body.optString("fileName", "file"), body.optLong("fileSize", 0L),
                        body.optString("mimeType", "application/octet-stream"), body.optString("deviceName", "Device"),
                        role, body.optString("relativePath", ""),
                        if (body.isNull("folderId")) null else body.optString("folderId"), body.optString("caption", ""),
                        body.optString("fingerprint", "")
                    )
                    sendJson(out, 201, JSONObject().put("uploadId", s.uploadId).put("chunkSize", CHUNK_SIZE).put("receivedBytes", s.receivedBytes).put("resumed", s.resumed))
                    return
                }

                Regex("^/api/upload/chunk/([^/]+)$").matchEntire(pathname)?.let { m ->
                    if (method == "PUT") {
                        val s = store.getUploadSession(m.groupValues[1]) ?: run { sendJson(out, 404, JSONObject().put("error", "Upload session not found")); return }
                        val received = streamBodyToFile(input, headers, s.tmpFile, query["offset"]?.toLongOrNull() ?: 0L)
                        s.receivedBytes = maxOf(s.receivedBytes, received)
                        sendJson(out, 200, JSONObject().put("uploadId", m.groupValues[1]).put("receivedBytes", received))
                        return
                    }
                }

                Regex("^/api/upload/complete/([^/]+)$").matchEntire(pathname)?.let { m ->
                    if (method == "POST") {
                        val (item, isFolderUpdate) = store.finalizeUpload(m.groupValues[1]) ?: run { sendJson(out, 404, JSONObject().put("error", "Upload session not found")); return }
                        broadcastEvent(if (isFolderUpdate) "item:update" else "item:add", JSONObject().put("item", item).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats()))
                        sendJson(out, 200, JSONObject().put("item", item))
                        return
                    }
                }

                Regex("^/api/upload/([^/]+)$").matchEntire(pathname)?.let { m ->
                    if (method == "DELETE") {
                        val ok = store.cancelUpload(m.groupValues[1])
                        sendJson(out, if (ok) 200 else 404, JSONObject().put("ok", ok))
                        return
                    }
                }

                if (pathname == "/api/folders/init" && method == "POST") {
                    val body = readBodyJson(input, headers)
                    val item = store.initFolder(body.optString("folderName", "Folder"), body.optInt("totalFiles", 0), body.optLong("totalSize", 0L), body.optString("deviceName", "Device"), body.optString("caption", ""), role)
                    broadcastEvent("item:add", JSONObject().put("item", item).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats()))
                    sendJson(out, 201, JSONObject().put("folderId", item.optString("id")).put("item", item))
                    return
                }

                Regex("^/api/folders/complete/([^/]+)$").matchEntire(pathname)?.let { m ->
                    if (method == "POST") {
                        val item = store.completeFolder(m.groupValues[1]) ?: run { sendJson(out, 404, JSONObject().put("error", "Folder not found")); return }
                        broadcastEvent("item:update", JSONObject().put("item", item).put("storageBytes", store.computeStorageBytes()).put("subfolders", store.getSubfolderStats()))
                        sendJson(out, 200, JSONObject().put("item", item))
                        return
                    }
                }

                Regex("^/api/folders/([^/]+)/file$").matchEntire(pathname)?.let { m ->
                    if (method == "GET" || method == "HEAD") {
                        val item = store.getItemById(m.groupValues[1])
                        if (item == null || item.optString("kind") != "folder") { sendJson(out, 404, JSONObject().put("error", "Folder not found")); return }
                        val folderRoot = store.resolveSafePath(item.optString("folderRelPath"))!!
                        val target = File(folderRoot, query["path"].orEmpty().replace('\\', '/').trimStart('/')).canonicalFile
                        if (!target.path.startsWith(folderRoot.canonicalFile.path + File.separator)) { sendJson(out, 403, JSONObject().put("error", "Forbidden path")); return }
                        streamFile(method, headers, out, target, LocalStore.guessMime(target.name), target.name, query["download"] == "1")
                        return
                    }
                }

                Regex("^/api/folders/([^/]+)/zip$").matchEntire(pathname)?.let { m ->
                    if (method == "GET") {
                        val item = store.getItemById(m.groupValues[1])
                        if (item == null || item.optString("kind") != "folder") { sendJson(out, 404, JSONObject().put("error", "Folder not found")); return }
                        val folderRoot = store.resolveSafePath(item.optString("folderRelPath"))!!
                        val zipName = "${item.optString("folderName", "folder")}.zip"
                        val ascii = safeHeaderFilename(zipName)
                        val utf8 = URLEncoder.encode(zipName, "UTF-8").replace("+", "%20")
                        writeHeaders(out, 200, "OK", "application/zip", null, mapOf("Content-Disposition" to "attachment; filename=\"$ascii\"; filename*=UTF-8''$utf8", "Cache-Control" to "no-store"))
                        val relList = mutableListOf<String>()
                        val fArr = item.optJSONArray("files") ?: JSONArray()
                        for (i in 0 until fArr.length()) fArr.optJSONObject(i)?.optString("relativePath")?.let { relList.add(it) }
                        ZipStreamer.streamFolder(out, folderRoot, relList)
                        return
                    }
                }

                Regex("^/api/files/([^/]+)$").matchEntire(pathname)?.let { m ->
                    if (method == "GET" || method == "HEAD") {
                        val item = store.getItemById(m.groupValues[1])
                        val file = item?.optString("storageRelPath")?.takeIf { it.isNotEmpty() }?.let { store.resolveSafePath(it) }
                        if (item == null || file == null) { sendJson(out, 404, JSONObject().put("error", "File not found")); return }
                        streamFile(method, headers, out, file, item.optString("mimeType", LocalStore.guessMime(item.optString("fileName"))), item.optString("fileName", file.name), query["download"] == "1")
                        return
                    }
                }

                sendJson(out, 404, JSONObject().put("error", "Unknown API endpoint"))
                return
            }

            serveStaticAsset(method, pathname, out)
        } catch (_: Exception) {
        } finally {
            if (!keepOpenForSse) try { socket.close() } catch (_: Exception) {}
        }
    }
}

package com.anonlink.app

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

class LocalStore(context: Context) {
    val dataDir: File = File(context.getExternalFilesDir(null) ?: context.filesDir, "AnonLink-Data").apply { mkdirs() }
    val tmpDir: File = File(dataDir, ".tmp").apply { mkdirs() }
    val thumbsDir: File = File(dataDir, ".thumbs").apply { mkdirs() }
    private val indexFile = File(dataDir, "index.json")
    private val indexTmpFile = File(dataDir, "index.json.tmp")
    private val lock = Any()

    private var groupName: String = "${Build.MODEL ?: "Android"} Group"
    private var passwordHash: String? = null
    private var authSecret: String = randomHex(32)
    private val kickedDeviceIds = mutableSetOf<String>()
    private val items = mutableListOf<JSONObject>()

    data class UploadSession(
        val uploadId: String,
        val tmpFile: File,
        val metaFile: File,
        val fileName: String,
        val fileSize: Long,
        val mimeType: String,
        val deviceName: String,
        val senderRole: String,
        val relativePath: String,
        val folderId: String?,
        val caption: String,
        val fingerprint: String = "",
        val resumed: Boolean = false,
        @Volatile var receivedBytes: Long = 0L
    )

    data class ConfigResult(
        val groupName: String,
        val passwordRequired: Boolean,
        val passwordChanged: Boolean
    )

    private val uploads = ConcurrentHashMap<String, UploadSession>()

    init {
        for (sub in SUBFOLDERS) File(dataDir, sub).mkdirs()
        cleanOldTmpFiles()
        loadIndex()
    }

    private fun cleanOldTmpFiles() {
        val cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000
        tmpDir.listFiles()?.forEach { f ->
            if (f.isFile && f.lastModified() < cutoff) f.delete()
        }
    }

    private fun loadIndex() = synchronized(lock) {
        if (!indexFile.exists()) return
        try {
            val root = JSONObject(indexFile.readText(Charsets.UTF_8))
            groupName = root.optString("groupName", groupName).ifBlank { groupName }.take(80)
            val ph = if (root.isNull("passwordHash")) root.optString("pinHash") else root.optString("passwordHash")
            passwordHash = ph.ifEmpty { null }
            val sec = root.optString("authSecret")
            if (sec.isNotEmpty()) authSecret = sec
            val kArr = root.optJSONArray("kickedDeviceIds")
            kickedDeviceIds.clear()
            if (kArr != null) {
                for (i in 0 until kArr.length()) kArr.optString(i).takeIf { it.isNotEmpty() }?.let { kickedDeviceIds.add(it) }
            }
            val arr = root.optJSONArray("items") ?: JSONArray()
            items.clear()
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { items.add(it) }
            }
        } catch (_: Exception) {}
    }

    private fun persistLocked() {
        val root = JSONObject().apply {
            put("version", 2)
            put("groupName", groupName)
            put("passwordHash", passwordHash ?: JSONObject.NULL)
            put("authSecret", authSecret)
            put("kickedDeviceIds", JSONArray(kickedDeviceIds.toList()))
            val arr = JSONArray()
            for (it in items) arr.put(it)
            put("items", arr)
        }
        indexTmpFile.writeText(root.toString(), Charsets.UTF_8)
        if (!indexTmpFile.renameTo(indexFile)) {
            indexFile.writeText(root.toString(), Charsets.UTF_8)
            indexTmpFile.delete()
        }
    }

    private fun hashPassword(pw: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        val digest = md.digest("anonlink-group:$pw".toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun signToken(secret: String, deviceId: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return mac.doFinal(deviceId.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    fun getGroupName(): String = synchronized(lock) { groupName }
    fun isPasswordRequired(): Boolean = synchronized(lock) { !passwordHash.isNullOrEmpty() }

    fun verifyPassword(pw: String): Boolean = synchronized(lock) {
        val cur = passwordHash ?: return true
        if (pw.isEmpty()) return false
        return hashPassword(pw) == cur
    }

    fun issueClientToken(deviceId: String): String = synchronized(lock) {
        val safeId = deviceId.ifBlank { UUID.randomUUID().toString() }.replace('.', '_')
        "$safeId.${signToken(authSecret, safeId)}"
    }

    fun verifyClientToken(token: String): String? = synchronized(lock) {
        val dot = token.lastIndexOf('.')
        if (dot <= 0) return null
        val deviceId = token.substring(0, dot)
        val sig = token.substring(dot + 1)
        val expected = signToken(authSecret, deviceId)
        if (!MessageDigest.isEqual(sig.toByteArray(Charsets.UTF_8), expected.toByteArray(Charsets.UTF_8))) return null
        if (deviceId in kickedDeviceIds) return null
        deviceId
    }

    fun setGroupConfig(newName: String?, newPassword: String?, clearPassword: Boolean): ConfigResult = synchronized(lock) {
        var pwChanged = false
        if (!newName.isNullOrBlank()) groupName = newName.trim().take(80)
        if (clearPassword) {
            pwChanged = !passwordHash.isNullOrEmpty()
            passwordHash = null
            authSecret = randomHex(32)
            kickedDeviceIds.clear()
        } else if (!newPassword.isNullOrBlank()) {
            passwordHash = hashPassword(newPassword.trim())
            authSecret = randomHex(32)
            kickedDeviceIds.clear()
            pwChanged = true
        }
        persistLocked()
        ConfigResult(groupName, !passwordHash.isNullOrEmpty(), pwChanged)
    }

    fun kickDevice(deviceId: String) = synchronized(lock) {
        if (deviceId.isNotBlank() && kickedDeviceIds.add(deviceId)) persistLocked()
    }

    fun unkickDevice(deviceId: String) = synchronized(lock) {
        if (kickedDeviceIds.remove(deviceId)) persistLocked()
    }

    fun getItemCount(): Int = synchronized(lock) { items.size }

    fun computeStorageBytes(): Long = synchronized(lock) {
        var total = 0L
        for (it in items) {
            total += when (it.optString("kind")) {
                "folder" -> it.optLong("uploadedSize", it.optLong("totalSize", 0L))
                "chat" -> it.optString("text").toByteArray(Charsets.UTF_8).size.toLong()
                "note" -> (it.optString("title") + "\n" + it.optString("text")).toByteArray(Charsets.UTF_8).size.toLong()
                else -> it.optLong("size", 0L)
            }
        }
        total
    }

    fun getSubfolderStats(): JSONObject = synchronized(lock) {
        val counts = mutableMapOf<String, Int>()
        val sizes = mutableMapOf<String, Long>()
        for (s in SUBFOLDERS) { counts[s] = 0; sizes[s] = 0L }
        for (it in items) {
            val k = subfolderForKind(it.optString("kind"))
            counts[k] = (counts[k] ?: 0) + 1
            val sz = when (it.optString("kind")) {
                "folder" -> it.optLong("uploadedSize", it.optLong("totalSize", 0L))
                "chat" -> it.optString("text").toByteArray(Charsets.UTF_8).size.toLong()
                "note" -> (it.optString("title") + "\n" + it.optString("text")).toByteArray(Charsets.UTF_8).size.toLong()
                else -> it.optLong("size", 0L)
            }
            sizes[k] = (sizes[k] ?: 0L) + sz
        }
        val out = JSONObject()
        for (s in SUBFOLDERS) {
            out.put(s, JSONObject().put("count", counts[s] ?: 0).put("bytes", sizes[s] ?: 0L))
        }
        out
    }

    private fun writeDailyChatLogLocked(dk: String) {
        val dir = File(dataDir, "chats").apply { mkdirs() }
        val dayChats = items.filter { it.optString("kind") == "chat" && it.optString("dateKey") == dk }
            .sortedBy { it.optLong("createdAt", 0L) }
        val jFile = File(dir, "$dk.json")
        val tFile = File(dir, "$dk.txt")
        if (dayChats.isEmpty()) {
            jFile.delete()
            tFile.delete()
            return
        }
        val arr = JSONArray()
        val lines = mutableListOf<String>()
        val tf = SimpleDateFormat("HH:mm:ss", Locale.US)
        for (c in dayChats) {
            arr.put(c)
            lines.add("[${tf.format(Date(c.optLong("createdAt", 0L)))}] ${c.optString("deviceName")}: ${c.optString("text")}")
        }
        jFile.writeText(arr.toString(2), Charsets.UTF_8)
        tFile.writeText(lines.joinToString("\n") + "\n", Charsets.UTF_8)
    }

    private fun writeNoteFileLocked(item: JSONObject) {
        val id = item.optString("id")
        val dk = item.optString("dateKey")
        val title = item.optString("title")
        val slug = sanitizeName(title.ifBlank { "note" }).take(60)
        val rel = "notes/$dk/${id.take(8)}_$slug.md"
        val oldRel = item.optString("storageRelPath")
        if (oldRel.isNotEmpty() && oldRel != rel) resolveSafePath(oldRel)?.delete()
        val dest = resolveSafePath(rel)!!
        dest.parentFile?.mkdirs()
        val header = if (title.isNotEmpty()) "# $title\n\n" else ""
        val meta = "> Saved by ${item.optString("deviceName")} on $dk\n\n"
        dest.writeText("$header$meta${item.optString("text")}\n", Charsets.UTF_8)
        item.put("storageRelPath", rel)
    }

    fun resolveSafePath(relPath: String): File? {
        if (relPath.isEmpty() || relPath.contains('\u0000')) return null
        val cleaned = relPath.replace('\\', '/').trimStart('/')
        val rootCanonical = dataDir.canonicalFile
        val target = File(rootCanonical, cleaned).canonicalFile
        return if (target.path.startsWith(rootCanonical.path + File.separator)) target else null
    }

    fun getItemById(id: String): JSONObject? = synchronized(lock) {
        items.firstOrNull { it.optString("id") == id }?.let { JSONObject(it.toString()) }
    }

    fun listItems(date: String?, type: String?, q: String?, pinned: Boolean): JSONObject = synchronized(lock) {
        val query = q?.trim()?.lowercase(Locale.ROOT).orEmpty()
        val dateCounts = mutableMapOf<String, Int>()
        for (it in items) {
            val d = it.optString("dateKey")
            dateCounts[d] = (dateCounts[d] ?: 0) + 1
        }
        val datesArr = JSONArray()
        dateCounts.entries.sortedByDescending { it.key }.forEach { (d, c) ->
            datesArr.put(JSONObject().put("date", d).put("count", c))
        }

        val filtered = items.filter { it ->
            if (!date.isNullOrEmpty() && it.optString("dateKey") != date) return@filter false
            if (pinned && !it.optBoolean("pinned", false)) return@filter false
            val kind = it.optString("kind")
            if (!type.isNullOrEmpty() && type != "all") {
                when (type) {
                    "media" -> if (kind != "image" && kind != "video" && kind != "audio") return@filter false
                    "files" -> if (kind != "file" && kind != "folder") return@filter false
                    else -> if (kind != type) return@filter false
                }
            }
            if (query.isNotEmpty()) {
                val hay = listOf(
                    it.optString("text"), it.optString("title"), it.optString("caption"),
                    it.optString("fileName"), it.optString("folderName"), it.optString("deviceName"),
                    it.optString("dateKey")
                ).joinToString(" ").lowercase(Locale.ROOT)
                var inFolder = false
                if (kind == "folder") {
                    val fArr = it.optJSONArray("files")
                    if (fArr != null) {
                        for (i in 0 until fArr.length()) {
                            if (fArr.optJSONObject(i)?.optString("relativePath").orEmpty().lowercase(Locale.ROOT).contains(query)) {
                                inFolder = true
                                break
                            }
                        }
                    }
                }
                if (!hay.contains(query) && !inFolder) return@filter false
            }
            true
        }.sortedBy { it.optLong("createdAt", 0L) }

        val itemsArr = JSONArray()
        for (it in filtered) itemsArr.put(JSONObject(it.toString()))
        JSONObject()
            .put("items", itemsArr)
            .put("dates", datesArr)
            .put("storageBytes", computeStorageBytes())
            .put("subfolders", getSubfolderStats())
            .put("totalCount", items.size)
    }

    fun addChatOrNote(kind: String, title: String, text: String, deviceName: String, replyToId: String?, senderRole: String): JSONObject = synchronized(lock) {
        val now = System.currentTimeMillis()
        val k = if (kind == "note") "note" else "chat"
        val dk = dateKey(now)
        val obj = JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("kind", k)
            put("dateKey", dk)
            put("createdAt", now)
            put("updatedAt", now)
            put("deviceName", deviceName.ifBlank { "Device" }.take(60))
            put("senderRole", senderRole)
            put("pinned", false)
            put("replyToId", if (replyToId.isNullOrEmpty()) JSONObject.NULL else replyToId)
            put("text", text)
            if (k == "note") put("title", title.take(160))
        }
        if (k == "note") writeNoteFileLocked(obj)
        items.add(obj)
        if (k == "chat") writeDailyChatLogLocked(dk)
        persistLocked()
        JSONObject(obj.toString())
    }

    fun updateItem(id: String, patch: JSONObject): JSONObject? = synchronized(lock) {
        val obj = items.firstOrNull { it.optString("id") == id } ?: return null
        if (patch.has("title")) obj.put("title", patch.optString("title").take(160))
        if (patch.has("text")) obj.put("text", patch.optString("text"))
        if (patch.has("caption")) obj.put("caption", patch.optString("caption"))
        if (patch.has("pinned")) obj.put("pinned", patch.optBoolean("pinned"))
        obj.put("updatedAt", System.currentTimeMillis())
        if (obj.optString("kind") == "note") writeNoteFileLocked(obj)
        if (obj.optString("kind") == "chat") writeDailyChatLogLocked(obj.optString("dateKey"))
        persistLocked()
        JSONObject(obj.toString())
    }

    fun deleteItem(id: String): Boolean = synchronized(lock) {
        val idx = items.indexOfFirst { it.optString("id") == id }
        if (idx < 0) return false
        val removed = items.removeAt(idx)
        if (removed.optString("kind") == "folder") {
            resolveSafePath(removed.optString("folderRelPath"))?.deleteRecursively()
        } else {
            resolveSafePath(removed.optString("storageRelPath"))?.delete()
        }
        if (removed.optString("kind") == "chat") writeDailyChatLogLocked(removed.optString("dateKey"))
        getThumbFile(id)?.delete()
        persistLocked()
        true
    }

    fun deleteItemsBatch(ids: List<String>): List<String> {
        val deleted = mutableListOf<String>()
        for (id in ids) if (id.isNotBlank() && deleteItem(id)) deleted.add(id)
        return deleted
    }

    fun getThumbFile(id: String): File? {
        val safe = sanitizeName(id)
        val root = thumbsDir.canonicalFile
        val f = File(root, "$safe.jpg").canonicalFile
        return if (f.path.startsWith(root.path + File.separator)) f else null
    }

    fun saveThumb(id: String, bytes: ByteArray): Boolean = synchronized(lock) {
        val obj = items.firstOrNull { it.optString("id") == id } ?: return false
        if (bytes.isEmpty() || bytes.size > 512 * 1024) return false
        val f = getThumbFile(id) ?: return false
        f.writeBytes(bytes)
        obj.put("hasThumb", true)
        persistLocked()
        true
    }

    fun initFolder(folderName: String, totalFiles: Int, totalSize: Long, deviceName: String, caption: String, senderRole: String): JSONObject = synchronized(lock) {
        val now = System.currentTimeMillis()
        val id = UUID.randomUUID().toString()
        val dk = dateKey(now)
        val safeFolder = sanitizeName(folderName.ifBlank { "Folder" })
        val folderRelPath = "folders/$dk/${id.take(8)}_$safeFolder"
        resolveSafePath(folderRelPath)!!.mkdirs()

        val obj = JSONObject().apply {
            put("id", id)
            put("kind", "folder")
            put("dateKey", dk)
            put("createdAt", now)
            put("updatedAt", now)
            put("deviceName", deviceName.ifBlank { "Device" }.take(60))
            put("senderRole", senderRole)
            put("pinned", false)
            put("folderName", folderName.ifBlank { "Folder" }.take(140))
            put("status", "uploading")
            put("totalFiles", totalFiles)
            put("totalSize", totalSize)
            put("uploadedFiles", 0)
            put("uploadedSize", 0L)
            put("folderRelPath", folderRelPath)
            put("caption", caption)
            put("files", JSONArray())
        }
        items.add(obj)
        persistLocked()
        JSONObject(obj.toString())
    }

    fun completeFolder(folderId: String): JSONObject? = synchronized(lock) {
        val obj = items.firstOrNull { it.optString("id") == folderId && it.optString("kind") == "folder" } ?: return null
        val filesArr = obj.optJSONArray("files") ?: JSONArray()
        var sizeSum = 0L
        for (i in 0 until filesArr.length()) sizeSum += filesArr.optJSONObject(i)?.optLong("size", 0L) ?: 0L
        obj.put("status", "ready")
        obj.put("uploadedFiles", filesArr.length())
        obj.put("uploadedSize", sizeSum)
        obj.put("totalFiles", filesArr.length())
        obj.put("totalSize", sizeSum)
        obj.put("updatedAt", System.currentTimeMillis())
        persistLocked()
        JSONObject(obj.toString())
    }

    fun createUploadSession(
        fileName: String,
        fileSize: Long,
        mimeType: String,
        deviceName: String,
        senderRole: String,
        relativePath: String,
        folderId: String?,
        caption: String,
        fingerprint: String = ""
    ): UploadSession {
        val isResumable = folderId.isNullOrEmpty() && fingerprint.isNotBlank()
        val id = if (isResumable) {
            val md = MessageDigest.getInstance("SHA-256")
            "fp_" + md.digest(fingerprint.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }.take(24)
        } else {
            UUID.randomUUID().toString()
        }
        val tmpFile = File(tmpDir, "$id.part")
        val metaFile = File(tmpDir, "$id.meta.json")
        var received = 0L
        var resumed = false
        if (isResumable && tmpFile.exists() && metaFile.exists()) {
            try {
                val meta = JSONObject(metaFile.readText(Charsets.UTF_8))
                val sz = tmpFile.length()
                if (meta.optString("fileName") == fileName.ifBlank { "file" } && meta.optLong("fileSize") == fileSize && sz in 1L..fileSize) {
                    received = sz
                    resumed = true
                }
            } catch (_: Exception) {}
        }
        if (!resumed) tmpFile.writeBytes(ByteArray(0))
        val session = UploadSession(
            uploadId = id,
            tmpFile = tmpFile,
            metaFile = metaFile,
            fileName = fileName.ifBlank { "file" },
            fileSize = fileSize,
            mimeType = guessMime(fileName, mimeType),
            deviceName = deviceName.ifBlank { "Device" }.take(60),
            senderRole = senderRole,
            relativePath = sanitizeRelativePath(relativePath),
            folderId = folderId?.ifEmpty { null },
            caption = caption,
            fingerprint = if (isResumable) fingerprint else "",
            resumed = resumed,
            receivedBytes = received
        )
        try {
            metaFile.writeText(
                JSONObject()
                    .put("fileName", session.fileName)
                    .put("fileSize", session.fileSize)
                    .put("mimeType", session.mimeType)
                    .put("deviceName", session.deviceName)
                    .put("senderRole", session.senderRole)
                    .put("fingerprint", session.fingerprint)
                    .toString(),
                Charsets.UTF_8
            )
        } catch (_: Exception) {}
        uploads[id] = session
        return session
    }

    fun getUploadSession(uploadId: String): UploadSession? {
        uploads[uploadId]?.let { return it }
        val tmpFile = File(tmpDir, "$uploadId.part")
        val metaFile = File(tmpDir, "$uploadId.meta.json")
        if (tmpFile.exists() && metaFile.exists()) {
            return try {
                val meta = JSONObject(metaFile.readText(Charsets.UTF_8))
                UploadSession(
                    uploadId = uploadId,
                    tmpFile = tmpFile,
                    metaFile = metaFile,
                    fileName = meta.optString("fileName", "file"),
                    fileSize = meta.optLong("fileSize", 0L),
                    mimeType = meta.optString("mimeType", "application/octet-stream"),
                    deviceName = meta.optString("deviceName", "Device"),
                    senderRole = meta.optString("senderRole", "client"),
                    relativePath = "",
                    folderId = null,
                    caption = "",
                    fingerprint = meta.optString("fingerprint", ""),
                    resumed = true,
                    receivedBytes = tmpFile.length()
                ).also { uploads[uploadId] = it }
            } catch (_: Exception) { null }
        }
        return null
    }

    fun cancelUpload(uploadId: String): Boolean {
        val s = uploads.remove(uploadId) ?: return false
        s.tmpFile.delete()
        s.metaFile.delete()
        return true
    }

    fun finalizeUpload(uploadId: String): Pair<JSONObject, Boolean>? {
        val session = getUploadSession(uploadId) ?: return null
        uploads.remove(uploadId)
        session.metaFile.delete()
        if (!session.tmpFile.exists()) return null
        val actualSize = session.tmpFile.length()
        val now = System.currentTimeMillis()

        synchronized(lock) {
            if (session.folderId != null) {
                val folderObj = items.firstOrNull {
                    it.optString("id") == session.folderId && it.optString("kind") == "folder"
                }
                if (folderObj == null) { session.tmpFile.delete(); return null }
                val rel = session.relativePath.ifEmpty { sanitizeName(session.fileName) }
                val folderRel = folderObj.optString("folderRelPath")
                val storageRel = "$folderRel/$rel"
                val folderRoot = resolveSafePath(folderRel)!!
                val dest = resolveSafePath(storageRel)
                if (dest == null || !dest.canonicalFile.path.startsWith(folderRoot.canonicalFile.path + File.separator)) {
                    session.tmpFile.delete()
                    throw SecurityException("Invalid folder file path")
                }
                dest.parentFile?.mkdirs()
                moveFile(session.tmpFile, dest)

                val entry = JSONObject().put("relativePath", rel).put("size", actualSize).put("mimeType", session.mimeType).put("storageRelPath", storageRel)
                val filesArr = folderObj.optJSONArray("files") ?: JSONArray().also { folderObj.put("files", it) }
                var replaced = false
                for (i in 0 until filesArr.length()) {
                    if (filesArr.optJSONObject(i)?.optString("relativePath") == rel) {
                        filesArr.put(i, entry); replaced = true; break
                    }
                }
                if (!replaced) filesArr.put(entry)
                var sum = 0L
                for (i in 0 until filesArr.length()) sum += filesArr.optJSONObject(i)?.optLong("size", 0L) ?: 0L
                folderObj.put("uploadedFiles", filesArr.length())
                folderObj.put("uploadedSize", sum)
                folderObj.put("updatedAt", now)
                persistLocked()
                return JSONObject(folderObj.toString()) to true
            }

            val id = UUID.randomUUID().toString()
            val dk = dateKey(now)
            val safeName = sanitizeName(session.fileName)
            val kind = classifyKind(session.fileName, session.mimeType)
            val categoryDir = subfolderForKind(kind)
            val storageRel = "$categoryDir/$dk/${id.take(8)}_$safeName"
            val dest = resolveSafePath(storageRel)!!
            dest.parentFile?.mkdirs()
            moveFile(session.tmpFile, dest)

            val item = JSONObject().apply {
                put("id", id)
                put("kind", kind)
                put("dateKey", dk)
                put("createdAt", now)
                put("updatedAt", now)
                put("deviceName", session.deviceName)
                put("senderRole", session.senderRole)
                put("pinned", false)
                put("fileName", session.fileName)
                put("mimeType", session.mimeType)
                put("size", actualSize)
                put("storageRelPath", storageRel)
                put("caption", session.caption)
            }
            items.add(item)
            persistLocked()
            return JSONObject(item.toString()) to false
        }
    }

    private fun moveFile(src: File, dest: File) {
        if (dest.exists()) dest.delete()
        if (!src.renameTo(dest)) {
            src.inputStream().use { input -> dest.outputStream().use { output -> input.copyTo(output, 65536) } }
            src.delete()
        }
    }

    companion object {
        val SUBFOLDERS = listOf("chats", "notes", "images", "videos", "audio", "files", "folders")
        private val IMAGE_EXTS = setOf("jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg", "heic", "heif", "ico")
        private val VIDEO_EXTS = setOf("mp4", "webm", "mkv", "mov", "avi", "m4v", "3gp", "flv", "wmv")
        private val AUDIO_EXTS = setOf("mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "wma", "amr")

        private val EXT_MIME = mapOf(
            "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "gif" to "image/gif",
            "webp" to "image/webp", "avif" to "image/avif", "bmp" to "image/bmp", "svg" to "image/svg+xml",
            "heic" to "image/heic", "heif" to "image/heif", "ico" to "image/x-icon",
            "mp4" to "video/mp4", "webm" to "video/webm", "mkv" to "video/x-matroska", "mov" to "video/quicktime",
            "avi" to "video/x-msvideo", "m4v" to "video/mp4", "3gp" to "video/3gpp",
            "mp3" to "audio/mpeg", "wav" to "audio/wav", "ogg" to "audio/ogg", "flac" to "audio/flac",
            "m4a" to "audio/mp4", "aac" to "audio/aac", "opus" to "audio/opus",
            "pdf" to "application/pdf", "txt" to "text/plain; charset=utf-8", "md" to "text/markdown; charset=utf-8",
            "json" to "application/json; charset=utf-8", "csv" to "text/csv; charset=utf-8",
            "html" to "text/html; charset=utf-8", "css" to "text/css; charset=utf-8",
            "js" to "text/javascript; charset=utf-8", "mjs" to "text/javascript; charset=utf-8",
            "xml" to "application/xml; charset=utf-8", "zip" to "application/zip",
            "webmanifest" to "application/manifest+json; charset=utf-8",
            "apk" to "application/vnd.android.package-archive"
        )

        private fun randomHex(bytes: Int): String {
            val b = ByteArray(bytes)
            SecureRandom().nextBytes(b)
            return b.joinToString("") { "%02x".format(it) }
        }

        fun dateKey(ms: Long): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(ms))

        fun sanitizeName(name: String): String {
            val cleaned = name.replace("\u0000", "").replace(Regex("[\\\\/:*?\"<>|]"), "_").trim().replace(Regex("\\s+"), " ").take(140)
            return if (cleaned.isEmpty() || cleaned.all { it == '.' }) "file" else cleaned
        }

        fun sanitizeRelativePath(rel: String): String {
            if (rel.isEmpty() || rel.contains('\u0000')) return ""
            val parts = rel.replace('\\', '/').replace(Regex("^[a-zA-Z]:"), "").trimStart('/').split('/').filter { it.isNotEmpty() && it != "." }
            if (parts.isEmpty()) return ""
            val safe = mutableListOf<String>()
            for (p in parts) {
                if (p == "..") return ""
                safe.add(sanitizeName(p))
            }
            return safe.joinToString("/")
        }

        fun fileExt(name: String): String {
            val i = name.lastIndexOf('.')
            return if (i < 0 || i == name.length - 1) "" else name.substring(i + 1).lowercase(Locale.ROOT)
        }

        fun guessMime(fileName: String, provided: String = ""): String {
            if (provided.isNotBlank() && provided != "application/octet-stream" && provided.contains('/')) return provided
            return EXT_MIME[fileExt(fileName)] ?: provided.ifBlank { "application/octet-stream" }
        }

        fun classifyKind(fileName: String, mimeType: String): String {
            val m = mimeType.lowercase(Locale.ROOT)
            val ext = fileExt(fileName)
            if (m.startsWith("image/") || ext in IMAGE_EXTS) return "image"
            if (m.startsWith("video/") || ext in VIDEO_EXTS) return "video"
            if (m.startsWith("audio/") || ext in AUDIO_EXTS) return "audio"
            return "file"
        }

        fun subfolderForKind(kind: String): String = when (kind) {
            "image" -> "images"
            "video" -> "videos"
            "audio" -> "audio"
            "folder" -> "folders"
            "note" -> "notes"
            "chat" -> "chats"
            else -> "files"
        }
    }
}

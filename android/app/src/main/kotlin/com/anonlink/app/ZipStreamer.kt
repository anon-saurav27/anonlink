package com.anonlink.app

import java.io.File
import java.io.FileInputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.Calendar
import java.util.zip.CRC32

/**
 * Pure Kotlin streaming STORE ZIP / ZIP64 writer.
 * Zero temp archive file, constant 64KB memory footprint, supports >4GB files & archives.
 */
object ZipStreamer {
    private const val U32_MAX = 0xFFFFFFFFL

    private data class ZipEntryMeta(
        val nameBytes: ByteArray,
        val dosTime: Int,
        val dosDate: Int,
        val crc: Long,
        val size: Long,
        val offset: Long,
        val flags: Int,
        val versionNeeded: Int,
        val needsZip64Size: Boolean,
        val needsZip64Offset: Boolean
    )

    private fun toDosTimeDate(ms: Long): Pair<Int, Int> {
        val cal = Calendar.getInstance()
        cal.timeInMillis = if (ms > 0) ms else System.currentTimeMillis()
        val year = maxOf(1980, cal.get(Calendar.YEAR))
        val month = cal.get(Calendar.MONTH) + 1
        val day = cal.get(Calendar.DAY_OF_MONTH)
        val hours = cal.get(Calendar.HOUR_OF_DAY)
        val minutes = cal.get(Calendar.MINUTE)
        val seconds = cal.get(Calendar.SECOND) / 2
        val dosTime = (hours shl 11) or (minutes shl 5) or seconds
        val dosDate = ((year - 1980) shl 9) or (month shl 5) or day
        return dosTime to dosDate
    }

    private fun buildZip64Extra(uncompSize: Long?, compSize: Long?, offset: Long?): ByteArray {
        val count = (if (uncompSize != null) 1 else 0) +
            (if (compSize != null) 1 else 0) +
            (if (offset != null) 1 else 0)
        if (count == 0) return ByteArray(0)
        val buf = ByteBuffer.allocate(4 + count * 8).order(ByteOrder.LITTLE_ENDIAN)
        buf.putShort(0x0001)
        buf.putShort((count * 8).toShort())
        if (uncompSize != null) buf.putLong(uncompSize)
        if (compSize != null) buf.putLong(compSize)
        if (offset != null) buf.putLong(offset)
        return buf.array()
    }

    fun streamFolder(out: OutputStream, folderRoot: File, relativePaths: List<String>) {
        val rootCanonical = folderRoot.canonicalFile
        val entries = mutableListOf<Pair<String, File>>()
        for (rawRel in relativePaths) {
            val rel = rawRel.replace('\\', '/').trimStart('/')
            if (rel.isEmpty()) continue
            val target = File(rootCanonical, rel).canonicalFile
            if (!target.path.startsWith(rootCanonical.path + File.separator)) continue
            if (!target.isFile) continue
            entries.add(rel to target)
        }
        streamEntries(out, entries)
    }

    fun streamEntries(out: OutputStream, inputEntries: List<Pair<String, File>>) {
        val entries = mutableListOf<ZipEntryMeta>()
        val ioBuf = ByteArray(65536)
        var offset = 0L
        var usedZip64 = false

        for ((rawRel, target) in inputEntries) {
            val rel = rawRel.replace('\\', '/').trimStart('/')
            if (rel.isEmpty() || !target.isFile) continue

            val fileSize = target.length()
            val nameBytes = rel.toByteArray(StandardCharsets.UTF_8)
            val (dosTime, dosDate) = toDosTimeDate(target.lastModified())
            val needsZip64Size = fileSize >= U32_MAX
            val needsZip64Offset = offset >= U32_MAX
            if (needsZip64Size || needsZip64Offset) usedZip64 = true

            val versionNeeded = if (needsZip64Size) 45 else 20
            val flags = 0x0008 or 0x0800 // data descriptor + UTF-8
            val localExtra = if (needsZip64Size) {
                buildZip64Extra(fileSize, fileSize, null)
            } else ByteArray(0)

            val lh = ByteBuffer.allocate(30).order(ByteOrder.LITTLE_ENDIAN)
            lh.putInt(0x04034B50)
            lh.putShort(versionNeeded.toShort())
            lh.putShort(flags.toShort())
            lh.putShort(0) // STORE
            lh.putShort(dosTime.toShort())
            lh.putShort(dosDate.toShort())
            lh.putInt(0) // crc in descriptor
            lh.putInt(if (needsZip64Size) -1 else 0)
            lh.putInt(if (needsZip64Size) -1 else 0)
            lh.putShort(nameBytes.size.toShort())
            lh.putShort(localExtra.size.toShort())

            val entryOffset = offset
            out.write(lh.array())
            out.write(nameBytes)
            if (localExtra.isNotEmpty()) out.write(localExtra)
            offset += 30L + nameBytes.size + localExtra.size

            val crc = CRC32()
            var written = 0L
            FileInputStream(target).use { fis ->
                while (true) {
                    val read = fis.read(ioBuf)
                    if (read <= 0) break
                    crc.update(ioBuf, 0, read)
                    out.write(ioBuf, 0, read)
                    written += read
                }
            }
            offset += written

            val dd = if (needsZip64Size) {
                ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN).apply {
                    putInt(0x08074B50)
                    putInt(crc.value.toInt())
                    putLong(written)
                    putLong(written)
                }.array()
            } else {
                ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN).apply {
                    putInt(0x08074B50)
                    putInt(crc.value.toInt())
                    putInt(written.toInt())
                    putInt(written.toInt())
                }.array()
            }
            out.write(dd)
            offset += dd.size

            entries.add(
                ZipEntryMeta(
                    nameBytes = nameBytes,
                    dosTime = dosTime,
                    dosDate = dosDate,
                    crc = crc.value,
                    size = written,
                    offset = entryOffset,
                    flags = flags,
                    versionNeeded = versionNeeded,
                    needsZip64Size = written >= U32_MAX,
                    needsZip64Offset = entryOffset >= U32_MAX
                )
            )
        }

        val cdStartOffset = offset
        var cdSize = 0L
        for (e in entries) {
            val needExtra = e.needsZip64Size || e.needsZip64Offset
            if (needExtra) usedZip64 = true
            val cdExtra = if (needExtra) {
                buildZip64Extra(
                    uncompSize = if (e.needsZip64Size) e.size else null,
                    compSize = if (e.needsZip64Size) e.size else null,
                    offset = if (e.needsZip64Offset) e.offset else null
                )
            } else ByteArray(0)

            val cd = ByteBuffer.allocate(46).order(ByteOrder.LITTLE_ENDIAN)
            cd.putInt(0x02014B50)
            cd.putShort((if (needExtra) 45 else 20).toShort())
            cd.putShort((if (needExtra) 45 else e.versionNeeded).toShort())
            cd.putShort(e.flags.toShort())
            cd.putShort(0) // STORE
            cd.putShort(e.dosTime.toShort())
            cd.putShort(e.dosDate.toShort())
            cd.putInt(e.crc.toInt())
            cd.putInt(if (e.needsZip64Size) -1 else e.size.toInt())
            cd.putInt(if (e.needsZip64Size) -1 else e.size.toInt())
            cd.putShort(e.nameBytes.size.toShort())
            cd.putShort(cdExtra.size.toShort())
            cd.putShort(0)
            cd.putShort(0)
            cd.putShort(0)
            cd.putInt(0)
            cd.putInt(if (e.needsZip64Offset) -1 else e.offset.toInt())
            out.write(cd.array())
            out.write(e.nameBytes)
            if (cdExtra.isNotEmpty()) out.write(cdExtra)
            cdSize += 46L + e.nameBytes.size + cdExtra.size
        }
        offset += cdSize

        val entryCount = entries.size.toLong()
        if (usedZip64 || cdStartOffset >= U32_MAX || cdSize >= U32_MAX || entryCount >= 0xFFFFL) {
            val z64Offset = offset
            val z64 = ByteBuffer.allocate(56).order(ByteOrder.LITTLE_ENDIAN)
            z64.putInt(0x06064B50)
            z64.putLong(44L)
            z64.putShort(45)
            z64.putShort(45)
            z64.putInt(0)
            z64.putInt(0)
            z64.putLong(entryCount)
            z64.putLong(entryCount)
            z64.putLong(cdSize)
            z64.putLong(cdStartOffset)
            out.write(z64.array())

            val loc = ByteBuffer.allocate(20).order(ByteOrder.LITTLE_ENDIAN)
            loc.putInt(0x07064B50)
            loc.putInt(0)
            loc.putLong(z64Offset)
            loc.putInt(1)
            out.write(loc.array())
        }

        val eocd = ByteBuffer.allocate(22).order(ByteOrder.LITTLE_ENDIAN)
        eocd.putInt(0x06054B50)
        eocd.putShort(0)
        eocd.putShort(0)
        eocd.putShort((if (entryCount >= 0xFFFFL) 0xFFFF else entryCount.toInt()).toShort())
        eocd.putShort((if (entryCount >= 0xFFFFL) 0xFFFF else entryCount.toInt()).toShort())
        eocd.putInt(if (cdSize >= U32_MAX) -1 else cdSize.toInt())
        eocd.putInt(if (cdStartOffset >= U32_MAX) -1 else cdStartOffset.toInt())
        eocd.putShort(0)
        out.write(eocd.array())
        out.flush()
    }
}

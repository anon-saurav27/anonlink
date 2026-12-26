import fs from 'node:fs';
import path from 'node:path';

// Precomputed CRC-32 IEEE 802.3 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32Update(crc, buf) {
  let c = crc >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function toDosTimeDate(ms) {
  const d = new Date(ms || Date.now());
  const year = Math.max(1980, d.getFullYear());
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function writeChunk(res, buf) {
  if (res.writableEnded || res.destroyed) return Promise.resolve(false);
  const ok = res.write(buf);
  if (ok) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onDrain = () => { cleanup(); resolve(true); };
    const onClose = () => { cleanup(); resolve(false); };
    const cleanup = () => {
      res.removeListener('drain', onDrain);
      res.removeListener('close', onClose);
      res.removeListener('error', onClose);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onClose);
  });
}

const U32_MAX = 0xffffffffn;

function buildZip64Extra({ uncompSize, compSize, offset } = {}) {
  const parts = [];
  if (uncompSize !== undefined) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(uncompSize), 0);
    parts.push(b);
  }
  if (compSize !== undefined) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(compSize), 0);
    parts.push(b);
  }
  if (offset !== undefined) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(offset), 0);
    parts.push(b);
  }
  if (parts.length === 0) return Buffer.alloc(0);
  const header = Buffer.alloc(4);
  header.writeUInt16LE(0x0001, 0);
  header.writeUInt16LE(parts.length * 8, 2);
  return Buffer.concat([header, ...parts]);
}

function safeAsciiFilename(name) {
  return String(name || 'archive.zip')
    .replace(/[\r\n"\\/:*?<>|]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_');
}

/**
 * Generalized streaming STORE ZIP / ZIP64 writer.
 * entriesList: Array<{ zipPath: string, fullPath: string }>
 */
export async function streamEntriesAsZip(res, entriesList, archiveName) {
  const safeName = archiveName.toLowerCase().endsWith('.zip') ? archiveName : `${archiveName}.zip`;
  const asciiName = safeAsciiFilename(safeName);
  const utf8Encoded = encodeURIComponent(safeName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Encoded}`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const writtenEntries = [];
  let offset = 0n;
  let usedZip64 = false;

  for (const item of entriesList) {
    if (res.destroyed) break;
    const rel = String(item.zipPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || !item.fullPath) continue;

    let stat;
    try {
      stat = await fs.promises.stat(item.fullPath);
      if (!stat.isFile()) continue;
    } catch {
      continue;
    }

    const fileSizeBig = BigInt(stat.size);
    const nameBuf = Buffer.from(rel, 'utf8');
    const { dosTime, dosDate } = toDosTimeDate(stat.mtimeMs);
    const entryNeedsZip64 = fileSizeBig >= U32_MAX;
    const offsetNeedsZip64 = offset >= U32_MAX;
    if (entryNeedsZip64 || offsetNeedsZip64) usedZip64 = true;

    const versionNeeded = entryNeedsZip64 ? 45 : 20;
    const flags = 0x0008 | 0x0800; // data descriptor + UTF-8 filename

    const localExtra = entryNeedsZip64
      ? buildZip64Extra({ uncompSize: fileSizeBig, compSize: fileSizeBig })
      : Buffer.alloc(0);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(versionNeeded, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(entryNeedsZip64 ? 0xffffffff : 0, 18);
    localHeader.writeUInt32LE(entryNeedsZip64 ? 0xffffffff : 0, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(localExtra.length, 28);

    const localHeaderOffset = offset;
    if (!(await writeChunk(res, localHeader))) return;
    if (!(await writeChunk(res, nameBuf))) return;
    if (localExtra.length > 0 && !(await writeChunk(res, localExtra))) return;
    offset += BigInt(localHeader.length + nameBuf.length + localExtra.length);

    let crc = 0xffffffff;
    let written = 0n;
    const stream = fs.createReadStream(item.fullPath, { highWaterMark: 65536 });
    try {
      for await (const chunk of stream) {
        if (res.destroyed) { stream.destroy(); return; }
        crc = crc32Update(crc, chunk);
        written += BigInt(chunk.length);
        if (!(await writeChunk(res, chunk))) { stream.destroy(); return; }
      }
    } catch {
      stream.destroy();
      return;
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    offset += written;

    const dd = entryNeedsZip64 ? Buffer.alloc(24) : Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc, 4);
    if (entryNeedsZip64) {
      dd.writeBigUInt64LE(written, 8);
      dd.writeBigUInt64LE(written, 16);
    } else {
      dd.writeUInt32LE(Number(written), 8);
      dd.writeUInt32LE(Number(written), 12);
    }
    if (!(await writeChunk(res, dd))) return;
    offset += BigInt(dd.length);

    writtenEntries.push({
      nameBuf, dosTime, dosDate, crc, size: written, offset: localHeaderOffset,
      flags, versionNeeded, entryNeedsZip64, offsetNeedsZip64,
    });
  }

  const cdStartOffset = offset;
  let cdSize = 0n;

  for (const e of writtenEntries) {
    const needUncomp64 = e.size >= U32_MAX;
    const needComp64 = e.size >= U32_MAX;
    const needOffset64 = e.offset >= U32_MAX;
    const needExtra = needUncomp64 || needComp64 || needOffset64;
    if (needExtra) usedZip64 = true;

    const cdExtra = needExtra
      ? buildZip64Extra({
          uncompSize: needUncomp64 ? e.size : undefined,
          compSize: needComp64 ? e.size : undefined,
          offset: needOffset64 ? e.offset : undefined,
        })
      : Buffer.alloc(0);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(needExtra ? 45 : 20, 4);
    cdHeader.writeUInt16LE(needExtra ? 45 : e.versionNeeded, 6);
    cdHeader.writeUInt16LE(e.flags, 8);
    cdHeader.writeUInt16LE(0, 10);
    cdHeader.writeUInt16LE(e.dosTime, 12);
    cdHeader.writeUInt16LE(e.dosDate, 14);
    cdHeader.writeUInt32LE(e.crc, 16);
    cdHeader.writeUInt32LE(needComp64 ? 0xffffffff : Number(e.size), 20);
    cdHeader.writeUInt32LE(needUncomp64 ? 0xffffffff : Number(e.size), 24);
    cdHeader.writeUInt16LE(e.nameBuf.length, 28);
    cdHeader.writeUInt16LE(cdExtra.length, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(needOffset64 ? 0xffffffff : Number(e.offset), 42);

    if (!(await writeChunk(res, cdHeader))) return;
    if (!(await writeChunk(res, e.nameBuf))) return;
    if (cdExtra.length > 0 && !(await writeChunk(res, cdExtra))) return;
    cdSize += BigInt(cdHeader.length + e.nameBuf.length + cdExtra.length);
  }

  offset += cdSize;
  const entryCountBig = BigInt(writtenEntries.length);

  if (usedZip64 || cdStartOffset >= U32_MAX || cdSize >= U32_MAX || entryCountBig >= 0xffffn) {
    const zip64EocdOffset = offset;
    const z64eocd = Buffer.alloc(56);
    z64eocd.writeUInt32LE(0x06064b50, 0);
    z64eocd.writeBigUInt64LE(44n, 4);
    z64eocd.writeUInt16LE(45, 12);
    z64eocd.writeUInt16LE(45, 14);
    z64eocd.writeUInt32LE(0, 16);
    z64eocd.writeUInt32LE(0, 20);
    z64eocd.writeBigUInt64LE(entryCountBig, 24);
    z64eocd.writeBigUInt64LE(entryCountBig, 32);
    z64eocd.writeBigUInt64LE(cdSize, 40);
    z64eocd.writeBigUInt64LE(cdStartOffset, 48);
    if (!(await writeChunk(res, z64eocd))) return;

    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeUInt32LE(0, 4);
    locator.writeBigUInt64LE(zip64EocdOffset, 8);
    locator.writeUInt32LE(1, 16);
    if (!(await writeChunk(res, locator))) return;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entryCountBig >= 0xffffn ? 0xffff : Number(entryCountBig), 8);
  eocd.writeUInt16LE(entryCountBig >= 0xffffn ? 0xffff : Number(entryCountBig), 10);
  eocd.writeUInt32LE(cdSize >= U32_MAX ? 0xffffffff : Number(cdSize), 12);
  eocd.writeUInt32LE(cdStartOffset >= U32_MAX ? 0xffffffff : Number(cdStartOffset), 16);
  eocd.writeUInt16LE(0, 20);
  await writeChunk(res, eocd);

  if (!res.writableEnded) res.end();
}

export async function streamFolderAsZip(res, folderRootDir, filesList, archiveName) {
  const resolvedRoot = path.resolve(folderRootDir);
  const entries = [];
  for (const fileInfo of filesList) {
    const rel = String(fileInfo.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel) continue;
    const fullPath = path.resolve(resolvedRoot, rel);
    if (!fullPath.startsWith(resolvedRoot + path.sep)) continue;
    entries.push({ zipPath: rel, fullPath });
  }
  return streamEntriesAsZip(res, entries, archiveName);
}

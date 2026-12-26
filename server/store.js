import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg', 'heic', 'heif', 'ico']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', '3gp', 'flv', 'wmv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'wma', 'amr']);

const SUBFOLDERS = ['chats', 'notes', 'images', 'videos', 'audio', 'files', 'folders'];

const EXT_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  heic: 'image/heic', heif: 'image/heif', ico: 'image/x-icon',
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime',
  avi: 'video/x-msvideo', m4v: 'video/mp4', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/opus',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8', csv: 'text/csv; charset=utf-8',
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  xml: 'application/xml; charset=utf-8', zip: 'application/zip',
  apk: 'application/vnd.android.package-archive',
};

export function getLocalDateKey(ms = Date.now()) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function sanitizeName(name) {
  const base = String(name || 'file')
    .replace(/\0/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+$/, 'file')
    .trim();
  const cleaned = base.replace(/\s+/g, ' ').slice(0, 140);
  return cleaned || 'file';
}

export function sanitizeRelativePath(relPath) {
  if (!relPath || typeof relPath !== 'string') return '';
  if (relPath.includes('\0')) return '';
  const normalized = relPath.replace(/\\/g, '/').replace(/^[a-zA-Z]:/, '').replace(/^\/+/, '');
  const parts = normalized.split('/').filter((p) => p.length > 0 && p !== '.');
  if (parts.length === 0) return '';
  const safeParts = [];
  for (const part of parts) {
    if (part === '..') return '';
    safeParts.push(sanitizeName(part));
  }
  return safeParts.join('/');
}

export function getExt(fileName) {
  const idx = String(fileName || '').lastIndexOf('.');
  if (idx < 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

export function guessMime(fileName, providedMime) {
  const ext = getExt(fileName);
  if (providedMime && providedMime !== 'application/octet-stream' && providedMime.includes('/')) {
    return providedMime;
  }
  return EXT_MIME[ext] || providedMime || 'application/octet-stream';
}

export function classifyKind(fileName, mimeType) {
  const m = String(mimeType || '').toLowerCase();
  const ext = getExt(fileName);
  if (m.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (m.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  if (m.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
  return 'file';
}

function subfolderForKind(kind) {
  if (kind === 'image') return 'images';
  if (kind === 'video') return 'videos';
  if (kind === 'audio') return 'audio';
  if (kind === 'folder') return 'folders';
  if (kind === 'note') return 'notes';
  if (kind === 'chat') return 'chats';
  return 'files';
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(`anonlink-group:${password}`).digest('hex');
}

function signToken(secret, deviceId) {
  return crypto.createHmac('sha256', secret).update(String(deviceId)).digest('hex');
}

function safeEqualHex(a, b) {
  try {
    const ba = Buffer.from(String(a || ''), 'hex');
    const bb = Buffer.from(String(b || ''), 'hex');
    if (ba.length === 0 || ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function createStore(dataDir) {
  const resolvedDataDir = path.resolve(dataDir);
  const tmpDir = path.join(resolvedDataDir, '.tmp');
  const thumbsDir = path.join(resolvedDataDir, '.thumbs');
  const indexPath = path.join(resolvedDataDir, 'index.json');
  const indexTmpPath = path.join(resolvedDataDir, 'index.json.tmp');

  // Ensure the single root folder + all categorized subfolders exist
  fs.mkdirSync(resolvedDataDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(thumbsDir, { recursive: true });
  for (const sub of SUBFOLDERS) {
    fs.mkdirSync(path.join(resolvedDataDir, sub), { recursive: true });
  }

  // Clean stale temp upload files older than 24h on startup
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(tmpDir)) {
      const p = path.join(tmpDir, entry);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {}
    }
  } catch {}

  const defaultGroupName = `${os.hostname()} Group`;
  let state = {
    version: 2,
    groupName: defaultGroupName,
    passwordHash: null,
    authSecret: crypto.randomBytes(32).toString('hex'),
    kickedDeviceIds: [],
    items: [],
  };

  if (fs.existsSync(indexPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (raw && Array.isArray(raw.items)) {
        state = {
          version: 2,
          groupName: String(raw.groupName || defaultGroupName).slice(0, 80),
          passwordHash: raw.passwordHash || raw.pinHash || null,
          authSecret: raw.authSecret || crypto.randomBytes(32).toString('hex'),
          kickedDeviceIds: Array.isArray(raw.kickedDeviceIds) ? raw.kickedDeviceIds : [],
          items: raw.items,
        };
      }
    } catch (err) {
      console.warn('[AnonLink] Failed to read index.json, starting fresh:', err?.message);
    }
  }

  let persistQueue = Promise.resolve();
  function persist() {
    persistQueue = persistQueue.then(() => {
      const payload = JSON.stringify(state, null, 2);
      return fs.promises.writeFile(indexTmpPath, payload, 'utf8')
        .then(() => fs.promises.rename(indexTmpPath, indexPath));
    }).catch((err) => {
      console.error('[AnonLink] Persist failed:', err);
    });
    return persistQueue;
  }

  function resolveSafePath(relPath) {
    if (!relPath) return null;
    const cleaned = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
    const full = path.resolve(resolvedDataDir, cleaned);
    if (!full.startsWith(resolvedDataDir + path.sep)) return null;
    return full;
  }

  // Mirror daily chat logs into AnonLink-Data/chats/YYYY-MM-DD.{json,txt}
  async function writeDailyChatLog(dateKey) {
    const chatsDir = path.join(resolvedDataDir, 'chats');
    await fs.promises.mkdir(chatsDir, { recursive: true });
    const dayChats = state.items
      .filter((i) => i.kind === 'chat' && i.dateKey === dateKey)
      .sort((a, b) => a.createdAt - b.createdAt);
    const jsonPath = path.join(chatsDir, `${dateKey}.json`);
    const txtPath = path.join(chatsDir, `${dateKey}.txt`);
    if (dayChats.length === 0) {
      try { await fs.promises.unlink(jsonPath); } catch {}
      try { await fs.promises.unlink(txtPath); } catch {}
      return;
    }
    await fs.promises.writeFile(jsonPath, JSON.stringify(dayChats, null, 2), 'utf8');
    const lines = dayChats.map((c) => {
      const t = new Date(c.createdAt).toLocaleTimeString('en-US', { hour12: false });
      return `[${t}] ${c.deviceName}: ${c.text}`;
    });
    await fs.promises.writeFile(txtPath, lines.join('\n') + '\n', 'utf8');
  }

  // Mirror each note into AnonLink-Data/notes/YYYY-MM-DD/<id8>_<safeTitle>.md
  async function writeNoteFile(item) {
    const titleSlug = sanitizeName(item.title || 'note').slice(0, 60);
    const relPath = path.posix.join('notes', item.dateKey, `${item.id.slice(0, 8)}_${titleSlug}.md`);
    if (item.storageRelPath && item.storageRelPath !== relPath) {
      const oldFull = resolveSafePath(item.storageRelPath);
      if (oldFull) try { await fs.promises.unlink(oldFull); } catch {}
    }
    const full = resolveSafePath(relPath);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    const header = item.title ? `# ${item.title}\n\n` : '';
    const meta = `> Saved by ${item.deviceName} on ${item.dateKey}\n\n`;
    await fs.promises.writeFile(full, `${header}${meta}${item.text || ''}\n`, 'utf8');
    item.storageRelPath = relPath;
  }

  function computeStorageBytes() {
    let total = 0;
    for (const item of state.items) {
      if (item.kind === 'folder') {
        total += Number(item.uploadedSize || item.totalSize || 0);
      } else if (item.kind === 'chat') {
        total += Buffer.byteLength(item.text || '', 'utf8');
      } else if (item.kind === 'note') {
        total += Buffer.byteLength(`${item.title || ''}\n${item.text || ''}`, 'utf8');
      } else if (item.size) {
        total += Number(item.size || 0);
      }
    }
    return total;
  }

  function getSubfolderStats() {
    const stats = {};
    for (const sub of SUBFOLDERS) stats[sub] = { count: 0, bytes: 0 };
    for (const item of state.items) {
      const key = subfolderForKind(item.kind);
      if (!stats[key]) continue;
      stats[key].count += 1;
      if (item.kind === 'folder') {
        stats[key].bytes += Number(item.uploadedSize || item.totalSize || 0);
      } else if (item.kind === 'chat') {
        stats[key].bytes += Buffer.byteLength(item.text || '', 'utf8');
      } else if (item.kind === 'note') {
        stats[key].bytes += Buffer.byteLength(`${item.title || ''}\n${item.text || ''}`, 'utf8');
      } else {
        stats[key].bytes += Number(item.size || 0);
      }
    }
    return stats;
  }

  // Group auth & server config
  function getGroupName() {
    return state.groupName || defaultGroupName;
  }

  function isPasswordRequired() {
    return Boolean(state.passwordHash);
  }

  function verifyPassword(password) {
    if (!state.passwordHash) return true;
    if (typeof password !== 'string' || !password) return false;
    return hashPassword(password) === state.passwordHash;
  }

  function issueClientToken(deviceId) {
    const safeId = String(deviceId || crypto.randomUUID()).replace(/\./g, '_');
    const sig = signToken(state.authSecret, safeId);
    return `${safeId}.${sig}`;
  }

  function verifyClientToken(token) {
    if (!token || typeof token !== 'string') return null;
    const dot = token.lastIndexOf('.');
    if (dot <= 0) return null;
    const deviceId = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = signToken(state.authSecret, deviceId);
    if (!safeEqualHex(sig, expected)) return null;
    if (state.kickedDeviceIds.includes(deviceId)) return null;
    return deviceId;
  }

  async function setGroupConfig({ groupName, newPassword, clearPassword }) {
    let passwordChanged = false;
    if (typeof groupName === 'string' && groupName.trim()) {
      state.groupName = groupName.trim().slice(0, 80);
    }
    if (clearPassword) {
      passwordChanged = Boolean(state.passwordHash);
      state.passwordHash = null;
      state.authSecret = crypto.randomBytes(32).toString('hex');
      state.kickedDeviceIds = [];
    } else if (typeof newPassword === 'string' && newPassword.trim().length > 0) {
      state.passwordHash = hashPassword(newPassword.trim());
      state.authSecret = crypto.randomBytes(32).toString('hex');
      state.kickedDeviceIds = [];
      passwordChanged = true;
    }
    await persist();
    return {
      groupName: state.groupName,
      passwordRequired: isPasswordRequired(),
      passwordChanged,
    };
  }

  async function kickDevice(deviceId) {
    const id = String(deviceId || '').trim();
    if (!id) return false;
    if (!state.kickedDeviceIds.includes(id)) {
      state.kickedDeviceIds.push(id);
      await persist();
    }
    return true;
  }

  async function unkickDevice(deviceId) {
    const id = String(deviceId || '').trim();
    if (!id) return;
    const before = state.kickedDeviceIds.length;
    state.kickedDeviceIds = state.kickedDeviceIds.filter((x) => x !== id);
    if (state.kickedDeviceIds.length !== before) await persist();
  }

  function getItemById(id) {
    return state.items.find((i) => i.id === id) || null;
  }

  function listItems({ date, type, q, pinned } = {}) {
    const query = String(q || '').trim().toLowerCase();
    const wantPinned = pinned === '1' || pinned === 'true';

    const dateMap = new Map();
    for (const item of state.items) {
      dateMap.set(item.dateKey, (dateMap.get(item.dateKey) || 0) + 1);
    }
    const dates = [...dateMap.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([d, count]) => ({ date: d, count }));

    let items = state.items.filter((item) => {
      if (date && item.dateKey !== date) return false;
      if (wantPinned && !item.pinned) return false;
      if (type && type !== 'all') {
        if (type === 'media') {
          if (item.kind !== 'image' && item.kind !== 'video' && item.kind !== 'audio') return false;
        } else if (type === 'files') {
          if (item.kind !== 'file' && item.kind !== 'folder') return false;
        } else if (item.kind !== type) {
          return false;
        }
      }
      if (query) {
        const hay = [
          item.text,
          item.title,
          item.caption,
          item.fileName,
          item.folderName,
          item.deviceName,
          item.dateKey,
        ].filter(Boolean).join(' ').toLowerCase();
        const inFolder = item.kind === 'folder' && Array.isArray(item.files)
          ? item.files.some((f) => String(f.relativePath || '').toLowerCase().includes(query))
          : false;
        if (!hay.includes(query) && !inFolder) return false;
      }
      return true;
    });

    items = [...items].sort((a, b) => a.createdAt - b.createdAt);

    return {
      items,
      dates,
      storageBytes: computeStorageBytes(),
      subfolders: getSubfolderStats(),
      totalCount: state.items.length,
    };
  }

  async function addChatOrNote({ kind = 'chat', title = '', text = '', deviceName = 'Device', replyToId = null, senderRole = 'client' }) {
    const now = Date.now();
    const item = {
      id: crypto.randomUUID(),
      kind: kind === 'note' ? 'note' : 'chat',
      dateKey: getLocalDateKey(now),
      createdAt: now,
      updatedAt: now,
      deviceName: String(deviceName || 'Device').slice(0, 60),
      senderRole,
      pinned: false,
      replyToId: replyToId || null,
      text: String(text || ''),
    };
    if (item.kind === 'note') {
      item.title = String(title || '').slice(0, 160);
      await writeNoteFile(item);
    }
    state.items.push(item);
    if (item.kind === 'chat') {
      await writeDailyChatLog(item.dateKey);
    }
    await persist();
    return item;
  }

  async function updateItem(id, patch) {
    const item = getItemById(id);
    if (!item) return null;
    if (typeof patch.title === 'string') item.title = patch.title.slice(0, 160);
    if (typeof patch.text === 'string') item.text = patch.text;
    if (typeof patch.caption === 'string') item.caption = patch.caption;
    if (typeof patch.pinned === 'boolean') item.pinned = patch.pinned;
    item.updatedAt = Date.now();
    if (item.kind === 'note') await writeNoteFile(item);
    if (item.kind === 'chat') await writeDailyChatLog(item.dateKey);
    await persist();
    return item;
  }

  async function deleteItem(id) {
    const idx = state.items.findIndex((i) => i.id === id);
    if (idx < 0) return false;
    const [removed] = state.items.splice(idx, 1);

    if (removed.kind === 'folder' && removed.folderRelPath) {
      const targetDir = resolveSafePath(removed.folderRelPath);
      if (targetDir && targetDir.startsWith(resolvedDataDir + path.sep)) {
        try { await fs.promises.rm(targetDir, { recursive: true, force: true }); } catch {}
      }
    } else if (removed.storageRelPath) {
      const targetFile = resolveSafePath(removed.storageRelPath);
      if (targetFile && targetFile.startsWith(resolvedDataDir + path.sep)) {
        try { await fs.promises.unlink(targetFile); } catch {}
      }
    }
    if (removed.kind === 'chat') {
      await writeDailyChatLog(removed.dateKey);
    }
    try { await fs.promises.unlink(path.join(thumbsDir, `${removed.id}.jpg`)); } catch {}
    await persist();
    return true;
  }

  async function deleteItemsBatch(ids) {
    const deletedIds = [];
    for (const rawId of ids || []) {
      const id = String(rawId || '');
      if (!id) continue;
      if (await deleteItem(id)) deletedIds.push(id);
    }
    return deletedIds;
  }

  function getThumbPath(id) {
    const safe = sanitizeName(String(id || ''));
    const full = path.resolve(thumbsDir, `${safe}.jpg`);
    if (!full.startsWith(thumbsDir + path.sep)) return null;
    return full;
  }

  function hasThumb(id) {
    const p = getThumbPath(id);
    return Boolean(p && fs.existsSync(p));
  }

  async function saveThumb(id, buffer) {
    const item = getItemById(id);
    if (!item) return false;
    if (!buffer || buffer.length === 0 || buffer.length > 512 * 1024) return false;
    const p = getThumbPath(id);
    if (!p) return false;
    await fs.promises.writeFile(p, buffer);
    item.hasThumb = true;
    await persist();
    return true;
  }

  async function initFolder({ folderName, totalFiles = 0, totalSize = 0, deviceName = 'Device', caption = '', senderRole = 'client' }) {
    const now = Date.now();
    const id = crypto.randomUUID();
    const dateKey = getLocalDateKey(now);
    const safeFolder = sanitizeName(folderName || 'Folder');
    const folderRelPath = path.posix.join('folders', dateKey, `${id.slice(0, 8)}_${safeFolder}`);
    const fullDir = resolveSafePath(folderRelPath);
    fs.mkdirSync(fullDir, { recursive: true });

    const item = {
      id,
      kind: 'folder',
      dateKey,
      createdAt: now,
      updatedAt: now,
      deviceName: String(deviceName || 'Device').slice(0, 60),
      senderRole,
      pinned: false,
      folderName: String(folderName || 'Folder').slice(0, 140),
      status: 'uploading',
      totalFiles: Number(totalFiles || 0),
      totalSize: Number(totalSize || 0),
      uploadedFiles: 0,
      uploadedSize: 0,
      folderRelPath,
      caption: String(caption || ''),
      files: [],
    };
    state.items.push(item);
    await persist();
    return item;
  }

  async function completeFolder(folderId) {
    const item = getItemById(folderId);
    if (!item || item.kind !== 'folder') return null;
    item.status = 'ready';
    item.uploadedFiles = item.files.length;
    item.uploadedSize = item.files.reduce((acc, f) => acc + Number(f.size || 0), 0);
    item.totalFiles = item.uploadedFiles;
    item.totalSize = item.uploadedSize;
    item.updatedAt = Date.now();
    await persist();
    return item;
  }

  const uploads = new Map();

  function createUploadSession({ fileName, fileSize, mimeType, deviceName, relativePath, folderId, caption, senderRole = 'client', fingerprint = '' }) {
    const isResumable = Boolean(!folderId && fingerprint && typeof fingerprint === 'string');
    const uploadId = isResumable
      ? `fp_${crypto.createHash('sha256').update(fingerprint).digest('hex').slice(0, 24)}`
      : crypto.randomUUID();
    const tmpPath = path.join(tmpDir, `${uploadId}.part`);
    const metaPath = path.join(tmpDir, `${uploadId}.meta.json`);
    const expectedSize = Number(fileSize || 0);

    let receivedBytes = 0;
    let resumed = false;

    if (isResumable && fs.existsSync(tmpPath) && fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const st = fs.statSync(tmpPath);
        if (
          meta.fileName === String(fileName || 'file') &&
          Number(meta.fileSize) === expectedSize &&
          st.size > 0 &&
          st.size <= expectedSize
        ) {
          receivedBytes = st.size;
          resumed = true;
        }
      } catch {}
    }

    if (!resumed) {
      fs.closeSync(fs.openSync(tmpPath, 'w'));
    }

    const session = {
      uploadId,
      tmpPath,
      metaPath,
      fileName: String(fileName || 'file'),
      fileSize: expectedSize,
      mimeType: guessMime(fileName, mimeType),
      deviceName: String(deviceName || 'Device').slice(0, 60),
      senderRole,
      relativePath: relativePath ? sanitizeRelativePath(relativePath) : '',
      folderId: folderId || null,
      caption: String(caption || ''),
      fingerprint: isResumable ? fingerprint : '',
      receivedBytes,
      resumed,
      createdAt: Date.now(),
    };
    try {
      fs.writeFileSync(metaPath, JSON.stringify({
        fileName: session.fileName,
        fileSize: session.fileSize,
        mimeType: session.mimeType,
        deviceName: session.deviceName,
        senderRole: session.senderRole,
        fingerprint: session.fingerprint,
      }), 'utf8');
    } catch {}
    uploads.set(uploadId, session);
    return session;
  }

  function getUploadSession(uploadId) {
    const existing = uploads.get(uploadId);
    if (existing) return existing;
    // Recover resumable upload session after server restart
    const tmpPath = path.join(tmpDir, `${uploadId}.part`);
    const metaPath = path.join(tmpDir, `${uploadId}.meta.json`);
    if (fs.existsSync(tmpPath) && fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const st = fs.statSync(tmpPath);
        const recovered = {
          uploadId,
          tmpPath,
          metaPath,
          fileName: meta.fileName || 'file',
          fileSize: Number(meta.fileSize || 0),
          mimeType: meta.mimeType || 'application/octet-stream',
          deviceName: meta.deviceName || 'Device',
          senderRole: meta.senderRole || 'client',
          relativePath: '',
          folderId: null,
          caption: '',
          fingerprint: meta.fingerprint || '',
          receivedBytes: st.size,
          resumed: true,
          createdAt: Date.now(),
        };
        uploads.set(uploadId, recovered);
        return recovered;
      } catch {}
    }
    return null;
  }

  async function cancelUpload(uploadId) {
    const session = getUploadSession(uploadId);
    if (!session) return false;
    uploads.delete(uploadId);
    try { await fs.promises.unlink(session.tmpPath); } catch {}
    try { await fs.promises.unlink(session.metaPath); } catch {}
    return true;
  }

  async function moveFile(src, dest) {
    try {
      await fs.promises.rename(src, dest);
    } catch (err) {
      if (err && err.code === 'EXDEV') {
        await fs.promises.copyFile(src, dest);
        await fs.promises.unlink(src);
      } else {
        throw err;
      }
    }
  }

  async function finalizeUpload(uploadId) {
    const session = getUploadSession(uploadId);
    if (!session) return null;
    uploads.delete(uploadId);
    try { await fs.promises.unlink(session.metaPath); } catch {}

    let stat;
    try {
      stat = await fs.promises.stat(session.tmpPath);
    } catch {
      return null;
    }
    const actualSize = stat.size;
    const now = Date.now();

    if (session.folderId) {
      const folderItem = getItemById(session.folderId);
      if (!folderItem || folderItem.kind !== 'folder') {
        try { await fs.promises.unlink(session.tmpPath); } catch {}
        return null;
      }
      const rel = session.relativePath || sanitizeName(session.fileName);
      const storageRelPath = path.posix.join(folderItem.folderRelPath, rel);
      const destPath = resolveSafePath(storageRelPath);
      if (!destPath || !destPath.startsWith(resolveSafePath(folderItem.folderRelPath) + path.sep)) {
        try { await fs.promises.unlink(session.tmpPath); } catch {}
        throw new Error('Invalid folder file path');
      }
      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      await moveFile(session.tmpPath, destPath);

      const fileEntry = {
        relativePath: rel,
        size: actualSize,
        mimeType: session.mimeType,
        storageRelPath,
      };
      const existingIdx = folderItem.files.findIndex((f) => f.relativePath === rel);
      if (existingIdx >= 0) folderItem.files[existingIdx] = fileEntry;
      else folderItem.files.push(fileEntry);

      folderItem.uploadedFiles = folderItem.files.length;
      folderItem.uploadedSize = folderItem.files.reduce((acc, f) => acc + Number(f.size || 0), 0);
      folderItem.updatedAt = now;
      await persist();
      return { item: folderItem, isFolderUpdate: true };
    }

    const id = crypto.randomUUID();
    const dateKey = getLocalDateKey(now);
    const safeName = sanitizeName(session.fileName);
    const kind = classifyKind(session.fileName, session.mimeType);
    const categoryDir = subfolderForKind(kind); // images | videos | audio | files
    const storageRelPath = path.posix.join(categoryDir, dateKey, `${id.slice(0, 8)}_${safeName}`);
    const destPath = resolveSafePath(storageRelPath);
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    await moveFile(session.tmpPath, destPath);

    const item = {
      id,
      kind,
      dateKey,
      createdAt: now,
      updatedAt: now,
      deviceName: session.deviceName,
      senderRole: session.senderRole,
      pinned: false,
      fileName: session.fileName,
      mimeType: session.mimeType,
      size: actualSize,
      storageRelPath,
      caption: session.caption,
    };
    state.items.push(item);
    await persist();
    return { item, isFolderUpdate: false };
  }

  return {
    dataDir: resolvedDataDir,
    subfoldersList: SUBFOLDERS,
    getGroupName,
    isPasswordRequired,
    verifyPassword,
    issueClientToken,
    verifyClientToken,
    setGroupConfig,
    kickDevice,
    unkickDevice,
    getItemById,
    listItems,
    addChatOrNote,
    updateItem,
    deleteItem,
    deleteItemsBatch,
    getThumbPath,
    hasThumb,
    saveThumb,
    initFolder,
    completeFolder,
    createUploadSession,
    getUploadSession,
    cancelUpload,
    finalizeUpload,
    resolveSafePath,
    computeStorageBytes,
    getSubfolderStats,
    getItemCount: () => state.items.length,
  };
}

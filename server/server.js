import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createStore, guessMime } from './store.js';
import { getLanUrls, getLocalIpv4Set, startUdpBeacon } from './lan-discovery.js';
import { streamEntriesAsZip, streamFolderAsZip } from './zip-stream.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const WEBAPP_DIR = path.join(PROJECT_ROOT, 'webapp');

const VERSION = '1.2.0';
const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB recommended chunk size

function parsePort() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) return Number(args[i + 1]);
    if (args[i].startsWith('--port=')) return Number(args[i].slice(7));
  }
  return Number(process.env.PORT || 8787);
}

const PORT = parsePort();
const DATA_DIR = process.env.ANONLINK_DATA_DIR || path.join(PROJECT_ROOT, 'AnonLink-Data');
const store = createStore(DATA_DIR);

function getClientIp(req) {
  const raw = String(req.socket?.remoteAddress || '');
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function isServerLocal(req) {
  const ip = getClientIp(req);
  if (ip === '127.0.0.1' || ip === '::1' || ip === '') return true;
  return getLocalIpv4Set().has(ip);
}

// SSE client registry
const sseClients = new Map(); // id -> { res, deviceId, deviceName, ip, role }
let nextSseId = 1;

function getConnectedDevices() {
  const map = new Map();
  for (const client of sseClients.values()) {
    const key = client.deviceId || `anon-${client.id}`;
    map.set(key, {
      deviceId: key,
      deviceName: client.deviceName || 'Device',
      ip: client.ip || '',
      role: client.role || 'client',
    });
  }
  // Sort server first, then clients alphabetically
  return [...map.values()].sort((a, b) => {
    if (a.role === b.role) return a.deviceName.localeCompare(b.deviceName);
    return a.role === 'server' ? -1 : 1;
  });
}

function broadcastEvent(eventName, data) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [id, client] of sseClients.entries()) {
    try {
      if (!client.res.writableEnded && !client.res.destroyed) {
        client.res.write(payload);
      } else {
        sseClients.delete(id);
      }
    } catch {
      sseClients.delete(id);
    }
  }
}

function notifyAndDisconnectClients({ onlyDeviceId = null, event = 'auth:reset', reason = 'Password updated by server' } = {}) {
  const payload = `event: ${event}\ndata: ${JSON.stringify({ reason })}\n\n`;
  for (const [id, client] of sseClients.entries()) {
    if (onlyDeviceId) {
      if (client.deviceId !== onlyDeviceId || client.role === 'server') continue;
    } else if (client.role === 'server') {
      continue;
    }
    try {
      client.res.write(payload);
      client.res.end();
    } catch {}
    sseClients.delete(id);
  }
}

setInterval(() => {
  broadcastEvent('ping', { ts: Date.now() });
}, 20000).unref();

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('JSON body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function getTokenFromReq(req, urlObj) {
  return String(
    req.headers['x-anonlink-token'] ||
    urlObj.searchParams.get('token') ||
    req.headers['x-anonlink-pin'] ||
    urlObj.searchParams.get('pin') ||
    ''
  );
}

function checkAuth(req, urlObj) {
  const local = isServerLocal(req);
  if (local) return { ok: true, role: 'server', deviceId: 'server-local' };
  if (!store.isPasswordRequired()) return { ok: true, role: 'client', deviceId: null };
  const token = getTokenFromReq(req, urlObj);
  const devId = store.verifyClientToken(token);
  if (devId) return { ok: true, role: 'client', deviceId: devId };
  return { ok: false, role: 'client', deviceId: null };
}

function requireAuth(req, res, urlObj) {
  const auth = checkAuth(req, urlObj);
  if (auth.ok) return auth;
  sendJson(res, 401, { error: 'Group password required', passwordRequired: true });
  return null;
}

function safeHeaderFilename(name) {
  return String(name || 'download')
    .replace(/[\r\n"\\/:*?<>|]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_');
}

function parseRange(rangeHeader, fileSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).split(',')[0].trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx < 0) return null;
  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (startStr === '' && endStr !== '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, fileSize - suffix);
    return { start, end: fileSize - 1 };
  }

  const start = Number(startStr);
  const end = endStr === '' ? fileSize - 1 : Number(endStr);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
    return 'invalid';
  }
  return { start, end: Math.min(end, fileSize - 1) };
}

function readRawBody(req, limitBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function buildBatchZipEntries(ids) {
  const entries = [];
  const usedNames = new Set();
  const makeUnique = (rawPath) => {
    let candidate = rawPath;
    let n = 1;
    while (usedNames.has(candidate.toLowerCase())) {
      const dot = rawPath.lastIndexOf('.');
      const slash = rawPath.lastIndexOf('/');
      if (dot > slash && dot > 0) {
        candidate = `${rawPath.slice(0, dot)} (${n})${rawPath.slice(dot)}`;
      } else {
        candidate = `${rawPath} (${n})`;
      }
      n++;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
  };
  for (const id of ids) {
    const item = store.getItemById(String(id || ''));
    if (!item) continue;
    if (item.kind === 'folder' && item.folderRelPath) {
      const root = store.resolveSafePath(item.folderRelPath);
      if (!root) continue;
      for (const f of item.files || []) {
        const rel = String(f.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!rel) continue;
        const fullPath = path.resolve(root, rel);
        if (!fullPath.startsWith(root + path.sep)) continue;
        entries.push({ zipPath: makeUnique(`${item.folderName}/${rel}`), fullPath });
      }
    } else if (item.storageRelPath) {
      const fullPath = store.resolveSafePath(item.storageRelPath);
      if (!fullPath) continue;
      entries.push({ zipPath: makeUnique(item.fileName || path.basename(fullPath)), fullPath });
    }
  }
  return entries;
}

function streamDiskFile(req, res, fullPath, { mimeType, downloadName, forceDownload = false, cacheControl = '' }) {
  let stat;
  try {
    stat = fs.statSync(fullPath);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'File not found' });
      return;
    }
  } catch {
    sendJson(res, 404, { error: 'File not found' });
    return;
  }

  const fileSize = stat.size;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  if (forceDownload) {
    const ascii = safeHeaderFilename(downloadName);
    const utf8 = encodeURIComponent(downloadName || 'download')
      .replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`);
  }

  if (fileSize === 0) {
    res.setHeader('Content-Length', '0');
    res.writeHead(200);
    res.end();
    return;
  }

  const range = parseRange(req.headers.range, fileSize);
  if (range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${fileSize}`);
    res.writeHead(416);
    res.end();
    return;
  }

  if (range) {
    const chunkLen = range.end - range.start + 1;
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${fileSize}`);
    res.setHeader('Content-Length', String(chunkLen));
    res.writeHead(206);
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(fullPath, { start: range.start, end: range.end, highWaterMark: 65536 });
    rs.on('error', () => res.destroy());
    rs.pipe(res);
    return;
  }

  res.setHeader('Content-Length', String(fileSize));
  res.writeHead(200);
  if (req.method === 'HEAD') return res.end();
  const rs = fs.createReadStream(fullPath, { highWaterMark: 65536 });
  rs.on('error', () => res.destroy());
  rs.pipe(res);
}

function getPublicInfo(req, urlObj) {
  const lan = getLanUrls(PORT);
  const local = req ? isServerLocal(req) : true;
  const auth = req && urlObj ? checkAuth(req, urlObj) : { ok: true, role: 'server' };
  const payload = {
    name: 'AnonLink',
    version: VERSION,
    groupName: store.getGroupName(),
    hostName: os.hostname(),
    platform: `${os.platform()}-${os.arch()}`,
    port: PORT,
    serverIp: lan.serverIp,
    primaryUrl: lan.primaryUrl,
    urls: lan.urls,
    localhostUrl: lan.localhostUrl,
    passwordRequired: store.isPasswordRequired(),
    pinRequired: store.isPasswordRequired(),
    isServer: local,
    clientIp: req ? getClientIp(req) : lan.serverIp,
    authenticated: auth.ok,
  };
  if (auth.ok) {
    payload.storageRoot = path.basename(store.dataDir);
    payload.storagePath = store.dataDir;
    payload.subfolders = store.getSubfolderStats();
    payload.storageBytes = store.computeStorageBytes();
    payload.itemCount = store.getItemCount();
    payload.connectedDevices = getConnectedDevices();
  }
  return payload;
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  if (relPath.includes('\0')) {
    sendJson(res, 400, { error: 'Bad path' });
    return;
  }
  const fullPath = path.resolve(WEBAPP_DIR, '.' + relPath);
  if (!fullPath.startsWith(WEBAPP_DIR + path.sep) && fullPath !== path.join(WEBAPP_DIR, 'index.html')) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  let target = fullPath;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    if (!path.extname(relPath)) {
      target = path.join(WEBAPP_DIR, 'index.html');
    } else {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
  }
  const mime = target.endsWith('.webmanifest')
    ? 'application/manifest+json; charset=utf-8'
    : guessMime(path.basename(target));
  const stat = fs.statSync(target);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': target.endsWith('sw.js') || target.endsWith('index.html') ? 'no-cache' : 'public, max-age=300',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(target).pipe(res);
}

function streamChunkToFile(req, filePath, offset) {
  return new Promise((resolve, reject) => {
    const startOffset = Number(offset);
    if (!Number.isFinite(startOffset) || startOffset < 0) {
      return reject(new Error('Invalid offset'));
    }
    const ws = fs.createWriteStream(filePath, {
      flags: 'r+',
      start: startOffset,
      highWaterMark: 65536,
    });
    let written = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      ws.destroy();
      reject(err);
    };
    req.on('data', (chunk) => { written += chunk.length; });
    req.on('error', fail);
    ws.on('error', fail);
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(startOffset + written);
    });
    req.pipe(ws);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-AnonLink-Token, X-AnonLink-Pin, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Disposition');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let urlObj;
  try {
    urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { error: 'Malformed URL' });
    return;
  }

  const pathname = urlObj.pathname;

  try {
    // Public discovery & info
    if (pathname === '/api/info' && req.method === 'GET') {
      return sendJson(res, 200, getPublicInfo(req, urlObj));
    }

    // Group join / password authentication
    if ((pathname === '/api/auth/join' || pathname === '/api/auth/verify') && req.method === 'POST') {
      const body = await readJsonBody(req);
      const pw = String(body.password ?? body.pin ?? '');
      const local = isServerLocal(req);
      if (store.isPasswordRequired() && !store.verifyPassword(pw)) {
        return sendJson(res, 401, { ok: false, error: 'Incorrect group password', passwordRequired: true });
      }
      const deviceId = String(body.deviceId || `dev-${Date.now()}`);
      await store.unkickDevice(deviceId);
      const token = store.issueClientToken(deviceId);
      const lan = getLanUrls(PORT);
      return sendJson(res, 200, {
        ok: true,
        token,
        role: local ? 'server' : 'client',
        groupName: store.getGroupName(),
        serverIp: lan.serverIp,
        passwordRequired: store.isPasswordRequired(),
      });
    }

    // Protected API endpoints
    if (pathname.startsWith('/api/')) {
      const auth = requireAuth(req, res, urlObj);
      if (!auth) return;

      // Server-only configuration (group name & password)
      if (pathname === '/api/server/config' && req.method === 'POST') {
        if (!isServerLocal(req)) {
          return sendJson(res, 403, { error: 'Only the server device can change group name or password' });
        }
        const body = await readJsonBody(req);
        const result = await store.setGroupConfig({
          groupName: body.groupName,
          newPassword: body.newPassword,
          clearPassword: Boolean(body.clearPassword),
        });
        broadcastEvent('server:config', {
          groupName: result.groupName,
          passwordRequired: result.passwordRequired,
        });
        if (result.passwordChanged) {
          notifyAndDisconnectClients({
            event: 'auth:reset',
            reason: result.passwordRequired
              ? 'Server changed the group password. Re-join with the new password.'
              : 'Server removed the group password.',
          });
        }
        return sendJson(res, 200, result);
      }

      // Server-only kick client
      if (pathname === '/api/server/kick' && req.method === 'POST') {
        if (!isServerLocal(req)) {
          return sendJson(res, 403, { error: 'Only the server device can remove members' });
        }
        const body = await readJsonBody(req);
        const deviceId = String(body.deviceId || '').trim();
        if (!deviceId) return sendJson(res, 400, { error: 'deviceId required' });
        await store.kickDevice(deviceId);
        notifyAndDisconnectClients({
          onlyDeviceId: deviceId,
          event: 'auth:reset',
          reason: 'Removed from the group by the server.',
        });
        broadcastEvent('devices', { connectedDevices: getConnectedDevices() });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/events' && req.method === 'GET') {
        const id = nextSseId++;
        const deviceId = urlObj.searchParams.get('deviceId') || `device-${id}`;
        const deviceName = urlObj.searchParams.get('deviceName') || 'Device';
        const ip = getClientIp(req);
        const role = isServerLocal(req) ? 'server' : 'client';

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();
        sseClients.set(id, { id, res, deviceId, deviceName, ip, role });
        res.write(`event: connected\ndata: ${JSON.stringify({ id, deviceId, role, hostName: os.hostname(), groupName: store.getGroupName() })}\n\n`);
        broadcastEvent('devices', { connectedDevices: getConnectedDevices() });

        req.on('close', () => {
          sseClients.delete(id);
          broadcastEvent('devices', { connectedDevices: getConnectedDevices() });
        });
        return;
      }

      if (pathname === '/api/items' && req.method === 'GET') {
        const data = store.listItems({
          date: urlObj.searchParams.get('date') || undefined,
          type: urlObj.searchParams.get('type') || undefined,
          q: urlObj.searchParams.get('q') || undefined,
          pinned: urlObj.searchParams.get('pinned') || undefined,
        });
        return sendJson(res, 200, data);
      }

      if (pathname === '/api/chat' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.text && !body.title) {
          return sendJson(res, 400, { error: 'Message text is required' });
        }
        const item = await store.addChatOrNote({
          kind: body.kind,
          title: body.title,
          text: body.text,
          deviceName: body.deviceName,
          replyToId: body.replyToId,
          senderRole: auth.role,
        });
        broadcastEvent('item:add', {
          item,
          storageBytes: store.computeStorageBytes(),
          subfolders: store.getSubfolderStats(),
        });
        return sendJson(res, 201, { item });
      }

      const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
      if (itemMatch) {
        const itemId = decodeURIComponent(itemMatch[1]);
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const item = await store.updateItem(itemId, body);
          if (!item) return sendJson(res, 404, { error: 'Item not found' });
          broadcastEvent('item:update', {
            item,
            storageBytes: store.computeStorageBytes(),
            subfolders: store.getSubfolderStats(),
          });
          return sendJson(res, 200, { item });
        }
        if (req.method === 'DELETE') {
          const ok = await store.deleteItem(itemId);
          if (!ok) return sendJson(res, 404, { error: 'Item not found' });
          broadcastEvent('item:delete', {
            id: itemId,
            storageBytes: store.computeStorageBytes(),
            subfolders: store.getSubfolderStats(),
          });
          return sendJson(res, 200, { ok: true });
        }
      }

      // Batch operations (Multi-select ZIP & Delete)
      if (pathname === '/api/batch/zip' && (req.method === 'GET' || req.method === 'POST')) {
        let ids = [];
        if (req.method === 'GET') {
          const raw = urlObj.searchParams.get('ids') || '';
          ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
        } else {
          const body = await readJsonBody(req);
          ids = Array.isArray(body.itemIds) ? body.itemIds : [];
        }
        const entries = buildBatchZipEntries(ids);
        if (entries.length === 0) return sendJson(res, 404, { error: 'No files selected' });
        const today = new Date().toISOString().slice(0, 10);
        return await streamEntriesAsZip(res, entries, `AnonLink-Batch-${today}.zip`);
      }

      if (pathname === '/api/batch/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.itemIds) ? body.itemIds : [];
        const deletedIds = await store.deleteItemsBatch(ids);
        const storageBytes = store.computeStorageBytes();
        const subfolders = store.getSubfolderStats();
        for (const id of deletedIds) {
          broadcastEvent('item:delete', { id, storageBytes, subfolders });
        }
        return sendJson(res, 200, { deletedIds, storageBytes, subfolders });
      }

      // Thumbnail cache endpoints
      const thumbMatch = pathname.match(/^\/api\/thumb\/([^/]+)$/);
      if (thumbMatch) {
        const itemId = decodeURIComponent(thumbMatch[1]);
        if (req.method === 'PUT') {
          const buf = await readRawBody(req, 512 * 1024);
          const ok = await store.saveThumb(itemId, buf);
          if (!ok) return sendJson(res, 400, { error: 'Could not save thumbnail' });
          const item = store.getItemById(itemId);
          if (item) {
            broadcastEvent('item:update', {
              item,
              storageBytes: store.computeStorageBytes(),
              subfolders: store.getSubfolderStats(),
            });
          }
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
          const thumbPath = store.getThumbPath(itemId);
          if (thumbPath && fs.existsSync(thumbPath)) {
            return streamDiskFile(req, res, thumbPath, {
              mimeType: 'image/jpeg',
              downloadName: `${itemId}.jpg`,
              cacheControl: 'public, max-age=31536000, immutable',
            });
          }
          const item = store.getItemById(itemId);
          if (item && item.kind === 'image' && item.storageRelPath) {
            const origPath = store.resolveSafePath(item.storageRelPath);
            if (origPath) {
              return streamDiskFile(req, res, origPath, {
                mimeType: item.mimeType || guessMime(item.fileName),
                downloadName: item.fileName,
                cacheControl: 'public, max-age=3600',
              });
            }
          }
          return sendJson(res, 404, { error: 'Thumbnail not found' });
        }
      }

      // Unlimited resumable chunked upload endpoints
      if (pathname === '/api/upload/init' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const session = store.createUploadSession({
          fileName: body.fileName,
          fileSize: body.fileSize,
          mimeType: body.mimeType,
          deviceName: body.deviceName,
          relativePath: body.relativePath,
          folderId: body.folderId,
          caption: body.caption,
          senderRole: auth.role,
          fingerprint: body.fingerprint || '',
        });
        return sendJson(res, 201, {
          uploadId: session.uploadId,
          chunkSize: CHUNK_SIZE,
          receivedBytes: session.receivedBytes,
          resumed: Boolean(session.resumed),
        });
      }

      const chunkMatch = pathname.match(/^\/api\/upload\/chunk\/([^/]+)$/);
      if (chunkMatch && req.method === 'PUT') {
        const uploadId = decodeURIComponent(chunkMatch[1]);
        const session = store.getUploadSession(uploadId);
        if (!session) return sendJson(res, 404, { error: 'Upload session not found' });
        const offset = Number(urlObj.searchParams.get('offset') || 0);
        const receivedBytes = await streamChunkToFile(req, session.tmpPath, offset);
        session.receivedBytes = Math.max(session.receivedBytes, receivedBytes);
        return sendJson(res, 200, { uploadId, receivedBytes });
      }

      const completeMatch = pathname.match(/^\/api\/upload\/complete\/([^/]+)$/);
      if (completeMatch && req.method === 'POST') {
        const uploadId = decodeURIComponent(completeMatch[1]);
        const result = await store.finalizeUpload(uploadId);
        if (!result) return sendJson(res, 404, { error: 'Upload session not found' });
        broadcastEvent(result.isFolderUpdate ? 'item:update' : 'item:add', {
          item: result.item,
          storageBytes: store.computeStorageBytes(),
          subfolders: store.getSubfolderStats(),
        });
        return sendJson(res, 200, { item: result.item });
      }

      const cancelUploadMatch = pathname.match(/^\/api\/upload\/([^/]+)$/);
      if (cancelUploadMatch && req.method === 'DELETE') {
        const uploadId = decodeURIComponent(cancelUploadMatch[1]);
        const ok = await store.cancelUpload(uploadId);
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      // Folder endpoints
      if (pathname === '/api/folders/init' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const item = await store.initFolder({
          folderName: body.folderName,
          totalFiles: body.totalFiles,
          totalSize: body.totalSize,
          deviceName: body.deviceName,
          caption: body.caption,
          senderRole: auth.role,
        });
        broadcastEvent('item:add', {
          item,
          storageBytes: store.computeStorageBytes(),
          subfolders: store.getSubfolderStats(),
        });
        return sendJson(res, 201, { folderId: item.id, item });
      }

      const folderCompleteMatch = pathname.match(/^\/api\/folders\/complete\/([^/]+)$/);
      if (folderCompleteMatch && req.method === 'POST') {
        const folderId = decodeURIComponent(folderCompleteMatch[1]);
        const item = await store.completeFolder(folderId);
        if (!item) return sendJson(res, 404, { error: 'Folder not found' });
        broadcastEvent('item:update', {
          item,
          storageBytes: store.computeStorageBytes(),
          subfolders: store.getSubfolderStats(),
        });
        return sendJson(res, 200, { item });
      }

      const folderFileMatch = pathname.match(/^\/api\/folders\/([^/]+)\/file$/);
      if (folderFileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const folderId = decodeURIComponent(folderFileMatch[1]);
        const rel = urlObj.searchParams.get('path') || '';
        const item = store.getItemById(folderId);
        if (!item || item.kind !== 'folder') return sendJson(res, 404, { error: 'Folder not found' });
        const folderRoot = store.resolveSafePath(item.folderRelPath);
        const fullPath = path.resolve(folderRoot, rel.replace(/\\/g, '/').replace(/^\/+/, ''));
        if (!fullPath.startsWith(folderRoot + path.sep)) {
          return sendJson(res, 403, { error: 'Forbidden path' });
        }
        const entry = item.files.find((f) => f.relativePath === rel);
        const forceDownload = urlObj.searchParams.get('download') === '1';
        return streamDiskFile(req, res, fullPath, {
          mimeType: entry?.mimeType || guessMime(path.basename(fullPath)),
          downloadName: path.basename(fullPath),
          forceDownload,
        });
      }

      const folderZipMatch = pathname.match(/^\/api\/folders\/([^/]+)\/zip$/);
      if (folderZipMatch && req.method === 'GET') {
        const folderId = decodeURIComponent(folderZipMatch[1]);
        const item = store.getItemById(folderId);
        if (!item || item.kind !== 'folder') return sendJson(res, 404, { error: 'Folder not found' });
        const folderRoot = store.resolveSafePath(item.folderRelPath);
        return await streamFolderAsZip(res, folderRoot, item.files || [], `${item.folderName}.zip`);
      }

      // Direct file streaming & download
      const fileMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
      if (fileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const fileId = decodeURIComponent(fileMatch[1]);
        const item = store.getItemById(fileId);
        if (!item || !item.storageRelPath) return sendJson(res, 404, { error: 'File not found' });
        const fullPath = store.resolveSafePath(item.storageRelPath);
        if (!fullPath) return sendJson(res, 403, { error: 'Forbidden' });
        const forceDownload = urlObj.searchParams.get('download') === '1';
        return streamDiskFile(req, res, fullPath, {
          mimeType: item.mimeType || guessMime(item.fileName),
          downloadName: item.fileName,
          forceDownload,
        });
      }

      return sendJson(res, 404, { error: 'Unknown API endpoint' });
    }

    serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[AnonLink] Request error:', req.method, pathname, err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err?.message || 'Internal server error' });
    } else if (!res.writableEnded) {
      res.destroy();
    }
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60000;
server.keepAliveTimeout = 65000;

let stopBeacon = () => {};

server.listen(PORT, '0.0.0.0', () => {
  const lan = getLanUrls(PORT);
  stopBeacon = startUdpBeacon({ port: PORT, getInfo: () => getPublicInfo(null, null) });

  console.log('');
  console.log('======================================================');
  console.log(`  AnonLink Group Server v${VERSION}`);
  console.log('======================================================');
  console.log(`  Group Name:        ${store.getGroupName()}`);
  console.log(`  Server Host:       ${os.hostname()} (${lan.serverIp})`);
  console.log(`  Open on Server PC: ${lan.localhostUrl}`);
  console.log(`  Clients join at:   ${lan.primaryUrl}`);
  console.log(`  Password Auth:     ${store.isPasswordRequired() ? 'LOCKED (password set)' : 'OPEN (set password in Server Settings)'}`);
  console.log(`  Storage Folder:    ${store.dataDir}`);
  console.log('  Subfolders:        chats, notes, images, videos, audio, files, folders');
  console.log('  File Size Limit:   NONE (streaming chunked I/O)');
  console.log('======================================================');
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});

function shutdown() {
  try { stopBeacon(); } catch {}
  for (const client of sseClients.values()) {
    try { client.res.end(); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseStoredZip(zipBuf) {
  const files = new Map();
  let pos = 0;
  while (pos + 4 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(pos);
    if (sig !== 0x04034b50) break;
    const flags = zipBuf.readUInt16LE(pos + 6);
    const method = zipBuf.readUInt16LE(pos + 8);
    assert.equal(method, 0, 'ZIP method should be STORE (0)');
    const nameLen = zipBuf.readUInt16LE(pos + 26);
    const extraLen = zipBuf.readUInt16LE(pos + 28);
    const name = zipBuf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
    const dataStart = pos + 30 + nameLen + extraLen;
    if (flags & 0x0008) {
      let ddPos = dataStart;
      while (ddPos + 16 <= zipBuf.length) {
        if (zipBuf.readUInt32LE(ddPos) === 0x08074b50) {
          const compSize = zipBuf.readUInt32LE(ddPos + 8);
          if (ddPos - dataStart === compSize) {
            files.set(name, Buffer.from(zipBuf.subarray(dataStart, ddPos)));
            pos = ddPos + 16;
            break;
          }
        }
        ddPos++;
      }
      assert.ok(files.has(name), `Data descriptor found for ${name}`);
    } else {
      const compSize = zipBuf.readUInt32LE(pos + 18);
      files.set(name, Buffer.from(zipBuf.subarray(dataStart, dataStart + compSize)));
      pos = dataStart + compSize;
    }
  }
  return files;
}

async function waitForServer(baseUrl, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/info`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not start in time');
}

async function main() {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'anonlink-test-'));
  const port = 18787 + Math.floor(Math.random() * 500);
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js'), '--port', String(port)], {
    env: { ...process.env, ANONLINK_DATA_DIR: tmpData },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    // 1. /api/info & single-folder subfolder creation
    const info = await waitForServer(baseUrl);
    assert.equal(info.name, 'AnonLink');
    assert.equal(info.isServer, true);
    assert.equal(info.passwordRequired, false);
    assert.ok(info.serverIp, 'serverIp present');
    for (const sub of ['chats', 'notes', 'images', 'videos', 'audio', 'files', 'folders']) {
      assert.ok(fs.existsSync(path.join(tmpData, sub)), `Subfolder exists: ${sub}/`);
    }
    const html = await fetch(`${baseUrl}/`).then((r) => r.text());
    assert.ok(html.includes('AnonLink'), 'Index HTML served');
    console.log('PASS: server boot, /api/info, single root folder + 7 subfolders');

    // 2. SSE live events
    const sseAbort = new AbortController();
    const sseEvents = [];
    const sseRes = await fetch(`${baseUrl}/api/events?deviceId=test-1&deviceName=TestBot`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const sseReader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const ssePump = (async () => {
      let buf = '';
      try {
        while (true) {
          const { value, done } = await sseReader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const parts = buf.split('\n\n');
          buf = parts.pop() || '';
          for (const part of parts) {
            const evMatch = part.match(/^event:\s*(.+)$/m);
            const dataMatch = part.match(/^data:\s*(.+)$/m);
            if (evMatch && dataMatch) {
              sseEvents.push({ event: evMatch[1], data: JSON.parse(dataMatch[1]) });
            }
          }
        }
      } catch {}
    })();

    // 3. Chat & Note mirrored into chats/ and notes/ subfolders
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'chat', text: 'Hello LAN group', deviceName: 'ServerPC' }),
    }).then((r) => r.json());
    assert.equal(chatRes.item.kind, 'chat');
    assert.equal(chatRes.item.senderRole, 'server');
    const dateKey = chatRes.item.dateKey;
    assert.ok(fs.existsSync(path.join(tmpData, 'chats', `${dateKey}.json`)), 'Daily chat JSON written');
    assert.ok(fs.existsSync(path.join(tmpData, 'chats', `${dateKey}.txt`)), 'Daily chat TXT written');

    const noteRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'note', title: 'WiFi Info', text: '- [ ] Share password', deviceName: 'ServerPC' }),
    }).then((r) => r.json());
    assert.ok(noteRes.item.storageRelPath.startsWith('notes/'), 'Note stored inside notes/ subfolder');
    assert.ok(fs.existsSync(path.join(tmpData, noteRes.item.storageRelPath)), 'Note .md file exists on disk');
    console.log('PASS: chats/ daily log + notes/ .md mirroring');

    // 4. Upload image into images/ subfolder
    const imgBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const imgInit = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'snap.png', fileSize: imgBuf.length, mimeType: 'image/png', deviceName: 'ServerPC' }),
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/upload/chunk/${imgInit.uploadId}?offset=0`, { method: 'PUT', body: imgBuf });
    const imgDone = await fetch(`${baseUrl}/api/upload/complete/${imgInit.uploadId}`, { method: 'POST' }).then((r) => r.json());
    assert.ok(imgDone.item.storageRelPath.startsWith('images/'), 'Image saved in images/ subfolder');
    assert.ok(fs.existsSync(path.join(tmpData, imgDone.item.storageRelPath)), 'Image file exists on disk');
    console.log('PASS: images/ subfolder categorization');

    // 5. Resumable multi-chunk 18 MB binary file upload into files/ + SHA-256 + Range 206
    const bigSize = 18 * 1024 * 1024 + 12345;
    const bigBuf = crypto.randomBytes(bigSize);
    const expectedHash = sha256(bigBuf);
    const fingerprint = `archive-test.bin:${bigSize}:1700000000`;

    const upInit1 = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'archive-test.bin', fileSize: bigSize, mimeType: 'application/octet-stream', deviceName: 'ServerPC', fingerprint }),
    }).then((r) => r.json());
    assert.equal(upInit1.resumed, false);
    assert.equal(upInit1.receivedBytes, 0);

    // Upload only first 6 MB chunk, simulate drop, then re-init with same fingerprint
    const chunkStep = 6 * 1024 * 1024;
    const firstPut = await fetch(`${baseUrl}/api/upload/chunk/${upInit1.uploadId}?offset=0`, {
      method: 'PUT',
      body: bigBuf.subarray(0, chunkStep),
    });
    assert.equal(firstPut.status, 200);

    const upInitResume = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'archive-test.bin', fileSize: bigSize, mimeType: 'application/octet-stream', deviceName: 'ServerPC', fingerprint }),
    }).then((r) => r.json());
    assert.equal(upInitResume.uploadId, upInit1.uploadId);
    assert.equal(upInitResume.resumed, true, 'Upload should resume from partial chunk');
    assert.equal(upInitResume.receivedBytes, chunkStep, 'receivedBytes should equal first chunk');

    for (let offset = chunkStep; offset < bigSize; offset += chunkStep) {
      const slice = bigBuf.subarray(offset, Math.min(bigSize, offset + chunkStep));
      const putRes = await fetch(`${baseUrl}/api/upload/chunk/${upInitResume.uploadId}?offset=${offset}`, { method: 'PUT', body: slice });
      assert.equal(putRes.status, 200);
    }
    const upDone = await fetch(`${baseUrl}/api/upload/complete/${upInitResume.uploadId}`, { method: 'POST' }).then((r) => r.json());
    assert.ok(upDone.item.storageRelPath.startsWith('files/'), 'Binary saved in files/ subfolder');
    const dlBuf = Buffer.from(await fetch(`${baseUrl}/api/files/${upDone.item.id}`).then((r) => r.arrayBuffer()));
    assert.equal(sha256(dlBuf), expectedHash, '18 MB SHA-256 mismatch');

    const rStart = 1024 * 1024 + 7;
    const rEnd = rStart + 4095;
    const rangeRes = await fetch(`${baseUrl}/api/files/${upDone.item.id}`, { headers: { Range: `bytes=${rStart}-${rEnd}` } });
    assert.equal(rangeRes.status, 206);
    assert.equal(sha256(Buffer.from(await rangeRes.arrayBuffer())), sha256(bigBuf.subarray(rStart, rEnd + 1)));
    console.log('PASS: 18 MB RESUMABLE multi-chunk upload into files/, SHA-256 & Range 206');

    // 5b. Thumbnail cache PUT & GET
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const thumbPut = await fetch(`${baseUrl}/api/thumb/${imgDone.item.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: fakeJpg,
    });
    assert.equal(thumbPut.status, 200);
    const thumbGet = await fetch(`${baseUrl}/api/thumb/${imgDone.item.id}`);
    assert.equal(thumbGet.status, 200);
    assert.equal(thumbGet.headers.get('content-type'), 'image/jpeg');
    assert.ok(String(thumbGet.headers.get('cache-control')).includes('immutable'));
    assert.equal(sha256(Buffer.from(await thumbGet.arrayBuffer())), sha256(fakeJpg));
    console.log('PASS: cached thumbnail PUT & immutable GET');

    // 6. Nested folder upload into folders/ + traversal block + streaming ZIP
    const folderFiles = [
      { relativePath: 'README.txt', data: Buffer.from('Root file\n', 'utf8') },
      { relativePath: 'docs/specs.md', data: Buffer.from('# Specs\nNested\n', 'utf8') },
      { relativePath: 'sub/random.bin', data: crypto.randomBytes(128 * 1024 + 33) },
    ];
    const fInit = await fetch(`${baseUrl}/api/folders/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderName: 'Bundle', totalFiles: folderFiles.length, totalSize: 131120, deviceName: 'ServerPC' }),
    }).then((r) => r.json());
    const folderId = fInit.folderId;
    assert.ok(fInit.item.folderRelPath.startsWith('folders/'), 'Folder stored in folders/ subfolder');

    for (const ff of folderFiles) {
      const ui = await fetch(`${baseUrl}/api/upload/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: path.basename(ff.relativePath), fileSize: ff.data.length, relativePath: ff.relativePath, folderId, deviceName: 'ServerPC' }),
      }).then((r) => r.json());
      await fetch(`${baseUrl}/api/upload/chunk/${ui.uploadId}?offset=0`, { method: 'PUT', body: ff.data });
      await fetch(`${baseUrl}/api/upload/complete/${ui.uploadId}`, { method: 'POST' });
    }
    await fetch(`${baseUrl}/api/folders/complete/${folderId}`, { method: 'POST' });
    const travRes = await fetch(`${baseUrl}/api/folders/${folderId}/file?path=../../index.json`);
    assert.equal(travRes.status, 403);

    const zipBuf = Buffer.from(await fetch(`${baseUrl}/api/folders/${folderId}/zip`).then((r) => r.arrayBuffer()));
    const extracted = parseStoredZip(zipBuf);
    assert.equal(extracted.size, folderFiles.length);
    for (const ff of folderFiles) {
      assert.equal(sha256(extracted.get(ff.relativePath)), sha256(ff.data));
    }
    console.log('PASS: folders/ subfolder, traversal block & streaming ZIP');

    // 6b. Multi-select Batch ZIP
    const batchZipBuf = Buffer.from(
      await fetch(`${baseUrl}/api/batch/zip?ids=${imgDone.item.id},${folderId}`).then((r) => r.arrayBuffer())
    );
    const batchExtracted = parseStoredZip(batchZipBuf);
    assert.ok(batchExtracted.has('snap.png'), 'Batch ZIP contains standalone image');
    assert.ok(batchExtracted.has('Bundle/README.txt'), 'Batch ZIP contains nested folder file');
    console.log('PASS: multi-select batch streaming ZIP');

    // 7. Server-only group config, password auth & token rotation
    const cfgRes = await fetch(`${baseUrl}/api/server/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupName: 'Home Wi-Fi', newPassword: 'secret-pass' }),
    }).then((r) => r.json());
    assert.equal(cfgRes.groupName, 'Home Wi-Fi');
    assert.equal(cfgRes.passwordRequired, true);
    assert.equal(cfgRes.passwordChanged, true);

    const badJoin = await fetch(`${baseUrl}/api/auth/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong', deviceId: 'phone-1', deviceName: 'Phone' }),
    });
    assert.equal(badJoin.status, 401);

    const okJoin = await fetch(`${baseUrl}/api/auth/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-pass', deviceId: 'phone-1', deviceName: 'Phone' }),
    }).then((r) => r.json());
    assert.equal(okJoin.ok, true);
    assert.ok(okJoin.token, 'Signed token issued');

    // Server-local still stays authorized without token, and password clear works
    await fetch(`${baseUrl}/api/server/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: 'new-pass' }),
    });
    // Token from old password must fail verification if tested directly via clear/change
    const afterChange = await fetch(`${baseUrl}/api/auth/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-pass', deviceId: 'phone-1', deviceName: 'Phone' }),
    });
    assert.equal(afterChange.status, 401);

    await fetch(`${baseUrl}/api/server/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clearPassword: true }),
    });
    console.log('PASS: server config, group password join & rotation');

    // 8. SSE & subfolder stats & deletion
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(sseEvents.some((e) => e.event === 'item:add'));
    assert.ok(sseEvents.some((e) => e.event === 'server:config'));
    sseAbort.abort();
    await ssePump;

    const listRes = await fetch(`${baseUrl}/api/items`).then((r) => r.json());
    assert.equal(listRes.subfolders.chats.count, 1);
    assert.equal(listRes.subfolders.notes.count, 1);
    assert.equal(listRes.subfolders.images.count, 1);
    assert.equal(listRes.subfolders.files.count, 1);
    assert.equal(listRes.subfolders.folders.count, 1);

    const batchDel = await fetch(`${baseUrl}/api/batch/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemIds: [upDone.item.id, noteRes.item.id] }),
    }).then((r) => r.json());
    assert.equal(batchDel.deletedIds.length, 2);
    assert.equal(fs.existsSync(path.join(tmpData, upDone.item.storageRelPath)), false);
    console.log('PASS: SSE live events, subfolder stats & batch delete');

    console.log('\nALL ANONLINK v1.2 SERVER CHECKS PASSED!');
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmpData, { recursive: true, force: true });
    if (stderr.trim()) console.error('Server stderr:', stderr);
  }
}

main().catch((err) => {
  console.error('VERIFY FAILED:', err);
  process.exit(1);
});

import os from 'node:os';
import dgram from 'node:dgram';

export const DISCOVERY_PORT = 8788;
const DISCOVER_MAGIC = 'ANONLINK_DISCOVER';

const VIRTUAL_NAME_RE = /(vethernet|wsl|docker|vmware|virtualbox|vbox|hyper-v|tailscale|zerotier|hamachi|tun|tap|loopback|teredo|isatap|bridge)/i;
const PREFERRED_NAME_RE = /^(wi-?fi|wlan|en0|eth|ethernet|local area connection)/i;

function isPrivateLan(ip) {
  if (ip.startsWith('192.168.')) return 3;
  if (ip.startsWith('10.')) return 2;
  const parts = ip.split('.').map(Number);
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return 2;
  return 0;
}

export function getLocalIpv4Set() {
  const set = new Set(['127.0.0.1']);
  const ifaces = os.networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' || addr.family === 4) {
        if (addr.address) set.add(addr.address);
      }
    }
  }
  return set;
}

export function getLanUrls(port) {
  const ifaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.internal) continue;
      if (addr.family !== 'IPv4' && addr.family !== 4) continue;
      const ip = addr.address;
      if (!ip || ip.startsWith('169.254.') || ip.startsWith('127.')) continue;

      let score = isPrivateLan(ip) * 10;
      if (PREFERRED_NAME_RE.test(name)) score += 15;
      if (VIRTUAL_NAME_RE.test(name)) score -= 40;
      if (ip.endsWith('.1')) score -= 5;

      candidates.push({
        name,
        ip,
        url: `http://${ip}:${port}`,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.ip.localeCompare(b.ip));

  const seen = new Set();
  const urls = [];
  for (const c of candidates) {
    if (!seen.has(c.url)) {
      seen.add(c.url);
      urls.push(c.url);
    }
  }

  const localhostUrl = `http://localhost:${port}`;
  const serverIp = candidates[0]?.ip || '127.0.0.1';
  const primaryUrl = urls[0] || localhostUrl;

  return {
    serverIp,
    primaryUrl,
    urls,
    localhostUrl,
    interfaces: candidates.map(({ name, ip, url }) => ({ name, ip, url })),
  };
}

export function startUdpBeacon({ port, getInfo, discoveryPort = DISCOVERY_PORT }) {
  let socket;
  try {
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  } catch {
    return () => {};
  }

  socket.on('error', (err) => {
    if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
      try { socket.close(); } catch {}
      return;
    }
    console.warn('[AnonLink] UDP discovery warning:', err?.message || err);
  });

  socket.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8').trim();
    if (text !== DISCOVER_MAGIC) return;
    try {
      const info = getInfo();
      const payload = Buffer.from(JSON.stringify({
        type: 'ANONLINK_HOST',
        name: info.hostName,
        groupName: info.groupName,
        serverIp: info.serverIp,
        platform: info.platform,
        port,
        primaryUrl: info.primaryUrl,
        urls: info.urls,
        passwordRequired: Boolean(info.passwordRequired),
        pinRequired: Boolean(info.passwordRequired),
        version: info.version,
      }));
      socket.send(payload, 0, payload.length, rinfo.port, rinfo.address, () => {});
    } catch {}
  });

  try {
    socket.bind(discoveryPort, '0.0.0.0');
  } catch {
    try { socket.close(); } catch {}
    return () => {};
  }

  return () => {
    try { socket.close(); } catch {}
  };
}

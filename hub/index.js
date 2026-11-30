// mobilefarm hub: dashboard, device registry across all agents, booking, video relay.
// Serves HTTPS/WSS by default (self-signed certificate generated on first start).
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');
const store = require('./store');
const crypt = require('./crypt');
const wda = require('./wda');
const F = require('../shared/frame');

const PORT = Number(process.env.PORT || 7100);
const RELEASE_GRACE_MS = Number(process.env.RELEASE_GRACE_MS || 60000);
const ACCESS_TOKEN = process.env.ACCESS_TOKEN || '';

// ---------------- registry ----------------
const agents = new Map(); // agentId -> { id, name, os, ws, pending: Map }
const devices = new Map(); // serial -> { serial, agentId, info, owner, releaseTimer }
const streams = new Map(); // serial -> { viewers:Set, gop:[], bytes }

function publicDevice(d) {
  const a = agents.get(d.agentId);
  return { ...d.info, owner: d.owner, host: a ? a.name : null };
}
const listDevices = () => [...devices.values()].map(publicDevice)
  .sort((a, b) => (a.platform + a.name).localeCompare(b.platform + b.name));

let uiClients = new Set();
let bcastTimer = null;
function broadcast() {
  clearTimeout(bcastTimer);
  bcastTimer = setTimeout(() => {
    const msg = JSON.stringify({ type: 'devices', devices: listDevices() });
    uiClients.forEach((c) => c.readyState === 1 && c.send(msg));
  }, 80);
}

function agentCommand(serial, cmd, args = {}, timeoutMs = 60000) {
  const d = devices.get(serial);
  const a = d && agents.get(d.agentId);
  if (!a || a.ws.readyState !== 1) return Promise.reject(new Error('Device host is offline'));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { a.pending.delete(id); reject(new Error(`${cmd} timed out`)); }, timeoutMs);
    a.pending.set(id, { resolve, reject, t });
    a.ws.send(JSON.stringify({ t: 'cmd', id, serial, cmd, args }));
  });
}

// ---------------- booking ----------------
function acquire(d, user) {
  if (d.owner && d.owner.user !== user) return false;
  clearTimeout(d.releaseTimer);
  d.owner = { user, since: d.owner ? d.owner.since : Date.now() };
  broadcast();
  return true;
}
function release(d, user, force) {
  if (!d.owner || (!force && d.owner.user !== user)) return false;
  clearTimeout(d.releaseTimer);
  d.owner = null;
  broadcast();
  return true;
}

// ---------------- video relay ----------------
function stream(serial) {
  if (!streams.has(serial)) streams.set(serial, { viewers: new Set(), gop: [], bytes: 0 });
  return streams.get(serial);
}
function setWatch(serial, on) {
  const d = devices.get(serial);
  const a = d && agents.get(d.agentId);
  if (a && a.ws.readyState === 1) a.ws.send(JSON.stringify({ t: on ? 'watch' : 'unwatch', serial }));
}
function onFrame(serial, f) {
  const s = streams.get(serial);
  if (!s) return;
  // Cache from the latest keyframe so a new viewer gets a picture immediately
  if (F.isKey(f) || F.kindOf(f) === F.KIND_JPEG) { s.gop = [f]; s.bytes = f.length; } else if (s.gop.length && s.bytes < 16 * 1024 * 1024) { s.gop.push(f); s.bytes += f.length; }
  for (const v of s.viewers) sendToViewer(v, f);
}
function sendToViewer(v, f) {
  if (v.readyState !== 1) return;
  const key = F.isKey(f);
  if (v.bufferedAmount > 2 * 1024 * 1024 && !key) { v.needKey = true; return; }
  if (v.needKey && !key) return;
  v.needKey = false;
  v.send(f, { binary: true });
}

// ---------------- HTTP ----------------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Strict-Transport-Security', 'max-age=31536000');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

function uiAuthorized(headers) {
  if (!ACCESS_TOKEN) return true;
  const h = headers.authorization || '';
  const pass = Buffer.from(h.replace(/^Basic /, ''), 'base64').toString().split(':').slice(1).join(':');
  return pass.length === ACCESS_TOKEN.length && crypto.timingSafeEqual(Buffer.from(pass), Buffer.from(ACCESS_TOKEN));
}
const bearer = (headers) => (headers.authorization || '').replace(/^Bearer /, '');
function agentFromToken(token) {
  if (store.isLocalAgent(token)) return { id: 'local', name: os.hostname() };
  return store.checkAgentToken(token);
}

// Agents fetch uploaded apps here (agent token required)
const pendingFiles = new Map(); // id -> { path, name, serial, expires }
app.get('/agent-files/:id', (req, res) => {
  if (!agentFromToken(bearer(req.headers))) return res.status(401).end();
  const f = pendingFiles.get(req.params.id);
  if (!f) return res.status(404).end();
  res.set('content-type', 'application/octet-stream');
  const s = crypt.decryptStream(f.path);
  s.on('error', () => res.destroy());
  s.pipe(res);
});

app.use((req, res, next) => {
  if (uiAuthorized(req.headers)) return next();
  res.set('WWW-Authenticate', 'Basic realm="mobilefarm"').status(401).end('Auth required');
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const userOf = (req) => String(req.get('x-user') || '').slice(0, 64);
function getDevice(req, res) {
  const d = devices.get(req.params.serial);
  if (!d) { res.status(404).json({ error: 'No such device' }); return null; }
  return d;
}
function owned(req, res) {
  const d = getDevice(req, res);
  if (!d) return null;
  if (!d.owner || d.owner.user !== userOf(req)) { res.status(403).json({ error: 'Take the device first' }); return null; }
  return d;
}
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  if (!res.headersSent) res.status(500).json({ error: e.message.split('\n')[0] });
});

app.get('/api/devices', (req, res) => res.json(listDevices()));
app.get('/api/agents', (req, res) => res.json([...agents.values()].map((a) => ({ name: a.name, os: a.os, devices: [...devices.values()].filter((d) => d.agentId === a.id).length }))));

app.post('/api/devices/:serial/acquire', (req, res) => {
  const d = getDevice(req, res); if (!d) return;
  const user = userOf(req);
  if (!user) return res.status(400).json({ error: 'Set your name first' });
  if (!acquire(d, user)) return res.status(409).json({ error: `In use by ${d.owner.user}` });
  res.json(publicDevice(d));
});
app.post('/api/devices/:serial/release', (req, res) => {
  const d = getDevice(req, res); if (!d) return;
  release(d, userOf(req), !!req.body.force);
  res.json(publicDevice(d));
});
app.get('/api/devices/:serial/screenshot', wrap(async (req, res) => {
  const d = getDevice(req, res); if (!d) return;
  const { png } = await agentCommand(d.serial, 'screenshot');
  res.set('content-type', 'image/png')
    .set('content-disposition', `attachment; filename="${String(d.info.name).replace(/\W+/g, '_')}-${Date.now()}.png"`)
    .send(Buffer.from(png, 'base64'));
}));
app.get('/api/devices/:serial/apps', wrap(async (req, res) => {
  const d = owned(req, res); if (!d) return;
  res.json(await agentCommand(d.serial, 'apps'));
}));

const uploadDir = path.join(store.dataDir, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
const upload = multer({ dest: path.join(os.tmpdir(), 'mobilefarm-in'), limits: { fileSize: 4 * 1024 ** 3 } });
app.post('/api/devices/:serial/install', upload.single('app'), wrap(async (req, res) => {
  const plain = req.file && req.file.path;
  const d = owned(req, res);
  if (!d || !req.file) { if (plain) fs.unlink(plain, () => {}); if (d) res.status(400).json({ error: 'No file' }); return; }
  const ext = path.extname(req.file.originalname).toLowerCase();
  const ok = d.info.platform === 'ios' ? ext === '.ipa' : ext === '.apk';
  if (!ok) { fs.unlink(plain, () => {}); return res.status(400).json({ error: `${d.info.platform === 'ios' ? '.ipa' : '.apk'} file expected` }); }
  // Never keep the plaintext: encrypt immediately, hand the agent a one-time id
  const id = crypto.randomBytes(16).toString('hex');
  const enc = path.join(uploadDir, `${id}.enc`);
  try { await crypt.encryptFile(plain, enc); } finally { fs.unlink(plain, () => {}); }
  pendingFiles.set(id, { path: enc, name: req.file.originalname });
  try {
    await agentCommand(d.serial, 'install', { fileId: id, fileName: req.file.originalname }, 10 * 60 * 1000);
    res.json({ ok: true });
  } finally {
    pendingFiles.delete(id);
    fs.unlink(enc, () => {});
  }
}));

// ---------------- WebSockets ----------------
const tlsInfo = store.tls();
const server = tlsInfo ? https.createServer({ cert: tlsInfo.cert, key: tlsInfo.key, minVersion: 'TLSv1.2' }, app) : http.createServer(app);
const uiWss = new WebSocketServer({ noServer: true });
const screenWss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const agentWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/agent') {
    const who = agentFromToken(bearer(req.headers));
    if (!who) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    agentWss.handleUpgrade(req, socket, head, (ws) => agentWss.emit('connection', ws, req, who));
    return;
  }
  if (!uiAuthorized(req.headers)) { socket.destroy(); return; }
  const target = pathname === '/ws/screen' ? screenWss : pathname === '/ws' ? uiWss : null;
  if (!target) { socket.destroy(); return; }
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

// --- agents ---
agentWss.on('connection', (ws, req, who) => {
  const id = crypto.randomUUID();
  const a = { id, name: who.name, os: '', ws, pending: new Map() };
  agents.set(id, a);
  // Hand the farm's signed WebDriverAgent details to the agent
  const w = wda.info();
  if (w) pendingFiles.set('wda', { path: w.file });
  ws.send(JSON.stringify({ t: 'welcome', wda: w ? { bundleId: w.bundleId, appName: w.appName, hash: w.hash, devices: w.devices, allDevices: w.allDevices, expired: w.expired } : null }));
  ws.on('message', (raw, isBinary) => {
    if (isBinary) { const { serial, frame } = F.unwrap(raw); if (devices.get(serial)?.agentId === id) onFrame(serial, Buffer.from(frame)); return; }
    let m; try { m = JSON.parse(raw); } catch (_) { return; }
    if (m.t === 'hello') { a.name = m.name || a.name; a.os = m.os; console.log(`[hub] agent "${a.name}" connected (${a.os})`); }
    if (m.t === 'devices') {
      const seen = new Set();
      for (const info of m.devices) {
        seen.add(info.serial);
        const d = devices.get(info.serial);
        if (d) { d.info = info; d.agentId = id; } else devices.set(info.serial, { serial: info.serial, agentId: id, info, owner: null });
        const s = streams.get(info.serial);
        if (s && s.viewers.size) setWatch(info.serial, true);
      }
      for (const [serial, d] of devices) if (d.agentId === id && !seen.has(serial)) devices.delete(serial);
      broadcast();
    }
    if (m.t === 'res') {
      const p = a.pending.get(m.id);
      if (!p) return;
      a.pending.delete(m.id); clearTimeout(p.t);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
    }
  });
  ws.on('close', () => {
    agents.delete(id);
    a.pending.forEach((p) => { clearTimeout(p.t); p.reject(new Error('Device host disconnected')); });
    for (const [serial, d] of devices) if (d.agentId === id) devices.delete(serial);
    console.log(`[hub] agent "${a.name}" disconnected`);
    broadcast();
  });
});

// --- viewers (anyone signed in can watch) ---
screenWss.on('connection', (ws, req) => {
  const serial = new URL(req.url, 'http://x').searchParams.get('serial');
  if (!devices.has(serial)) { ws.close(4004, 'no such device'); return; }
  const s = stream(serial);
  ws.needKey = true;
  s.viewers.add(ws);
  for (const f of s.gop) sendToViewer(ws, f);
  if (s.viewers.size === 1) setWatch(serial, true);
  agentCommand(serial, 'key-frame', {}, 5000).catch(() => {});
  ws.on('message', () => agentCommand(serial, 'key-frame', {}, 5000).catch(() => {}));
  ws.on('close', () => {
    s.viewers.delete(ws);
    if (!s.viewers.size) { setWatch(serial, false); s.gop = []; s.bytes = 0; }
  });
});

// --- dashboard clients: device list + control ---
const CONTROL = new Set(['tap', 'longpress', 'swipe', 'text', 'key', 'launch', 'rotate']);
uiWss.on('connection', (ws, req) => {
  const user = (new URL(req.url, 'http://x').searchParams.get('user') || '').slice(0, 64);
  const using = new Set();
  uiClients.add(ws);
  ws.send(JSON.stringify({ type: 'devices', devices: listDevices() }));
  ws.on('message', async (raw) => {
    let m; try { m = JSON.parse(raw); } catch (_) { return; }
    const reply = (x) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ack', id: m.id, ...x }));
    const d = devices.get(m.serial);
    if (!d || !d.owner || d.owner.user !== user) return reply({ error: 'Take the device first' });
    if (!CONTROL.has(m.cmd)) return reply({ error: `Unknown command ${m.cmd}` });
    using.add(d); acquire(d, user);
    const { id, serial, cmd, ...args } = m;
    try { await agentCommand(serial, cmd, args, 30000); reply({ ok: true }); } catch (e) { reply({ error: e.message }); }
  });
  ws.on('close', () => {
    uiClients.delete(ws);
    using.forEach((d) => {
      if (d.owner && d.owner.user === user) {
        clearTimeout(d.releaseTimer);
        d.releaseTimer = setTimeout(() => release(d, user), RELEASE_GRACE_MS);
      }
    });
  });
});

function start({ withLocalAgent = false } = {}) {
  return new Promise((resolve) => {
    server.listen(PORT, () => {
      const proto = tlsInfo ? 'https' : 'http';
      console.log(`[hub] dashboard: ${proto}://localhost:${PORT}`);
      if (tlsInfo && tlsInfo.selfSigned) {
        console.log('[hub] self-signed certificate. Agents on other machines connect with:');
        console.log(`        HUB_URL=${proto}://<this-machine>:${PORT} HUB_FINGERPRINT=${tlsInfo.fingerprint} AGENT_TOKEN=<token> npm run agent`);
        console.log('      (create a token with: npm run add-agent -- <name>)');
      }
      const w = wda.info();
      if (!w) console.log('[hub] iPhones: no signed WebDriverAgent on this hub yet. Run ./setup-wda.sh once.');
      else if (w.expired) console.log('[hub] iPhones: the signing profile has expired. Renew it at developer.apple.com and rerun ./setup-wda.sh.');
      else console.log(`[hub] iPhones: WebDriverAgent ${w.bundleId} ready for ${w.allDevices ? 'any iPhone' : `${w.devices.length} registered iPhone(s)`}`);
      if (withLocalAgent) {
        const Agent = require('../agent');
        const agent = new Agent({ hubUrl: `${proto}://127.0.0.1:${PORT}`, token: store.localAgentToken, fingerprint: tlsInfo ? tlsInfo.fingerprint : '' });
        agent.start();
      }
      resolve({ server, tls: tlsInfo });
    });
  });
}

module.exports = { start };

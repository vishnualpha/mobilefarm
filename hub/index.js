// mobilefarm hub: dashboard, accounts, device registry across all agents, booking, video relay,
// Appium hub, test history and the agent interface. HTTPS/WSS by default.
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');
const store = require('./store');
const crypt = require('./crypt');
const wda = require('./wda');
const auth = require('./auth');
const runs = require('./runs');
const apps = require('./apps');
const F = require('../shared/frame');
const flog = require('../shared/log');

const PORT = Number(process.env.PORT || 7100);
// With TLS on, this computer also gets a plain-HTTP door on 127.0.0.1 only: the local browser and the
// local agent skip TLS (nothing leaves the machine), everyone else uses HTTPS on PORT.
const LOCAL_PORT = Number(process.env.LOCAL_PORT || PORT + 1);
const RELEASE_GRACE_MS = Number(process.env.RELEASE_GRACE_MS || 60000);
const tlsInfo = store.tls();

// ---------------- registry ----------------
const agents = new Map(); // id -> { id, name, os, ws, pending, tokenId, automation }
const devices = new Map(); // serial -> { serial, agentId, info, owner, releaseTimer }
const streams = new Map(); // serial -> { viewers, recorders, gop, bytes }
const pendingFiles = new Map(); // id -> { path } encrypted files agents may fetch
const logWatchers = new Map(); // serial -> fn(text)
const events = new EventEmitter();
const uiClients = new Set();

function publicDevice(d) {
  const a = agents.get(d.agentId);
  return { ...d.info, owner: d.owner, host: a ? a.name : null, teams: auth.deviceTeams(d.serial) };
}
const listFor = (user) => [...devices.values()].filter((d) => auth.canUse(user, d.serial)).map(publicDevice)
  .sort((a, b) => (a.platform + a.name).localeCompare(b.platform + b.name));

let bcastTimer = null;
function broadcast() {
  clearTimeout(bcastTimer);
  bcastTimer = setTimeout(() => {
    uiClients.forEach((c) => {
      const user = auth.getUser(c.userId);
      if (!user || user.disabled) { c.close(); return; }
      if (c.readyState === 1) c.send(JSON.stringify({ type: 'devices', devices: listFor(user) }));
    });
  }, 80);
}

function toAgent(serial, build, timeoutMs, label) {
  const d = devices.get(serial);
  const a = d && agents.get(d.agentId);
  if (!a || a.ws.readyState !== 1) return Promise.reject(new Error('The machine this phone is plugged into is offline'));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { a.pending.delete(id); reject(new Error(`${label} timed out`)); }, timeoutMs);
    a.pending.set(id, { resolve, reject, t });
    a.ws.send(JSON.stringify(build(id)));
  });
}
const agentCommand = (serial, cmd, args = {}, timeoutMs = 60000) => toAgent(serial, (id) => ({ t: 'cmd', id, serial, cmd, args }), timeoutMs, cmd);
const agentWd = (serial, req, timeoutMs = 300000) => toAgent(serial, (id) => ({ t: 'wd', id, serial, ...req }), timeoutMs, 'The Appium command');

// ---------------- booking ----------------
function acquire(d, user) {
  if (d.owner && (d.owner.userId !== user.id || d.owner.run)) return false;
  clearTimeout(d.releaseTimer);
  d.owner = { user: user.name, userId: user.id, since: d.owner ? d.owner.since : Date.now() };
  broadcast();
  return true;
}
function release(d, user, force) {
  if (!d.owner || d.owner.run || (!force && d.owner.userId !== user.id)) return false;
  clearTimeout(d.releaseTimer);
  d.owner = null;
  broadcast();
  return true;
}

// ---------------- video relay ----------------
function stream(serial) {
  if (!streams.has(serial)) streams.set(serial, { viewers: new Set(), recorders: new Set(), gop: [], bytes: 0 });
  return streams.get(serial);
}
function setWatch(serial, on) {
  const d = devices.get(serial);
  const a = d && agents.get(d.agentId);
  if (a && a.ws.readyState === 1) a.ws.send(JSON.stringify({ t: on ? 'watch' : 'unwatch', serial }));
}
const consumers = (s) => s.viewers.size + s.recorders.size;
function dropConsumer(serial, s) { if (!consumers(s)) { setWatch(serial, false); s.gop = []; s.bytes = 0; } }
function onFrame(serial, f) {
  const s = streams.get(serial);
  if (!s) return;
  // Keep everything since the latest keyframe so a new viewer or recording starts with a picture
  if (F.isKey(f) || F.kindOf(f) === F.KIND_JPEG) { s.gop = [f]; s.bytes = f.length; } else if (s.gop.length && s.bytes < 16 * 1024 * 1024) { s.gop.push(f); s.bytes += f.length; }
  for (const v of s.viewers) sendToViewer(v, f);
  for (const r of s.recorders) r(f);
}
function sendToViewer(v, f) {
  if (v.readyState !== 1) return;
  const key = F.isKey(f);
  if (v.bufferedAmount > 2 * 1024 * 1024 && !key) { v.needKey = true; return; }
  if (v.needKey && !key) return;
  v.needKey = false;
  v.sent = (v.sent || 0) + 1;
  v.send(f, { binary: true });
}
// Record a phone's screen; returns a function that stops the recording
function record(serial, fn) {
  const s = stream(serial);
  s.gop.forEach(fn);
  s.recorders.add(fn);
  if (consumers(s) === 1) setWatch(serial, true);
  agentCommand(serial, 'key-frame', {}, 5000).catch(() => {});
  return () => { s.recorders.delete(fn); dropConsumer(serial, s); };
}
function watchLog(serial, fn) {
  logWatchers.set(serial, fn);
  const send = (on) => { const d = devices.get(serial); const a = d && agents.get(d.agentId); if (a && a.ws.readyState === 1) a.ws.send(JSON.stringify({ t: 'watchlog', serial, on })); };
  send(true);
  return () => { if (logWatchers.get(serial) === fn) { logWatchers.delete(serial); send(false); } };
}

const farm = { devices, agents, pendingFiles, events, publicDevice, broadcast, agentCommand, agentWd, acquire, release, record, watchLog };

// ---------------- HTTP ----------------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (req.socket.encrypted) res.set('Strict-Transport-Security', 'max-age=31536000');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  next();
});

const bearer = (headers) => (headers.authorization || '').replace(/^Bearer /, '');
function agentFromToken(token) {
  if (store.isLocalAgent(token)) return { id: 'local', name: os.hostname() };
  return store.checkAgentToken(token);
}
// Agents fetch the signed WebDriverAgent and uploaded apps here (agent token required)
app.get('/agent-files/:id', (req, res) => {
  if (!agentFromToken(bearer(req.headers))) return res.status(401).end();
  const f = pendingFiles.get(req.params.id);
  if (!f) return res.status(404).end();
  res.set('content-type', 'application/octet-stream');
  const s = crypt.decryptStream(f.path);
  s.on('error', () => res.destroy());
  s.pipe(res);
});

app.use(express.static(path.join(__dirname, '..', 'public')));

const webdriver = require('./webdriver')(app, farm, auth); // /wd/hub, API-key auth
require('./mcp')(app, farm, auth); // /mcp, API-key auth

app.use('/api', express.json({ limit: '1mb' }));
const hubInfo = () => ({ selfSigned: !!(tlsInfo && tlsInfo.selfSigned), fingerprint: tlsInfo && tlsInfo.selfSigned ? tlsInfo.fingerprint : null, version: require('../package.json').version });
app.get('/api/me', (req, res) => {
  if (auth.needsSetup()) return res.json({ setup: true });
  const user = auth.fromRequest(req.headers);
  if (!user) return res.status(401).json({ error: 'Sign in' });
  res.json({ user: auth.publicUser(user), hub: hubInfo() });
});
app.use('/api', (req, res, next) => {
  if (['/setup', '/login', '/logout'].includes(req.path)) return next();
  req.user = auth.fromRequest(req.headers);
  if (!req.user) return res.status(401).json({ error: 'Sign in' });
  next();
});
auth.routes(app, { onChange: broadcast, cookieSecure: process.env.COOKIE_SECURE === '1' });
runs.routes(app, { stopRun: webdriver.stopRun, canSeePhone: auth.canUse });

const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => {
  if (!res.headersSent) res.status(e.status || 500).json({ error: e.message.split('\n')[0] });
});
const admin = (fn) => wrap((req, res) => { if (req.user.role !== 'admin') throw auth.fail(403, 'Only an admin can do this'); return fn(req, res); });
function getDevice(req, res) {
  const d = devices.get(req.params.serial);
  if (!d || !auth.canUse(req.user, d.serial)) { res.status(404).json({ error: 'No such phone' }); return null; }
  return d;
}
function owned(req, res) {
  const d = getDevice(req, res);
  if (!d) return null;
  if (d.owner && d.owner.run) { res.status(409).json({ error: 'A test is running on this phone' }); return null; }
  if (!d.owner || d.owner.userId !== req.user.id) { res.status(403).json({ error: 'Take this phone first' }); return null; }
  return d;
}

app.get('/api/devices', (req, res) => res.json(listFor(req.user)));
app.post('/api/devices/:serial/acquire', (req, res) => {
  const d = getDevice(req, res); if (!d) return;
  if (!acquire(d, req.user)) return res.status(409).json({ error: d.owner.run ? 'A test is running on this phone' : `In use by ${d.owner.user}` });
  res.json(publicDevice(d));
});
app.post('/api/devices/:serial/release', (req, res) => {
  const d = getDevice(req, res); if (!d) return;
  if (d.owner && d.owner.run) return res.status(409).json({ error: 'A test is running on this phone. Stop the test from Test runs' });
  release(d, req.user, !!(req.body && req.body.force));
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

// Install on a phone: a one-off file, or an app from the library ({ app: "mf://id" })
app.post('/api/devices/:serial/install', upload.single('app'), wrap(async (req, res) => {
  const plain = req.file && req.file.path;
  const d = owned(req, res);
  if (!d) { if (plain) fs.unlink(plain, () => {}); return; }
  const wantExt = d.info.platform === 'ios' ? '.ipa' : '.apk';
  let id; let fileName; let temp = null;
  const ref = req.body && req.body.app;
  if (typeof ref === 'string' && ref.startsWith('mf://')) {
    const meta = apps.get(ref.slice(5));
    if (!meta) return res.status(404).json({ error: 'No such app in the library' });
    if (meta.platform !== d.info.platform) return res.status(400).json({ error: `This phone needs an ${wantExt} file` });
    id = `app-${meta.id}`; fileName = meta.name; pendingFiles.set(id, { path: meta.path });
  } else {
    if (!req.file) return res.status(400).json({ error: 'Choose a file' });
    if (path.extname(req.file.originalname).toLowerCase() !== wantExt) { fs.unlink(plain, () => {}); return res.status(400).json({ error: `This phone needs an ${wantExt} file` }); }
    id = crypto.randomBytes(16).toString('hex'); fileName = req.file.originalname;
    temp = path.join(uploadDir, `${id}.enc`);
    try { await crypt.encryptFile(plain, temp); } finally { fs.unlink(plain, () => {}); }
    pendingFiles.set(id, { path: temp });
  }
  try {
    await agentCommand(d.serial, 'install', { fileId: id, fileName }, 10 * 60 * 1000);
    res.json({ ok: true });
  } finally {
    if (temp) { pendingFiles.delete(id); fs.unlink(temp, () => {}); }
  }
}));

// ---- app library ----
app.get('/api/apps', (req, res) => res.json(apps.all()));
app.post('/api/apps', upload.single('app'), wrap(async (req, res) => {
  if (!req.file) throw auth.fail(400, 'Choose an .apk or .ipa file (form field "app")');
  res.json(await apps.add(req.file.path, req.file.originalname, req.user));
}));
app.delete('/api/apps/:id', wrap((req, res) => { apps.remove(req.params.id); res.json({ ok: true }); }));

// ---- machines (agents) ----
const machineView = (a) => ({ name: a.name, os: a.os, automation: a.automation || null, phones: [...devices.values()].filter((d) => d.agentId === a.id).length });
app.get('/api/machines', (req, res) => res.json([...agents.values()].map(machineView)));
app.get('/api/admin/machines', admin((req, res) => {
  const w = wda.info();
  res.json({
    connected: [...agents.values()].map((a) => ({ ...machineView(a), tokenId: a.tokenId })),
    tokens: store.agents().map(({ id, name, created }) => ({ id, name, created })),
    wda: w ? { bundleId: w.bundleId, team: w.team, devices: w.devices.length, allDevices: w.allDevices, expires: w.expires, expired: w.expired } : null,
    hub: hubInfo(),
  });
}));
app.post('/api/admin/machines', admin((req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 64);
  if (!name) throw auth.fail(400, 'Give the machine a name');
  res.json({ name, token: store.addAgentToken(name), fingerprint: hubInfo().fingerprint });
}));
app.delete('/api/admin/machines/:id', admin((req, res) => {
  store.revokeAgent(req.params.id);
  agents.forEach((a) => { if (a.tokenId === req.params.id) a.ws.close(4001, 'revoked'); });
  res.json({ ok: true });
}));
app.use('/api', (req, res) => res.status(404).json({ error: 'No such API' }));

// ---------------- WebSockets ----------------
const server = tlsInfo ? https.createServer({ cert: tlsInfo.cert, key: tlsInfo.key, minVersion: 'TLSv1.2' }, app) : http.createServer(app);
const uiWss = new WebSocketServer({ noServer: true });
const screenWss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const agentWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 128 * 1024 * 1024 });

const localServer = tlsInfo ? http.createServer(app) : null;
const onUpgrade = (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/agent') {
    const who = agentFromToken(bearer(req.headers));
    if (!who) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    agentWss.handleUpgrade(req, socket, head, (ws) => agentWss.emit('connection', ws, req, who));
    return;
  }
  const user = auth.fromRequest(req.headers);
  const target = pathname === '/ws/screen' ? screenWss : pathname === '/ws' ? uiWss : null;
  if (!user || !target) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req, user));
};
server.on('upgrade', onUpgrade);
if (localServer) localServer.on('upgrade', onUpgrade);

// --- agents ---
agentWss.on('connection', (ws, req, who) => {
  const id = crypto.randomUUID();
  const a = { id, name: who.name, os: '', ws, pending: new Map(), tokenId: who.id };
  agents.set(id, a);
  const w = wda.info();
  if (w) pendingFiles.set('wda', { path: w.file });
  ws.send(JSON.stringify({ t: 'welcome', wda: w ? { bundleId: w.bundleId, appName: w.appName, hash: w.hash, devices: w.devices, allDevices: w.allDevices, expired: w.expired } : null }));

  ws.on('message', (raw, isBinary) => {
    if (isBinary) { const { serial, frame } = F.unwrap(raw); const d = devices.get(serial); if (d && d.agentId === id) onFrame(serial, Buffer.from(frame)); return; }
    let m; try { m = JSON.parse(raw); } catch (_) { return; }
    if (m.t === 'hello') { a.name = m.name || a.name; a.os = m.os; a.automation = m.automation || null; console.log(`[hub] machine "${a.name}" connected (${a.os})`); }
    if (m.t === 'devices') {
      const seen = new Set();
      for (const info of m.devices) {
        seen.add(info.serial);
        const d = devices.get(info.serial);
        if (d) { d.info = info; d.agentId = id; } else devices.set(info.serial, { serial: info.serial, agentId: id, info, owner: null });
        const s = streams.get(info.serial);
        if (s && consumers(s)) setWatch(info.serial, true);
      }
      for (const [serial, d] of devices) if (d.agentId === id && !seen.has(serial)) { devices.delete(serial); events.emit('device-gone', serial); }
      broadcast();
    }
    if (m.t === 'res' || m.t === 'wdres') {
      const p = a.pending.get(m.id);
      if (!p) return;
      a.pending.delete(m.id); clearTimeout(p.t);
      if (m.t === 'wdres') p.resolve({ status: m.status, body: m.body });
      else if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
    }
    if (m.t === 'log') { const fn = logWatchers.get(m.serial); if (fn) fn(m.data); }
  });
  ws.on('close', () => {
    agents.delete(id);
    a.pending.forEach((p) => { clearTimeout(p.t); p.reject(new Error('The machine this phone is plugged into disconnected')); });
    for (const [serial, d] of devices) if (d.agentId === id) { devices.delete(serial); events.emit('device-gone', serial); }
    console.log(`[hub] machine "${a.name}" disconnected`);
    broadcast();
  });
});

// --- viewers ---
screenWss.on('connection', (ws, req, user) => {
  const serial = new URL(req.url, 'http://x').searchParams.get('serial');
  if (!devices.has(serial) || !auth.canUse(user, serial)) { ws.close(4004, 'no such phone'); return; }
  const s = stream(serial);
  const opened = Date.now();
  flog.write(`[hub] viewer opened for ${serial} (${s.gop.length} cached frames, ${consumers(s)} already watching)`);
  ws.on('error', (e) => flog.write(`[hub] viewer error: ${e.message}`));
  ws.needKey = true;
  s.viewers.add(ws);
  for (const f of s.gop) sendToViewer(ws, f);
  if (consumers(s) === 1) setWatch(serial, true);
  agentCommand(serial, 'key-frame', {}, 5000).catch(() => {});
  ws.on('message', () => agentCommand(serial, 'key-frame', {}, 5000).catch(() => {}));
  ws.on('close', (code, reason) => { flog.write(`[hub] viewer closed for ${serial} after ${Date.now() - opened} ms (code ${code} ${reason || ''}, ${ws.sent || 0} frames sent)`); s.viewers.delete(ws); dropConsumer(serial, s); });
});

// --- dashboard: phone list + control ---
const CONTROL = new Set(['tap', 'longpress', 'swipe', 'text', 'key', 'launch', 'rotate']);
uiWss.on('connection', (ws, req, user) => {
  const using = new Set();
  ws.userId = user.id;
  uiClients.add(ws);
  ws.send(JSON.stringify({ type: 'devices', devices: listFor(user) }));
  ws.on('message', async (raw) => {
    let m; try { m = JSON.parse(raw); } catch (_) { return; }
    const reply = (x) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ack', id: m.id, ...x }));
    const d = devices.get(m.serial);
    if (d && d.owner && d.owner.run) return reply({ error: 'A test is running on this phone' });
    if (!d || !d.owner || d.owner.userId !== user.id) return reply({ error: 'Take this phone first' });
    if (!CONTROL.has(m.cmd)) return reply({ error: `Unknown command ${m.cmd}` });
    using.add(d); clearTimeout(d.releaseTimer);
    const { id, serial, cmd, ...args } = m;
    try { await agentCommand(serial, cmd, args, 30000); reply({ ok: true }); } catch (e) { reply({ error: e.message }); }
  });
  ws.on('close', () => {
    uiClients.delete(ws);
    using.forEach((d) => {
      if (d.owner && d.owner.userId === user.id && !d.owner.run) {
        clearTimeout(d.releaseTimer);
        d.releaseTimer = setTimeout(() => release(d, user), RELEASE_GRACE_MS);
      }
    });
  });
});

function start({ withLocalAgent = false } = {}) {
  return new Promise((resolve) => {
    if (localServer) localServer.listen(LOCAL_PORT, '127.0.0.1');
    server.listen(PORT, () => {
      const proto = tlsInfo ? 'https' : 'http';
      if (localServer) {
        console.log(`[hub] dashboard on this computer:   http://localhost:${LOCAL_PORT}`);
        console.log(`[hub] dashboard from other computers: https://<this computer's address>:${PORT}`);
      } else console.log(`[hub] dashboard: http://localhost:${PORT}`);
      if (auth.needsSetup()) console.log('[hub] first run: open the dashboard to create the admin account');
      if (tlsInfo && tlsInfo.selfSigned) console.log(`[hub] self-signed certificate, fingerprint ${tlsInfo.fingerprint}`);
      const w = wda.info();
      if (!w) console.log('[hub] iPhones: no signed WebDriverAgent on this hub yet. Run ./setup-wda.sh once.');
      else if (w.expired) console.log('[hub] iPhones: the signing profile has expired. Renew it at developer.apple.com and rerun ./setup-wda.sh.');
      else console.log(`[hub] iPhones: WebDriverAgent ${w.bundleId} ready for ${w.allDevices ? 'any iPhone' : `${w.devices.length} registered iPhone(s)`}`);
      if (withLocalAgent) {
        const Agent = require('../agent');
        new Agent({ hubUrl: `http://127.0.0.1:${localServer ? LOCAL_PORT : PORT}`, token: store.localAgentToken, fingerprint: '' }).start();
      }
      resolve({ server, tls: tlsInfo });
    });
  });
}

module.exports = { start };

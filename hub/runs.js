// Test history. One "run" per automated session: commands, device log, screenshots and a video,
// all encrypted at rest under data/runs/<id>/.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const crypt = require('./crypt');
const F = require('../shared/frame');

const root = path.join(store.dataDir, 'runs');
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
const RETENTION_DAYS = Number(process.env.RUN_RETENTION_DAYS || 30);
const VIDEO_MAX = Number(process.env.RUN_VIDEO_MAX_MB || 300) * 1024 * 1024;
const LOG_MAX = 8 * 1024 * 1024;
const MAX_SHOTS = 60;
const FINAL = new Set(['passed', 'failed']);

const indexFile = path.join(root, 'index.enc');
let list = [];
try { list = JSON.parse(crypt.decryptBuffer(indexFile).toString()); } catch (_) { list = []; }
// A hub restart ends whatever was running
list.forEach((r) => { if (r.status === 'running') { r.status = 'error'; r.reason = 'The hub restarted during this test'; r.ended = r.ended || r.started; } });
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => crypt.encryptBuffer(Buffer.from(JSON.stringify(list)), indexFile).catch(() => {}), 200);
}
const dirOf = (id) => path.join(root, id);
const live = new Map(); // id -> Run

class Run {
  constructor(meta) {
    this.meta = meta;
    this.commands = [];
    this.logChunks = []; this.logBytes = 0;
    this.videoBytes = 0;
    this.dir = dirOf(meta.id);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.video = crypt.encryptWriter(path.join(this.dir, 'video.enc'));
    this.t0 = Date.parse(meta.started);
  }

  command(entry) { this.commands.push(entry); this.meta.commands = this.commands.length; }

  frame(f) {
    if (this.videoBytes > VIDEO_MAX) return;
    if (!this.videoBytes && !F.isKey(f)) return; // a recording must open on a keyframe
    // Stamp with time since the run started, so video and command timeline line up
    const g = Buffer.from(f);
    g.writeBigUInt64BE(BigInt(Math.max(0, Date.now() - this.t0) * 1000), 2);
    const len = Buffer.alloc(4); len.writeUInt32BE(g.length);
    this.video.write(Buffer.concat([len, g]));
    this.videoBytes += g.length + 4;
    if (!this.meta.video) { this.meta.video = F.kindOf(f) === F.KIND_H264 ? 'h264' : 'jpeg'; save(); }
  }

  log(text) {
    if (this.logBytes > LOG_MAX) return;
    this.logChunks.push(text); this.logBytes += text.length;
  }

  shot(png) {
    const n = this.meta.shots || 0;
    if (n >= MAX_SHOTS) return;
    this.meta.shots = n + 1;
    this.meta.shotTimes = [...(this.meta.shotTimes || []), Date.now() - this.t0];
    crypt.encryptBuffer(png, path.join(this.dir, `shot-${n}.enc`)).catch(() => {});
  }

  setStatus(status, reason) { if (FINAL.has(status)) { this.meta.status = status; this.meta.reason = reason ? String(reason).slice(0, 500) : undefined; this.verdict = true; save(); } }

  async finish(status, reason) {
    if (this.finished) return;
    this.finished = true;
    live.delete(this.meta.id);
    const m = this.meta;
    m.ended = new Date().toISOString();
    // A verdict the test set itself survives a normal ending; errors, timeouts and stops always show
    if (!(status === 'done' && this.verdict)) { m.status = status; if (reason) m.reason = reason; }
    if (m.status === 'running') m.status = 'done';
    save();
    await this.video.end();
    await crypt.encryptBuffer(Buffer.from(JSON.stringify(this.commands)), path.join(this.dir, 'commands.enc')).catch(() => {});
    await crypt.encryptBuffer(Buffer.from(this.logChunks.join('')), path.join(this.dir, 'log.enc')).catch(() => {});
    this.logChunks = [];
  }
}

function start({ name, build, user, device, caps }) {
  const meta = {
    id: crypto.randomBytes(8).toString('hex'),
    name: String(name || 'Untitled test').slice(0, 200), build: build ? String(build).slice(0, 100) : undefined,
    status: 'running', started: new Date().toISOString(),
    userId: user.id, user: user.name,
    device: { serial: device.serial, name: device.name, platform: device.platform, version: device.version, host: device.host },
    caps, commands: 0, shots: 0,
  };
  list.unshift(meta);
  const run = new Run(meta);
  live.set(meta.id, run);
  save();
  return run;
}

function remove(id) {
  list = list.filter((r) => r.id !== id);
  save();
  fs.rm(dirOf(id), { recursive: true, force: true }, () => {});
}
function prune() {
  const cutoff = Date.now() - RETENTION_DAYS * 86400000;
  list.filter((r) => r.status !== 'running' && Date.parse(r.started) < cutoff).forEach((r) => remove(r.id));
}
prune();
setInterval(prune, 6 * 3600 * 1000).unref();

const get = (id) => list.find((r) => r.id === id);
async function readJson(id, name, fallback) {
  try { return JSON.parse(crypt.decryptBuffer(path.join(dirOf(id), name)).toString()); } catch (_) { return fallback; }
}

function routes(app, { stopRun, canSeePhone }) {
  const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => { if (!res.headersSent) res.status(e.status || 500).json({ error: e.message }); });
  // People see their own runs and runs on phones they are allowed to use; admins see all
  const canSee = (req, r) => req.user.role === 'admin' || r.userId === req.user.id || canSeePhone(req.user, r.device.serial);
  const find = (req, res) => { const r = get(req.params.id); if (!r || !canSee(req, r)) { res.status(404).json({ error: 'No such test run' }); return null; } return r; };
  const canEdit = (req, r) => req.user.role === 'admin' || r.userId === req.user.id;

  app.get('/api/runs', wrap((req, res) => {
    const { status, platform, q, mine } = req.query;
    const needle = String(q || '').toLowerCase();
    const mineToSee = list.filter((r) => canSee(req, r));
    const out = mineToSee.filter((r) => (!status || status === 'all' || r.status === status || (status === 'failed' && ['error', 'timeout'].includes(r.status)))
      && (!platform || r.device.platform === platform)
      && (!mine || r.userId === req.user.id)
      && (!needle || `${r.name} ${r.build || ''} ${r.device.name} ${r.user}`.toLowerCase().includes(needle)));
    const counts = {};
    mineToSee.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; });
    res.json({ runs: out.slice(0, Number(req.query.limit) || 200), total: out.length, counts });
  }));

  app.get('/api/runs/:id', wrap(async (req, res) => {
    const r = find(req, res); if (!r) return;
    const run = live.get(r.id);
    res.json({ ...r, canEdit: canEdit(req, r), commandLog: run ? run.commands : await readJson(r.id, 'commands.enc', []) });
  }));

  app.get('/api/runs/:id/log', wrap((req, res) => {
    const r = find(req, res); if (!r) return;
    const run = live.get(r.id);
    res.type('text/plain; charset=utf-8');
    if (run) return res.send(run.logChunks.join(''));
    try { res.send(crypt.decryptBuffer(path.join(dirOf(r.id), 'log.enc'))); } catch (_) { res.send(''); }
  }));

  // Frames as [u32 length][frame], the same frame format as live video
  app.get('/api/runs/:id/video', wrap((req, res) => {
    const r = find(req, res); if (!r) return;
    if (live.has(r.id)) return res.status(409).json({ error: 'The video is ready when the test ends' });
    const p = path.join(dirOf(r.id), 'video.enc');
    if (!r.video || !fs.existsSync(p)) return res.status(404).json({ error: 'No video for this run' });
    res.type('application/octet-stream');
    const s = crypt.decryptStream(p);
    s.on('error', () => res.destroy());
    s.pipe(res);
  }));

  // Raw H.264 for VLC / ffmpeg
  app.get('/api/runs/:id/video.h264', wrap(async (req, res) => {
    const r = find(req, res); if (!r) return;
    if (r.video !== 'h264' || live.has(r.id)) return res.status(404).json({ error: 'No H.264 video for this run' });
    const all = await crypt.decryptToBuffer(path.join(dirOf(r.id), 'video.enc'));
    const parts = [];
    for (let i = 0; i + 4 <= all.length;) { const n = all.readUInt32BE(i); parts.push(all.subarray(i + 4 + 10, i + 4 + n)); i += 4 + n; }
    res.set('content-disposition', `attachment; filename="${r.name.replace(/[^\w.-]+/g, '_')}-${r.id}.h264"`).type('application/octet-stream').send(Buffer.concat(parts));
  }));

  app.get('/api/runs/:id/shots/:n', wrap((req, res) => {
    const r = find(req, res); if (!r) return;
    try { res.type('image/png').send(crypt.decryptBuffer(path.join(dirOf(r.id), `shot-${Number(req.params.n)}.enc`))); } catch (_) { res.status(404).end(); }
  }));

  app.put('/api/runs/:id', wrap((req, res) => {
    const r = find(req, res); if (!r) return;
    if (!canEdit(req, r)) return res.status(403).json({ error: 'Only the person who ran it, or an admin, can change this run' });
    const { status, reason, name } = req.body;
    if (status) {
      if (!FINAL.has(status)) return res.status(400).json({ error: 'Status is passed or failed' });
      const run = live.get(r.id);
      if (run) run.setStatus(status, reason); else { r.status = status; r.reason = reason ? String(reason).slice(0, 500) : undefined; }
    }
    if (name) r.name = String(name).slice(0, 200);
    save();
    res.json(r);
  }));

  app.post('/api/runs/:id/stop', wrap(async (req, res) => {
    const r = find(req, res); if (!r) return;
    if (!canEdit(req, r)) return res.status(403).json({ error: 'Only the person who ran it, or an admin, can stop this run' });
    await stopRun(r.id, `Stopped by ${req.user.name}`);
    res.json(get(r.id));
  }));

  app.delete('/api/runs/:id', wrap((req, res) => {
    const r = find(req, res); if (!r) return;
    if (!canEdit(req, r)) return res.status(403).json({ error: 'Only the person who ran it, or an admin, can delete this run' });
    if (live.has(r.id)) return res.status(409).json({ error: 'Stop the run first' });
    remove(r.id);
    res.json({ ok: true });
  }));
}

module.exports = { start, get, routes, live };

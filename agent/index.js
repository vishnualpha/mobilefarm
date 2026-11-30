// mobilefarm agent: runs next to the phones, dials out to the hub over TLS (wss://).
// Works behind NAT/firewalls; nothing listens on this machine except localhost helpers.
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const cfg = require('./config');
const F = require('../shared/frame');
const IosDriver = require('./ios/driver');
const AndroidDriver = require('./android/driver');

const tls = require('tls');

const normFp = (f) => (f || '').replace(/:/g, '').toUpperCase();

// Pinning for self-signed hubs: fetch the certificate without sending anything, check its
// SHA-256 fingerprint, then trust exactly that certificate (and nothing else) for real connections.
function fetchPinnedCert(url, fingerprint) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: u.hostname, port: Number(u.port || 443), servername: u.hostname.match(/^[\d.]+$/) ? undefined : u.hostname, rejectUnauthorized: false }, () => {
      const cert = sock.getPeerCertificate();
      sock.destroy();
      if (!cert || !cert.raw) return reject(new Error('hub sent no certificate'));
      if (normFp(cert.fingerprint256) !== normFp(fingerprint)) {
        return reject(new Error(`hub certificate fingerprint mismatch (got ${cert.fingerprint256.slice(0, 23)}…); refusing to connect`));
      }
      resolve(`-----BEGIN CERTIFICATE-----\n${cert.raw.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`);
    });
    sock.setTimeout(10000, () => { sock.destroy(); reject(new Error('timeout fetching hub certificate')); });
    sock.on('error', reject);
  });
}

function tlsOptions(url, fingerprint, pinnedPem) {
  if (!url.startsWith('https') || !fingerprint) return {}; // real certificate: normal CA validation
  return {
    ca: pinnedPem,
    // Chain is validated against the pinned cert; the name check becomes a fingerprint check
    checkServerIdentity: (_host, cert) => (normFp(cert.fingerprint256) === normFp(fingerprint)
      ? undefined : new Error('hub certificate fingerprint mismatch')),
  };
}

class Agent {
  constructor({ hubUrl = cfg.hubUrl, token = cfg.agentToken, fingerprint = process.env.HUB_FINGERPRINT || '' } = {}) {
    this.hubUrl = hubUrl;
    this.token = token;
    this.fingerprint = fingerprint;
    this.drivers = [];
    this.watching = new Set();
    this.ws = null;
  }

  start() {
    if (IosDriver.available()) this.drivers.push(new IosDriver()); else console.log('[agent] iOS: go-ios not found, skipping');
    if (AndroidDriver.available()) this.drivers.push(new AndroidDriver()); else console.log('[agent] Android: adb not found, skipping');
    for (const d of this.drivers) {
      d.on('change', () => this.sendDevices());
      d.on('frame', (serial, f) => this.sendFrame(serial, f));
      d.wdaSource = { info: () => this.wdaInfo, fetch: () => this.fetchWda() };
    }
    this.connect();
  }

  device(serial) {
    for (const d of this.drivers) { const dev = d.get(serial); if (dev) return dev; }
    return null;
  }

  list() { return this.drivers.flatMap((d) => d.list()); }

  async connect() {
    if (this.hubUrl.startsWith('https') && this.fingerprint && !this.pinned) {
      try { this.pinned = await fetchPinnedCert(this.hubUrl, this.fingerprint); } catch (e) {
        console.warn(`[agent] ${e.message}`);
        setTimeout(() => this.connect(), 5000);
        return;
      }
    }
    const wsUrl = `${this.hubUrl.replace(/^http/, 'ws')}/agent`;
    const ws = new WebSocket(wsUrl, {
      headers: { authorization: `Bearer ${this.token}` },
      perMessageDeflate: false,
      ...tlsOptions(this.hubUrl, this.fingerprint, this.pinned),
    });
    this.ws = ws;
    ws.on('open', () => {
      console.log(`[agent] connected to hub ${this.hubUrl}`);
      ws.send(JSON.stringify({ t: 'hello', name: cfg.name, os: `${os.platform()} ${os.release()}`, platforms: this.drivers.map((d) => d.constructor.name) }));
      this.sendDevices(true);
    });
    ws.on('message', (raw, isBinary) => { if (!isBinary) this.onMessage(JSON.parse(raw)); });
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.watching.forEach((s) => { const dev = this.device(s); if (dev) dev.removeWatcher(); });
      this.watching.clear();
      console.warn(`[agent] hub connection closed (${code} ${reason || ''}); reconnecting`);
      setTimeout(() => this.connect(), 3000);
    });
    ws.on('error', (e) => console.warn(`[agent] ${e.message}`));
  }

  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  sendDevices(now) {
    clearTimeout(this.devTimer);
    const go = () => this.send({ t: 'devices', devices: this.list() });
    if (now) go(); else this.devTimer = setTimeout(go, 100);
  }

  sendFrame(serial, f) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || !this.watching.has(serial)) return;
    // Slow uplink: drop deltas until the next keyframe rather than build up delay
    if (ws.bufferedAmount > 4 * 1024 * 1024 && !F.isKey(f)) return;
    ws.send(F.wrap(serial, f), { binary: true });
  }

  // Download the hub's signed WebDriverAgent and unpack it; returns the .app path and a cleanup function
  async fetchWda() {
    const tgz = await this.download('wda', 'wda.tgz');
    const dir = path.dirname(tgz);
    require('child_process').execFileSync('tar', ['-xzf', tgz, '-C', dir]);
    return { app: path.join(dir, this.wdaInfo.appName), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  async onMessage(m) {
    if (m.t === 'welcome') {
      this.wdaInfo = m.wda;
      if (m.wda && !process.env.WDA_BUNDLE_ID) { cfg.ios.wda.bundleId = m.wda.bundleId; cfg.ios.wda.testRunnerBundleId = m.wda.bundleId; }
      if (!this.started) { this.started = true; this.drivers.forEach((d) => d.start()); }
      return;
    }
    if (m.t === 'watch' || m.t === 'unwatch') {
      const dev = this.device(m.serial);
      if (!dev) return;
      if (m.t === 'watch' && !this.watching.has(m.serial)) { this.watching.add(m.serial); dev.addWatcher(); }
      if (m.t === 'unwatch' && this.watching.has(m.serial)) { this.watching.delete(m.serial); dev.removeWatcher(); }
      return;
    }
    if (m.t !== 'cmd') return;
    const reply = (x) => this.send({ t: 'res', id: m.id, ...x });
    const dev = this.device(m.serial);
    if (!dev) return reply({ error: 'Device not on this agent' });
    let tmp = null;
    try {
      const args = { ...(m.args || {}) };
      if (m.cmd === 'install') { tmp = await this.download(args.fileId, args.fileName); args.file = tmp; }
      const result = await dev.command(m.cmd, args);
      reply({ ok: true, result: result === undefined ? null : result });
    } catch (e) {
      reply({ error: e.message.split('\n')[0] });
    } finally {
      if (tmp) fs.unlink(tmp, () => {});
    }
  }

  // Pull an uploaded app from the hub over the same TLS channel rules
  async download(fileId, fileName) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobilefarm-'));
    const ext = path.extname(fileName || '').toLowerCase() || '.bin';
    const dest = path.join(dir, `app${ext}`);
    const url = new URL(`${this.hubUrl}/agent-files/${encodeURIComponent(fileId)}`);
    const mod = url.protocol === 'https:' ? require('https') : require('http');
    await new Promise((resolve, reject) => {
      const req = mod.get(url, { headers: { authorization: `Bearer ${this.token}` }, ...tlsOptions(this.hubUrl, this.fingerprint, this.pinned) }, (res) => {
        if (res.statusCode !== 200) { res.resume(); reject(new Error(`download failed (${res.statusCode})`)); return; }
        const out = fs.createWriteStream(dest, { mode: 0o600 });
        res.pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
      });
      req.on('error', reject);
    });
    return dest;
  }

  stop() { this.drivers.forEach((d) => d.stop()); if (this.ws) this.ws.close(); }
}

module.exports = Agent;
module.exports.tlsOptions = tlsOptions;

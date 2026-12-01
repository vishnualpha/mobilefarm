// mobilefarm agent: runs next to the phones, dials out to the hub over TLS (wss://).
// Works behind NAT/firewalls; nothing listens on this machine except localhost helpers.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const WebSocket = require('ws');
const cfg = require('./config');
const F = require('../shared/frame');
const flog = require('../shared/log');
const IosDriver = require('./ios/driver');
const AndroidDriver = require('./android/driver');
const Appium = require('./appium');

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

const w3cError = (message) => JSON.stringify({ value: { error: 'unknown error', message, stacktrace: '' } });

class Agent {
  constructor({ hubUrl = cfg.hubUrl, token = cfg.agentToken, fingerprint = process.env.HUB_FINGERPRINT || '' } = {}) {
    this.hubUrl = hubUrl;
    this.token = token;
    this.fingerprint = fingerprint;
    this.drivers = [];
    this.watching = new Set();
    this.logging = new Map(); // serial -> { buf, timer }
    this.appium = new Appium();
    this.ws = null;
  }

  async start() {
    if (IosDriver.available()) this.drivers.push(new IosDriver()); else console.log('[agent] iPhones: go-ios not found, skipping');
    if (AndroidDriver.available()) this.drivers.push(new AndroidDriver()); else console.log('[agent] Android: adb not found, skipping');
    for (const d of this.drivers) {
      d.on('change', () => this.sendDevices());
      d.on('frame', (serial, f) => this.sendFrame(serial, f));
      d.wdaSource = { info: () => this.wdaInfo, fetch: () => this.fetchWda() };
    }
    const a = await this.appium.detect();
    console.log(a.available ? `[agent] automated tests: Appium ${a.version}, drivers: ${a.drivers.join(', ') || 'none installed'}`
      : '[agent] automated tests: off (install Appium to turn on: npm i -g appium && appium driver install uiautomator2)');
    process.once('exit', () => this.appium.stop());
    this.connect();
  }

  device(serial) {
    for (const d of this.drivers) { const dev = d.get(serial); if (dev) return dev; }
    return null;
  }

  list() { return this.drivers.flatMap((d) => d.list()).map((info) => ({ ...info, automation: this.appium.supports(info.platform) })); }

  async connect() {
    if (this.hubUrl.startsWith('https') && this.fingerprint && !this.pinned) {
      try { this.pinned = await fetchPinnedCert(this.hubUrl, this.fingerprint); } catch (e) {
        console.warn(`[agent] ${e.message}`);
        setTimeout(() => this.connect(), 5000);
        return;
      }
    }
    const ws = new WebSocket(`${this.hubUrl.replace(/^http/, 'ws')}/agent`, {
      headers: { authorization: `Bearer ${this.token}` },
      perMessageDeflate: false,
      maxPayload: 128 * 1024 * 1024,
      ...tlsOptions(this.hubUrl, this.fingerprint, this.pinned),
    });
    this.ws = ws;
    ws.on('open', () => {
      console.log(`[agent] connected to hub ${this.hubUrl}`);
      ws.send(JSON.stringify({ t: 'hello', name: cfg.name, os: `${os.platform()} ${os.release()}`, automation: this.appium.info }));
      this.sendDevices(true);
    });
    ws.on('message', (raw, isBinary) => { if (!isBinary) this.onMessage(JSON.parse(raw)).catch((e) => console.warn(`[agent] ${e.message}`)); });
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.watching.forEach((s) => { const dev = this.device(s); if (dev) dev.removeWatcher(); });
      this.watching.clear();
      this.logging.forEach((_, s) => this.setLogging(s, false));
      this.drivers.forEach((d) => d.devices.forEach((dev) => dev.setAutomation(false)));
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

  // Device log lines are batched so a chatty phone doesn't flood the connection
  setLogging(serial, on) {
    const dev = this.device(serial);
    const cur = this.logging.get(serial);
    if (cur) { clearInterval(cur.timer); this.logging.delete(serial); if (dev) dev.stopLogs(); }
    if (!on || !dev) return;
    const state = { buf: '' };
    state.timer = setInterval(() => { if (state.buf) { this.send({ t: 'log', serial, data: state.buf.slice(0, 256 * 1024) }); state.buf = ''; } }, 400);
    this.logging.set(serial, state);
    dev.startLogs((text) => { if (state.buf.length < 512 * 1024) state.buf += text; });
  }

  // Download the hub's signed WebDriverAgent and unpack it; returns the .app path and a cleanup function
  async fetchWda() {
    const tgz = await this.download('wda', 'wda.tgz');
    const dir = path.dirname(tgz);
    require('child_process').execFileSync('tar', ['-xzf', tgz, '-C', dir]);
    return { app: path.join(dir, this.wdaInfo.appName), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  // An app from the hub's library, cached on this machine by id
  async appFile(app) {
    const dir = path.join(os.homedir(), '.mobilefarm', 'apps');
    const dest = path.join(dir, `${app.id}${path.extname(app.fileName).toLowerCase()}`);
    if (fs.existsSync(dest)) return dest;
    const tmp = await this.download(`app-${app.id}`, app.fileName);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(tmp, dest);
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    return dest;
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
      flog.write(`[agent] ${m.t} ${m.serial}`);
      if (m.t === 'watch' && !this.watching.has(m.serial)) { this.watching.add(m.serial); dev.addWatcher(); }
      if (m.t === 'unwatch' && this.watching.has(m.serial)) { this.watching.delete(m.serial); dev.removeWatcher(); }
      return;
    }
    if (m.t === 'watchlog') { this.setLogging(m.serial, m.on); return; }
    if (m.t === 'wd') { await this.webdriver(m); return; }
    if (m.t !== 'cmd') return;
    const reply = (x) => this.send({ t: 'res', id: m.id, ...x });
    const dev = this.device(m.serial);
    if (!dev) { reply({ error: 'That phone is not on this machine any more' }); return; }
    let tmp = null;
    try {
      const args = { ...(m.args || {}) };
      if (m.cmd === 'install') {
        if (String(args.fileId).startsWith('app-')) args.file = await this.appFile({ id: args.fileId.slice(4), fileName: args.fileName });
        else { tmp = await this.download(args.fileId, args.fileName); args.file = tmp; }
      }
      const result = await dev.command(m.cmd, args);
      reply({ ok: true, result: result === undefined ? null : result });
    } catch (e) {
      reply({ error: e.message.split('\n')[0] });
    } finally {
      if (tmp) fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    }
  }

  // One WebDriver command from the hub, passed to the local Appium server
  async webdriver(m) {
    const reply = (status, body) => this.send({ t: 'wdres', id: m.id, status, body });
    const dev = this.device(m.serial);
    if (!dev) return reply(500, w3cError('That phone is not on this machine any more'));
    try {
      let { body } = m;
      if (m.newSession) {
        if (!this.appium.supports(dev.platform)) throw new Error(`Appium ${dev.platform === 'ios' ? 'XCUITest' : 'UiAutomator2'} driver is not installed on ${cfg.name}`);
        if (dev.state !== 'ready') throw new Error(`The phone is ${dev.state}`);
        const parsed = JSON.parse(body);
        const caps = parsed.capabilities.alwaysMatch;
        caps.platformName = dev.platform === 'ios' ? 'iOS' : 'Android';
        caps['appium:udid'] = dev.serial;
        caps['appium:deviceName'] = dev.info.name || dev.serial;
        if (!caps['appium:automationName']) caps['appium:automationName'] = dev.platform === 'ios' ? 'XCUITest' : 'UiAutomator2';
        Object.assign(caps, dev.automationCaps());
        if (m.app) caps['appium:app'] = await this.appFile(m.app);
        body = JSON.stringify(parsed);
        await dev.setAutomation(true);
      }
      const r = await this.appium.request(m.method, m.path, body);
      if ((m.newSession && r.status >= 400) || m.endSession) dev.setAutomation(false);
      reply(r.status, r.body);
    } catch (e) {
      if (m.newSession || m.endSession) dev.setAutomation(false);
      reply(500, w3cError(e.message.split('\n')[0]));
    }
  }

  // Pull a file from the hub (same TLS rules as the main connection)
  async download(fileId, fileName) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobilefarm-'));
    const ext = path.extname(fileName || '').toLowerCase() || '.bin';
    const dest = path.join(dir, `app${ext}`);
    const url = new URL(`${this.hubUrl}/agent-files/${encodeURIComponent(fileId)}`);
    const mod = url.protocol === 'https:' ? require('https') : require('http');
    await new Promise((resolve, reject) => {
      const req = mod.get(url, { headers: { authorization: `Bearer ${this.token}` }, ...tlsOptions(this.hubUrl, this.fingerprint, this.pinned) }, (res) => {
        if (res.statusCode !== 200) { res.resume(); reject(new Error(`could not fetch the file from the hub (${res.statusCode})`)); return; }
        const out = fs.createWriteStream(dest, { mode: 0o600 });
        res.pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
      });
      req.on('error', reject);
    });
    return dest;
  }

  stop() { this.drivers.forEach((d) => d.stop()); this.appium.stop(); if (this.ws) this.ws.close(); }
}

module.exports = Agent;
module.exports.tlsOptions = tlsOptions;

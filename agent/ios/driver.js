// iOS devices on this machine: go-ios for USB, WebDriverAgent for input,
// ios-screen helper (macOS) for H.264 video, WDA MJPEG as fallback.
const EventEmitter = require('events');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const cfg = require('../config');
const ios = require('./goios');
const Wda = require('./wda');
const F = require('../../shared/frame');
const flog = require('../../shared/log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETTLE_MS = Number(process.env.IOS_USB_SETTLE_MS || (process.platform === 'darwin' ? 5000 : 0));

// ---------------- video ----------------
class IosVideo {
  constructor(dev) {
    this.dev = dev;
    this.proc = null;
    this.req = null;
    this.mode = null; // 'h264' | 'jpeg'
    this.failures = 0;
    this.h264Failed = !(cfg.video.enabled && (process.platform === 'darwin' || process.env.SCREEN_HELPER) && fs.existsSync(cfg.ios.screenHelper));
  }

  start() {
    if (this.proc || this.req) return;
    if (!this.h264Failed) this.startH264(); else if (this.dev.watchers) this.startJpeg();
  }

  // Turning USB screen mirroring on or off makes the iPhone reconnect on USB, which drops the
  // iOS tunnel and with it WebDriverAgent. So mirroring is switched on once, BEFORE WebDriverAgent
  // starts, and then left on for as long as the phone is plugged in.
  async prepare() {
    if (this.h264Failed || this.proc) return;
    this.gotFrame = false;
    this.startH264();
    const t0 = Date.now();
    while (!this.gotFrame && !this.h264Failed && this.proc && Date.now() - t0 < 15000) await sleep(250);
    await sleep(SETTLE_MS); // let USB and the tunnel come back
  }

  // WebDriverAgent restarts and viewers leaving only pause the screenshot stream; mirroring stays on
  pause() { if (this.req) { this.req.destroy(); this.req = null; } }

  stop() {
    if (this.proc) { const p = this.proc; this.proc = null; p.kill('SIGTERM'); }
    this.pause();
  }

  requestKey() { if (this.proc && this.proc.stdin.writable) this.proc.stdin.write('k\n'); }

  startH264() {
    this.mode = 'h264';
    const args = ['--udid', this.dev.udid, '--max', String(cfg.video.maxSide),
      '--bitrate', String(cfg.video.bitrate), '--fps', String(cfg.video.fps)];
    if (this.dev.info.name) args.push('--name', this.dev.info.name);
    const started = Date.now();
    const proc = spawn(cfg.ios.screenHelper, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    let buf = Buffer.alloc(0);
    let lastErr = '';
    proc.stderr.on('data', (d) => { lastErr = d.toString().trim().split('\n').pop(); flog.write(`[ios-screen ${this.dev.short}] ${lastErr}`); if (process.env.DEBUG) console.log(`[ios-screen] ${lastErr}`); });
    proc.stdin.on('error', () => {});
    proc.stdout.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (buf.length < 4 + len) break;
        // record = [flags][u64 pts][annexb]  →  frame = [kind][flags][pts][annexb]
        this.gotFrame = true;
        this.dev.emitFrame(Buffer.concat([Buffer.from([F.KIND_H264]), buf.subarray(4, 4 + len)]));
        buf = buf.subarray(4 + len);
      }
    });
    proc.on('exit', (code) => {
      flog.write(`[ios ${this.dev.short}] screen mirroring helper exited (${code}) after ${Date.now() - started} ms: ${lastErr}`);
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.dev.stopped) return;
      this.failures = Date.now() - started < 8000 ? this.failures + 1 : 0;
      if (this.failures >= 3) {
        console.warn(`[ios ${this.dev.short}] H.264 unavailable (${lastErr || `exit ${code}`}); using screenshots`);
        this.h264Failed = true;
        this.dev.emit('change');
        if (this.dev.watchers && this.dev.state === 'ready') this.startJpeg();
        return;
      }
      setTimeout(() => !this.dev.stopped && this.start(), 1000 * (this.failures + 1));
    });
  }

  // WDA's MJPEG stream, split into individual JPEGs
  startJpeg() {
    this.mode = 'jpeg';
    if (this.dev.state !== 'ready') return;
    const req = http.get(this.dev.mjpegUrl, (res) => {
      let buf = Buffer.alloc(0);
      res.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          const soi = buf.indexOf(Buffer.from([0xff, 0xd8]));
          if (soi < 0) { buf = Buffer.alloc(0); break; }
          const eoi = buf.indexOf(Buffer.from([0xff, 0xd9]), soi + 2);
          if (eoi < 0) { buf = buf.subarray(soi); break; }
          this.dev.emitFrame(F.frame(F.KIND_JPEG, true, Date.now() * 1000, buf.subarray(soi, eoi + 2)));
          buf = buf.subarray(eoi + 2);
        }
      });
      res.on('end', () => this.retryJpeg(req));
    });
    req.on('error', () => this.retryJpeg(req));
    this.req = req;
  }

  retryJpeg(req) {
    if (this.req !== req) return;
    this.req = null;
    setTimeout(() => this.dev.watchers && !this.req && this.startJpeg(), 1500);
  }
}

// ---------------- device ----------------
class IosDevice extends EventEmitter {
  constructor(info, slot, driver) {
    super();
    this.driver = driver;
    this.platform = 'ios';
    this.automation = false;
    this.udid = info.udid;
    this.serial = info.udid;
    this.short = info.udid.slice(0, 8);
    this.info = info;
    this.state = 'preparing';
    this.error = null;
    this.children = [];
    this.stopped = false;
    this.restarts = 0;
    this.watchers = 0;
    this.imageMounted = false;
    this.wdaPort = cfg.ios.portBase + slot * 2;
    this.mjpegPort = this.wdaPort + 1;
    this.wdaUrl = `http://127.0.0.1:${this.wdaPort}`;
    this.mjpegUrl = `http://127.0.0.1:${this.mjpegPort}`;
    this.wda = new Wda(this.wdaUrl);
    this.video = new IosVideo(this);
  }

  emitFrame(f) { this.emit('frame', f); }

  setState(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('change');
  }

  // Only ever one start loop per phone: two would each launch WebDriverAgent and knock the other's over
  async start() {
    if (this.startLoop) return;
    this.startLoop = true;
    try { await this.startOnce(); } finally { this.startLoop = false; }
  }

  async startOnce() {
    while (!this.stopped) {
      try {
        this.setState('preparing');
        await this.video.prepare();
        const major = parseInt(this.info.version || '0', 10);
        // The tunnel needs a moment after the phone reconnects, so give it time before complaining
        let tunnel = major < 17 || cfg.ios.skipTunnelCheck;
        for (let i = 0; i < 20 && !tunnel && !this.stopped; i++) { tunnel = await ios.tunnelAgentRunning(); if (!tunnel) await sleep(1000); }
        if (!tunnel) {
          throw new Error('iOS 17+ needs the tunnel: run  sudo ios tunnel start  on this machine and leave it open');
        }
        if (!this.imageMounted) {
          await ios.mountImage(this.udid).then(() => { this.imageMounted = true; })
            .catch((e) => console.warn(`[ios ${this.short}] developer image: ${e.message.split('\n')[0]}`));
        }
        await this.driver.ensureWda(this);
        const wdaProc = ios.runWda(this.udid);
        this.children.push(wdaProc,
          ios.forward(this.udid, this.wdaPort, cfg.ios.wda.devicePort),
          ios.forward(this.udid, this.mjpegPort, cfg.ios.wda.mjpegDevicePort));
        this.wdaProc = wdaProc;
        wdaProc.on('exit', (code) => {
          // An older process finishing late must not take down the current one
          if (!this.stopped && this.wdaProc === wdaProc && this.state === 'ready') this.fail(new Error(`WebDriverAgent exited (${code})`));
        });
        await this.waitForWda();
        await this.wda.ensureSession();
        await this.wda.windowSize();
        await this.wda.setStreamSettings({ fps: cfg.ios.wda.mjpegFps, quality: cfg.ios.wda.mjpegQuality, scale: cfg.ios.wda.mjpegScale })
          .catch(() => {});
        await this.wda.setInteractive(true).catch((e) => flog.write(`[ios ${this.short}] could not turn off action waits: ${e.message}`));
        this.restarts = 0;
        this.setState('ready');
        console.log(`[ios ${this.short}] ready (WebDriverAgent on port ${this.wdaPort}, screen ${this.wda.size.width}x${this.wda.size.height})`);
        if (this.watchers) this.video.start();
        this.watch();
        return;
      } catch (e) {
        this.killChildren();
        if (this.stopped) return;
        this.restarts++;
        const wait = Math.min(60000, 3000 * 2 ** Math.min(this.restarts, 4));
        console.warn(`[ios ${this.short}] start failed: ${e.message.split('\n')[0]} (retry in ${wait / 1000}s)`);
        flog.write(`[ios ${this.short}] ${e.stack || e.message}`);
        this.setState('error', e.message.split('\n')[0]);
        await sleep(wait);
      }
    }
  }

  async waitForWda() {
    const deadline = Date.now() + cfg.ios.wda.startTimeoutMs;
    while (Date.now() < deadline && !this.stopped) {
      try { await this.wda.status(); return; } catch (_) { await sleep(1000); }
    }
    throw new Error('WebDriverAgent did not start in time. Is it installed and signed for this device?');
  }

  watch() {
    clearInterval(this.watchTimer);
    let misses = 0;
    this.watchTimer = setInterval(async () => {
      if (this.state !== 'ready') return;
      try {
        await this.wda.status();
        if (this.automation) { misses = 0; return; } // a test owns the WebDriverAgent session
        const before = JSON.stringify(this.wda.size);
        await this.wda.windowSize();
        if (JSON.stringify(this.wda.size) !== before) this.emit('change');
        misses = 0;
      } catch (e) { if (++misses >= 3) this.fail(e); }
    }, 5000);
  }

  fail(err) {
    if (this.stopped || this.state !== 'ready') return; // already restarting
    console.warn(`[ios ${this.short}] restarting WebDriverAgent: ${err.message}`);
    clearInterval(this.watchTimer);
    this.video.pause();
    this.killChildren();
    this.wda.sessionId = null;
    this.setState('error', err.message);
    setTimeout(() => this.start(), 3000);
  }

  killChildren() {
    for (const c of this.children) { try { c.kill('SIGTERM'); } catch (_) { /* gone */ } }
    this.children = [];
  }

  stop() {
    this.stopped = true;
    this.stopLogs();
    clearInterval(this.watchTimer);
    this.video.stop();
    this.killChildren();
  }

  addWatcher() { clearTimeout(this.idle); this.watchers++; this.video.start(); }
  removeWatcher() {
    this.watchers = Math.max(0, this.watchers - 1);
    if (!this.watchers) { clearTimeout(this.idle); this.idle = setTimeout(() => !this.watchers && this.video.pause(), 15000); }
  }

  // While Appium drives this phone it owns WebDriverAgent's single session; we stay out of its way
  automationCaps() { return { 'appium:webDriverAgentUrl': this.wdaUrl }; }
  async setAutomation(on) {
    if (on) { await this.wda.setInteractive(false).catch(() => {}); this.automation = true; return; } // tests get the normal waits
    if (!this.automation) return;
    this.automation = false; this.wda.sessionId = null;
    if (this.state === 'ready') this.wda.setInteractive(true).catch(() => {});
  }

  startLogs(onText) {
    this.stopLogs();
    this.logProc = ios.syslog(this.udid);
    this.logProc.stdout.on('data', (d) => onText(d.toString()));
    this.logProc.on('error', () => {});
  }
  stopLogs() { if (this.logProc) { this.logProc.kill('SIGTERM'); this.logProc = null; } }

  async readScreen() {
    const tree = await this.wda.req('GET', '/source?format=json', null, 30000);
    const { width, height } = this.wda.size;
    const out = [];
    const walk = (n) => {
      if (!n || out.length >= 250) return;
      const r = n.rect || {};
      const text = n.label || n.value || n.name;
      const type = String(n.type || '').replace(/^XCUIElementType/, '');
      const tappable = /Button|Cell|Link|Switch|TextField|SecureTextField|SearchField|Tab|Icon|Key|MenuItem/.test(type);
      if (n.isVisible !== false && n.isVisible !== '0' && r.width > 0 && r.height > 0 && (text || tappable) && !['Application', 'Window', 'Other'].includes(type)) {
        const el = { type, x: +((r.x + r.width / 2) / width).toFixed(3), y: +((r.y + r.height / 2) / height).toFixed(3) };
        if (text) el.text = String(text).slice(0, 200);
        if (tappable) el.tappable = true;
        if (el.x >= 0 && el.x <= 1 && el.y >= 0 && el.y <= 1) out.push(el);
      }
      (n.children || []).forEach(walk);
    };
    walk(tree);
    return { app: tree && (tree.name || tree.label), elements: out };
  }

  // ---- commands ----
  async command(cmd, a) {
    const t0 = Date.now();
    try {
      const r = await this.run(cmd, a);
      if (cmd !== 'key-frame') flog.write(`[ios ${this.short}] ${cmd}${a && (a.name || a.app || a.orientation) ? ` ${a.name || a.app || a.orientation}` : ''} took ${Date.now() - t0} ms${r && typeof r === 'object' && !r.png ? ` -> ${JSON.stringify(r).slice(0, 120)}` : ''}`);
      return r;
    } catch (e) {
      flog.write(`[ios ${this.short}] command ${cmd} failed: ${e.message}`);
      // The usual reason WebDriverAgent stops answering mid-session: the iOS 17+ tunnel went away
      if (['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT'].includes(e.code) && parseInt(this.info.version || '0', 10) >= 17
        && !cfg.ios.skipTunnelCheck && !(await ios.tunnelAgentRunning())) {
        this.fail(new Error('The iOS tunnel stopped. Run  sudo ios tunnel start  on this machine and leave it open'));
        throw new Error('The iOS tunnel stopped on the machine this iPhone is plugged into. Run "sudo ios tunnel start" there and leave it open');
      }
      throw e;
    }
  }

  async run(cmd, a) {
    if (!['key-frame'].includes(cmd)) flog.write(`[ios ${this.short}] command ${cmd}`);
    if (this.automation && !['apps', 'install', 'key-frame', 'screenshot'].includes(cmd)) throw new Error('A test is running on this phone');
    if (this.state !== 'ready' && !['apps', 'install'].includes(cmd)) throw new Error(`Device is ${this.state}`);
    const w = this.wda;
    switch (cmd) {
      case 'tap': return w.tap(a.x, a.y);
      case 'longpress': return w.longPress(a.x, a.y, a.ms);
      case 'swipe': return w.swipe(a.path);
      case 'text': return w.type(a.value);
      case 'key':
        switch (a.name) {
          case 'home': return w.home();
          case 'lock': case 'power': return w.lock();
          case 'unlock': return w.unlock();
          case 'volumeUp': case 'volumeDown': return w.pressButton(a.name);
          default: throw new Error(`Key ${a.name} is not available on iOS`);
        }
      case 'launch': return w.launch(a.app);
      case 'rotate': await w.rotate(a.orientation); await w.windowSize(); this.emit('change'); return null;
      case 'screenshot': return { png: await w.screenshot() };
      case 'apps': {
        const list = await ios.apps(this.udid);
        return (Array.isArray(list) ? list : []).map((x) => ({
          id: x.CFBundleIdentifier, name: x.CFBundleDisplayName || x.CFBundleName, version: x.CFBundleShortVersionString,
        })).filter((x) => x.id);
      }
      case 'install': await ios.install(this.udid, a.file); return null;
      case 'source': return this.readScreen();
      case 'key-frame': this.video.requestKey(); return null;
      default: throw new Error(`Unknown command ${cmd}`);
    }
  }

  toJSON() {
    return {
      serial: this.serial,
      platform: 'ios',
      name: this.info.name || this.udid,
      model: this.info.model,
      version: this.info.version,
      state: this.state,
      error: this.error,
      screen: this.wda.size,
      video: this.video.h264Failed ? 'jpeg' : 'h264',
      keys: ['home', 'lock', 'unlock', 'volumeUp', 'volumeDown'],
    };
  }
}

// ---------------- driver ----------------
class IosDriver extends EventEmitter {
  constructor() {
    super();
    this.devices = new Map();
    this.slots = new Set();
  }

  static available() {
    if (!cfg.ios.enabled) return false;
    try { execFileSync(cfg.ios.bin, ['version'], { stdio: 'ignore', timeout: 10000 }); return true; } catch (_) { return false; }
  }

  start() {
    const tick = async () => {
      try { await this.sync(); } catch (e) { console.warn(`[ios] scan: ${e.message.split('\n')[0]}`); }
      this.timer = setTimeout(tick, cfg.pollMs);
    };
    tick();
  }

  async sync() {
    const found = await ios.listDevices();
    const seen = new Set();
    for (const d of found) {
      if (!d.udid) continue;
      seen.add(d.udid);
      if (this.devices.has(d.udid)) continue;
      let info = d;
      if (!d.name) { try { const i = await ios.info(d.udid); info = { ...d, name: i.DeviceName, model: i.ProductType, version: i.ProductVersion }; } catch (_) { /* keep */ } }
      let slot = 0; while (this.slots.has(slot)) slot++;
      this.slots.add(slot);
      const dev = new IosDevice(info, slot, this);
      dev.slot = slot;
      dev.on('change', () => this.emit('change'));
      dev.on('frame', (f) => this.emit('frame', dev.serial, f));
      this.devices.set(d.udid, dev);
      console.log(`[ios] + ${info.name || d.udid} (iOS ${info.version || '?'})`);
      dev.start();
      this.emit('change');
    }
    for (const [udid, dev] of this.devices) {
      if (seen.has(udid)) { dev.missing = 0; continue; }
      // go-ios sometimes leaves a phone out of one listing while it is busy; wait for three in a row
      dev.missing = (dev.missing || 0) + 1;
      if (dev.missing < 3) continue;
      console.log(`[ios] - ${dev.info.name || udid} unplugged`);
      dev.stop();
      this.slots.delete(dev.slot);
      this.devices.delete(udid);
      this.emit('change');
    }
  }

  // Install the hub's signed WebDriverAgent on this iPhone if it isn't there (or is an older build)
  async ensureWda(dev) {
    const w = this.wdaSource && this.wdaSource.info();
    if (!w) return; // hub has none: assume WDA was installed by hand
    const norm = (u) => u.replace(/-/g, '').toUpperCase();
    if (w.expired) throw new Error('The signing profile has expired. Renew it at developer.apple.com and rerun ./setup-wda.sh on the hub');
    if (!w.allDevices && !w.devices.map(norm).includes(norm(dev.udid))) {
      throw new Error(`This iPhone is not registered yet. Add its ID ${dev.udid} at developer.apple.com (Devices), download the profile again and rerun ./setup-wda.sh on the hub`);
    }
    const markDir = path.join(os.homedir(), '.mobilefarm', 'wda');
    const mark = path.join(markDir, norm(dev.udid));
    if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === w.hash) {
      const apps = await ios.apps(dev.udid).catch(() => null);
      if (!Array.isArray(apps) || apps.some((a) => a.CFBundleIdentifier === w.bundleId)) return;
    }
    console.log(`[ios ${dev.short}] installing WebDriverAgent from the hub`);
    const { app, cleanup } = await this.wdaSource.fetch();
    try { await ios.install(dev.udid, app); } finally { cleanup(); }
    fs.mkdirSync(markDir, { recursive: true });
    fs.writeFileSync(mark, w.hash);
    console.log(`[ios ${dev.short}] WebDriverAgent installed`);
  }

  get(serial) { return this.devices.get(serial); }
  list() { return [...this.devices.values()].map((d) => d.toJSON()); }
  stop() { clearTimeout(this.timer); this.devices.forEach((d) => d.stop()); }
}

module.exports = IosDriver;
module.exports.tmpDir = path.join(os.tmpdir(), 'mobilefarm');

// Android devices on this machine via adb + scrcpy.
const EventEmitter = require('events');
const fs = require('fs');
const { execFileSync } = require('child_process');
const cfg = require('../config');
const adb = require('./adb');
const Scrcpy = require('./scrcpy');

const KEYCODES = { home: 3, back: 4, appSwitch: 187, power: 26, lock: 26, volumeUp: 24, volumeDown: 25, unlock: 224, enter: 66, delete: 67, menu: 82 };

class AndroidDevice extends EventEmitter {
  constructor(entry, slot) {
    super();
    this.serial = entry.serial;
    this.slot = slot;
    this.info = { model: entry.model };
    this.state = 'preparing';
    this.error = null;
    this.watchers = 0;
    this.scrcpy = null;
    this.size = null; // video/touch size in pixels
  }

  setState(state, error = null) { this.state = state; this.error = error; this.emit('change'); }

  async start(entry) {
    if (entry.state === 'unauthorized') return this.setState('error', 'Tap "Allow" on the phone to trust this computer (USB debugging)');
    if (entry.state !== 'device') return this.setState('error', `adb state: ${entry.state}`);
    try {
      const prop = (k) => adb.shell(this.serial, `getprop ${k}`);
      const [maker, model, release, sdk] = await Promise.all([
        prop('ro.product.manufacturer'), prop('ro.product.model'), prop('ro.build.version.release'), prop('ro.build.version.sdk')]);
      this.info = { name: `${maker} ${model}`.trim(), model, version: release, sdk: Number(sdk) };
      const wm = await adb.shell(this.serial, 'wm size').catch(() => '');
      const m = /(\d+)x(\d+)\s*$/.exec(wm);
      if (m) this.physical = { width: Number(m[1]), height: Number(m[2]) };
      if (this.info.sdk && this.info.sdk < 21) throw new Error('Android 5.0 or newer is required');
      this.setState('ready');
      if (this.watchers) this.ensureScrcpy().catch(() => {});
    } catch (e) {
      this.setState('error', e.message.split('\n')[0]);
    }
  }

  async ensureScrcpy() {
    if (this.scrcpy && this.scrcpy.running) return this.scrcpy;
    if (this.starting) return this.starting;
    const s = new Scrcpy(this.serial, cfg.android.portBase + this.slot);
    s.on('frame', (f) => this.emit('frame', f));
    s.on('size', (size) => { this.size = size; this.emit('change'); });
    s.on('exit', (err) => {
      if (this.scrcpy !== s) return;
      this.scrcpy = null;
      if (err && this.watchers && !this.stopped) {
        console.warn(`[android ${this.serial}] ${err.message.split('\n')[0]}; restarting`);
        setTimeout(() => this.watchers && this.ensureScrcpy().catch(() => {}), 2000);
      }
    });
    this.scrcpy = s;
    this.starting = s.start().then(() => s).finally(() => { this.starting = null; });
    try { return await this.starting; } catch (e) { this.scrcpy = null; throw e; }
  }

  addWatcher() {
    clearTimeout(this.idle);
    this.watchers++;
    if (this.state === 'ready') this.ensureScrcpy().catch((e) => console.warn(`[android ${this.serial}] ${e.message.split('\n')[0]}`));
  }

  removeWatcher() {
    this.watchers = Math.max(0, this.watchers - 1);
    if (!this.watchers) {
      clearTimeout(this.idle);
      this.idle = setTimeout(() => { if (!this.watchers && this.scrcpy) { this.scrcpy.stop(); this.scrcpy = null; } }, 30000);
    }
  }

  // Fallback when scrcpy isn't running: plain adb input (slower, but always works)
  pixels(nx, ny) {
    const s = this.physical || this.size || { width: 1080, height: 1920 };
    return [Math.round(nx * s.width), Math.round(ny * s.height)];
  }

  async command(cmd, a) {
    if (this.state !== 'ready') throw new Error(`Device is ${this.state}`);
    const sh = (c) => adb.shell(this.serial, c);
    let s = null;
    if (['tap', 'longpress', 'swipe', 'text', 'key'].includes(cmd)) s = await this.ensureScrcpy().catch(() => null);
    switch (cmd) {
      case 'tap': if (s) return s.tap(a.x, a.y); return sh(`input tap ${this.pixels(a.x, a.y).join(' ')}`);
      case 'longpress': if (s) return s.longPress(a.x, a.y, a.ms); { const p = this.pixels(a.x, a.y); return sh(`input swipe ${p[0]} ${p[1]} ${p[0]} ${p[1]} ${a.ms || 800}`); }
      case 'swipe': {
        if (s) return s.swipe(a.path);
        const p0 = this.pixels(a.path[0].x, a.path[0].y); const last = a.path[a.path.length - 1]; const p1 = this.pixels(last.x, last.y);
        return sh(`input swipe ${p0[0]} ${p0[1]} ${p1[0]} ${p1[1]} ${Math.max(80, Math.round(last.t))}`);
      }
      case 'text': {
        // scrcpy text injection handles printable chars; Backspace/Enter go as key codes
        for (const part of a.value.split(/([\b\n])/)) {
          if (!part) continue;
          if (part === '\b') { if (s) s.key(KEYCODES.delete); else await sh('input keyevent 67'); } else if (part === '\n') { if (s) s.key(KEYCODES.enter); else await sh('input keyevent 66'); } else if (s) s.text(part); else await sh(`input text ${JSON.stringify(part.replace(/ /g, '%s'))}`);
        }
        return null;
      }
      case 'key': {
        const code = KEYCODES[a.name];
        if (code === undefined) throw new Error(`Unknown key ${a.name}`);
        if (s) return s.key(code);
        return sh(`input keyevent ${code}`);
      }
      case 'launch':
        if (!/^[\w.]+$/.test(a.app)) throw new Error('Invalid package name');
        return sh(`monkey -p ${a.app} -c android.intent.category.LAUNCHER 1`);
      case 'rotate':
        await sh('settings put system accelerometer_rotation 0');
        return sh(`settings put system user_rotation ${a.orientation === 'LANDSCAPE' ? 1 : 0}`);
      case 'screenshot': {
        const png = await adb.run(['exec-out', 'screencap', '-p'], { serial: this.serial, buffer: true, timeout: 30000 });
        return { png: png.toString('base64') };
      }
      case 'apps': {
        const out = await sh('pm list packages -3');
        return out.split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean).sort().map((id) => ({ id, name: id }));
      }
      case 'install': await adb.run(['install', '-r', '-g', a.file], { serial: this.serial, timeout: 10 * 60 * 1000 }); return null;
      case 'key-frame': return null; // scrcpy sends a keyframe every 2 s; the hub caches the latest group
      default: throw new Error(`Unknown command ${cmd}`);
    }
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.idle);
    if (this.scrcpy) this.scrcpy.stop();
  }

  toJSON() {
    const size = this.size || this.physical;
    return {
      serial: this.serial,
      platform: 'android',
      name: this.info.name || this.info.model || this.serial,
      model: this.info.model,
      version: this.info.version,
      state: this.state,
      error: this.error,
      screen: size ? { width: size.width, height: size.height } : null,
      video: 'h264',
      keys: ['back', 'home', 'appSwitch', 'power', 'volumeUp', 'volumeDown'],
    };
  }
}

class AndroidDriver extends EventEmitter {
  constructor() {
    super();
    this.devices = new Map();
    this.slots = new Set();
  }

  static available() {
    if (!cfg.android.enabled) return false;
    if (!fs.existsSync(cfg.android.scrcpyServer)) { console.warn('[android] vendor/scrcpy-server missing'); return false; }
    try { execFileSync(cfg.android.adb, ['version'], { stdio: 'ignore', timeout: 10000 }); return true; } catch (_) { return false; }
  }

  start() {
    const tick = async () => {
      try { await this.sync(); } catch (e) { console.warn(`[android] scan: ${e.message.split('\n')[0]}`); }
      this.timer = setTimeout(tick, cfg.pollMs);
    };
    tick();
  }

  async sync() {
    const found = await adb.list();
    const seen = new Set();
    for (const e of found) {
      seen.add(e.serial);
      const known = this.devices.get(e.serial);
      if (known) {
        if (known.lastAdbState !== e.state) { known.lastAdbState = e.state; known.start(e); }
        continue;
      }
      let slot = 0; while (this.slots.has(slot)) slot++;
      this.slots.add(slot);
      const dev = new AndroidDevice(e, slot);
      dev.lastAdbState = e.state;
      dev.on('change', () => this.emit('change'));
      dev.on('frame', (f) => this.emit('frame', dev.serial, f));
      this.devices.set(e.serial, dev);
      console.log(`[android] + ${e.model || e.serial} (${e.state})`);
      dev.start(e);
      this.emit('change');
    }
    for (const [serial, dev] of this.devices) {
      if (seen.has(serial)) continue;
      console.log(`[android] - ${dev.info.name || serial} unplugged`);
      dev.stop();
      this.slots.delete(dev.slot);
      this.devices.delete(serial);
      this.emit('change');
    }
  }

  get(serial) { return this.devices.get(serial); }
  list() { return [...this.devices.values()].map((d) => d.toJSON()); }
  stop() { clearTimeout(this.timer); this.devices.forEach((d) => d.stop()); }
}

module.exports = AndroidDriver;

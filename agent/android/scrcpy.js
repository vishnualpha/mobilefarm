// Minimal scrcpy client (server v3.3.x protocol): H.264 video + touch/key/text control.
// https://github.com/Genymobile/scrcpy (Apache 2.0) — the server jar ships in vendor/.
const EventEmitter = require('events');
const net = require('net');
const crypto = require('crypto');
const adb = require('./adb');
const cfg = require('../config');
const F = require('../../shared/frame');
const { spsSize } = require('../../shared/sps');

const REMOTE_JAR = '/data/local/tmp/mobilefarm-scrcpy.jar';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Control message types (scrcpy 3.x)
const T_KEYCODE = 0;
const T_TEXT = 1;
const T_TOUCH = 2;
const T_RESET_VIDEO = 17; // restarts the encoder, which sends a fresh keyframe
const ACTION_DOWN = 0;
const ACTION_UP = 1;
const ACTION_MOVE = 2;

function connectWithByte(port, wantByte, deadline) {
  // adb forward accepts connections before the server listens; those close at once. Retry until real.
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (Date.now() > deadline) return reject(new Error('scrcpy server did not start'));
      const sock = net.connect(port, '127.0.0.1');
      let done = false;
      const retry = () => { if (done) return; done = true; sock.destroy(); setTimeout(attempt, 150); };
      sock.once('error', retry);
      sock.once('close', retry);
      if (!wantByte) {
        sock.once('connect', () => { done = true; sock.removeAllListeners('close'); sock.removeAllListeners('error'); resolve({ sock, rest: Buffer.alloc(0) }); });
        return;
      }
      sock.once('data', (d) => {
        done = true;
        sock.removeAllListeners('close'); sock.removeAllListeners('error');
        sock.pause();
        resolve({ sock, rest: d.subarray(1) }); // first byte is the dummy byte
      });
    };
    attempt();
  });
}

class Scrcpy extends EventEmitter {
  constructor(serial, port) {
    super();
    this.serial = serial;
    this.port = port;
    this.size = null;
    this.config = null;
    this.running = false;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
    await adb.run(['push', cfg.android.scrcpyServer, REMOTE_JAR], { serial: this.serial, timeout: 30000 });
    await adb.run(['forward', `tcp:${this.port}`, `localabstract:scrcpy_${scid}`], { serial: this.serial });
    const v = cfg.video;
    const args = [
      `CLASSPATH=${REMOTE_JAR}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', cfg.android.scrcpyVersion,
      `scid=${scid}`, 'log_level=warn', 'audio=false', 'tunnel_forward=true', 'control=true',
      'video_codec=h264', `max_size=${v.maxSide}`, `max_fps=${v.fps}`, `video_bit_rate=${v.bitrate}`,
      'video_codec_options=i-frame-interval:int=2', 'stay_awake=true', 'cleanup=true', 'clipboard_autosync=false',
    ].join(' ');
    this.proc = adb.spawnShell(this.serial, args);
    let lastErr = '';
    this.proc.stdout.on('data', (d) => { lastErr = d.toString().trim(); if (process.env.DEBUG) console.log(`[scrcpy ${this.serial}] ${lastErr}`); });
    this.proc.stderr.on('data', (d) => { lastErr = d.toString().trim(); if (process.env.DEBUG) console.log(`[scrcpy ${this.serial}] ${lastErr}`); });
    this.proc.on('exit', (code) => this.shutdown(new Error(`scrcpy server exited (${code}) ${lastErr}`)));

    try {
      const deadline = Date.now() + 10000;
      const video = await connectWithByte(this.port, true, deadline);
      const control = await connectWithByte(this.port, false, deadline);
      this.video = video.sock;
      this.control = control.sock;
      this.control.on('data', () => {}); // device→client messages (clipboard etc.) ignored
      this.control.on('error', () => {});
      this.readVideo(video.rest);
    } catch (e) {
      this.shutdown(e);
      throw e;
    }
  }

  readVideo(initial) {
    let buf = initial;
    let gotMeta = false;
    const onData = (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      if (!gotMeta) {
        if (buf.length < 64 + 12) return;
        this.deviceName = buf.subarray(0, 64).toString('utf8').replace(/\0.*$/, '');
        const w = buf.readUInt32BE(68); const h = buf.readUInt32BE(72);
        this.setSize({ width: w, height: h });
        buf = buf.subarray(76);
        gotMeta = true;
      }
      while (buf.length >= 12) {
        const ptsFlags = buf.readBigUInt64BE(0);
        const len = buf.readUInt32BE(8);
        if (buf.length < 12 + len) break;
        const payload = buf.subarray(12, 12 + len);
        buf = buf.subarray(12 + len);
        const isConfig = (ptsFlags >> 63n) & 1n;
        const isKey = (ptsFlags >> 62n) & 1n;
        const pts = Number(ptsFlags & ((1n << 62n) - 1n));
        if (isConfig) {
          this.config = Buffer.from(payload);
          const size = spsSize(this.config);
          if (size) this.setSize(size);
          continue;
        }
        const data = isKey && this.config ? Buffer.concat([this.config, payload]) : Buffer.from(payload);
        this.emit('frame', F.frame(F.KIND_H264, !!isKey, pts, data));
      }
    };
    this.video.on('data', onData);
    this.video.on('error', () => {});
    this.video.on('close', () => this.shutdown(new Error('video socket closed')));
    this.video.resume();
  }

  setSize(size) {
    if (!size.width || !size.height) return;
    if (this.size && this.size.width === size.width && this.size.height === size.height) return;
    this.size = size;
    this.emit('size', size);
  }

  // ---- control (x, y are 0..1) ----
  touch(action, nx, ny) {
    if (!this.control || !this.size) throw new Error('scrcpy not connected');
    const { width, height } = this.size;
    const m = Buffer.alloc(32);
    m[0] = T_TOUCH;
    m[1] = action;
    m.writeBigInt64BE(-2n, 2); // POINTER_ID_GENERIC_FINGER
    m.writeInt32BE(Math.round(nx * width), 10);
    m.writeInt32BE(Math.round(ny * height), 14);
    m.writeUInt16BE(width, 18);
    m.writeUInt16BE(height, 20);
    m.writeUInt16BE(action === ACTION_UP ? 0 : 0xffff, 22);
    m.writeInt32BE(0, 24); // action button
    m.writeInt32BE(0, 28); // buttons
    this.control.write(m);
  }

  key(keycode) {
    for (const action of [ACTION_DOWN, ACTION_UP]) {
      const m = Buffer.alloc(14);
      m[0] = T_KEYCODE; m[1] = action;
      m.writeInt32BE(keycode, 2); m.writeInt32BE(0, 6); m.writeInt32BE(0, 10);
      this.control.write(m);
    }
  }

  text(str) {
    const t = Buffer.from(str, 'utf8').subarray(0, 300);
    const m = Buffer.alloc(5 + t.length);
    m[0] = T_TEXT; m.writeUInt32BE(t.length, 1); t.copy(m, 5);
    this.control.write(m);
  }

  // Ask for a keyframe now (new viewer or recording). At most once every 2 s.
  resetVideo() {
    if (!this.control || process.env.SCRCPY_RESET_VIDEO === '0' || Date.now() - (this.lastReset || 0) < 2000) return;
    this.lastReset = Date.now();
    this.control.write(Buffer.from([T_RESET_VIDEO]));
  }

  async tap(nx, ny) {
    this.touch(ACTION_DOWN, nx, ny); await sleep(40); this.touch(ACTION_UP, nx, ny);
  }

  async longPress(nx, ny, ms = 800) {
    this.touch(ACTION_DOWN, nx, ny); await sleep(ms); this.touch(ACTION_UP, nx, ny);
  }

  async swipe(path) {
    this.touch(ACTION_DOWN, path[0].x, path[0].y);
    for (let i = 1; i < path.length; i++) {
      await sleep(Math.max(8, Math.min(500, path[i].t - path[i - 1].t)));
      this.touch(i === path.length - 1 ? ACTION_UP : ACTION_MOVE, path[i].x, path[i].y);
    }
  }

  shutdown(err) {
    if (!this.running) return;
    this.running = false;
    for (const s of [this.video, this.control]) { try { s && s.destroy(); } catch (_) { /* */ } }
    this.video = null; this.control = null;
    if (this.proc) { try { this.proc.kill('SIGTERM'); } catch (_) { /* */ } this.proc = null; }
    adb.run(['forward', '--remove', `tcp:${this.port}`], { serial: this.serial }).catch(() => {});
    this.emit('exit', err);
  }

  stop() { this.shutdown(null); }
}

Scrcpy.ACTION_DOWN = ACTION_DOWN;
module.exports = Scrcpy;

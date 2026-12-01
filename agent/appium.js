// Runs the Appium server on this machine (started on first use) and relays WebDriver commands to it.
const { spawn, execFile } = require('child_process');
const http = require('http');
const cfg = require('./config').appium;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (args) => new Promise((resolve) => {
  execFile(cfg.bin, args, { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)));
});

class Appium {
  constructor() { this.info = { available: false, version: null, drivers: [] }; this.proc = null; this.starting = null; }

  async detect() {
    if (!cfg.enabled) return this.info;
    if (cfg.url) { this.info = { available: true, version: 'external', drivers: ['uiautomator2', 'xcuitest'] }; return this.info; }
    const version = await run(['--version']);
    if (!version) return this.info;
    let drivers = [];
    const out = await run(['driver', 'list', '--installed', '--json']);
    try { drivers = Object.keys(JSON.parse(out.slice(out.indexOf('{')))); } catch (_) { /* none */ }
    this.info = { available: true, version: version.trim().split('\n').pop(), drivers };
    return this.info;
  }

  supports(platform) { return this.info.available && this.info.drivers.includes(platform === 'ios' ? 'xcuitest' : 'uiautomator2'); }
  get base() { return cfg.url || `http://127.0.0.1:${cfg.port}`; }

  raw(method, path, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const u = new URL(this.base.replace(/\/$/, '') + path);
      const data = body ? Buffer.from(body) : null;
      const req = http.request(u, { method, timeout: timeoutMs, headers: data ? { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length } : {} }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      });
      req.on('timeout', () => req.destroy(new Error('Appium did not answer in time')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }

  ensure() {
    if (cfg.url || this.up) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const proc = spawn(cfg.bin, ['server', '-p', String(cfg.port), '-a', '127.0.0.1', '--log-level', process.env.DEBUG ? 'info' : 'error'], { stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = proc;
      const show = (d) => process.env.DEBUG && process.stdout.write(`[appium] ${d}`);
      proc.stdout.on('data', show); proc.stderr.on('data', show);
      proc.on('exit', () => { if (this.proc === proc) { this.proc = null; this.up = false; } });
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        if (!this.proc) throw new Error('The Appium server stopped right after starting. Run "appium" on that machine to see why.');
        try { const r = await this.raw('GET', '/status', null, 2000); if (r.status === 200) { this.up = true; console.log(`[agent] Appium ${this.info.version} running on port ${cfg.port}`); return; } } catch (_) { /* not yet */ }
        await sleep(500);
      }
      throw new Error('The Appium server did not start in time');
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  async request(method, path, body, timeoutMs = 300000) {
    await this.ensure();
    return this.raw(method, path, body, timeoutMs);
  }

  stop() { if (this.proc) this.proc.kill('SIGTERM'); }
}

module.exports = Appium;

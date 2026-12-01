// Minimal WebDriverAgent client (appium/WebDriverAgent)
const http = require('http');
const flog = require('../../shared/log');

// Connections to WebDriverAgent are kept open between commands: opening one through the USB
// forward for every tap adds a noticeable delay. A kept connection that went stale is retried.
const KEEP = new http.Agent({ keepAlive: true, maxSockets: 4 });

class Wda {
  constructor(baseUrl) {
    this.base = baseUrl.replace(/\/$/, '');
    this.sessionId = null;
    this.size = null; // logical points
  }

  // One request to WebDriverAgent
  once(method, path, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request(this.base + path, {
        method, agent: KEEP, timeout: timeoutMs,
        headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json = {};
          try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch (_) { /* not json */ }
          if (res.statusCode >= 400) return reject(new Error(`WDA ${method} ${path} -> ${res.statusCode} ${JSON.stringify(json).slice(0, 300)}`));
          resolve(json.value !== undefined ? json.value : json);
        });
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })));
      req.on('error', (e) => {
        const stale = req.reusedSocket && ['ECONNRESET', 'EPIPE'].includes(e.code); // the kept connection had closed; nothing was sent
        if (!stale) flog.write(`[wda] ${method} ${path} failed: ${e.code || e.message}`);
        reject(Object.assign(new Error(`The helper app on the iPhone (WebDriverAgent) is not answering (${e.code || e.message})`), { code: stale ? 'ESTALE' : e.code }));
      });
      if (data) req.write(data);
      req.end();
    });
  }

  async req(method, path, body, timeoutMs = 20000) {
    try { return await this.once(method, path, body, timeoutMs); } catch (e) {
      // Safe to try again when nothing can have reached the phone, or the request changes nothing
      if (e.code === 'ESTALE' || e.code === 'ECONNREFUSED' || (method === 'GET' && e.code === 'ECONNRESET')) return this.once(method, path, body, timeoutMs);
      throw e;
    }
  }

  status() { return this.req('GET', '/status', null, 3000); }

  async ensureSession() {
    if (this.sessionId) return this.sessionId;
    const v = await this.req('POST', '/session', { capabilities: { alwaysMatch: {}, firstMatch: [{}] } });
    this.sessionId = v.sessionId || (v.capabilities && v.capabilities.sessionId);
    if (!this.sessionId) {
      const st = await this.status();
      this.sessionId = st.sessionId;
    }
    return this.sessionId;
  }

  async s(method, path, body) {
    await this.ensureSession();
    try {
      return await this.req(method, `/session/${this.sessionId}${path}`, body);
    } catch (e) {
      // Session can die if WDA restarts; retry once with a fresh one
      if (/invalid session|404/i.test(e.message)) {
        this.sessionId = null;
        await this.ensureSession();
        return this.req(method, `/session/${this.sessionId}${path}`, body);
      }
      throw e;
    }
  }

  async windowSize() {
    this.size = await this.s('GET', '/window/size');
    return this.size;
  }

  setStreamSettings({ fps, quality, scale }) {
    return this.s('POST', '/appium/settings', {
      settings: { mjpegServerFramerate: fps, mjpegServerScreenshotQuality: quality, mjpegScalingFactor: scale },
    });
  }

  // By default WebDriverAgent waits for the app to go idle and for animations to finish (2 s) after
  // every action. Right for automated tests, far too slow for a person. fast=true turns the waits off.
  setInteractive(fast) {
    return this.s('POST', '/appium/settings', { settings: { waitForIdleTimeout: fast ? 0 : 10, animationCoolOffTimeout: fast ? 0 : 2 } });
  }

  // nx, ny are 0..1 fractions of the screen
  toPoints(nx, ny) {
    const { width, height } = this.size;
    return { x: Math.round(nx * width), y: Math.round(ny * height) };
  }

  pointer(steps) {
    return this.s('POST', '/actions', {
      actions: [{ type: 'pointer', id: 'finger1', parameters: { pointerType: 'touch' }, actions: steps }],
    });
  }

  // Fast path: WDA's direct tap is noticeably quicker than W3C actions. Falls back if unsupported.
  async tap(nx, ny) {
    const p = this.toPoints(nx, ny);
    for (const route of this.tapRoute ? [this.tapRoute] : ['/wda/tap', '/wda/tap/0']) {
      try {
        await this.s('POST', route, { x: p.x, y: p.y });
        this.tapRoute = route;
        return;
      } catch (e) {
        if (this.tapRoute) { this.tapRoute = null; break; }
      }
    }
    this.tapRoute = null;
    return this.pointer([
      { type: 'pointerMove', duration: 0, x: p.x, y: p.y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 50 },
      { type: 'pointerUp', button: 0 },
    ]);
  }

  longPress(nx, ny, ms = 800) {
    const p = this.toPoints(nx, ny);
    return this.pointer([
      { type: 'pointerMove', duration: 0, x: p.x, y: p.y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: ms },
      { type: 'pointerUp', button: 0 },
    ]);
  }

  // path: [{x,y,t}] normalized points with ms timestamps from the browser
  swipe(path) {
    const pts = path.map((p) => ({ ...this.toPoints(p.x, p.y), t: p.t }));
    const steps = [{ type: 'pointerMove', duration: 0, x: pts[0].x, y: pts[0].y }, { type: 'pointerDown', button: 0 }];
    for (let i = 1; i < pts.length; i++) {
      const duration = Math.max(10, Math.min(1000, pts[i].t - pts[i - 1].t));
      steps.push({ type: 'pointerMove', duration, x: pts[i].x, y: pts[i].y });
    }
    steps.push({ type: 'pointerUp', button: 0 });
    return this.pointer(steps);
  }

  type(text) { return this.s('POST', '/wda/keys', { value: [...text] }); }
  home() { return this.req('POST', '/wda/homescreen'); }
  lock() { return this.req('POST', '/wda/lock'); }
  unlock() { return this.req('POST', '/wda/unlock'); }
  pressButton(name) { return this.s('POST', '/wda/pressButton', { name }); }
  launch(bundleId) { return this.s('POST', '/wda/apps/launch', { bundleId }); }
  screenshot() { return this.req('GET', '/screenshot', null, 30000); } // base64 PNG
  rotate(orientation) { return this.s('POST', '/orientation', { orientation }); }
}

module.exports = Wda;

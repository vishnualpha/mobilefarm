// Appium / WebDriver hub. Tests point at https://<hub>/wd/hub with an API key; the hub picks a free
// matching phone, books it, records the run, and relays every command to the Appium server on the
// machine that phone is plugged into.
const express = require('express');
const runs = require('./runs');
const apps = require('./apps');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';

module.exports = (app, farm, auth) => {
  const sessions = new Map(); // sessionId -> { serial, run, user, last, idleMs, stopRec, stopLog, mask }
  const err = (res, status, error, message) => res.status(status).json({ value: { error, message, stacktrace: '' } });
  const cap = (c, k) => (c[`appium:${k}`] !== undefined ? c[`appium:${k}`] : c[k]);

  function capSets(body) {
    const c = body.capabilities || {};
    const always = { ...(body.desiredCapabilities || {}), ...(c.alwaysMatch || {}) };
    const firsts = Array.isArray(c.firstMatch) && c.firstMatch.length ? c.firstMatch : [{}];
    return firsts.map((f) => ({ ...always, ...f }));
  }
  function matches(d, c) {
    const info = d.info;
    const platform = String(c.platformName || '').toLowerCase();
    if (platform && platform !== info.platform) return false;
    const udid = cap(c, 'udid'); if (udid && udid !== d.serial) return false;
    const name = cap(c, 'deviceName');
    if (name && name !== d.serial && !`${info.name} ${info.model}`.toLowerCase().includes(String(name).toLowerCase())) return false;
    const version = cap(c, 'platformVersion');
    if (version && !String(info.version || '').startsWith(String(version))) return false;
    return true;
  }
  const describe = (c) => [c.platformName, cap(c, 'deviceName'), cap(c, 'platformVersion') && `version ${cap(c, 'platformVersion')}`, cap(c, 'udid')].filter(Boolean).join(', ') || 'any phone';

  async function end(sid, status, reason, { tellAppium = false } = {}) {
    const s = sessions.get(sid);
    if (!s) return;
    sessions.delete(sid);
    if (tellAppium) await farm.agentWd(s.serial, { method: 'DELETE', path: `/session/${sid}`, endSession: true }, 30000).catch(() => {});
    s.stopRec(); s.stopLog();
    const d = farm.devices.get(s.serial);
    if (d && d.owner && d.owner.run && d.owner.run.id === s.run.meta.id) { d.owner = null; farm.broadcast(); }
    await s.run.finish(status, reason);
  }

  // Idle sessions: a test that crashed without quitting must not hold a phone forever
  setInterval(() => {
    for (const [sid, s] of sessions) {
      if (Date.now() - s.last > s.idleMs) end(sid, 'timeout', `No command for ${Math.round(s.idleMs / 1000)} seconds, so the phone was released`, { tellAppium: true });
    }
  }, 5000).unref();
  farm.events.on('device-gone', (serial) => {
    for (const [sid, s] of sessions) if (s.serial === serial) end(sid, 'error', 'The phone or its machine disconnected during the test');
  });
  const stopRun = async (runId, reason) => {
    for (const [sid, s] of sessions) if (s.run.meta.id === runId) await end(sid, 'stopped', reason, { tellAppium: true });
  };

  const router = express.Router();
  router.use(express.text({ type: () => true, limit: '64mb' }));
  router.use((req, res, next) => {
    req.user = auth.fromKey(req.headers);
    if (!req.user) { res.set('WWW-Authenticate', 'Basic realm="mobilefarm"'); return err(res, 401, 'session not created', 'Add your mobilefarm API key: https://anything:<API key>@<hub>/wd/hub'); }
    next();
  });

  router.get('/status', (req, res) => res.json({ value: { ready: true, message: 'mobilefarm hub is ready', build: { version: require('../package.json').version } } }));

  router.post('/session', async (req, res) => {
    let body;
    try { body = JSON.parse(typeof req.body === 'string' && req.body ? req.body : '{}'); } catch (_) { return err(res, 400, 'invalid argument', 'The request body is not JSON'); }
    const sets = capSets(body);
    const opts = sets.map((c) => c['mf:options']).find(Boolean) || {};
    const waitMs = Math.min(600, Math.max(0, Number(opts.waitSeconds ?? 30))) * 1000;
    const visible = () => [...farm.devices.values()].filter((d) => auth.canUse(req.user, d.serial));

    // 1. find a free phone that fits, waiting a little if all are busy
    const deadline = Date.now() + waitMs;
    let pick = null; let chosen = null;
    for (;;) {
      const fitting = visible().filter((d) => sets.some((c) => matches(d, c)));
      if (!fitting.length) return err(res, 500, 'session not created', `No phone on this farm matches ${sets.map(describe).join(' or ')}.`);
      const able = fitting.filter((d) => d.info.automation);
      if (!able.length) {
        const hosts = [...new Set(fitting.map((d) => (farm.agents.get(d.agentId) || {}).name))].join(', ');
        return err(res, 500, 'session not created', `The matching phones cannot run tests yet: Appium or its driver is not installed on ${hosts}. See docs/automation.md.`);
      }
      pick = able.find((d) => d.info.state === 'ready' && !d.owner);
      if (pick) { chosen = sets.find((c) => matches(pick, c)); break; }
      if (Date.now() >= deadline) return err(res, 500, 'session not created', `All ${able.length} matching phone(s) are in use or not ready. Try again, or raise "waitSeconds" in mf:options.`);
      await sleep(1000);
      if (res.destroyed || req.socket.destroyed) return; // the test runner gave up
    }

    // 2. book it and start recording
    const forward = {};
    for (const [k, v] of Object.entries(chosen)) {
      if (k.startsWith('mf:') || ['deviceName', 'platformVersion', 'udid', 'appium:deviceName', 'appium:platformVersion', 'appium:udid'].includes(k)) continue;
      forward[k] = v;
    }
    let appRef = null;
    const appUrl = cap(chosen, 'app');
    if (typeof appUrl === 'string' && appUrl.startsWith('mf://')) {
      const meta = apps.get(appUrl.slice(5));
      if (!meta) return err(res, 500, 'session not created', `No uploaded app ${appUrl}. Upload it on the Apps page or with POST /api/apps.`);
      if (meta.platform !== pick.info.platform) return err(res, 500, 'session not created', `${meta.name} is an ${meta.platform === 'ios' ? 'iPhone' : 'Android'} app, but the matched phone is not.`);
      farm.pendingFiles.set(`app-${meta.id}`, { path: meta.path });
      appRef = { id: meta.id, fileName: meta.name };
      delete forward.app; delete forward['appium:app'];
    }
    const publicInfo = farm.publicDevice(pick);
    const run = runs.start({ name: opts.name || opts.sessionName, build: opts.build, user: req.user, device: publicInfo, caps: forward });
    pick.owner = { user: req.user.name, userId: req.user.id, since: Date.now(), run: { id: run.meta.id, name: run.meta.name } };
    clearTimeout(pick.releaseTimer);
    farm.broadcast();
    const stopRec = opts.video === false ? () => {} : farm.record(pick.serial, (f) => run.frame(f));
    const stopLog = opts.deviceLogs === false ? () => {} : farm.watchLog(pick.serial, (text) => run.log(text));
    const undo = async (message) => {
      stopRec(); stopLog();
      if (pick.owner && pick.owner.run && pick.owner.run.id === run.meta.id) { pick.owner = null; farm.broadcast(); }
      await run.finish('error', message);
    };

    // 3. ask Appium on that machine to start the session
    let r;
    try {
      r = await farm.agentWd(pick.serial, { method: 'POST', path: '/session', newSession: true, app: appRef,
        body: JSON.stringify({ capabilities: { alwaysMatch: forward, firstMatch: [{}] } }) }, 10 * 60 * 1000);
    } catch (e) { await undo(e.message); return err(res, 500, 'session not created', e.message); }
    let parsed = null; try { parsed = JSON.parse(r.body); } catch (_) { /* not json */ }
    const sid = parsed && parsed.value && parsed.value.sessionId;
    if (r.status >= 400 || !sid) {
      const message = (parsed && parsed.value && parsed.value.message) || `Appium answered ${r.status}`;
      await undo(message);
      return res.status(r.status >= 400 ? r.status : 500).type('application/json').send(parsed ? r.body : JSON.stringify({ value: { error: 'session not created', message, stacktrace: '' } }));
    }
    const idle = Number(opts.idleTimeout ?? cap(chosen, 'newCommandTimeout') ?? 120);
    sessions.set(sid, { serial: pick.serial, run, user: req.user, last: Date.now(), idleMs: Math.min(3600, Math.max(15, idle)) * 1000, stopRec, stopLog, mask: !!opts.maskCommands });
    run.meta.sessionId = sid;
    run.command({ t: Date.now() - run.t0, method: 'POST', path: '/session', body: describe(chosen), status: 200, ms: Date.now() - run.t0 });
    res.status(200).type('application/json').send(r.body);
  });

  router.use('/session/:sid', async (req, res) => {
    const sid = req.params.sid;
    const s = sessions.get(sid);
    if (!s) return err(res, 404, 'invalid session id', 'This session has ended or never existed on this hub.');
    if (s.user.id !== req.user.id) return err(res, 404, 'invalid session id', 'This session belongs to someone else.');
    s.last = Date.now();
    const rest = req.path === '/' ? '' : req.path;
    const started = Date.now();
    const body = typeof req.body === 'string' ? req.body : '';
    const log = (status) => s.run.command({ t: started - s.run.t0, method: req.method, path: rest || '/', body: s.mask ? '' : body.slice(0, 300), status, ms: Date.now() - started });

    if (req.method === 'DELETE' && !rest) {
      await end(sid, 'done', undefined, { tellAppium: true });
      return res.json({ value: null });
    }
    // mobilefarm executor: driver.execute_script('mobilefarm:status', {status:'passed', reason:'...'})
    if (req.method === 'POST' && /^\/execute(\/sync)?$/.test(rest)) {
      let j = {}; try { j = JSON.parse(body); } catch (_) { /* ignore */ }
      const script = String(j.script || '').trim();
      if (/^mobilefarm:\s*status$/i.test(script)) {
        const a = (j.args && j.args[0]) || {};
        if (!['passed', 'failed'].includes(a.status)) return err(res, 400, 'invalid argument', 'mobilefarm:status needs {status: "passed" | "failed", reason?}');
        s.run.setStatus(a.status, a.reason); log(200);
        return res.json({ value: null });
      }
      if (/^mobilefarm:\s*name$/i.test(script)) {
        const a = (j.args && j.args[0]) || {};
        if (a.name) s.run.meta.name = String(a.name).slice(0, 200);
        log(200);
        return res.json({ value: null });
      }
    }
    let r;
    try { r = await farm.agentWd(s.serial, { method: req.method, path: `/session/${sid}${rest}`, body: body || undefined }, 5 * 60 * 1000); } catch (e) {
      log(500);
      return err(res, 500, 'unknown error', e.message);
    }
    s.last = Date.now();
    log(r.status);
    if (req.method === 'GET' && rest === '/screenshot' && r.status === 200) {
      try { s.run.shot(Buffer.from(JSON.parse(r.body).value, 'base64')); } catch (_) { /* not an image */ }
    }
    res.status(r.status).type('application/json').send(r.body);
  });

  app.use('/wd/hub', router);
  return { stopRun, active: () => sessions.size, ELEMENT };
};

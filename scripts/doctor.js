// npm run doctor: checks the iPhone path step by step and prints a short report to paste into an issue.
// Run it with mobilefarm stopped.
const { execFile, spawn, execFileSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');

const BIN = process.env.IOS_BIN || 'ios';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (label, value) => console.log(`${label.padEnd(26)} ${value}`);
const run = (args, timeout = 30000) => new Promise((resolve) => execFile(BIN, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') })));
const lastJson = (text) => { for (const l of text.trim().split('\n').reverse()) { try { return JSON.parse(l); } catch (_) { /* next */ } } return null; };
const tail = (text, n) => text.trim().split('\n').slice(-n).map((l) => `    ${l.slice(0, 260)}`).join('\n');

function call(port, method, p, body, timeout = 15000) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const t0 = Date.now();
    const req = http.request(`http://127.0.0.1:${port}${p}`, { method, timeout, agent: new http.Agent({ keepAlive: false }), headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
      let buf = ''; res.on('data', (c) => { buf += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(buf); } catch (_) { /* */ } resolve({ ok: res.statusCode < 400, text: `${res.statusCode} in ${Date.now() - t0} ms`, json: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ ok: false, text: `failed: ${e.code || e.message} after ${Date.now() - t0} ms` }));
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  console.log('mobilefarm doctor (iPhone)\n');
  say('System', `${process.platform} ${process.arch}, node ${process.version}`);
  const v = await run(['version']);
  if (!v.ok) { say('go-ios', 'NOT FOUND. Install it: npm install -g go-ios'); return; }
  say('go-ios', (lastJson(v.out) || {}).version || v.out.trim().slice(0, 60));

  let stale = '';
  try { stale = execFileSync('pgrep', ['-fl', 'ios (forward|runwda)'], { encoding: 'utf8' }).trim(); } catch (_) { /* none */ }
  say('Leftover go-ios processes', stale ? `YES, stop them first: pkill -f "ios forward"; pkill -f "ios runwda"\n${tail(stale, 6)}` : 'none');
  const farm = await call(Number(process.env.PORT || 7100), 'GET', '/api/me', null, 1500);
  if (!/ECONNREFUSED/.test(farm.text)) say('mobilefarm', 'looks like it is RUNNING. Stop it (Ctrl+C) and run the doctor again.');

  const tun = await call(60105, 'GET', '/tunnels', null, 2000);
  say('Tunnel (iOS 17+)', tun.ok ? `running, ${Array.isArray(tun.json) ? tun.json.length : '?'} phone(s)` : 'NOT running. Start it: sudo ios tunnel start');

  const list = lastJson((await run(['list', '--details'])).out);
  const devices = (list && list.deviceList) || [];
  if (!devices.length) { say('iPhones', 'none found. Unlock the phone, tap Trust, check the cable.'); return; }

  let wda = null;
  try { wda = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'wda.json'), 'utf8')); } catch (_) { /* none */ }
  const bundle = process.env.WDA_BUNDLE_ID || (wda && wda.bundleId);
  say('Signed WebDriverAgent', wda ? `${wda.bundleId}, ${wda.allDevices ? 'any iPhone' : `${wda.devices.length} registered`}, profile until ${String(wda.expires).slice(0, 10)}` : 'NOT on this hub. Run ./setup-wda.sh');
  if (!bundle) return;

  for (const d of devices) {
    const udid = d.Udid || d.udid || d;
    console.log(`\n--- ${d.DeviceName || udid}  (iOS ${d.ProductVersion || '?'}, ${udid}) ---`);
    if (wda && !wda.allDevices) say('In signing profile', wda.devices.some((x) => x.replace(/-/g, '').toUpperCase() === udid.replace(/-/g, '').toUpperCase()) ? 'yes' : 'NO: register this ID at developer.apple.com and rerun ./setup-wda.sh');
    const dm = await run(['devmode', 'get', `--udid=${udid}`]);
    say('Developer Mode', dm.ok ? JSON.stringify(lastJson(dm.out)) : `could not check (${dm.err.trim().split('\n').pop().slice(0, 120)})`);
    const img = await run(['image', 'auto', `--udid=${udid}`], 300000);
    say('Developer image', img.ok ? 'mounted' : `FAILED: ${tail(img.err, 2)}`);
    const apps = lastJson((await run(['apps', `--udid=${udid}`])).out);
    say('WebDriverAgent installed', Array.isArray(apps) ? (apps.some((a) => a.CFBundleIdentifier === bundle) ? 'yes' : 'NO: start mobilefarm once (it installs it), or rerun ./setup-wda.sh with the phone plugged in') : 'could not list apps');

    let log = '';
    const wdaProc = spawn(BIN, ['runwda', `--bundleid=${bundle}`, `--testrunnerbundleid=${bundle}`, '--xctestconfig=WebDriverAgentRunner.xctest', `--udid=${udid}`]);
    let exited = null;
    wdaProc.stdout.on('data', (c) => { log += c; }); wdaProc.stderr.on('data', (c) => { log += c; });
    wdaProc.on('exit', (code) => { exited = code; });
    const fwd = spawn(BIN, ['forward', `--udid=${udid}`, '28100', '8100']);
    let fwdLog = ''; fwd.stdout.on('data', (c) => { fwdLog += c; }); fwd.stderr.on('data', (c) => { fwdLog += c; });
    try {
      let up = null; const t0 = Date.now();
      while (Date.now() - t0 < 90000 && exited === null) { up = await call(28100, 'GET', '/status', null, 3000); if (up.ok) break; await sleep(1500); }
      say('WebDriverAgent starts', up && up.ok ? `yes, after ${Math.round((Date.now() - t0) / 1000)} s` : `NO (${exited !== null ? `runwda exited with ${exited}` : up && up.text})`);
      if (up && up.ok) {
        const s = await call(28100, 'POST', '/session', { capabilities: { alwaysMatch: {}, firstMatch: [{}] } });
        const sid = s.json && ((s.json.value && s.json.value.sessionId) || s.json.sessionId);
        say('Create session', `${s.text}${sid ? '' : '  (no session id)'}`);
        if (sid) {
          say('Read screen size', (await call(28100, 'GET', `/session/${sid}/window/size`)).text);
          say('Tap (centre)', (await call(28100, 'POST', `/session/${sid}/wda/tap`, { x: 100, y: 300 })).text);
          say('Tap (W3C actions)', (await call(28100, 'POST', `/session/${sid}/actions`, { actions: [{ type: 'pointer', id: 'f', parameters: { pointerType: 'touch' }, actions: [{ type: 'pointerMove', duration: 0, x: 100, y: 300 }, { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 50 }, { type: 'pointerUp', button: 0 }] }] })).text);
        }
        say('Home button', (await call(28100, 'POST', '/wda/homescreen')).text);
        await sleep(12000);
        say('Still alive after 12 s', `${(await call(28100, 'GET', '/status', null, 3000)).text}${exited !== null ? `  (runwda exited with ${exited})` : ''}`);
      }
    } finally { wdaProc.kill('SIGTERM'); fwd.kill('SIGTERM'); }
    console.log(`  last lines from "ios runwda":\n${tail(log, 14) || '    (no output)'}`);
    if (fwdLog.trim()) console.log(`  last lines from "ios forward":\n${tail(fwdLog, 5)}`);
  }
  console.log('\nPaste everything above when asking for help.');
})();

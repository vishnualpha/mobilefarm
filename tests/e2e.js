// End-to-end test with stand-in phones (mock adb, go-ios, Appium). Run: npm test
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const PORT = 7199;
const base = `http://127.0.0.1:${PORT}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mobilefarm-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ANDROID = 'R5CT10MOCKA1'; const IPHONE = '00008110-MOCK0000000001';

const hub = spawn(process.execPath, ['mobilefarm.js', 'start'], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT, TLS: 'off', DATA_DIR: data, SKIP_TUNNEL_CHECK: '1', IOS_BIN: './mock/ios', SCREEN_HELPER: './mock/ios-screen', ADB_BIN: './mock/adb', APPIUM_BIN: './mock/appium', APPIUM_PORT: '47299', AGENT_NAME: 'test-machine' },
});
let hubLog = '';
hub.stdout.on('data', (d) => { hubLog += d; }); hub.stderr.on('data', (d) => { hubLog += d; });

let cookie = '';
async function call(method, url, body, headers = {}) {
  const isForm = body instanceof FormData;
  const res = await fetch(base + url, { method, headers: { ...(cookie && !headers.authorization ? { cookie } : {}), ...(body && !isForm ? { 'content-type': 'application/json' } : {}), ...headers }, body: isForm ? body : body ? JSON.stringify(body) : undefined });
  const set = res.headers.get('set-cookie'); if (set && !headers.authorization) cookie = set.split(';')[0];
  const type = res.headers.get('content-type') || '';
  const out = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: out };
}
let step = 0;
const ok = (name) => console.log(`  ok ${++step}  ${name}`);

async function main() {
  for (let i = 0; i < 60; i++) { try { await fetch(`${base}/api/me`); break; } catch (_) { await sleep(250); } }

  // ---- accounts ----
  assert.deepStrictEqual((await call('GET', '/api/me')).body, { setup: true });
  assert.strictEqual((await call('GET', '/api/devices')).status, 401);
  assert.strictEqual((await call('POST', '/api/setup', { name: 'Asha', email: 'asha@example.com', password: 'short' })).status, 400);
  let r = await call('POST', '/api/setup', { name: 'Asha', email: 'asha@example.com', password: 'correct horse' });
  assert.strictEqual(r.body.user.role, 'admin');
  assert.strictEqual((await call('POST', '/api/setup', { name: 'X', email: 'x@example.com', password: 'whatever12' })).status, 409);
  const adminCookie = cookie;
  ok('first-run setup creates the admin and signs in');

  for (let i = 0; i < 80; i++) { r = await call('GET', '/api/devices'); if (r.body.filter((d) => d.state === 'ready').length >= 2) break; await sleep(250); }
  const phones = r.body;
  assert.ok(phones.find((d) => d.serial === ANDROID && d.automation === true), 'android ready with automation');
  assert.ok(phones.find((d) => d.serial === IPHONE && d.state === 'ready'));
  ok('phones from both platforms are listed with automation available');

  const key = (await call('POST', '/api/keys', { name: 'ci' })).body.key;
  assert.ok(key.startsWith('mfk_'));
  assert.ok(!fs.readFileSync(path.join(data, 'users.json'), 'utf8').includes(key), 'key not stored in clear');
  const basic = { authorization: `Basic ${Buffer.from(`ci:${key}`).toString('base64')}` };
  const bearer = { authorization: `Bearer ${key}` };

  // ---- app library ----
  const form = new FormData(); form.append('app', new Blob([Buffer.alloc(5000, 7)]), 'shop.apk');
  const appMeta = (await call('POST', '/api/apps', form)).body;
  assert.ok(appMeta.url.startsWith('mf://'));
  assert.notStrictEqual(fs.readFileSync(path.join(data, 'apps', `${appMeta.id}.enc`)).subarray(16, 26).toString('hex'), '07'.repeat(10), 'app encrypted at rest');
  ok('app upload returns an mf:// reference and is encrypted on disk');

  // ---- Appium hub ----
  assert.strictEqual((await call('POST', '/wd/hub/session', { capabilities: {} }, { authorization: 'Bearer nope' })).status, 401);
  r = await call('POST', '/wd/hub/session', { capabilities: { alwaysMatch: { platformName: 'Android', 'appium:deviceName': 'Pixel 99' } } }, basic);
  assert.strictEqual(r.status, 500); assert.match(r.body.value.message, /No phone on this farm matches/);
  r = await call('POST', '/wd/hub/session', { capabilities: { alwaysMatch: { platformName: 'Android', 'appium:app': appMeta.url, 'appium:noReset': true, 'mf:options': { name: 'Checkout smoke test', build: 'build 42' } } } }, basic);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const sid = r.body.value.sessionId;
  const sent = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), 'mobilefarm-mock-appium-last.json')));
  assert.strictEqual(sent['appium:udid'], ANDROID);
  assert.strictEqual(sent['appium:automationName'], 'UiAutomator2');
  assert.ok(fs.existsSync(sent['appium:app']) && sent['appium:app'].endsWith('.apk'), 'app delivered to the machine as a local file');
  assert.strictEqual(sent['mf:options'], undefined);
  let dev = (await call('GET', '/api/devices')).body.find((d) => d.serial === ANDROID);
  assert.strictEqual(dev.owner.run.name, 'Checkout smoke test');
  assert.strictEqual((await call('POST', `/api/devices/${ANDROID}/acquire`)).status, 409);
  ok('a test session picks a matching free phone, books it and passes the app to Appium');

  r = await call('POST', '/wd/hub/session', { capabilities: { alwaysMatch: { platformName: 'Android', 'mf:options': { waitSeconds: 1 } } } }, basic);
  assert.match(r.body.value.message, /in use or not ready/);
  ok('a second test gets a clear "all busy" answer');

  r = await call('POST', `/wd/hub/session/${sid}/element`, { using: 'id', value: 'go' }, basic); assert.strictEqual(r.status, 200);
  await call('POST', `/wd/hub/session/${sid}/element/el-1/click`, {}, basic);
  await sleep(1500); // let some video and log arrive
  r = await call('GET', `/wd/hub/session/${sid}/screenshot`, null, basic); assert.ok(r.body.value.length > 20);
  r = await call('POST', `/wd/hub/session/${sid}/execute/sync`, { script: 'mobilefarm:status', args: [{ status: 'passed', reason: 'all good' }] }, basic); assert.strictEqual(r.status, 200);
  const running = (await call('GET', '/api/runs')).body.runs[0];
  assert.strictEqual(running.name, 'Checkout smoke test');
  r = await call('DELETE', `/wd/hub/session/${sid}`, null, basic); assert.strictEqual(r.status, 200);
  assert.strictEqual((await call('GET', `/wd/hub/session/${sid}/source`, null, basic)).status, 404);
  await sleep(500);
  dev = (await call('GET', '/api/devices')).body.find((d) => d.serial === ANDROID);
  assert.strictEqual(dev.owner, null);
  ok('commands are relayed and the phone is released when the test quits');

  // ---- test history ----
  const run = (await call('GET', `/api/runs/${running.id}`)).body;
  assert.strictEqual(run.status, 'passed'); assert.strictEqual(run.reason, 'all good'); assert.strictEqual(run.build, 'build 42');
  assert.ok(run.commandLog.length >= 5, 'commands logged');
  assert.strictEqual(run.video, 'h264'); assert.strictEqual(run.shots, 1);
  const video = (await call('GET', `/api/runs/${run.id}/video`)).body;
  assert.ok(video.length > 2000, `video recorded (${video.length} bytes)`);
  assert.strictEqual(video[4], 1); assert.strictEqual(video[5] & 1, 1, 'recording starts with a keyframe');
  assert.strictEqual((await call('GET', `/api/runs/${run.id}/video.h264`)).body.subarray(0, 4).toString('hex'), '00000001');
  assert.match((await call('GET', `/api/runs/${run.id}/log`)).body.toString(), /mock log line/);
  assert.strictEqual((await call('GET', `/api/runs/${run.id}/shots/0`)).body.subarray(1, 4).toString(), 'PNG');
  assert.ok(!fs.readFileSync(path.join(data, 'runs', run.id, 'log.enc')).includes('mock log line'), 'log encrypted at rest');
  ok('the run has status, commands, video, device log and screenshot, encrypted on disk');

  // failing session start is recorded as an error and frees the phone
  r = await call('POST', '/wd/hub/session', { capabilities: { alwaysMatch: { platformName: 'iOS', 'appium:failOnPurpose': true } } }, bearer);
  assert.strictEqual(r.status, 500);
  assert.strictEqual((await call('GET', '/api/runs')).body.runs[0].status, 'error');
  assert.strictEqual((await call('GET', '/api/devices')).body.find((d) => d.serial === IPHONE).owner, null);
  // stop a running test from the dashboard
  r = await call('POST', '/wd/hub/session', { capabilities: { alwaysMatch: { platformName: 'iOS', 'mf:options': { name: 'iPhone run' } } } }, bearer);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(os.tmpdir(), 'mobilefarm-mock-appium-last.json')))['appium:webDriverAgentUrl'].startsWith('http://127.0.0.1:'), true);
  const iosRun = (await call('GET', '/api/runs')).body.runs[0];
  r = await call('POST', `/api/runs/${iosRun.id}/stop`); assert.strictEqual(r.body.status, 'stopped');
  assert.strictEqual((await call('GET', `/wd/hub/session/${r.body.sessionId}/source`, null, bearer)).status, 404);
  ok('a failed start is recorded; a running test can be stopped from the dashboard');

  // ---- agent interface (MCP) ----
  const mcp = async (method, params, id = 1) => (await call('POST', '/mcp', { jsonrpc: '2.0', id, method, params }, bearer)).body;
  assert.strictEqual((await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401, 'the browser cookie is not accepted here');
  assert.strictEqual((await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  r = await mcp('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.strictEqual(r.result.protocolVersion, '2025-03-26');
  assert.strictEqual((await call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, bearer)).status, 202);
  assert.ok((await mcp('tools/list')).result.tools.length >= 10);
  const tool = async (name, args) => (await mcp('tools/call', { name, arguments: args })).result;
  assert.match((await tool('list_phones', {})).content[0].text, /SM-S911B/);
  assert.strictEqual((await tool('tap', { phone: ANDROID, x: 0.5, y: 0.5 })).isError, true);
  assert.match((await tool('take_phone', { phone: 'samsung' })).content[0].text, /You now hold/);
  const screen = JSON.parse((await tool('read_screen', { phone: ANDROID })).content[0].text);
  const btn = screen.elements.find((e) => e.text === 'Continue');
  assert.ok(btn && btn.tappable && Math.abs(btn.x - 0.5) < 0.01 && Math.abs(btn.y - 660 / 2340) < 0.01, 'button position as fractions');
  assert.strictEqual((await tool('tap', { phone: ANDROID, x: btn.x, y: btn.y })).isError, undefined);
  await tool('type_text', { phone: ANDROID, text: 'hello' });
  await tool('swipe', { phone: ANDROID, from_x: 0.5, from_y: 0.7, to_x: 0.5, to_y: 0.3 });
  assert.strictEqual((await tool('screenshot', { phone: ANDROID })).content[0].type, 'image');
  assert.strictEqual((await tool('tap', { phone: ANDROID, x: 3, y: 0.5 })).isError, true);
  await sleep(600);
  const touched = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), `mobilefarm-mock-android-${ANDROID}.json`)));
  assert.ok(touched.touches.length > 5 && touched.text.includes('hello'), 'input reached the phone');
  await tool('take_phone', { phone: IPHONE });
  assert.ok(JSON.parse((await tool('read_screen', { phone: IPHONE })).content[0].text).elements.some((e) => e.text === 'Wi-Fi'));
  await tool('release_phone', { phone: IPHONE }); await tool('release_phone', { phone: ANDROID });
  ok('an agent can list, take, read, tap, type, swipe, screenshot and release over MCP');

  // ---- people, teams, access ----
  const team = (await call('POST', '/api/admin/teams', { name: 'Payments' })).body;
  const sam = (await call('POST', '/api/admin/users', { name: 'Sam', email: 'sam@example.com', password: 'longer password' })).body;
  await call('PUT', `/api/admin/device-access/${IPHONE}`, { teams: [team.id] });
  cookie = '';
  assert.strictEqual((await call('POST', '/api/login', { email: 'sam@example.com', password: 'wrong' })).status, 401);
  assert.strictEqual((await call('POST', '/api/login', { email: 'sam@example.com', password: 'longer password' })).status, 200);
  assert.ok(!(await call('GET', '/api/devices')).body.some((d) => d.serial === IPHONE), 'phone hidden from people outside its team');
  assert.strictEqual((await call('GET', '/api/admin/users')).status, 403);
  assert.strictEqual((await call('DELETE', `/api/runs/${run.id}`)).status, 403);
  assert.ok(!(await call('GET', '/api/runs')).body.runs.some((x) => x.device.serial === IPHONE), 'runs on a hidden phone are hidden too');
  const samCookie = cookie; cookie = adminCookie;
  await call('PUT', `/api/admin/users/${sam.id}`, { teams: [team.id] });
  cookie = samCookie;
  assert.ok((await call('GET', '/api/devices')).body.some((d) => d.serial === IPHONE), 'visible once in the team');
  cookie = adminCookie;
  await call('PUT', `/api/admin/users/${sam.id}`, { disabled: true });
  cookie = samCookie;
  assert.strictEqual((await call('GET', '/api/devices')).status, 401);
  cookie = adminCookie;
  ok('teams limit who sees a phone; members cannot use admin pages; disabling signs a person out');

  // ---- machines ----
  const m = (await call('GET', '/api/admin/machines')).body;
  assert.strictEqual(m.connected[0].name, 'test-machine'); assert.ok(m.connected[0].automation.available);
  const tok = (await call('POST', '/api/admin/machines', { name: 'office-linux' })).body;
  assert.ok(tok.token.startsWith('mfa_'));
  assert.strictEqual((await call('DELETE', `/api/admin/machines/${(await call('GET', '/api/admin/machines')).body.tokens[0].id}`)).status, 200);
  ok('machines can be added and revoked from the dashboard');
}

main().then(() => { console.log(`\nAll ${step} checks passed.`); }).catch((e) => { console.error('\nFAILED:', e.message, '\n', e.stack.split('\n').slice(1, 4).join('\n'), '\n--- hub log (tail) ---\n', hubLog.split('\n').slice(-25).join('\n')); process.exitCode = 1; })
  .finally(() => { hub.kill('SIGTERM'); require('child_process').spawnSync('pkill', ['-f', '__scrcpy']); fs.rmSync(data, { recursive: true, force: true }); });

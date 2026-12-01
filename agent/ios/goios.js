// Thin wrapper around the go-ios CLI (https://github.com/danielpaulus/go-ios)
const { execFile, spawn } = require('child_process');
const cfg = require('../config').ios;
const flog = require('../../shared/log');

// go-ios prints JSON log lines on stderr and the result as JSON on stdout.
function lastJson(text) {
  const lines = text.trim().split('\n').reverse();
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { return JSON.parse(t); } catch (_) { /* keep looking */ }
    }
  }
  return null;
}

function run(args, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cfg.bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.message = `ios ${args.join(' ')} failed: ${err.message}\n${stderr}`;
        return reject(err);
      }
      resolve({ stdout, stderr, json: lastJson(stdout) });
    });
  });
}

async function listDevices() {
  const { json } = await run(['list', '--details'], { timeout: 15000 });
  const list = (json && json.deviceList) || [];
  return list.map((d) => (typeof d === 'string'
    ? { udid: d }
    : {
      udid: d.Udid || d.udid,
      name: d.DeviceName,
      model: d.ProductType,
      os: d.ProductName,
      version: d.ProductVersion,
    }));
}

function spawnLong(args, label) {
  const child = spawn(cfg.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  // Always kept in mobilefarm.log; shown in the terminal with DEBUG=1
  const debug = process.env.DEBUG || process.env.DEBUG_IOS;
  const log = (buf) => buf.toString().split('\n').filter(Boolean).forEach((l) => {
    const line = `[${label}] ${l.slice(0, 400)}`;
    if (debug) console.log(line); else flog.write(line);
  });
  child.stdout.on('data', log); child.stderr.on('data', log);
  child.on('exit', (code, sig) => flog.write(`[${label}] exited (${code === null ? sig : code})`));
  child.on('error', (e) => flog.write(`[${label}] could not start: ${e.message}`));
  return child;
}

// go-ios tunnel agent (needed for iOS 17+) answers on this port
async function tunnelAgentRunning() {
  try {
    const res = await fetch('http://127.0.0.1:60105/tunnels', { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch (_) { return false; }
}

module.exports = {
  run,
  syslog: (udid) => spawn(cfg.bin, ['syslog', `--udid=${udid}`], { stdio: ['ignore', 'pipe', 'pipe'] }),
  tunnelAgentRunning,
  mountImage: (udid) => run(['image', 'auto', `--udid=${udid}`], { timeout: 10 * 60 * 1000 }),
  listDevices,
  info: async (udid) => (await run(['info', `--udid=${udid}`])).json || {},
  install: (udid, path) => run(['install', `--path=${path}`, `--udid=${udid}`], { timeout: 10 * 60 * 1000 }),
  uninstall: (udid, bundleId) => run(['uninstall', bundleId, `--udid=${udid}`], { timeout: 120000 }),
  apps: async (udid) => (await run(['apps', `--udid=${udid}`])).json || [],
  forward: (udid, hostPort, devicePort) =>
    spawnLong(['forward', `--udid=${udid}`, String(hostPort), String(devicePort)], `fwd ${udid.slice(0, 8)}:${devicePort}`),
  runWda: (udid) => spawnLong([
    'runwda',
    `--bundleid=${cfg.wda.bundleId}`,
    `--testrunnerbundleid=${cfg.wda.testRunnerBundleId}`,
    `--xctestconfig=${cfg.wda.xctestConfig}`,
    `--udid=${udid}`,
  ], `wda ${udid.slice(0, 8)}`),
};

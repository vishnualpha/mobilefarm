// Thin wrapper around adb
const { execFile, spawn } = require('child_process');
const cfg = require('../config').android;

function run(args, { serial, timeout = 30000, buffer = false } = {}) {
  const full = serial ? ['-s', serial, ...args] : args;
  return new Promise((resolve, reject) => {
    execFile(cfg.adb, full, { timeout, maxBuffer: 64 * 1024 * 1024, encoding: buffer ? 'buffer' : 'utf8' }, (err, stdout, stderr) => {
      if (err) { err.message = `adb ${full.join(' ')} failed: ${err.message}\n${stderr}`; return reject(err); }
      resolve(stdout);
    });
  });
}

const shell = (serial, cmd, opts) => run(['shell', cmd], { serial, ...opts }).then((s) => (typeof s === 'string' ? s.trim() : s));

async function list() {
  const out = await run(['devices', '-l'], { timeout: 10000 });
  return out.split('\n').slice(1).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [serial, state, ...rest] = l.split(/\s+/);
    const props = Object.fromEntries(rest.map((kv) => kv.split(':')).filter((x) => x.length === 2));
    return { serial, state, model: props.model, device: props.device };
  });
}

function spawnShell(serial, cmd) {
  return spawn(cfg.adb, ['-s', serial, 'shell', cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
}

const spawnRaw = (serial, args) => spawn(cfg.adb, ['-s', serial, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

module.exports = { run, shell, list, spawnShell, spawnRaw };

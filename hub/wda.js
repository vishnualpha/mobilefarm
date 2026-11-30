// The farm's signed WebDriverAgent. Signed once by whoever runs the hub (setup-wda.sh),
// stored encrypted, and handed to agents so they can install it on any registered iPhone.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const store = require('./store');
const crypt = require('./crypt');

const encPath = store.file('wda.enc');

function readBundleId(appDir) {
  const buf = fs.readFileSync(path.join(appDir, 'Info.plist'));
  if (buf.subarray(0, 6).toString() === 'bplist') return require('bplist-parser').parseBuffer(buf)[0].CFBundleIdentifier;
  const m = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(buf.toString());
  return m && m[1];
}

// embedded.mobileprovision is a signed blob with a plain XML plist inside
function readProfile(appDir) {
  const raw = fs.readFileSync(path.join(appDir, 'embedded.mobileprovision')).toString('latin1');
  const xml = raw.slice(raw.indexOf('<?xml'), raw.indexOf('</plist>') + 8);
  const after = (key) => { const i = xml.indexOf(`<key>${key}</key>`); return i < 0 ? null : xml.slice(i + key.length + 11); };
  const devBlock = after('ProvisionedDevices');
  const devices = devBlock ? [...devBlock.slice(0, devBlock.indexOf('</array>')).matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]) : [];
  const first = (key, tag) => { const a = after(key); const m = a && new RegExp(`^\\s*<${tag}>([^<]*)</${tag}>`).exec(a); return m && m[1]; };
  const all = after('ProvisionsAllDevices');
  return {
    devices,
    allDevices: !!all && /^\s*<true\/>/.test(all),
    expires: first('ExpirationDate', 'date'),
    team: first('TeamName', 'string'),
  };
}

async function add(appDir, bundleIdOverride) {
  appDir = path.resolve(appDir);
  if (!fs.existsSync(path.join(appDir, 'Info.plist'))) throw new Error(`${appDir} is not an .app folder`);
  if (!fs.existsSync(path.join(appDir, 'embedded.mobileprovision'))) throw new Error('This app is not signed yet (no embedded.mobileprovision). Run ./setup-wda.sh first.');
  const bundleId = bundleIdOverride || readBundleId(appDir);
  if (!bundleId) throw new Error('Could not read the bundle id; pass --bundle-id');
  const profile = readProfile(appDir);
  const tmp = path.join(os.tmpdir(), `mobilefarm-wda-${process.pid}.tgz`);
  execFileSync('tar', ['-czf', tmp, '-C', path.dirname(appDir), path.basename(appDir)]);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex').slice(0, 16);
  try { await crypt.encryptFile(tmp, encPath); } finally { fs.unlinkSync(tmp); }
  const meta = { bundleId, appName: path.basename(appDir), hash, added: new Date().toISOString(), ...profile };
  store.writeJson('wda.json', meta);
  return meta;
}

function info() {
  const meta = store.readJson('wda.json', null);
  if (!meta || !fs.existsSync(encPath)) return null;
  return { ...meta, file: encPath, expired: !!meta.expires && new Date(meta.expires) < new Date() };
}

module.exports = { add, info };

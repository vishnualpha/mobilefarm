// Hub state on disk: TLS certificate, agent tokens (hashed), data key. Everything in DATA_DIR (default ./data).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

const file = (name) => path.join(dataDir, name);
const readJson = (name, fallback) => { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch (_) { return fallback; } };
const writeJson = (name, obj) => fs.writeFileSync(file(name), JSON.stringify(obj, null, 2), { mode: 0o600 });

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- TLS ----
function tls() {
  if (process.env.TLS === 'off') return null;
  if (process.env.TLS_CERT && process.env.TLS_KEY) {
    return { cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY), selfSigned: false };
  }
  let t = readJson('tls.json', null);
  if (!t) {
    const selfsigned = require('selfsigned');
    const host = process.env.HUB_HOST || require('os').hostname();
    const pems = selfsigned.generate([{ name: 'commonName', value: host }], {
      keySize: 2048, days: 3650, algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames: [
        { type: 2, value: host }, { type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] }],
    });
    t = { cert: pems.cert, key: pems.private };
    writeJson('tls.json', t);
  }
  const fingerprint = new crypto.X509Certificate(t.cert).fingerprint256;
  return { cert: t.cert, key: t.key, selfSigned: true, fingerprint };
}

// ---- agent tokens: only hashes are stored ----
function agents() { return readJson('agents.json', []); }

function addAgentToken(name) {
  const token = `mfa_${crypto.randomBytes(24).toString('base64url')}`;
  const list = agents();
  list.push({ id: crypto.randomUUID(), name, hash: sha256(token), created: new Date().toISOString() });
  writeJson('agents.json', list);
  return token;
}

function revokeAgent(idOrName) {
  const list = agents();
  const left = list.filter((a) => a.id !== idOrName && a.name !== idOrName);
  writeJson('agents.json', left);
  return list.length - left.length;
}

function checkAgentToken(token) {
  if (!token) return null;
  const h = sha256(token);
  return agents().find((a) => safeEqual(a.hash, h)) || null;
}

// Token for the agent that runs inside the hub process (single-machine mode); never written to disk
const localAgentToken = `mfl_${crypto.randomBytes(24).toString('base64url')}`;
const isLocalAgent = (token) => !!token && safeEqual(sha256(token), sha256(localAgentToken));

// ---- data-at-rest key (AES-256-GCM) ----
function dataKey() {
  if (process.env.DATA_KEY) return Buffer.from(process.env.DATA_KEY, 'base64');
  let k = readJson('key.json', null);
  if (!k) { k = { key: crypto.randomBytes(32).toString('base64') }; writeJson('key.json', k); }
  return Buffer.from(k.key, 'base64');
}

module.exports = { dataDir, file, readJson, writeJson, tls, agents, addAgentToken, revokeAgent, checkAgentToken, localAgentToken, isLocalAgent, dataKey, sha256 };

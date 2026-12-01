// App library: uploaded .apk / .ipa files, encrypted at rest, referenced in tests as mf://<id>
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const crypt = require('./crypt');

const dir = path.join(store.dataDir, 'apps');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
let list = store.readJson('apps.json', []);
const save = () => store.writeJson('apps.json', list);
const file = (id) => path.join(dir, `${id}.enc`);

async function add(tmpPath, originalName, user) {
  const ext = path.extname(originalName).toLowerCase();
  if (!['.apk', '.ipa'].includes(ext)) { fs.unlink(tmpPath, () => {}); throw Object.assign(new Error('Upload an .apk or .ipa file'), { status: 400 }); }
  const id = crypto.randomBytes(8).toString('hex');
  const { size } = fs.statSync(tmpPath);
  try { await crypt.encryptFile(tmpPath, file(id)); } finally { fs.unlink(tmpPath, () => {}); }
  const meta = { id, url: `mf://${id}`, name: path.basename(originalName).slice(0, 120), platform: ext === '.ipa' ? 'ios' : 'android', size, by: user.name, created: new Date().toISOString() };
  list.unshift(meta); save();
  return meta;
}
const get = (id) => { const m = list.find((a) => a.id === id); return m ? { ...m, path: file(id) } : null; };
function remove(id) { list = list.filter((a) => a.id !== id); save(); fs.unlink(file(id), () => {}); }

module.exports = { add, get, remove, all: () => list };

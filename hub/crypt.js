// Encrypt files at rest with AES-256-GCM (streaming). Layout: "MFE1" | 12-byte IV | ciphertext | 16-byte tag
const crypto = require('crypto');
const fs = require('fs');
const { pipeline } = require('stream/promises');

const store = require('./store');

const MAGIC = Buffer.from('MFE1');

async function encryptFile(src, dest) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', store.dataKey(), iv);
  const out = fs.createWriteStream(dest, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, iv]));
  await pipeline(fs.createReadStream(src), cipher, out, { end: false });
  await new Promise((r) => out.end(cipher.getAuthTag(), r));
}

// Returns a readable stream of plaintext. Verifies the tag at the end (stream errors if tampered).
function decryptStream(src) {
  const { size } = fs.statSync(src);
  const head = Buffer.alloc(16);
  const fd = fs.openSync(src, 'r');
  fs.readSync(fd, head, 0, 16, 0);
  const tag = Buffer.alloc(16);
  fs.readSync(fd, tag, 0, 16, size - 16);
  fs.closeSync(fd);
  if (!head.subarray(0, 4).equals(MAGIC)) throw new Error('not an encrypted file');
  const decipher = crypto.createDecipheriv('aes-256-gcm', store.dataKey(), head.subarray(4, 16));
  decipher.setAuthTag(tag);
  const input = fs.createReadStream(src, { start: 16, end: size - 17 });
  return input.pipe(decipher);
}

async function encryptBuffer(buf, dest) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', store.dataKey(), iv);
  const body = Buffer.concat([cipher.update(buf), cipher.final()]);
  await fs.promises.writeFile(dest, Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]), { mode: 0o600 });
}

function decryptBuffer(src) {
  const all = fs.readFileSync(src);
  const decipher = crypto.createDecipheriv('aes-256-gcm', store.dataKey(), all.subarray(4, 16));
  decipher.setAuthTag(all.subarray(all.length - 16));
  return Buffer.concat([decipher.update(all.subarray(16, all.length - 16)), decipher.final()]);
}

module.exports = { encryptFile, decryptStream, encryptBuffer, decryptBuffer };

// Streaming encryption for data that arrives over time (recordings). Same file layout.
function encryptWriter(dest) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', store.dataKey(), iv);
  const out = fs.createWriteStream(dest, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, iv]));
  let closed = false;
  return {
    write: (buf) => { if (!closed) out.write(cipher.update(buf)); },
    end: () => new Promise((resolve) => {
      if (closed) return resolve();
      closed = true;
      out.write(cipher.final());
      out.end(cipher.getAuthTag(), resolve);
    }),
  };
}

async function decryptToBuffer(src) {
  const chunks = [];
  for await (const c of decryptStream(src)) chunks.push(c);
  return Buffer.concat(chunks);
}

module.exports.encryptWriter = encryptWriter;
module.exports.decryptToBuffer = decryptToBuffer;

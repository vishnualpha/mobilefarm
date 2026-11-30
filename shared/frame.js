// Video frame wire format, used agent → hub → browser.
//   u8  kind   1 = H.264 Annex-B, 2 = JPEG
//   u8  flags  bit 0 = keyframe (always set for JPEG)
//   u64 pts    microseconds
//   ...        payload
// Agent → hub messages wrap a frame with the device serial: [u8 len][serial utf8][frame]
const KIND_H264 = 1;
const KIND_JPEG = 2;

function frame(kind, key, ptsUs, payload) {
  const head = Buffer.alloc(10);
  head[0] = kind;
  head[1] = key ? 1 : 0;
  head.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(ptsUs))), 2);
  return Buffer.concat([head, payload]);
}

const isKey = (f) => (f[1] & 1) === 1;
const kindOf = (f) => f[0];

function wrap(serial, f) {
  const s = Buffer.from(serial, 'utf8');
  return Buffer.concat([Buffer.from([s.length]), s, f]);
}

function unwrap(buf) {
  const n = buf[0];
  return { serial: buf.subarray(1, 1 + n).toString('utf8'), frame: buf.subarray(1 + n) };
}

module.exports = { KIND_H264, KIND_JPEG, frame, isKey, kindOf, wrap, unwrap };

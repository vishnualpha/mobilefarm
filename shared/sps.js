// Width/height from an H.264 SPS (Annex-B buffer containing NAL type 7)
function unescape(b) {
  const out = [];
  for (let i = 0; i < b.length; i++) {
    if (i >= 2 && b[i] === 3 && b[i - 1] === 0 && b[i - 2] === 0) continue;
    out.push(b[i]);
  }
  return Buffer.from(out);
}

class Bits {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  u(n) { let v = 0; for (let i = 0; i < n; i++) { v = (v << 1) | ((this.buf[this.pos >> 3] >> (7 - (this.pos & 7))) & 1); this.pos++; } return v >>> 0; }
  ue() { let z = 0; while (this.u(1) === 0 && z < 32) z++; return z ? (2 ** z - 1 + this.u(z)) : 0; }
  se() { const k = this.ue(); return k & 1 ? (k + 1) / 2 : -(k / 2); }
}

function findSps(annexb) {
  for (let i = 0; i + 4 < annexb.length; i++) {
    if (annexb[i] === 0 && annexb[i + 1] === 0 && annexb[i + 2] === 1 && (annexb[i + 3] & 0x1f) === 7) {
      let end = annexb.length;
      for (let j = i + 4; j + 2 < annexb.length; j++) {
        if (annexb[j] === 0 && annexb[j + 1] === 0 && (annexb[j + 2] === 1 || (annexb[j + 2] === 0 && annexb[j + 3] === 1))) { end = j; break; }
      }
      return annexb.subarray(i + 4, end);
    }
  }
  return null;
}

function spsSize(annexb) {
  const raw = findSps(annexb);
  if (!raw) return null;
  const b = new Bits(unescape(raw));
  const profile = b.u(8); b.u(8); b.u(8); b.ue();
  let chroma = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    chroma = b.ue();
    if (chroma === 3) b.u(1);
    b.ue(); b.ue(); b.u(1);
    if (b.u(1)) {
      for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
        if (!b.u(1)) continue;
        const size = i < 6 ? 16 : 64; let last = 8; let next = 8;
        for (let j = 0; j < size; j++) { if (next !== 0) next = (last + b.se() + 256) % 256; last = next === 0 ? last : next; }
      }
    }
  }
  b.ue();
  const poc = b.ue();
  if (poc === 0) b.ue();
  else if (poc === 1) { b.u(1); b.se(); b.se(); const n = b.ue(); for (let i = 0; i < n; i++) b.se(); }
  b.ue(); b.u(1);
  const wMbs = b.ue() + 1; const hMaps = b.ue() + 1;
  const frameMbsOnly = b.u(1);
  if (!frameMbsOnly) b.u(1);
  b.u(1);
  let cl = 0; let cr = 0; let ct = 0; let cb = 0;
  if (b.u(1)) { cl = b.ue(); cr = b.ue(); ct = b.ue(); cb = b.ue(); }
  const cropX = chroma === 0 ? 1 : 2; const cropY = (chroma === 1 ? 2 : 1) * (2 - frameMbsOnly);
  return { width: wMbs * 16 - (cl + cr) * cropX, height: (2 - frameMbsOnly) * hMaps * 16 - (ct + cb) * cropY };
}

module.exports = { spsSize };

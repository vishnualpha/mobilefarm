// Draws mobilefarm video frames on a canvas: H.264 through WebCodecs, or JPEG frames.
// Used for the live screen and for replaying a recorded test.
MF.Player = function Player(canvas, { onSize, live = true } = {}) {
  const ctx = canvas.getContext('2d');
  const st = { decoder: null, codec: null, frames: 0, kind: null, w: 0, h: 0, unsupported: false, onNeedKey: null };

  const draw = (img, w, h) => {
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (st.w !== w || st.h !== h) { st.w = w; st.h = h; if (onSize) onSize(w, h); }
    ctx.drawImage(img, 0, 0);
    st.frames++;
  };
  const codecOf = (bytes) => {
    for (let i = 0; i + 7 < bytes.length; i++) {
      if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1 && (bytes[i + 3] & 0x1f) === 7) {
        const h = (b) => b.toString(16).padStart(2, '0');
        return `avc1.${h(bytes[i + 4])}${h(bytes[i + 5])}${h(bytes[i + 6])}`;
      }
    }
    return null;
  };
  const makeDecoder = (codec) => {
    if (st.decoder && st.decoder.state !== 'closed') st.decoder.close();
    st.codec = codec;
    st.decoder = new VideoDecoder({
      output: (frame) => { draw(frame, frame.displayWidth, frame.displayHeight); frame.close(); },
      error: (e) => { console.warn('decoder', e); st.codec = null; if (st.onNeedKey) st.onNeedKey(e); },
    });
    st.decoder.configure({ codec, optimizeForLatency: true });
  };

  // buf: ArrayBuffer holding one frame: [kind u8][flags u8][pts u64][payload]
  st.push = async (buf) => {
    const view = new DataView(buf);
    const kind = view.getUint8(0);
    const key = (view.getUint8(1) & 1) === 1;
    const ts = Number(view.getBigUint64(2));
    const payload = new Uint8Array(buf, 10);
    st.kind = kind;
    if (kind === 2) {
      if (st.busy) { st.next = payload; return; } // keep only the newest waiting frame
      st.busy = true;
      let p = payload;
      while (p) {
        st.next = null;
        try { const bmp = await createImageBitmap(new Blob([p], { type: 'image/jpeg' })); draw(bmp, bmp.width, bmp.height); bmp.close(); } catch (_) { /* skip */ }
        p = st.next;
      }
      st.busy = false;
      return;
    }
    if (!('VideoDecoder' in window)) { st.unsupported = true; return; }
    if (key) {
      const codec = codecOf(payload);
      if (codec && (codec !== st.codec || !st.decoder || st.decoder.state === 'closed')) {
        try { makeDecoder(codec); } catch (err) { console.warn(err); return; }
      }
    }
    if (!st.decoder || st.decoder.state !== 'configured') return;
    if (live) { // falling behind: skip to the next keyframe
      if (!key && st.decoder.decodeQueueSize > 6) { st.skip = true; return; }
      if (st.skip && !key) return;
      st.skip = false;
    }
    try { st.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: payload })); } catch (err) { st.codec = null; }
  };
  st.reset = () => { if (st.decoder && st.decoder.state !== 'closed') st.decoder.close(); st.decoder = null; st.codec = null; st.skip = false; };
  st.clear = () => ctx.clearRect(0, 0, canvas.width, canvas.height);
  st.close = () => { st.reset(); };
  return st;
};

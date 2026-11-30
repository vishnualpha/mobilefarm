const $ = (s) => document.querySelector(s);
const state = {
  devices: [], selected: null, filter: 'all',
  user: localStorage.getItem('mf-user') || '',
  ws: null, seq: 0, pending: new Map(), stream: null, orientation: 'PORTRAIT',
};
const KEY_LABELS = { home: 'Home', back: 'Back', appSwitch: 'Recents', power: 'Power', lock: 'Lock', unlock: 'Unlock', volumeUp: 'Vol +', volumeDown: 'Vol −' };

// ---------- helpers ----------
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = `show${err ? ' err' : ''}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 2600);
}
async function api(method, path, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(path, {
    method,
    headers: { 'x-user': state.user, ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const current = () => state.devices.find((d) => d.serial === state.selected);
const mine = (d) => d && d.owner && d.owner.user === state.user;
const wsUrl = (p) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${p}`;

// ---------- identity ----------
function askName() {
  const n = prompt('Your name (shown to others when you hold a device):', state.user || '');
  if (n && n.trim()) { state.user = n.trim().slice(0, 64); localStorage.setItem('mf-user', state.user); connect(true); }
  renderMe();
}
function renderMe() { $('#whoami').textContent = state.user ? `👤 ${state.user}` : 'Set your name'; }
$('#whoami').onclick = askName;

// ---------- control socket ----------
function connect(force) {
  if (state.ws && !force) return;
  if (state.ws) { state.ws.onclose = null; state.ws.close(); }
  const ws = new WebSocket(wsUrl(`/ws?user=${encodeURIComponent(state.user)}`));
  state.ws = ws;
  ws.onopen = () => { $('#conn').textContent = 'live'; $('#conn').className = 'conn on'; };
  ws.onclose = () => { $('#conn').textContent = 'offline'; $('#conn').className = 'conn off'; state.ws = null; setTimeout(() => connect(), 1500); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'devices') { state.devices = m.devices; render(); }
    if (m.type === 'ack') {
      const p = state.pending.get(m.id); state.pending.delete(m.id);
      if (m.error) toast(m.error, true);
      if (p) p(m);
    }
  };
}
function send(cmd, extra = {}) {
  const d = current();
  if (!mine(d)) { toast('Take the device first', true); return Promise.resolve(); }
  if (!state.ws || state.ws.readyState !== 1) { toast('Not connected', true); return Promise.resolve(); }
  const id = ++state.seq;
  state.ws.send(JSON.stringify({ id, serial: d.serial, cmd, ...extra }));
  return new Promise((r) => state.pending.set(id, r));
}

// ---------- rendering ----------
const platformIcon = (p) => (p === 'ios' ? '📱' : '🤖');
function badge(d) {
  if (d.state !== 'ready') return `<span class="badge b-${esc(d.state)}">${esc(d.state)}</span>`;
  if (d.owner) return `<span class="badge b-busy">${mine(d) ? 'yours' : `in use · ${esc(d.owner.user)}`}</span>`;
  return '<span class="badge b-ready">available</span>';
}
function render() {
  const shown = state.devices.filter((d) => state.filter === 'all' || d.platform === state.filter);
  const ul = $('#devices');
  ul.innerHTML = shown.map((d) => `
    <li data-serial="${esc(d.serial)}" class="${d.serial === state.selected ? 'active' : ''}">
      <div class="name"><span class="plat">${platformIcon(d.platform)}</span> ${esc(d.name)}</div>
      <div class="muted small">${d.platform === 'ios' ? 'iOS' : 'Android'} ${esc(d.version || '?')} · ${esc(d.host || '')}</div>
      ${badge(d)}
    </li>`).join('');
  ul.querySelectorAll('li').forEach((li) => { li.onclick = () => select(li.dataset.serial); });
  $('#count').textContent = shown.length ? `(${shown.length})` : '';
  $('#empty').classList.toggle('hidden', state.devices.length > 0);
  if (state.selected && !current()) { state.selected = null; history.replaceState(null, '', '#'); }
  renderDetail();
}
document.querySelectorAll('.chip').forEach((c) => {
  c.onclick = () => {
    state.filter = c.dataset.filter;
    document.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
    render();
  };
});

function renderDetail() {
  const d = current();
  $('#detail').classList.toggle('hidden', !d);
  $('#welcome').classList.toggle('hidden', !!d);
  if (!d) { stopStream(); return; }

  $('#d-name').textContent = d.name;
  $('#d-meta').textContent = `${d.platform === 'ios' ? 'iOS' : 'Android'} ${d.version || '?'} · ${d.model || ''} · on ${d.host || '?'} · ${d.serial}`;

  const overlay = $('#overlay');
  if (d.state === 'preparing') overlay.innerHTML = `Getting the device ready…<br><span class="muted small">${d.platform === 'ios' ? 'Starting WebDriverAgent, 20–60 s the first time' : 'Connecting over adb'}</span>`;
  else if (d.state === 'error') overlay.innerHTML = `Can't use this device yet<br><span class="muted small">${esc(d.error || '')}</span>`;
  else overlay.innerHTML = '';

  if (d.state === 'ready') startStream(d); else stopStream();

  const b = $('#booking');
  if (!state.user) b.innerHTML = '<p>Set your name to take a device.</p><button id="b-name">Set name</button>';
  else if (mine(d)) b.innerHTML = '<p>You\'re controlling this device.</p><button id="b-release" class="ghost">Release</button>';
  else if (d.owner) b.innerHTML = `<p><b>${esc(d.owner.user)}</b> is using this device since ${new Date(d.owner.since).toLocaleTimeString()}.</p><button id="b-kick" class="danger">Force release</button>`;
  else b.innerHTML = `<p>Available.</p><button id="b-take" ${d.state !== 'ready' ? 'disabled' : ''}>Use this device</button>`;
  b.querySelector('#b-name')?.addEventListener('click', askName);
  b.querySelector('#b-take')?.addEventListener('click', () => api('POST', `/api/devices/${encodeURIComponent(d.serial)}/acquire`).then(loadApps).catch((e) => toast(e.message, true)));
  b.querySelector('#b-release')?.addEventListener('click', () => api('POST', `/api/devices/${encodeURIComponent(d.serial)}/release`, {}).catch((e) => toast(e.message, true)));
  b.querySelector('#b-kick')?.addEventListener('click', () => {
    if (confirm(`Take the device away from ${d.owner.user}?`)) api('POST', `/api/devices/${encodeURIComponent(d.serial)}/release`, { force: true }).catch((e) => toast(e.message, true));
  });

  const keysKey = `${d.serial}:${(d.keys || []).join()}`;
  if ($('#keys').dataset.k !== keysKey) {
    $('#keys').dataset.k = keysKey;
    $('#keys').innerHTML = (d.keys || []).map((k) => `<button data-key="${k}">${KEY_LABELS[k] || k}</button>`).join('') + '<button id="rotate">Rotate</button>';
    $('#keys').querySelectorAll('[data-key]').forEach((btn) => { btn.onclick = () => send('key', { name: btn.dataset.key }); });
    $('#rotate').onclick = () => {
      state.orientation = state.orientation === 'PORTRAIT' ? 'LANDSCAPE' : 'PORTRAIT';
      send('rotate', { orientation: state.orientation });
    };
    $('#pkg').accept = d.platform === 'ios' ? '.ipa' : '.apk';
    $('#pkg-label').textContent = d.platform === 'ios' ? 'Install .ipa…' : 'Install .apk…';
    $('#app-id').placeholder = d.platform === 'ios' ? 'Bundle ID, e.g. com.apple.Preferences' : 'Package, e.g. com.android.settings';
  }

  const ctl = mine(d) && d.state === 'ready';
  $('#controls').classList.toggle('locked', !ctl);
  $('#video').classList.toggle('controllable', ctl);
  $('#hint').textContent = ctl ? 'Click to tap · drag to swipe · hold to long-press · click then type' : 'Watching only';
}

function select(serial) {
  state.selected = serial; history.replaceState(null, '', `#${encodeURIComponent(serial)}`);
  render();
  if (mine(current())) loadApps();
}

// ---------- screen: H.264 via WebCodecs, or JPEG frames ----------
function codecFromAnnexB(bytes) {
  for (let i = 0; i + 7 < bytes.length; i++) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1 && (bytes[i + 3] & 0x1f) === 7) {
      const h = (b) => b.toString(16).padStart(2, '0');
      return `avc1.${h(bytes[i + 4])}${h(bytes[i + 5])}${h(bytes[i + 6])}`;
    }
  }
  return null;
}

function startStream(d) {
  if (state.stream && state.stream.serial === d.serial) return;
  stopStream();
  const canvas = $('#video');
  const ctx = canvas.getContext('2d');
  const ws = new WebSocket(wsUrl(`/ws/screen?serial=${encodeURIComponent(d.serial)}`));
  ws.binaryType = 'arraybuffer';
  const st = { serial: d.serial, ws, decoder: null, codec: null, frames: 0, kind: null };
  state.stream = st;
  $('#stats').textContent = '· connecting…';

  const draw = (img, w, h) => {
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.drawImage(img, 0, 0);
    st.frames++;
  };
  const makeDecoder = (codec) => {
    if (st.decoder && st.decoder.state !== 'closed') st.decoder.close();
    st.codec = codec;
    st.decoder = new VideoDecoder({
      output: (frame) => { draw(frame, frame.displayWidth, frame.displayHeight); frame.close(); },
      error: (e) => { console.warn('decoder', e); st.codec = null; if (ws.readyState === 1) ws.send('key'); },
    });
    st.decoder.configure({ codec, optimizeForLatency: true });
  };

  ws.onmessage = async (e) => {
    const view = new DataView(e.data);
    const kind = view.getUint8(0);
    const key = (view.getUint8(1) & 1) === 1;
    const ts = Number(view.getBigUint64(2));
    const payload = new Uint8Array(e.data, 10);
    st.kind = kind;
    if (kind === 2) { // JPEG
      if (st.busy) return; // drop if still drawing the previous one
      st.busy = true;
      try { const bmp = await createImageBitmap(new Blob([payload], { type: 'image/jpeg' })); draw(bmp, bmp.width, bmp.height); bmp.close(); } catch (_) { /* skip */ }
      st.busy = false;
      return;
    }
    if (!('VideoDecoder' in window)) { $('#stats').textContent = '· this browser can\'t play H.264 (use Chrome, Edge or Safari 17+)'; return; }
    if (key) {
      const codec = codecFromAnnexB(payload);
      if (codec && (codec !== st.codec || !st.decoder || st.decoder.state === 'closed')) {
        try { makeDecoder(codec); } catch (err) { console.warn(err); return; }
      }
    }
    if (!st.decoder || st.decoder.state !== 'configured') return;
    if (!key && st.decoder.decodeQueueSize > 6) { st.skip = true; return; }
    if (st.skip && !key) return;
    st.skip = false;
    try { st.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: payload })); } catch (err) { st.codec = null; }
  };
  ws.onclose = () => {
    if (state.stream !== st) return;
    setTimeout(() => { if (state.stream === st) { state.stream = null; const cur = current(); if (cur && cur.state === 'ready') startStream(cur); } }, 1500);
  };
  st.statsTimer = setInterval(() => {
    const label = st.kind === 2 ? 'screenshots' : st.kind === 1 ? 'H.264' : '';
    $('#stats').textContent = st.kind ? `· ${label} ${st.frames} fps` : '· connecting…';
    st.frames = 0;
  }, 1000);
}

function stopStream() {
  const st = state.stream;
  state.stream = null;
  if (!st) return;
  clearInterval(st.statsTimer);
  st.ws.onclose = null; st.ws.close();
  if (st.decoder && st.decoder.state !== 'closed') st.decoder.close();
  $('#stats').textContent = '';
}

// ---------- touch + keyboard ----------
const surface = $('#video');
let gesture = null;
function norm(e) {
  const r = surface.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
}
function ripple(p) {
  const el = document.createElement('div'); el.className = 'ripple';
  el.style.left = `${p.x * 100}%`; el.style.top = `${p.y * 100}%`;
  $('#ripple-layer').appendChild(el); setTimeout(() => el.remove(), 500);
}
surface.addEventListener('pointerdown', (e) => {
  if (!mine(current())) return;
  e.preventDefault(); surface.focus(); surface.setPointerCapture(e.pointerId);
  gesture = { start: performance.now(), path: [{ ...norm(e), t: 0 }] };
});
surface.addEventListener('pointermove', (e) => {
  if (!gesture) return;
  const t = performance.now() - gesture.start;
  if (t - gesture.path[gesture.path.length - 1].t < 16) return;
  gesture.path.push({ ...norm(e), t });
});
surface.addEventListener('pointerup', (e) => {
  if (!gesture) return;
  const g = gesture; gesture = null;
  const end = { ...norm(e), t: performance.now() - g.start };
  g.path.push(end);
  const s = g.path[0];
  ripple(s);
  if (Math.hypot(end.x - s.x, end.y - s.y) < 0.015) {
    if (end.t > 500) send('longpress', { x: s.x, y: s.y, ms: Math.round(end.t) });
    else send('tap', { x: s.x, y: s.y });
  } else {
    const step = Math.ceil(g.path.length / 20);
    send('swipe', { path: g.path.filter((_, i) => i % step === 0 || i === g.path.length - 1) });
  }
});
surface.addEventListener('pointercancel', () => { gesture = null; });

let buf = ''; let flushT = null;
surface.addEventListener('keydown', (e) => {
  if (!mine(current()) || e.metaKey || e.ctrlKey) return;
  let ch = null;
  if (e.key.length === 1) ch = e.key;
  else if (e.key === 'Enter') ch = '\n';
  else if (e.key === 'Backspace') ch = '\b';
  if (ch === null) return;
  e.preventDefault();
  buf += ch; clearTimeout(flushT);
  flushT = setTimeout(() => { const v = buf; buf = ''; send('text', { value: v }); }, 120);
});
surface.addEventListener('paste', (e) => {
  const text = e.clipboardData.getData('text');
  if (text && mine(current())) { e.preventDefault(); send('text', { value: text }); }
});

// ---------- controls ----------
$('#type-form').onsubmit = (e) => {
  e.preventDefault();
  const v = $('#type-input').value; if (!v) return;
  send('text', { value: v }).then((m) => { if (m && m.ok) $('#type-input').value = ''; });
};
$('#launch').onclick = () => { const a = $('#app-id').value.trim(); if (a) send('launch', { app: a }); };
$('#shot').onclick = () => { const d = current(); if (d) location.href = `/api/devices/${encodeURIComponent(d.serial)}/screenshot`; };
$('#pkg').onchange = async (e) => {
  const file = e.target.files[0]; const d = current(); e.target.value = '';
  if (!file || !d) return;
  const fd = new FormData(); fd.append('app', file);
  $('#progress').textContent = `Installing ${file.name}…`;
  try { await api('POST', `/api/devices/${encodeURIComponent(d.serial)}/install`, fd); toast('Installed'); loadApps(); } catch (err) { toast(err.message, true); }
  $('#progress').textContent = '';
};
async function loadApps() {
  const d = current(); if (!mine(d)) return;
  try {
    const apps = await api('GET', `/api/devices/${encodeURIComponent(d.serial)}/apps`);
    $('#app-list').innerHTML = apps.map((a) => `<option value="${esc(a.id)}">${esc(a.name || '')} ${esc(a.version || '')}</option>`).join('');
  } catch (_) { /* optional */ }
}

// ---------- boot ----------
renderMe();
if (!state.user) setTimeout(askName, 300);
state.selected = decodeURIComponent(location.hash.slice(1)) || null;
connect();

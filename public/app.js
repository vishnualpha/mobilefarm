const $ = (s) => document.querySelector(s);
const state = {
  devices: [], selected: null, filter: 'all', query: '',
  user: localStorage.getItem('mf-user') || '',
  ws: null, seq: 0, pending: new Map(), stream: null, orientation: 'PORTRAIT',
};

const ICONS = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  back: 'M14 6l-6 6 6 6',
  appSwitch: 'M6 6h12v12H6z',
  power: 'M12 3v8M7 6.5a7 7 0 1 0 10 0',
  lock: 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6z',
  unlock: 'M8 11V8a4 4 0 0 1 7.5-2M6 11h12v9H6z',
  volumeUp: 'M3 10v4h3l4 3V7l-4 3zM14 12h7M17.5 8.5v7',
  volumeDown: 'M3 10v4h3l4 3V7l-4 3zM14 12h7',
  rotate: 'M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5',
  screenshot: 'M4 8h3l2-2h6l2 2h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  theme: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
};
const KEY_LABELS = { home: 'Home', back: 'Back', appSwitch: 'Recent apps', power: 'Power', lock: 'Lock', unlock: 'Unlock', volumeUp: 'Volume up', volumeDown: 'Volume down' };
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

// ---------- helpers ----------
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = 'toast'; }, 2800);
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
const osName = (d) => `${d.platform === 'ios' ? 'iOS' : 'Android'} ${d.version || ''}`.trim();
const devPath = (d, tail) => `/api/devices/${encodeURIComponent(d.serial)}/${tail}`;

function status(d) {
  if (d.state === 'preparing') return { led: 'warn', text: 'Starting' };
  if (d.state !== 'ready') return { led: 'bad', text: 'Needs attention' };
  if (mine(d)) return { led: 'you', text: 'Yours' };
  if (d.owner) return { led: 'busy', text: d.owner.user };
  return { led: 'ok', text: 'Free' };
}

// ---------- theme ----------
$('#theme').innerHTML = icon('theme');
$('#theme').onclick = () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  localStorage.setItem('mf-theme', root.dataset.theme);
};

// ---------- dialogs ----------
function askName() {
  const dlg = $('#name-dialog');
  $('#name-input').value = state.user;
  dlg.returnValue = '';
  dlg.showModal();
  dlg.onclose = () => {
    const n = $('#name-input').value.trim();
    if (dlg.returnValue !== 'ok' || !n) return;
    state.user = n.slice(0, 64);
    localStorage.setItem('mf-user', state.user);
    connect(true); renderMe(); render();
  };
}
function confirmAction(title, text, okLabel) {
  const dlg = $('#confirm-dialog');
  $('#confirm-title').textContent = title; $('#confirm-text').textContent = text; $('#confirm-ok').textContent = okLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => { dlg.onclose = () => resolve(dlg.returnValue === 'ok'); });
}
function renderMe() { $('#whoami').textContent = state.user || 'Set your name'; }
$('#whoami').onclick = askName;

// ---------- control socket ----------
function setConn(on) {
  $('#conn').innerHTML = `<span class="led ${on ? 'led-ok' : 'led-bad'}"></span><span>${on ? 'Connected' : 'Reconnecting'}</span>`;
}
function connect(force) {
  if (state.ws && !force) return;
  if (state.ws) { state.ws.onclose = null; state.ws.close(); }
  const ws = new WebSocket(wsUrl(`/ws?user=${encodeURIComponent(state.user)}`));
  state.ws = ws;
  ws.onopen = () => setConn(true);
  ws.onclose = () => { setConn(false); state.ws = null; setTimeout(() => connect(), 1500); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'devices') { state.devices = m.devices; state.loaded = true; render(); }
    if (m.type === 'ack') {
      const p = state.pending.get(m.id); state.pending.delete(m.id);
      if (m.error) toast(m.error, true);
      if (p) p(m);
    }
  };
}
function send(cmd, extra = {}) {
  const d = current();
  if (!mine(d)) { toast('Take this phone first', true); return Promise.resolve(); }
  if (!state.ws || state.ws.readyState !== 1) { toast('Not connected to the hub', true); return Promise.resolve(); }
  const id = ++state.seq;
  state.ws.send(JSON.stringify({ id, serial: d.serial, cmd, ...extra }));
  return new Promise((r) => state.pending.set(id, r));
}

// ---------- rack ----------
function render() {
  const count = (p) => state.devices.filter((d) => p === 'all' || d.platform === p).length;
  $('#filters').innerHTML = [['all', 'All'], ['ios', 'iOS'], ['android', 'Android']].map(([k, label]) => `
    <button data-filter="${k}" aria-pressed="${state.filter === k}">${label}<span class="count">${count(k)}</span></button>`).join('');
  $('#filters').querySelectorAll('button').forEach((b) => { b.onclick = () => { state.filter = b.dataset.filter; render(); }; });

  const hosts = [...new Set(state.devices.map((d) => d.host).filter(Boolean))];
  const q = state.query.toLowerCase();
  const shown = state.devices.filter((d) => (state.filter === 'all' || d.platform === state.filter)
    && (!q || `${d.name} ${d.model} ${osName(d)} ${d.host} ${d.serial}`.toLowerCase().includes(q)));

  const ul = $('#devices');
  ul.innerHTML = shown.map((d) => {
    const s = status(d);
    return `<li><button class="slot" data-serial="${esc(d.serial)}" aria-current="${d.serial === state.selected}">
      <span class="led led-${s.led}"></span>
      <span><span class="slot-name">${esc(d.name)}</span>
        <span class="slot-sub">${esc(osName(d))}${hosts.length > 1 ? `, on ${esc(d.host)}` : ''}</span></span>
      <span class="slot-state">${esc(s.text)}</span>
    </button></li>`;
  }).join('') || `<li class="rack-empty">${state.devices.length ? 'No phones match.' : 'No phones connected.'}</li>`;
  ul.querySelectorAll('.slot').forEach((b) => { b.onclick = () => select(b.dataset.serial); });
  $('#hosts').textContent = hosts.length ? `${state.devices.length} phone${state.devices.length === 1 ? '' : 's'} on ${hosts.length} machine${hosts.length === 1 ? '' : 's'}` : '';

  if (state.selected && state.loaded && !current()) { state.selected = null; history.replaceState(null, '', '#'); }
  renderWelcome();
  renderDetail();
}
$('#search').oninput = (e) => { state.query = e.target.value; render(); };

function renderWelcome() {
  const el = $('#welcome');
  el.classList.toggle('hidden', !!current());
  if (current()) return;
  if (!state.loaded) { el.innerHTML = ''; return; }
  el.classList.toggle('has-phones', state.devices.length > 0);
  if (state.devices.length) {
    const free = state.devices.filter((d) => d.state === 'ready' && !d.owner).length;
    el.innerHTML = `<div class="mat mat-overview">
      <div class="overview-head"><h1>Pick a phone</h1>
        <p>${free} of ${state.devices.length} free right now. Anyone can watch a screen; take a phone to control it.</p></div>
      <div class="tray">${state.devices.map((d) => {
    const st = status(d);
    const ar = d.screen && d.screen.width < d.screen.height ? `${d.screen.width} / ${d.screen.height}` : '9 / 19.5';
    return `<button class="mini" data-serial="${esc(d.serial)}">
          <span class="mini-phone ${d.platform}" style="aspect-ratio:${ar}"><span>${esc(osName(d))}</span></span>
          <span class="mini-name">${esc(d.name)}</span>
          <span class="mini-state"><span class="led led-${st.led}"></span>${esc(st.text)}</span>
        </button>`;
  }).join('')}</div></div>`;
    el.querySelectorAll('.mini').forEach((b) => { b.onclick = () => select(b.dataset.serial); });
    return;
  }
  el.innerHTML = `<h1>No phones connected yet</h1>
    <p class="lede">Plug a phone into this machine, or into any machine running a mobilefarm agent. It shows up here in a few seconds.</p>
    <div class="setup">
      <div><h2>Android</h2><ol>
        <li>Install adb on the machine the phone plugs into.</li>
        <li>On the phone, open Developer options and turn on USB debugging.</li>
        <li>Plug it in and tap Allow on the phone.</li></ol></div>
      <div><h2>iPhone</h2><ol>
        <li>Install go-ios: <code>npm install -g go-ios</code></li>
        <li>Run <code>./setup-wda.sh</code> once to sign and install WebDriverAgent.</li>
        <li>On iOS 17 or newer, keep <code>sudo ios tunnel start</code> running.</li></ol></div>
    </div>`;
}

// ---------- selected phone ----------
function renderDetail() {
  const d = current();
  $('#detail').classList.toggle('hidden', !d);
  if (!d) { stopStream(); return; }
  const ready = d.state === 'ready';
  const ctl = mine(d) && ready;

  $('#d-name').textContent = d.name;
  $('#d-facts').innerHTML = [['System', osName(d)], ['Model', d.model], ['Machine', d.host], ['Serial', d.serial]]
    .filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');

  $('#phone').className = `phone ${d.platform}`;
  if (d.screen && (!state.stream || state.stream.serial !== d.serial || !state.stream.kind)) setAspect(d.screen.width, d.screen.height);
  const overlay = $('#overlay');
  if (d.state === 'preparing') overlay.innerHTML = `<strong>Getting this phone ready</strong><span>${d.platform === 'ios' ? 'Starting WebDriverAgent. The first start takes up to a minute.' : 'Connecting over adb.'}</span>`;
  else if (!ready) overlay.innerHTML = `<strong>This phone needs attention</strong><span>${esc(d.error || 'The machine it is plugged into reported a problem.')}</span>`;
  else overlay.innerHTML = '';
  if (ready) startStream(d); else stopStream();

  // booking
  const b = $('#booking');
  b.className = `booking${mine(d) ? ' mine' : ''}`;
  if (!state.user) b.innerHTML = '<p>Set your name to take a phone.</p><button class="btn btn-primary btn-block" data-act="name">Set your name</button>';
  else if (mine(d)) b.innerHTML = '<p>You are controlling this phone.</p><button class="btn btn-block" data-act="release">Release phone</button>';
  else if (d.owner) b.innerHTML = `<p><b>${esc(d.owner.user)}</b> has had this phone since ${new Date(d.owner.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. You can still watch.</p><button class="btn btn-block" data-act="kick">Take it over</button>`;
  else b.innerHTML = `<p>${ready ? 'Free. Take it to tap, type and install apps.' : 'You can take it once it is ready.'}</p><button class="btn btn-primary btn-block" data-act="take" ${ready ? '' : 'disabled'}>Take this phone</button>`;
  const act = b.querySelector('[data-act]');
  act.onclick = async () => {
    try {
      if (act.dataset.act === 'name') { askName(); return; }
      if (act.dataset.act === 'take') { await api('POST', devPath(d, 'acquire')); loadApps(); $('#video').focus(); }
      if (act.dataset.act === 'release') await api('POST', devPath(d, 'release'), {});
      if (act.dataset.act === 'kick' && await confirmAction(`Take this phone from ${d.owner.user}?`, 'They lose control straight away. Anything they were doing on it stops.', 'Take it over')) {
        await api('POST', devPath(d, 'release'), { force: true });
        await api('POST', devPath(d, 'acquire'));
      }
    } catch (e) { toast(e.message, true); }
  };

  // tool strip
  const toolsKey = `${d.serial}|${(d.keys || []).join()}|${ctl}`;
  const tools = $('#tools');
  if (tools.dataset.k !== toolsKey) {
    tools.dataset.k = toolsKey;
    const btn = (id, label, attrs = '') => `<button class="tool" data-tool="${id}" data-tip="${label}" aria-label="${label}" ${attrs}>${icon(id)}</button>`;
    tools.innerHTML = `${(d.keys || []).map((k) => btn(k, KEY_LABELS[k] || k, ctl ? '' : 'disabled')).join('')
    }<hr>${btn('rotate', 'Rotate', ctl ? '' : 'disabled')}${btn('screenshot', 'Save screenshot')}`;
    tools.querySelectorAll('.tool').forEach((t) => {
      t.onclick = () => {
        const id = t.dataset.tool;
        if (id === 'screenshot') { location.href = devPath(d, 'screenshot'); return; }
        if (id === 'rotate') { state.orientation = state.orientation === 'PORTRAIT' ? 'LANDSCAPE' : 'PORTRAIT'; send('rotate', { orientation: state.orientation }); return; }
        send('key', { name: id });
      };
    });
    const ext = d.platform === 'ios' ? '.ipa' : '.apk';
    $('#pkg').accept = ext;
    $('#install').textContent = `Install an ${ext} file`;
    $('#app-id').placeholder = d.platform === 'ios' ? 'com.apple.Preferences' : 'com.android.settings';
  }

  $('#controls').classList.toggle('locked', !ctl);
  $('#video').classList.toggle('controllable', ctl);
  $('#hint').textContent = ctl ? 'Click to tap, drag to swipe, hold to long-press' : ready ? 'Watching only' : '';
}

function select(serial) {
  state.selected = serial; history.replaceState(null, '', `#${encodeURIComponent(serial)}`);
  render();
  if (mine(current())) loadApps();
}

// ---------- screen: H.264 via WebCodecs, or JPEG frames ----------
function setAspect(w, h) {
  if (!w || !h) return;
  $('#video').style.setProperty('--ar', `${w} / ${h}`);
  $('#rig').classList.toggle('landscape', w > h);
}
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
  $('#stats').textContent = 'Connecting';

  const draw = (img, w, h) => {
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (st.w !== w || st.h !== h) { st.w = w; st.h = h; setAspect(w, h); }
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
      if (st.busy) return;
      st.busy = true;
      try { const bmp = await createImageBitmap(new Blob([payload], { type: 'image/jpeg' })); draw(bmp, bmp.width, bmp.height); bmp.close(); } catch (_) { /* skip */ }
      st.busy = false;
      return;
    }
    if (!('VideoDecoder' in window)) { st.unsupported = true; return; }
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
    if (st.unsupported) $('#stats').textContent = 'This browser cannot play the video. Use Chrome, Edge or Safari 17+.';
    else if (!st.kind) $('#stats').textContent = 'Connecting';
    else $('#stats').textContent = `${st.kind === 2 ? 'Screenshots' : 'Live video'}, ${st.frames} fps`;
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
  const c = $('#video'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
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
  $('#ripples').appendChild(el); setTimeout(() => el.remove(), 450);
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

// ---------- text, apps, install ----------
$('#type-form').onsubmit = (e) => {
  e.preventDefault();
  const v = $('#type-input').value; if (!v) return;
  send('text', { value: v }).then((m) => { if (m && m.ok) $('#type-input').value = ''; });
};
$('#launch').onclick = () => { const a = $('#app-id').value.trim(); if (a) send('launch', { app: a }); };
$('#install').onclick = () => $('#pkg').click();
$('#pkg').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) install(f); };

async function install(file) {
  const d = current();
  if (!mine(d)) { toast('Take this phone first', true); return; }
  const ext = d.platform === 'ios' ? '.ipa' : '.apk';
  if (!file.name.toLowerCase().endsWith(ext)) { toast(`This phone needs an ${ext} file`, true); return; }
  const fd = new FormData(); fd.append('app', file);
  $('#progress').textContent = `Installing ${file.name}…`;
  try { await api('POST', devPath(d, 'install'), fd); toast(`Installed ${file.name}`); loadApps(); } catch (err) { toast(err.message, true); }
  $('#progress').textContent = 'Or drop the file on the phone.';
}
const mat = $('#mat');
['dragenter', 'dragover'].forEach((ev) => mat.addEventListener(ev, (e) => {
  if (!mine(current()) || ![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault(); mat.classList.add('drop');
}));
mat.addEventListener('dragleave', (e) => { if (!mat.contains(e.relatedTarget)) mat.classList.remove('drop'); });
mat.addEventListener('drop', (e) => {
  if (!mat.classList.contains('drop')) return;
  e.preventDefault(); mat.classList.remove('drop');
  if (e.dataTransfer.files[0]) install(e.dataTransfer.files[0]);
});

async function loadApps() {
  const d = current(); if (!mine(d)) return;
  try {
    const apps = await api('GET', devPath(d, 'apps'));
    $('#app-list').innerHTML = apps.map((a) => `<option value="${esc(a.id)}">${esc(a.name || '')} ${esc(a.version || '')}</option>`).join('');
  } catch (_) { /* optional */ }
}

// ---------- boot ----------
state.selected = decodeURIComponent(location.hash.slice(1)) || null;
renderMe(); setConn(false); render();
if (!state.user) setTimeout(askName, 300);
connect();

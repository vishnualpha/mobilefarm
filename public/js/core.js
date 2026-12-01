// Shared pieces: helpers, sign-in, navigation, the live phone list, dialogs.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const MF = { views: {}, me: null, hub: null, devices: [], loaded: false, view: null };

MF.ICONS = {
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
  play: 'M8 5l11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  copy: 'M9 9h10v11H9zM5 15V4h10',
};
MF.icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${MF.ICONS[name]}"/></svg>`;
MF.esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const esc = MF.esc;

MF.toast = (msg, err = false) => {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(MF.toast.t); MF.toast.t = setTimeout(() => { t.className = 'toast'; }, 3000);
};
MF.api = async (method, path, body) => {
  const isForm = body instanceof FormData;
  const res = await fetch(path, { method, headers: body && !isForm ? { 'content-type': 'application/json' } : {}, body: isForm ? body : body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && MF.me) { MF.me = null; MF.showAuth('login'); throw new Error('Sign in again'); }
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
};
MF.try = async (fn, okMessage) => { try { const r = await fn(); if (okMessage) MF.toast(okMessage); return r; } catch (e) { MF.toast(e.message, true); return undefined; } };
MF.copy = (text, what = 'Copied') => navigator.clipboard.writeText(text).then(() => MF.toast(what), () => MF.toast('Copy it by hand; the browser blocked the clipboard', true));
MF.wsUrl = (p) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${p}`;
MF.osName = (d) => `${d.platform === 'ios' ? 'iOS' : 'Android'} ${d.version || ''}`.trim();
MF.mine = (d) => !!(d && d.owner && d.owner.userId === MF.me.id);
MF.fmt = {
  clock: (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
  when: (iso) => {
    const d = new Date(iso); const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
    const time = MF.fmt.clock(iso);
    return days === 0 ? `Today, ${time}` : days === 1 ? `Yesterday, ${time}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
  },
  dur: (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; },
  mmss: (ms) => { const s = Math.max(0, ms / 1000); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; },
  size: (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`),
};
MF.status = (d) => {
  if (d.state === 'preparing') return { led: 'warn', text: 'Starting' };
  if (d.state !== 'ready') return { led: 'bad', text: 'Needs attention' };
  if (d.owner && d.owner.run) return { led: 'test', text: 'Running a test' };
  if (MF.mine(d)) return { led: 'you', text: 'Yours' };
  if (d.owner) return { led: 'busy', text: d.owner.user };
  return { led: 'ok', text: 'Free' };
};

// ---------- dialogs ----------
// MF.form({ title, text, ok, danger, fields: [{ name, label, type, value, options, placeholder, required, hint }] }) -> values | null
MF.form = ({ title, text = '', ok = 'Save', danger = false, fields = [], cancel = 'Cancel', submit }) => new Promise((resolve) => {
  const dlg = $('#dlg');
  $('#dlg-title').textContent = title; $('#dlg-text').innerHTML = text; $('#dlg-text').hidden = !text;
  $('#dlg-ok').textContent = ok; $('#dlg-ok').className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  $('#dlg-cancel').textContent = cancel; $('#dlg-cancel').hidden = cancel === null;
  $('#dlg-error').textContent = '';
  $('#dlg-fields').innerHTML = fields.map((f) => {
    const id = `f-${f.name}`;
    if (f.type === 'code') return `<div class="field-row"><label>${esc(f.label)}</label><div class="code copyable"><pre>${esc(f.value)}</pre><button type="button" class="btn btn-quiet btn-icon" data-copy="${esc(f.value)}" aria-label="Copy">${MF.icon('copy')}</button></div>${f.hint ? `<span class="note">${f.hint}</span>` : ''}</div>`;
    if (f.type === 'select') return `<div class="field-row"><label for="${id}">${esc(f.label)}</label><select class="field" id="${id}" name="${f.name}">${f.options.map((o) => `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`;
    if (f.type === 'checks') return `<div class="field-row"><label>${esc(f.label)}</label>${f.options.length ? f.options.map((o) => `<label class="check"><input type="checkbox" name="${f.name}" value="${esc(o.value)}" ${(f.value || []).includes(o.value) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('') : `<span class="note">${f.empty || 'Nothing to choose yet.'}</span>`}</div>`;
    if (f.type === 'check') return `<div class="field-row"><label class="check"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}> ${esc(f.label)}</label></div>`;
    return `<div class="field-row"><label for="${id}">${esc(f.label)}</label><input class="field" id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" ${f.required === false ? '' : 'required'} ${f.type === 'password' ? 'autocomplete="new-password" minlength="8"' : 'autocomplete="off"'}>${f.hint ? `<span class="note">${f.hint}</span>` : ''}</div>`;
  }).join('');
  $$('[data-copy]', dlg).forEach((b) => { b.onclick = () => MF.copy(b.dataset.copy); });
  const values = () => {
    const out = {};
    fields.forEach((f) => {
      if (f.type === 'code') return;
      if (f.type === 'checks') out[f.name] = $$(`[name="${f.name}"]:checked`, dlg).map((i) => i.value);
      else if (f.type === 'check') out[f.name] = $(`[name="${f.name}"]`, dlg).checked;
      else out[f.name] = $(`[name="${f.name}"]`, dlg).value;
    });
    return out;
  };
  $('#dlg-form').onsubmit = async (e) => {
    if (e.submitter && e.submitter.value !== 'ok') return; // cancel closes normally
    if (!submit) return;
    e.preventDefault();
    $('#dlg-ok').disabled = true;
    try { const r = await submit(values()); dlg.returnValue = 'ok'; dlg.close('ok'); resolve(r === undefined ? true : r); } catch (err) { $('#dlg-error').textContent = err.message; }
    $('#dlg-ok').disabled = false;
  };
  $('#dlg-cancel').onclick = () => dlg.close('cancel');
  dlg.onclose = () => { if (dlg.returnValue === 'ok') { if (!submit) resolve(values()); } else resolve(null); };
  dlg.returnValue = '';
  dlg.showModal();
});
MF.confirm = (title, text, ok, danger = true) => MF.form({ title, text: esc(text), ok, danger }).then(Boolean);

// ---------- live phone list + control socket ----------
MF.pending = new Map(); MF.seq = 0;
MF.connect = () => {
  if (MF.ws) { MF.ws.onclose = null; MF.ws.close(); }
  const ws = new WebSocket(MF.wsUrl('/ws'));
  MF.ws = ws;
  const setConn = (on) => { const el = $('#conn'); if (el) el.innerHTML = `<span class="led ${on ? 'led-ok' : 'led-bad'}"></span><span>${on ? 'Connected' : 'Reconnecting'}</span>`; };
  ws.onopen = () => setConn(true);
  ws.onclose = () => { setConn(false); MF.ws = null; if (MF.me) setTimeout(MF.connect, 1500); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'devices') { MF.devices = m.devices; MF.loaded = true; if (MF.view && MF.view.onDevices) MF.view.onDevices(); }
    if (m.type === 'ack') {
      const p = MF.pending.get(m.id); MF.pending.delete(m.id);
      if (m.error) MF.toast(m.error, true);
      if (p) p(m);
    }
  };
};
MF.send = (serial, cmd, extra = {}) => {
  if (!MF.ws || MF.ws.readyState !== 1) { MF.toast('Not connected to the hub', true); return Promise.resolve(); }
  const id = ++MF.seq;
  MF.ws.send(JSON.stringify({ id, serial, cmd, ...extra }));
  return new Promise((r) => MF.pending.set(id, r));
};

// ---------- sign in / first run ----------
MF.showAuth = (mode) => {
  if (MF.view && MF.view.unmount) MF.view.unmount();
  MF.view = null;
  if (MF.ws) { MF.ws.onclose = null; MF.ws.close(); MF.ws = null; }
  const setup = mode === 'setup';
  $('#root').innerHTML = `<main class="auth mat"><form class="auth-card" id="auth-form">
    <div class="brand">${MF.logo}mobilefarm</div>
    <h1>${setup ? 'Set up your farm' : 'Sign in'}</h1>
    <p class="note">${setup ? 'Create the first account. It becomes the admin, who can add people and machines.' : 'Use the account your admin gave you.'}</p>
    ${setup ? '<div class="field-row"><label for="a-name">Your name</label><input class="field" id="a-name" required autocomplete="name"></div>' : ''}
    <div class="field-row"><label for="a-email">Email</label><input class="field" id="a-email" type="email" required autocomplete="username"></div>
    <div class="field-row"><label for="a-pass">Password</label><input class="field" id="a-pass" type="password" required minlength="${setup ? 8 : 1}" autocomplete="${setup ? 'new-password' : 'current-password'}">${setup ? '<span class="note">At least 8 characters.</span>' : ''}</div>
    <p class="form-error" id="a-error" role="alert"></p>
    <button class="btn btn-primary btn-block">${setup ? 'Create admin account' : 'Sign in'}</button>
    ${setup ? '' : '<p class="note">Forgot your password? An admin can set a new one under Settings, People.</p>'}
  </form></main>`;
  $('#auth-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await MF.api('POST', setup ? '/api/setup' : '/api/login', { name: setup ? $('#a-name').value : undefined, email: $('#a-email').value, password: $('#a-pass').value });
      MF.boot();
    } catch (err) { $('#a-error').textContent = err.message; }
  };
  $(setup ? '#a-name' : '#a-email').focus();
};
MF.logo = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="9" height="16" rx="2"/><rect x="12" y="3" width="9" height="16" rx="2" fill="currentColor"/></svg>';

// ---------- shell + routing ----------
const NAV = [['phones', 'Phones'], ['runs', 'Test runs'], ['apps', 'Apps'], ['automate', 'Automate']];
MF.shell = () => {
  $('#root').innerHTML = `<header class="topbar">
      <a class="brand" href="#/phones">${MF.logo}mobilefarm</a>
      <nav class="nav" aria-label="Main">${NAV.map(([k, label]) => `<a href="#/${k}" data-nav="${k}">${label}</a>`).join('')}</nav>
      <div class="topbar-right">
        <div class="link-state" id="conn"><span class="led led-bad"></span><span>Reconnecting</span></div>
        <button class="btn btn-quiet btn-icon" id="theme" aria-label="Switch between light and dark">${MF.icon('theme')}</button>
        <a class="btn" href="#/settings/account" data-nav="settings" id="whoami"></a>
      </div>
    </header>
    <div id="view" class="view"></div>`;
  $('#whoami').textContent = MF.me.name;
  $('#theme').onclick = () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    localStorage.setItem('mf-theme', root.dataset.theme);
  };
};
MF.go = (hash) => { if (location.hash === hash) MF.route(); else location.hash = hash; };
MF.route = () => {
  if (!MF.me) return;
  const [name = 'phones', ...rest] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent).filter(Boolean);
  const view = MF.views[name] || MF.views.phones;
  const key = MF.views[name] ? name : 'phones';
  $$('[data-nav]').forEach((a) => a.setAttribute('aria-current', a.dataset.nav === key ? 'page' : 'false'));
  if (MF.view === view && view.update) { view.update(rest); return; }
  if (MF.view && MF.view.unmount) MF.view.unmount();
  MF.view = view;
  const el = $('#view'); el.innerHTML = ''; el.className = `view view-${key}`;
  view.mount(el, rest);
};
window.addEventListener('hashchange', MF.route);

MF.boot = async () => {
  let r;
  try { const res = await fetch('/api/me'); r = res.status === 401 ? { login: true } : await res.json(); } catch (_) { r = { offline: true }; }
  if (r.offline) { $('#root').innerHTML = '<main class="auth mat"><div class="auth-card"><h1>Cannot reach the hub</h1><p class="note">Check that mobilefarm is running, then reload this page.</p></div></main>'; return; }
  if (r.setup) return MF.showAuth('setup');
  if (r.login) return MF.showAuth('login');
  MF.me = r.user; MF.hub = r.hub;
  MF.shell(); MF.connect(); MF.route();
};
MF.signOut = async () => { await fetch('/api/logout', { method: 'POST' }); MF.me = null; MF.showAuth('login'); };

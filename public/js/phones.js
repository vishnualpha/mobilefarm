// Phones: the list, the overview, and live control of one phone.
(() => {
  const { esc, icon } = MF;
  const KEY_LABELS = { home: 'Home', back: 'Back', appSwitch: 'Recent apps', power: 'Power', lock: 'Lock', unlock: 'Unlock', volumeUp: 'Volume up', volumeDown: 'Volume down' };
  const s = { selected: null, filter: 'all', query: '', stream: null, orientation: 'PORTRAIT', el: null, library: [] };
  const current = () => MF.devices.find((d) => d.serial === s.selected);
  const devPath = (d, tail) => `/api/devices/${encodeURIComponent(d.serial)}/${tail}`;
  const q = (sel) => $(sel, s.el);
  const send = (cmd, extra) => {
    const d = current();
    if (!MF.mine(d) || d.owner.run) { MF.toast(d && d.owner && d.owner.run ? 'A test is running on this phone' : 'Take this phone first', true); return Promise.resolve(); }
    return MF.send(d.serial, cmd, extra);
  };

  function mount(el, [serial]) {
    s.el = el; s.selected = serial || null;
    el.innerHTML = `<div class="app">
      <nav class="rack" aria-label="Phones">
        <div class="rack-head">
          <div class="seg" role="group" aria-label="Filter by system" id="filters"></div>
          <input class="field" id="search" type="search" placeholder="Search phones" aria-label="Search phones" value="${esc(s.query)}">
        </div>
        <ul class="slots" id="devices"></ul>
        <div class="rack-foot" id="hosts"></div>
      </nav>
      <main>
        <section class="welcome" id="welcome"></section>
        <section class="bench hidden" id="detail">
          <div class="mat" id="mat">
            <div class="rig" id="rig">
              <div class="phone" id="phone">
                <canvas class="screen" id="video" tabindex="0" aria-label="Phone screen"></canvas>
                <div class="overlay" id="overlay"></div>
                <div class="ripples" id="ripples"></div>
              </div>
              <div class="tools" id="tools" role="toolbar" aria-label="Phone buttons"></div>
            </div>
            <div class="mat-foot"><span class="pill num" id="stats"></span><span id="hint"></span></div>
          </div>
          <aside class="rail" aria-label="Phone details">
            <section><h1 id="d-name"></h1><dl class="facts" id="d-facts"></dl></section>
            <section class="booking" id="booking"></section>
            <div id="controls">
              <section>
                <h2>Type on the phone</h2>
                <form class="inline" id="type-form">
                  <input class="field" id="type-input" placeholder="Text to send" autocomplete="off" aria-label="Text to send">
                  <button class="btn">Send</button>
                </form>
                <p class="note">Or click the screen and type on your keyboard. Paste works too.</p>
              </section>
              <section>
                <h2>Apps</h2>
                <div class="inline">
                  <input class="field" id="app-id" list="app-list" aria-label="App to open">
                  <datalist id="app-list"></datalist>
                  <button class="btn" id="launch">Open</button>
                </div>
                <div class="inline">
                  <button class="btn btn-block" id="install"></button>
                  <input type="file" id="pkg" hidden>
                </div>
                <p class="note" id="progress">Or drop the file on the phone.</p>
                <div class="inline hidden" id="lib-row">
                  <select class="field" id="lib" aria-label="App from the library"></select>
                  <button class="btn" id="lib-install">Install</button>
                </div>
              </section>
            </div>
          </aside>
        </section>
      </main>
    </div>`;
    bind();
    MF.api('GET', '/api/apps').then((a) => { s.library = a; render(); }).catch(() => {});
    render();
  }
  function update([serial]) { s.selected = serial || null; render(); if (MF.mine(current())) loadApps(); }
  function unmount() { stopStream(); s.el = null; }
  const select = (serial) => MF.go(`#/phones/${encodeURIComponent(serial)}`);

  // ---------- list ----------
  function render() {
    if (!s.el) return;
    const count = (p) => MF.devices.filter((d) => p === 'all' || d.platform === p).length;
    q('#filters').innerHTML = [['all', 'All'], ['ios', 'iOS'], ['android', 'Android']].map(([k, label]) => `
      <button data-filter="${k}" aria-pressed="${s.filter === k}">${label}<span class="count">${count(k)}</span></button>`).join('');
    $$('#filters button', s.el).forEach((b) => { b.onclick = () => { s.filter = b.dataset.filter; render(); }; });

    const hosts = [...new Set(MF.devices.map((d) => d.host).filter(Boolean))];
    const needle = s.query.toLowerCase();
    const shown = MF.devices.filter((d) => (s.filter === 'all' || d.platform === s.filter)
      && (!needle || `${d.name} ${d.model} ${MF.osName(d)} ${d.host} ${d.serial}`.toLowerCase().includes(needle)));
    q('#devices').innerHTML = shown.map((d) => {
      const st = MF.status(d);
      return `<li><button class="slot" data-serial="${esc(d.serial)}" aria-current="${d.serial === s.selected}">
        <span class="led led-${st.led}"></span>
        <span><span class="slot-name">${esc(d.name)}</span>
          <span class="slot-sub">${esc(MF.osName(d))}${hosts.length > 1 ? `, on ${esc(d.host)}` : ''}</span></span>
        <span class="slot-state">${esc(st.text)}</span>
      </button></li>`;
    }).join('') || `<li class="rack-empty">${MF.devices.length ? 'No phones match.' : 'No phones connected.'}</li>`;
    $$('.slot', s.el).forEach((b) => { b.onclick = () => select(b.dataset.serial); });
    q('#hosts').textContent = hosts.length ? `${MF.devices.length} phone${MF.devices.length === 1 ? '' : 's'} on ${hosts.length} machine${hosts.length === 1 ? '' : 's'}` : '';
    renderWelcome();
    renderDetail();
  }

  function renderWelcome() {
    const el = q('#welcome');
    const d = current();
    el.classList.toggle('hidden', !!d);
    if (d) return;
    if (!MF.loaded) { el.innerHTML = ''; return; }
    el.classList.toggle('has-phones', MF.devices.length > 0);
    if (s.selected) { // a link to a phone that is not here (unplugged, or not shared with you)
      el.classList.remove('has-phones');
      el.innerHTML = `<h1>That phone is not connected</h1><p class="lede">It may be unplugged, or not shared with your team. <a href="#/phones">See all phones</a>.</p>`;
      return;
    }
    if (MF.devices.length) {
      const free = MF.devices.filter((x) => x.state === 'ready' && !x.owner).length;
      el.innerHTML = `<div class="mat mat-overview">
        <div class="overview-head"><h1>Pick a phone</h1>
          <p>${free} of ${MF.devices.length} free right now. Anyone can watch a screen; take a phone to control it.</p></div>
        <div class="tray">${MF.devices.map((x) => {
    const st = MF.status(x);
    const ar = x.screen && x.screen.width < x.screen.height ? `${x.screen.width} / ${x.screen.height}` : '9 / 19.5';
    return `<button class="mini" data-serial="${esc(x.serial)}">
            <span class="mini-phone ${x.platform}" style="aspect-ratio:${ar}"><span>${esc(MF.osName(x))}</span></span>
            <span class="mini-name">${esc(x.name)}</span>
            <span class="mini-state"><span class="led led-${st.led}"></span>${esc(st.text)}</span>
          </button>`;
  }).join('')}</div></div>`;
      $$('.mini', el).forEach((b) => { b.onclick = () => select(b.dataset.serial); });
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
          <li>Run <code>./setup-wda.sh</code> once on the hub to sign WebDriverAgent.</li>
          <li>On iOS 17 or newer, keep <code>sudo ios tunnel start</code> running.</li></ol></div>
      </div>
      <p class="lede">${MF.me.role === 'admin' ? 'Phones on other machines: add the machine under <a href="#/settings/machines">Settings, Machines</a>.' : ''}</p>`;
  }

  // ---------- one phone ----------
  function renderDetail() {
    const d = current();
    q('#detail').classList.toggle('hidden', !d);
    if (!d) { stopStream(); return; }
    const ready = d.state === 'ready';
    const testing = !!(d.owner && d.owner.run);
    const ctl = MF.mine(d) && ready && !testing;

    q('#d-name').textContent = d.name;
    q('#d-facts').innerHTML = [['System', MF.osName(d)], ['Model', d.model], ['Machine', d.host], ['Serial', d.serial],
      ['Automated tests', d.automation ? 'Ready' : 'Not set up on this machine']]
      .filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');

    q('#phone').className = `phone ${d.platform}`;
    if (d.screen && (!s.stream || s.stream.serial !== d.serial || !s.stream.player.kind)) setAspect(d.screen.width, d.screen.height);
    const overlay = q('#overlay');
    if (d.state === 'preparing') overlay.innerHTML = `<strong>Getting this phone ready</strong><span>${d.platform === 'ios' ? 'Starting WebDriverAgent. The first start takes up to a minute.' : 'Connecting over adb.'}</span>`;
    else if (!ready) overlay.innerHTML = `<strong>This phone needs attention</strong><span>${esc(d.error || 'The machine it is plugged into reported a problem.')}</span>`;
    else overlay.innerHTML = '';
    if (ready) startStream(d); else stopStream();

    const b = q('#booking');
    b.className = `booking${MF.mine(d) && !testing ? ' mine' : ''}`;
    if (testing) b.innerHTML = `<p><b>${esc(d.owner.user)}</b> is running a test here: ${esc(d.owner.run.name)}. You can watch it live.</p><a class="btn btn-block" href="#/runs/${d.owner.run.id}">Open the test run</a>`;
    else if (MF.mine(d)) b.innerHTML = '<p>You are controlling this phone.</p><button class="btn btn-block" data-act="release">Release phone</button>';
    else if (d.owner) b.innerHTML = `<p><b>${esc(d.owner.user)}</b> has had this phone since ${MF.fmt.clock(d.owner.since)}. You can still watch.</p><button class="btn btn-block" data-act="kick">Take it over</button>`;
    else b.innerHTML = `<p>${ready ? 'Free. Take it to tap, type and install apps.' : 'You can take it once it is ready.'}</p><button class="btn btn-primary btn-block" data-act="take" ${ready ? '' : 'disabled'}>Take this phone</button>`;
    const act = $('[data-act]', b);
    if (act) {
      act.onclick = () => MF.try(async () => {
        if (act.dataset.act === 'take') { await MF.api('POST', devPath(d, 'acquire')); loadApps(); q('#video').focus(); }
        if (act.dataset.act === 'release') await MF.api('POST', devPath(d, 'release'), {});
        if (act.dataset.act === 'kick' && await MF.confirm(`Take this phone from ${d.owner.user}?`, 'They lose control straight away. Anything they were doing on it stops.', 'Take it over')) {
          await MF.api('POST', devPath(d, 'release'), { force: true });
          await MF.api('POST', devPath(d, 'acquire'));
        }
      });
    }

    const toolsKey = `${d.serial}|${(d.keys || []).join()}|${ctl}`;
    const tools = q('#tools');
    if (tools.dataset.k !== toolsKey) {
      tools.dataset.k = toolsKey;
      const btn = (id, label, attrs = '') => `<button class="tool" data-tool="${id}" data-tip="${label}" aria-label="${label}" ${attrs}>${icon(id)}</button>`;
      tools.innerHTML = `${(d.keys || []).map((k) => btn(k, KEY_LABELS[k] || k, ctl ? '' : 'disabled')).join('')
      }<hr>${btn('rotate', 'Rotate', ctl ? '' : 'disabled')}${btn('screenshot', 'Save screenshot')}`;
      $$('.tool', tools).forEach((t) => {
        t.onclick = () => {
          const id = t.dataset.tool;
          if (id === 'screenshot') { location.href = devPath(d, 'screenshot'); return; }
          if (id === 'rotate') { s.orientation = s.orientation === 'PORTRAIT' ? 'LANDSCAPE' : 'PORTRAIT'; send('rotate', { orientation: s.orientation }); return; }
          send('key', { name: id });
        };
      });
      const ext = d.platform === 'ios' ? '.ipa' : '.apk';
      q('#pkg').accept = ext;
      q('#install').textContent = `Install an ${ext} file`;
      q('#app-id').placeholder = d.platform === 'ios' ? 'com.apple.Preferences' : 'com.android.settings';
    }
    const lib = s.library.filter((a) => a.platform === d.platform);
    q('#lib-row').classList.toggle('hidden', !lib.length);
    const libKey = `${d.platform}|${lib.map((a) => a.id).join()}`;
    if (q('#lib').dataset.k !== libKey) { q('#lib').dataset.k = libKey; q('#lib').innerHTML = lib.map((a) => `<option value="${a.url}">${esc(a.name)}</option>`).join(''); }

    q('#controls').classList.toggle('locked', !ctl);
    q('#video').classList.toggle('controllable', ctl);
    q('#hint').textContent = ctl ? 'Click to tap, drag to swipe, hold to long-press' : ready ? 'Watching only' : '';
  }

  // ---------- live screen ----------
  function setAspect(w, h) {
    if (!w || !h || !s.el) return;
    q('#video').style.setProperty('--ar', `${w} / ${h}`);
    q('#rig').classList.toggle('landscape', w > h);
  }
  function startStream(d) {
    if (s.stream && s.stream.serial === d.serial) return;
    stopStream();
    const ws = new WebSocket(MF.wsUrl(`/ws/screen?serial=${encodeURIComponent(d.serial)}`));
    ws.binaryType = 'arraybuffer';
    const player = MF.Player(q('#video'), { onSize: setAspect });
    player.onNeedKey = (e) => { st.errors = (st.errors || 0) + 1; st.lastError = String((e && e.message) || e || '').slice(0, 80); if (ws.readyState === 1) ws.send('key'); };
    const st = { serial: d.serial, ws, player };
    s.stream = st;
    q('#stats').textContent = 'Connecting';
    ws.onmessage = (e) => player.push(e.data);
    ws.onclose = (e) => {
      if (s.stream !== st) return;
      console.warn('video connection closed', e.code, e.reason);
      st.closed = `Video connection closed (code ${e.code}), reconnecting`;
      setTimeout(() => { if (s.stream === st) { s.stream = null; const cur = current(); if (cur && cur.state === 'ready') startStream(cur); } }, 1500);
    };
    st.timer = setInterval(() => {
      if (!s.el) return;
      if (st.closed) q('#stats').textContent = st.closed;
      else if (st.errors) q('#stats').textContent = `Video decoder error (${st.errors}): ${st.lastError}`;
      else if (player.unsupported) q('#stats').textContent = 'This browser cannot play the video. Use Chrome, Edge or Safari 17+.';
      else if (!player.kind) q('#stats').textContent = 'Connecting';
      else q('#stats').textContent = `${player.kind === 2 ? 'Screenshots' : 'Live video'}, ${player.frames} fps`;
      player.frames = 0; st.errors = 0;
    }, 1000);
  }
  function stopStream() {
    const st = s.stream;
    s.stream = null;
    if (!st) return;
    clearInterval(st.timer);
    st.ws.onclose = null; st.ws.close();
    st.player.close(); st.player.clear();
    if (s.el && q('#stats')) q('#stats').textContent = '';
  }

  // ---------- input, apps ----------
  function bind() {
    q('#search').oninput = (e) => { s.query = e.target.value; render(); };
    const surface = q('#video');
    let gesture = null;
    const norm = (e) => { const r = surface.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
    const ripple = (p) => { const el = document.createElement('div'); el.className = 'ripple'; el.style.left = `${p.x * 100}%`; el.style.top = `${p.y * 100}%`; q('#ripples').appendChild(el); setTimeout(() => el.remove(), 450); };
    const canTouch = () => { const d = current(); return MF.mine(d) && !d.owner.run; };
    surface.addEventListener('pointerdown', (e) => {
      if (!canTouch()) return;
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
      const a = g.path[0];
      ripple(a);
      if (Math.hypot(end.x - a.x, end.y - a.y) < 0.015) {
        if (end.t > 500) send('longpress', { x: a.x, y: a.y, ms: Math.round(end.t) }); else send('tap', { x: a.x, y: a.y });
      } else {
        const step = Math.ceil(g.path.length / 20);
        send('swipe', { path: g.path.filter((_, i) => i % step === 0 || i === g.path.length - 1) });
      }
    });
    surface.addEventListener('pointercancel', () => { gesture = null; });
    let buf = ''; let flushT = null;
    surface.addEventListener('keydown', (e) => {
      if (!canTouch() || e.metaKey || e.ctrlKey) return;
      const ch = e.key.length === 1 ? e.key : e.key === 'Enter' ? '\n' : e.key === 'Backspace' ? '\b' : null;
      if (ch === null) return;
      e.preventDefault();
      buf += ch; clearTimeout(flushT);
      flushT = setTimeout(() => { const v = buf; buf = ''; send('text', { value: v }); }, 120);
    });
    surface.addEventListener('paste', (e) => {
      const text = e.clipboardData.getData('text');
      if (text && canTouch()) { e.preventDefault(); send('text', { value: text }); }
    });

    q('#type-form').onsubmit = (e) => {
      e.preventDefault();
      const v = q('#type-input').value; if (!v) return;
      send('text', { value: v }).then((m) => { if (m && m.ok && s.el) q('#type-input').value = ''; });
    };
    q('#launch').onclick = () => { const a = q('#app-id').value.trim(); if (a) send('launch', { app: a }); };
    q('#install').onclick = () => q('#pkg').click();
    q('#pkg').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) install(f); };
    q('#lib-install').onclick = () => { const a = s.library.find((x) => x.url === q('#lib').value); if (a) install(null, a); };
    const mat = q('#mat');
    ['dragenter', 'dragover'].forEach((ev) => mat.addEventListener(ev, (e) => {
      if (!canTouch() || ![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault(); mat.classList.add('drop');
    }));
    mat.addEventListener('dragleave', (e) => { if (!mat.contains(e.relatedTarget)) mat.classList.remove('drop'); });
    mat.addEventListener('drop', (e) => {
      if (!mat.classList.contains('drop')) return;
      e.preventDefault(); mat.classList.remove('drop');
      if (e.dataTransfer.files[0]) install(e.dataTransfer.files[0]);
    });
  }

  async function install(file, fromLibrary) {
    const d = current();
    if (!MF.mine(d)) { MF.toast('Take this phone first', true); return; }
    const ext = d.platform === 'ios' ? '.ipa' : '.apk';
    const name = fromLibrary ? fromLibrary.name : file.name;
    if (!name.toLowerCase().endsWith(ext)) { MF.toast(`This phone needs an ${ext} file`, true); return; }
    let body = { app: fromLibrary && fromLibrary.url };
    if (file) { body = new FormData(); body.append('app', file); }
    q('#progress').textContent = `Installing ${name}…`;
    await MF.try(async () => { await MF.api('POST', devPath(d, 'install'), body); loadApps(); }, `Installed ${name}`);
    if (s.el) q('#progress').textContent = 'Or drop the file on the phone.';
  }
  async function loadApps() {
    const d = current(); if (!MF.mine(d) || d.owner.run) return;
    try {
      const apps = await MF.api('GET', devPath(d, 'apps'));
      if (s.el) q('#app-list').innerHTML = apps.map((a) => `<option value="${esc(a.id)}">${esc(a.name || '')} ${esc(a.version || '')}</option>`).join('');
    } catch (_) { /* optional */ }
  }

  MF.views.phones = { mount, update, unmount, onDevices: render };
})();

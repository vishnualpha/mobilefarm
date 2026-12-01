// Test runs: the history list, and one run with its video, commands, device log and screenshots.
(() => {
  const { esc, icon, fmt } = MF;
  const STATUS = {
    running: ['warn', 'Running'], passed: ['ok', 'Passed'], failed: ['bad', 'Failed'], done: ['idle', 'Finished'],
    error: ['bad', 'Error'], timeout: ['bad', 'Timed out'], stopped: ['idle', 'Stopped'],
  };
  const statusHtml = (st) => { const [led, text] = STATUS[st] || ['idle', st]; return `<span class="state"><span class="led led-${led}"></span>${text}</span>`; };
  const COMMANDS = [[/^\/session$/, 'Start session'], [/\/elements?$/, 'Find element'], [/\/click$/, 'Tap element'], [/\/value$/, 'Type text'], [/\/clear$/, 'Clear field'],
    [/\/text$/, 'Read text'], [/\/screenshot$/, 'Take screenshot'], [/\/source$/, 'Read screen'], [/\/actions$/, 'Touch gesture'], [/\/execute/, 'Run script'],
    [/\/appium\/device\/activate_app|\/appium\/device\/app/, 'Open or manage app'], [/\/timeouts$/, 'Set timeouts'], [/\/back$/, 'Go back'], [/\/attribute\//, 'Read attribute'], [/\/displayed$|\/enabled$/, 'Check element'], [/^\/$/, 'End session']];
  const label = (c) => (c.method === 'DELETE' && c.path === '/' ? 'End session' : (COMMANDS.find(([re]) => re.test(c.path)) || [0, `${c.method} ${c.path}`])[1]);
  const s = { el: null, timer: null, filter: 'all', q: '', mine: false, replay: null };

  function mount(el, rest) { s.el = el; update(rest); }
  function update([id]) { cleanup(); if (id) detail(id); else list(); }
  function cleanup() { clearInterval(s.timer); s.timer = null; if (s.replay) { s.replay.stop(); s.replay = null; } }
  function unmount() { cleanup(); s.el = null; }

  // ---------- list ----------
  function list() {
    s.el.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Test runs</h1><p class="lede">Every automated test that ran on this farm, with its video, commands and device log.</p></div></div>
      <div class="toolbar">
        <div class="seg seg-auto" role="group" aria-label="Filter by result" id="r-filter"></div>
        <input class="field" id="r-search" type="search" placeholder="Search by test, build, phone or person" value="${esc(s.q)}" aria-label="Search test runs">
        <label class="check"><input type="checkbox" id="r-mine" ${s.mine ? 'checked' : ''}> Only mine</label>
      </div>
      <div id="r-table"></div></div>`;
    $('#r-search', s.el).oninput = (e) => { s.q = e.target.value; load(); };
    $('#r-mine', s.el).onchange = (e) => { s.mine = e.target.checked; load(); };
    const load = async () => {
      if (!s.el) return;
      const p = new URLSearchParams({ status: s.filter, q: s.q }); if (s.mine) p.set('mine', '1');
      let r; try { r = await MF.api('GET', `/api/runs?${p}`); } catch (_) { return; }
      if (!s.el || !$('#r-table', s.el)) return;
      const c = r.counts; const total = Object.values(c).reduce((a, b) => a + b, 0);
      const fails = (c.failed || 0) + (c.error || 0) + (c.timeout || 0);
      $('#r-filter', s.el).innerHTML = [['all', 'All', total], ['passed', 'Passed', c.passed || 0], ['failed', 'Failed', fails], ['running', 'Running', c.running || 0]]
        .map(([k, l, n]) => `<button data-f="${k}" aria-pressed="${s.filter === k}">${l}<span class="count">${n}</span></button>`).join('');
      $$('#r-filter button', s.el).forEach((b) => { b.onclick = () => { s.filter = b.dataset.f; load(); }; });
      if (!total) {
        $('#r-table', s.el).innerHTML = `<div class="empty"><h2>No tests have run yet</h2><p>Point your Appium tests at this farm and each run shows up here with a video.</p><a class="btn btn-primary" href="#/automate">Set up automated tests</a></div>`;
        return;
      }
      $('#r-table', s.el).innerHTML = r.runs.length ? `<table class="table rows-link"><thead><tr><th>Result</th><th>Test</th><th>Phone</th><th>Run by</th><th>Started</th><th class="r">Took</th></tr></thead><tbody>${r.runs.map((x) => `
        <tr data-id="${x.id}" tabindex="0"><td>${statusHtml(x.status)}</td>
          <td><b>${esc(x.name)}</b>${x.build ? `<span class="sub">${esc(x.build)}</span>` : ''}</td>
          <td>${esc(x.device.name)}<span class="sub">${esc(MF.osName(x.device))}</span></td>
          <td>${esc(x.user)}</td><td>${fmt.when(x.started)}</td>
          <td class="r num">${x.ended ? fmt.dur(Date.parse(x.ended) - Date.parse(x.started)) : fmt.dur(Date.now() - Date.parse(x.started))}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty"><p>No runs match these filters.</p></div>';
      $$('#r-table tr[data-id]', s.el).forEach((tr) => { const go = () => MF.go(`#/runs/${tr.dataset.id}`); tr.onclick = go; tr.onkeydown = (e) => { if (e.key === 'Enter') go(); }; });
    };
    load();
    s.timer = setInterval(load, 5000);
  }

  // ---------- one run ----------
  async function detail(id) {
    let run;
    try { run = await MF.api('GET', `/api/runs/${id}`); } catch (e) {
      s.el.innerHTML = `<div class="page"><div class="empty"><h2>This test run is gone</h2><p>It may have been deleted, or it is older than the farm keeps runs.</p><a class="btn" href="#/runs">Back to test runs</a></div></div>`;
      return;
    }
    if (!s.el) return;
    const running = run.status === 'running';
    const took = (run.ended ? Date.parse(run.ended) : Date.now()) - Date.parse(run.started);
    s.el.innerHTML = `<div class="run">
      <div class="mat run-mat">
        <div class="rig"><div class="phone ${run.device.platform}"><canvas class="screen" id="rv"></canvas><div class="overlay" id="rv-overlay"></div></div></div>
        <div class="transport hidden" id="transport">
          <button class="tool" id="rv-play" aria-label="Play">${icon('play')}</button>
          <input type="range" id="rv-seek" min="0" max="1000" value="0" aria-label="Position in the video">
          <span class="num" id="rv-time">0:00</span>
          <select id="rv-speed" aria-label="Playback speed"><option value="1">1×</option><option value="2">2×</option><option value="4">4×</option></select>
        </div>
      </div>
      <div class="run-main">
        <a class="crumb" href="#/runs">Test runs</a>
        <div class="run-head">
          <div><h1>${esc(run.name)}</h1>${statusHtml(run.status)}${run.reason ? `<span class="reason">${esc(run.reason)}</span>` : ''}</div>
          <div class="run-actions" id="run-actions"></div>
        </div>
        <dl class="facts facts-wide">
          <dt>Phone</dt><dd>${esc(run.device.name)}, ${esc(MF.osName(run.device))}</dd>
          <dt>Run by</dt><dd>${esc(run.user)}</dd>
          <dt>Started</dt><dd>${fmt.when(run.started)}</dd>
          <dt>${running ? 'Running for' : 'Took'}</dt><dd>${fmt.dur(took)}</dd>
          ${run.build ? `<dt>Build</dt><dd>${esc(run.build)}</dd>` : ''}
          <dt>Machine</dt><dd>${esc(run.device.host || '')}</dd>
        </dl>
        <div class="tabs" role="tablist">
          <button role="tab" data-tab="commands" aria-selected="true">Commands <span class="count">${run.commandLog.length}</span></button>
          <button role="tab" data-tab="log" aria-selected="false">Device log</button>
          <button role="tab" data-tab="shots" aria-selected="false">Screenshots <span class="count">${run.shots || 0}</span></button>
        </div>
        <div class="tab-body" id="tab-body"></div>
      </div></div>`;

    const actions = $('#run-actions', s.el);
    const btns = [];
    if (running) btns.push(`<a class="btn" href="#/phones/${encodeURIComponent(run.device.serial)}">Watch live</a>`);
    if (running && run.canEdit) btns.push('<button class="btn btn-danger" data-a="stop">Stop test</button>');
    if (!running && run.canEdit) btns.push('<button class="btn" data-a="passed">Mark passed</button><button class="btn" data-a="failed">Mark failed</button>');
    if (!running && run.video === 'h264') btns.push(`<a class="btn" href="/api/runs/${run.id}/video.h264" download>Download video</a>`);
    if (!running && run.canEdit) btns.push('<button class="btn btn-quiet" data-a="delete">Delete</button>');
    actions.innerHTML = btns.join('');
    $$('[data-a]', actions).forEach((b) => {
      b.onclick = () => MF.try(async () => {
        const a = b.dataset.a;
        if (a === 'stop') { if (!await MF.confirm('Stop this test?', 'The phone is released and the test script gets an error on its next command.', 'Stop test')) return; await MF.api('POST', `/api/runs/${run.id}/stop`); }
        if (a === 'passed' || a === 'failed') await MF.api('PUT', `/api/runs/${run.id}`, { status: a });
        if (a === 'delete') { if (!await MF.confirm('Delete this test run?', 'Its video, log and screenshots are removed for everyone.', 'Delete run')) return; await MF.api('DELETE', `/api/runs/${run.id}`); MF.go('#/runs'); return; }
        update([run.id]);
      });
    });

    // tabs
    const body = $('#tab-body', s.el);
    const show = async (tab) => {
      $$('.tabs [role=tab]', s.el).forEach((t) => t.setAttribute('aria-selected', t.dataset.tab === tab));
      if (tab === 'commands') {
        body.innerHTML = run.commandLog.length ? `<ol class="cmds">${run.commandLog.map((c, i) => `<li class="${c.status >= 400 ? 'bad' : ''}"><button data-i="${i}">
          <span class="num t">${fmt.mmss(c.t)}</span><span class="what"><b>${esc(label(c))}</b><span class="sub">${esc(c.method)} ${esc(c.path)}${c.body ? `  ${esc(c.body)}` : ''}</span></span>
          <span class="num ms">${c.status >= 400 ? `failed (${c.status})` : `${c.ms} ms`}</span></button></li>`).join('')}</ol>` : '<div class="empty"><p>No commands yet.</p></div>';
        $$('.cmds button', body).forEach((b) => { b.onclick = () => { if (s.replay) s.replay.seek(run.commandLog[b.dataset.i].t); }; });
      }
      if (tab === 'log') {
        body.innerHTML = '<p class="note">Loading the device log…</p>';
        const text = await fetch(`/api/runs/${run.id}/log`).then((r) => r.text()).catch(() => '');
        if (!body.isConnected) return;
        body.innerHTML = text ? `<input class="field" id="log-filter" type="search" placeholder="Filter lines" aria-label="Filter log lines"><pre class="log" id="log"></pre>` : '<div class="empty"><p>No device log was captured for this run.</p></div>';
        if (!text) return;
        const lines = text.split('\n');
        const paint = (needle) => { $('#log', body).textContent = (needle ? lines.filter((l) => l.toLowerCase().includes(needle)) : lines).slice(-5000).join('\n'); };
        paint(''); $('#log-filter', body).oninput = (e) => paint(e.target.value.toLowerCase());
      }
      if (tab === 'shots') {
        body.innerHTML = run.shots ? `<div class="shots">${Array.from({ length: run.shots }, (_, i) => `<a href="/api/runs/${run.id}/shots/${i}" target="_blank" rel="noopener"><img src="/api/runs/${run.id}/shots/${i}" alt="Screenshot ${i + 1}" loading="lazy"><span class="num">${fmt.mmss((run.shotTimes || [])[i] || 0)}</span></a>`).join('')}</div>`
          : '<div class="empty"><p>Screenshots your test takes are kept here.</p></div>';
      }
    };
    $$('.tabs [role=tab]', s.el).forEach((t) => { t.onclick = () => show(t.dataset.tab); });
    show('commands');

    // video
    const overlay = $('#rv-overlay', s.el);
    const canvas = $('#rv', s.el);
    if (run.device.platform) canvas.style.setProperty('--ar', '9 / 19.5');
    if (running) {
      overlay.innerHTML = '<strong>The test is running</strong><span>The recording is ready when it ends. Use Watch live to see the phone now.</span>';
      s.timer = setInterval(async () => { const r = await MF.api('GET', `/api/runs/${id}`).catch(() => null); if (r && (r.status !== 'running' || r.commandLog.length !== run.commandLog.length)) update([id]); }, 3000);
      return;
    }
    if (!run.video) { overlay.innerHTML = '<strong>No video</strong><span>Nothing was recorded for this run.</span>'; return; }
    overlay.innerHTML = '<span>Loading the video…</span>';
    let buf;
    try { const res = await fetch(`/api/runs/${run.id}/video`); if (!res.ok) throw new Error(); buf = await res.arrayBuffer(); } catch (_) { overlay.innerHTML = '<strong>The video could not be loaded</strong>'; return; }
    if (!s.el || !canvas.isConnected) return;
    overlay.innerHTML = '';
    s.replay = replay(canvas, buf);
  }

  // Plays a recording: frames are [u32 length][frame], each frame stamped in microseconds since the run started
  function replay(canvas, buf) {
    const view = new DataView(buf);
    const frames = [];
    for (let off = 0; off + 4 <= buf.byteLength;) {
      const len = view.getUint32(off);
      if (off + 4 + len > buf.byteLength) break;
      frames.push({ off: off + 4, len, t: Number(view.getBigUint64(off + 6)) / 1000, key: (view.getUint8(off + 5) & 1) === 1 });
      off += 4 + len;
    }
    while (frames.length && !frames[0].key) frames.shift();
    const start = frames.length ? frames[0].t : 0;
    const end = frames.length ? frames[frames.length - 1].t : 0;
    const player = MF.Player(canvas, { live: false, onSize: (w, h) => { canvas.style.setProperty('--ar', `${w} / ${h}`); canvas.closest('.rig').classList.toggle('landscape', w > h); } });
    const play = $('#rv-play'); const seekEl = $('#rv-seek'); const timeEl = $('#rv-time'); const speedEl = $('#rv-speed');
    $('#transport').classList.remove('hidden');
    let idx = 0; let t = start; let playing = false; let last = 0; let raf = 0;

    const feedTo = (target) => { while (idx < frames.length && frames[idx].t <= target) { const f = frames[idx++]; player.push(buf.slice(f.off, f.off + f.len)); } };
    const paint = () => { seekEl.value = end > start ? Math.round(((t - start) / (end - start)) * 1000) : 0; timeEl.textContent = `${fmt.mmss(t)} / ${fmt.mmss(end)}`; };
    const seek = (target) => {
      t = Math.min(end, Math.max(start, target));
      let k = 0;
      for (let i = 0; i < frames.length && frames[i].t <= t; i++) if (frames[i].key) k = i;
      player.reset(); idx = k; feedTo(t); paint();
    };
    const setPlaying = (on) => {
      playing = on; play.innerHTML = icon(on ? 'pause' : 'play'); play.setAttribute('aria-label', on ? 'Pause' : 'Play');
      cancelAnimationFrame(raf);
      if (!on) return;
      if (t >= end) seek(start);
      last = performance.now();
      const tick = (now) => {
        t += (now - last) * Number(speedEl.value); last = now;
        feedTo(t);
        if (t >= end) { t = end; paint(); setPlaying(false); return; }
        paint();
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    play.onclick = () => setPlaying(!playing);
    seekEl.oninput = () => seek(start + (Number(seekEl.value) / 1000) * (end - start));
    seek(start);
    return { seek: (ms) => seek(ms), stop: () => { cancelAnimationFrame(raf); player.close(); } };
  }

  MF.views.runs = { mount, update, unmount };
})();

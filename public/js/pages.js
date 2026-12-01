// Apps, Automate and Settings screens.
(() => {
  const { esc, icon, fmt } = MF;
  const origin = () => location.origin;
  const wdUrl = (key = 'YOUR_API_KEY') => `${location.protocol}//mobilefarm:${key}@${location.host}/wd/hub`;
  const code = (text) => `<div class="code copyable"><pre>${esc(text)}</pre><button class="btn btn-quiet btn-icon" data-copy="${esc(text)}" aria-label="Copy">${icon('copy')}</button></div>`;
  const bindCopy = (el) => $$('[data-copy]', el).forEach((b) => { b.onclick = () => MF.copy(b.dataset.copy); });
  const newKey = async (name) => {
    const k = await MF.api('POST', '/api/keys', { name });
    await MF.form({ title: 'Your new API key', text: 'Copy it now. It is shown only this once.', ok: 'Done', cancel: null, fields: [{ name: 'k', label: k.name, type: 'code', value: k.key }] });
    return k.key;
  };

  // ---------------- Apps ----------------
  MF.views.apps = {
    mount(el) {
      this.el = el;
      el.innerHTML = `<div class="page" id="apps-page">
        <div class="page-head"><div><h1>Apps</h1><p class="lede">Upload an app once, then use it in any test with its <code>mf://</code> reference, or install it on a phone you hold.</p></div>
          <div><button class="btn btn-primary" id="app-upload">Upload an app</button><input type="file" id="app-file" accept=".apk,.ipa" hidden></div></div>
        <div id="apps-table"></div></div>`;
      const upload = async (file) => {
        if (!/\.(apk|ipa)$/i.test(file.name)) { MF.toast('Upload an .apk or .ipa file', true); return; }
        const fd = new FormData(); fd.append('app', file);
        MF.toast(`Uploading ${file.name}…`);
        await MF.try(() => MF.api('POST', '/api/apps', fd), `Uploaded ${file.name}`);
        this.load();
      };
      $('#app-upload', el).onclick = () => $('#app-file', el).click();
      $('#app-file', el).onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) upload(f); };
      const page = $('#apps-page', el);
      page.ondragover = (e) => { e.preventDefault(); };
      page.ondrop = (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]); };
      this.load();
    },
    async load() {
      const apps = await MF.api('GET', '/api/apps').catch(() => []);
      if (!this.el) return;
      const t = $('#apps-table', this.el);
      t.innerHTML = apps.length ? `<table class="table"><thead><tr><th>App</th><th>For</th><th>Reference</th><th>Uploaded</th><th class="r">Size</th><th></th></tr></thead><tbody>${apps.map((a) => `
        <tr><td><b>${esc(a.name)}</b></td><td>${a.platform === 'ios' ? 'iPhone' : 'Android'}</td>
          <td><button class="chip-copy" data-copy="${a.url}">${a.url} ${icon('copy')}</button></td>
          <td>${fmt.when(a.created)}<span class="sub">${esc(a.by)}</span></td><td class="r num">${fmt.size(a.size)}</td>
          <td class="r"><button class="btn btn-quiet" data-del="${a.id}" data-name="${esc(a.name)}">Delete</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty"><h2>No apps uploaded yet</h2><p>Upload an .apk or .ipa, or drop one anywhere on this page. Files are stored encrypted.</p></div>';
      bindCopy(t);
      $$('[data-del]', t).forEach((b) => { b.onclick = async () => { if (await MF.confirm(`Delete ${b.dataset.name}?`, 'Tests that use its reference will fail to start.', 'Delete app')) { await MF.try(() => MF.api('DELETE', `/api/apps/${b.dataset.del}`)); this.load(); } }; });
    },
    unmount() { this.el = null; },
  };

  // ---------------- Automate ----------------
  const SNIPPETS = {
    Python: (u) => `from appium import webdriver
from appium.options.common import AppiumOptions

options = AppiumOptions()
options.load_capabilities({
    "platformName": "Android",            # or "iOS"
    "appium:app": "mf://YOUR_APP_ID",     # from the Apps page (optional)
    "mf:options": {"name": "Login works", "build": "1.4.2"},
})
driver = webdriver.Remote("${u}", options=options)
try:
    # ... your test ...
    driver.execute_script("mobilefarm:status", {"status": "passed"})
except Exception as e:
    driver.execute_script("mobilefarm:status", {"status": "failed", "reason": str(e)})
    raise
finally:
    driver.quit()`,
    JavaScript: (u) => { const x = new URL(u); return `// WebdriverIO
import { remote } from 'webdriverio';

const driver = await remote({
  protocol: '${x.protocol.replace(':', '')}', hostname: '${x.hostname}', port: ${x.port || (x.protocol === 'https:' ? 443 : 80)}, path: '/wd/hub',
  user: 'mobilefarm', key: '${x.password}',
  capabilities: {
    platformName: 'Android',              // or 'iOS'
    'appium:app': 'mf://YOUR_APP_ID',     // from the Apps page (optional)
    'mf:options': { name: 'Login works', build: '1.4.2' },
  },
});
try {
  // ... your test ...
  await driver.execute('mobilefarm:status', { status: 'passed' });
} catch (e) {
  await driver.execute('mobilefarm:status', { status: 'failed', reason: String(e) });
  throw e;
} finally {
  await driver.deleteSession();
}`; },
    Java: (u) => `UiAutomator2Options options = new UiAutomator2Options();   // or XCUITestOptions
options.setCapability("appium:app", "mf://YOUR_APP_ID");     // from the Apps page (optional)
options.setCapability("mf:options", Map.of("name", "Login works", "build", "1.4.2"));

AndroidDriver driver = new AndroidDriver(new URL("${u}"), options);
try {
    // ... your test ...
    driver.executeScript("mobilefarm:status", Map.of("status", "passed"));
} finally {
    driver.quit();
}`,
  };
  MF.views.automate = {
    key: null, lang: 'Python',
    async mount(el) {
      this.el = el;
      const machines = await MF.api('GET', '/api/machines').catch(() => []);
      if (!this.el) return;
      const ready = machines.filter((m) => m.automation && m.automation.available && m.automation.drivers.length);
      const mcp = `${origin()}/mcp`;
      el.innerHTML = `<div class="page page-narrow">
        <div class="page-head"><div><h1>Automate</h1><p class="lede">Run the Appium tests you already have on these phones. The farm picks a free phone that fits, runs the test, and keeps a video, the commands and the device log.</p></div></div>
        <ol class="steps">
          <li><h2>Install Appium where the phones are plugged in</h2>
            <p>${machines.length ? `${ready.length} of ${machines.length} machine${machines.length === 1 ? ' is' : 's are'} ready for tests.` : 'No machines are connected right now.'} On each machine with phones, run this once and restart mobilefarm:</p>
            ${code('npm install -g appium\nappium driver install uiautomator2   # Android phones\nappium driver install xcuitest       # iPhones')}
            <table class="table table-tight"><tbody>${machines.map((m) => `<tr><td><b>${esc(m.name)}</b><span class="sub">${m.phones} phone${m.phones === 1 ? '' : 's'}</span></td>
              <td>${m.automation && m.automation.available ? (m.automation.drivers.length ? `<span class="state"><span class="led led-ok"></span>Appium ${esc(m.automation.version)}: ${m.automation.drivers.map((d) => (d === 'xcuitest' ? 'iPhone' : d === 'uiautomator2' ? 'Android' : d)).join(' and ')}</span>` : '<span class="state"><span class="led led-warn-still"></span>Appium is installed, but no driver yet</span>') : '<span class="state"><span class="led led-idle"></span>Appium not installed</span>'}</td></tr>`).join('')}</tbody></table></li>
          <li><h2>Create an API key</h2>
            <p>Tests sign in with a key, not your password. Keys act as you; manage them under <a href="#/settings/keys">Settings, API keys</a>.</p>
            <button class="btn btn-primary" id="au-key">Create a key and fill it in below</button></li>
          <li><h2>Point your tests at the farm</h2>
            <p>Use this as the Appium server address. Everything else in your tests stays the same.</p>
            <div id="au-url"></div>
            <div class="tabs" role="tablist" id="au-tabs">${Object.keys(SNIPPETS).map((l) => `<button role="tab" data-lang="${l}">${l}</button>`).join('')}</div>
            <div id="au-code"></div>
            ${MF.hub.selfSigned ? '<p class="note">This hub uses a self-signed certificate, so test clients must be told to trust it or to skip certificate checks, until you give the hub a real certificate (see docs/security.md).</p>' : ''}</li>
          <li><h2>Choose the phone and name the run</h2>
            <table class="table table-tight"><thead><tr><th>Capability</th><th>What it does</th></tr></thead><tbody>
              <tr><td><code>platformName</code></td><td><code>Android</code> or <code>iOS</code></td></tr>
              <tr><td><code>appium:deviceName</code></td><td>Part of a phone's name or model, such as <code>Pixel</code> or <code>iPhone 15</code>. Leave it out for any phone.</td></tr>
              <tr><td><code>appium:platformVersion</code></td><td>Start of the OS version, such as <code>18</code> or <code>14.1</code></td></tr>
              <tr><td><code>appium:udid</code></td><td>One exact phone, by serial</td></tr>
              <tr><td><code>appium:app</code></td><td>An uploaded app, as <code>mf://…</code> from the <a href="#/apps">Apps</a> page</td></tr>
              <tr><td><code>mf:options.name</code>, <code>build</code></td><td>How the run is labelled under Test runs</td></tr>
              <tr><td><code>mf:options.waitSeconds</code></td><td>How long to wait for a busy phone (default 30)</td></tr>
              <tr><td><code>mf:options.idleTimeout</code></td><td>Seconds without a command before the phone is released (default 120)</td></tr>
              <tr><td><code>mf:options.video</code>, <code>deviceLogs</code>, <code>maskCommands</code></td><td><code>false</code> turns off the recording or the log; <code>maskCommands: true</code> hides typed text in the command list</td></tr>
            </tbody></table></li>
        </ol>
        <h2 class="section">AI agents</h2>
        <p class="lede">An AI agent can use these phones through the Model Context Protocol: list phones, take one, read the screen, tap, type and swipe. Add this server to your agent with an API key.</p>
        <div id="au-mcp"></div>
        <p class="note">Tools: list_phones, take_phone, release_phone, read_screen, screenshot, tap, long_press, swipe, type_text, press_key, open_app, list_apps. Details in docs/agents.md.</p>
      </div>`;
      this.paint = () => {
        const u = wdUrl(this.key || undefined);
        $('#au-url', el).innerHTML = code(u);
        $$('#au-tabs [role=tab]', el).forEach((t) => t.setAttribute('aria-selected', t.dataset.lang === this.lang));
        $('#au-code', el).innerHTML = code(SNIPPETS[this.lang](u));
        $('#au-mcp', el).innerHTML = code(JSON.stringify({ mcpServers: { mobilefarm: { type: 'http', url: mcp, headers: { Authorization: `Bearer ${this.key || 'YOUR_API_KEY'}` } } } }, null, 2));
        bindCopy(el);
      };
      $$('#au-tabs [role=tab]', el).forEach((t) => { t.onclick = () => { this.lang = t.dataset.lang; this.paint(); }; });
      $('#au-key', el).onclick = () => MF.try(async () => { this.key = await newKey('Automated tests'); this.paint(); });
      this.paint();
    },
    unmount() { this.el = null; },
  };

  // ---------------- Settings ----------------
  const TABS = [['account', 'Your account'], ['keys', 'API keys'], ['people', 'People', true], ['teams', 'Teams and access', true], ['machines', 'Machines', true]];
  const panes = {
    async account(el) {
      el.innerHTML = `<h1>Your account</h1>
        <form class="stack" id="acc-name"><div class="field-row"><label for="acc-n">Name</label><input class="field" id="acc-n" value="${esc(MF.me.name)}" required><span class="note">Others see it when you hold a phone or run a test.</span></div>
          <div class="field-row"><label>Email</label><span>${esc(MF.me.email)}</span></div><button class="btn">Save name</button></form>
        <h2 class="section">Password</h2>
        <form class="stack" id="acc-pass"><div class="field-row"><label for="acc-c">Current password</label><input class="field" id="acc-c" type="password" required autocomplete="current-password"></div>
          <div class="field-row"><label for="acc-p">New password</label><input class="field" id="acc-p" type="password" required minlength="8" autocomplete="new-password"><span class="note">At least 8 characters.</span></div><button class="btn">Change password</button></form>
        <h2 class="section">Sign out</h2><button class="btn" id="acc-out">Sign out of this browser</button>`;
      $('#acc-name', el).onsubmit = (e) => { e.preventDefault(); MF.try(async () => { MF.me = (await MF.api('PUT', '/api/me', { name: $('#acc-n', el).value })).user; $('#whoami').textContent = MF.me.name; }, 'Name saved'); };
      $('#acc-pass', el).onsubmit = (e) => { e.preventDefault(); MF.try(async () => { await MF.api('PUT', '/api/me', { currentPassword: $('#acc-c', el).value, password: $('#acc-p', el).value }); e.target.reset(); }, 'Password changed'); };
      $('#acc-out', el).onclick = MF.signOut;
    },
    async keys(el, reload) {
      const keys = await MF.api('GET', '/api/keys');
      el.innerHTML = `<div class="page-head"><div><h1>API keys</h1><p class="lede">Keys let test scripts and AI agents use the farm as you. Treat them like passwords.</p></div><button class="btn btn-primary" id="k-new">Create a key</button></div>
        ${keys.length ? `<table class="table"><thead><tr><th>Name</th><th>Key</th><th>Created</th><th>Last used</th><th></th></tr></thead><tbody>${keys.map((k) => `<tr><td><b>${esc(k.name)}</b></td><td><code>${esc(k.hint)}</code></td><td>${fmt.when(k.created)}</td><td>${k.lastUsed ? fmt.when(k.lastUsed) : 'Never'}</td><td class="r"><button class="btn btn-quiet" data-revoke="${k.id}" data-name="${esc(k.name)}">Revoke</button></td></tr>`).join('')}</tbody></table>`
    : '<div class="empty"><h2>No keys yet</h2><p>Create one to run automated tests or connect an AI agent.</p></div>'}`;
      $('#k-new', el).onclick = async () => { const v = await MF.form({ title: 'Create an API key', ok: 'Create key', fields: [{ name: 'name', label: 'What is it for?', placeholder: 'CI pipeline' }] }); if (v) { await MF.try(() => newKey(v.name)); reload(); } };
      $$('[data-revoke]', el).forEach((b) => { b.onclick = async () => { if (await MF.confirm(`Revoke ${b.dataset.name}?`, 'Anything using this key stops working straight away.', 'Revoke key')) { await MF.try(() => MF.api('DELETE', `/api/keys/${b.dataset.revoke}`)); reload(); } }; });
    },
    async people(el, reload) {
      const [users, teams] = await Promise.all([MF.api('GET', '/api/admin/users'), MF.api('GET', '/api/teams')]);
      const teamOpts = teams.map((t) => ({ value: t.id, label: t.name }));
      const roleOpts = [{ value: 'member', label: 'Member: uses phones and runs tests' }, { value: 'admin', label: 'Admin: also manages people, teams and machines' }];
      el.innerHTML = `<div class="page-head"><div><h1>People</h1><p class="lede">Everyone who can sign in to this farm.</p></div><button class="btn btn-primary" id="p-new">Add a person</button></div>
        <table class="table"><thead><tr><th>Name</th><th>Role</th><th>Teams</th><th></th></tr></thead><tbody>${users.map((u) => `<tr><td><b>${esc(u.name)}</b>${u.id === MF.me.id ? ' (you)' : ''}<span class="sub">${esc(u.email)}</span></td>
          <td>${u.disabled ? '<span class="state"><span class="led led-idle"></span>Signed out and blocked</span>' : u.role === 'admin' ? 'Admin' : 'Member'}</td>
          <td>${u.teams.map((t) => esc((teams.find((x) => x.id === t) || {}).name || '')).filter(Boolean).join(', ') || '<span class="sub">None</span>'}</td>
          <td class="r"><button class="btn btn-quiet" data-edit="${u.id}">Edit</button></td></tr>`).join('')}</tbody></table>`;
      $('#p-new', el).onclick = async () => {
        const ok = await MF.form({ title: 'Add a person', text: 'Give them the email and password; they can change the password after signing in.', ok: 'Add person',
          fields: [{ name: 'name', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'First password', type: 'password', hint: 'At least 8 characters.' },
            { name: 'role', label: 'Role', type: 'select', options: roleOpts, value: 'member' }, { name: 'teams', label: 'Teams', type: 'checks', options: teamOpts, empty: 'No teams yet. Everyone can use every phone.' }],
          submit: (v) => MF.api('POST', '/api/admin/users', v) });
        if (ok) { MF.toast('Person added'); reload(); }
      };
      $$('[data-edit]', el).forEach((b) => {
        b.onclick = async () => {
          const u = users.find((x) => x.id === b.dataset.edit);
          const ok = await MF.form({ title: `Edit ${u.name}`, ok: 'Save changes',
            fields: [{ name: 'name', label: 'Name', value: u.name }, { name: 'role', label: 'Role', type: 'select', options: roleOpts, value: u.role },
              { name: 'teams', label: 'Teams', type: 'checks', options: teamOpts, value: u.teams, empty: 'No teams yet.' },
              { name: 'password', label: 'Set a new password', type: 'password', required: false, hint: 'Leave empty to keep the current one.' },
              { name: 'disabled', label: 'Block this person from signing in', type: 'check', value: u.disabled }],
            submit: (v) => MF.api('PUT', `/api/admin/users/${u.id}`, { ...v, password: v.password || undefined }) });
          if (ok) { MF.toast('Changes saved'); reload(); }
        };
      });
    },
    async teams(el, reload) {
      const teams = await MF.api('GET', '/api/teams');
      el.innerHTML = `<div class="page-head"><div><h1>Teams and access</h1><p class="lede">By default everyone can use every phone. Put people in teams, then limit a phone to the teams that should use it. Admins always see every phone.</p></div><button class="btn btn-primary" id="t-new">Create a team</button></div>
        ${teams.length ? `<table class="table"><thead><tr><th>Team</th><th>People</th><th></th></tr></thead><tbody>${teams.map((t) => `<tr><td><b>${esc(t.name)}</b></td><td>${t.members}</td><td class="r"><button class="btn btn-quiet" data-del="${t.id}" data-name="${esc(t.name)}">Delete</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty"><p>No teams yet. Add people to a team under People.</p></div>'}
        <h2 class="section">Who can use each phone</h2>
        ${MF.devices.length ? `<table class="table"><thead><tr><th>Phone</th><th>Can be used by</th></tr></thead><tbody>${MF.devices.map((d) => `<tr><td><b>${esc(d.name)}</b><span class="sub">${esc(MF.osName(d))}, on ${esc(d.host || '')}</span></td>
          <td>${teams.length ? `<div class="checks" data-serial="${esc(d.serial)}">${teams.map((t) => `<label class="check"><input type="checkbox" value="${t.id}" ${(d.teams || []).includes(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('')}<span class="sub">${(d.teams || []).length ? '' : 'Everyone (no team ticked)'}</span></div>` : 'Everyone'}</td></tr>`).join('')}</tbody></table>` : '<p class="note">Phones appear here when they are connected.</p>'}`;
      $('#t-new', el).onclick = async () => { const ok = await MF.form({ title: 'Create a team', ok: 'Create team', fields: [{ name: 'name', label: 'Team name', placeholder: 'Payments' }], submit: (v) => MF.api('POST', '/api/admin/teams', v) }); if (ok) reload(); };
      $$('[data-del]', el).forEach((b) => { b.onclick = async () => { if (await MF.confirm(`Delete the team ${b.dataset.name}?`, 'Phones limited to only this team become available to everyone.', 'Delete team')) { await MF.try(() => MF.api('DELETE', `/api/admin/teams/${b.dataset.del}`)); reload(); } }; });
      $$('.checks', el).forEach((box) => { box.onchange = async () => { await MF.try(() => MF.api('PUT', `/api/admin/device-access/${encodeURIComponent(box.dataset.serial)}`, { teams: $$('input:checked', box).map((i) => i.value) }), 'Access saved'); setTimeout(reload, 300); }; });
    },
    async machines(el, reload) {
      const m = await MF.api('GET', '/api/admin/machines');
      const cmd = (token) => `HUB_URL=${origin()} AGENT_TOKEN=${token}${m.hub.fingerprint ? ` HUB_FINGERPRINT=${m.hub.fingerprint}` : ''} npm run agent`;
      const w = m.wda;
      el.innerHTML = `<div class="page-head"><div><h1>Machines</h1><p class="lede">A machine is any computer with phones plugged in. Each one runs a small agent that connects out to this hub, so it works behind a firewall.</p></div><button class="btn btn-primary" id="m-new">Add a machine</button></div>
        <table class="table"><thead><tr><th>Connected now</th><th>System</th><th>Phones</th><th>Automated tests</th></tr></thead><tbody>${m.connected.map((a) => `<tr><td><b>${esc(a.name)}</b>${a.tokenId === 'local' ? '<span class="sub">This hub</span>' : ''}</td><td>${esc(a.os)}</td><td>${a.phones}</td>
          <td>${a.automation && a.automation.available ? `Appium ${esc(a.automation.version)}${a.automation.drivers.length ? '' : ', no driver installed'}` : 'Appium not installed'}</td></tr>`).join('') || '<tr><td colspan="4" class="sub">No machine is connected.</td></tr>'}</tbody></table>
        <h2 class="section">Machines allowed to connect</h2>
        ${m.tokens.length ? `<table class="table"><thead><tr><th>Name</th><th>Added</th><th>Now</th><th></th></tr></thead><tbody>${m.tokens.map((t) => `<tr><td><b>${esc(t.name)}</b></td><td>${fmt.when(t.created)}</td><td>${m.connected.some((a) => a.tokenId === t.id) ? '<span class="state"><span class="led led-ok"></span>Connected</span>' : '<span class="state"><span class="led led-idle"></span>Offline</span>'}</td>
          <td class="r"><button class="btn btn-quiet" data-revoke="${t.id}" data-name="${esc(t.name)}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<p class="note">Only this hub so far. Add a machine to use phones plugged in somewhere else.</p>'}
        <h2 class="section">iPhone signing</h2>
        <p>${w ? (w.expired ? `<span class="state"><span class="led led-bad"></span>The signing profile expired on ${esc((w.expires || '').slice(0, 10))}.</span> Renew it at developer.apple.com and run <code>./setup-wda.sh</code> on the hub again.`
    : `<span class="state"><span class="led led-ok"></span>WebDriverAgent is signed${w.team ? ` by ${esc(w.team)}` : ''}</span> and installs itself on ${w.allDevices ? 'any iPhone' : `the ${w.devices} registered iPhone${w.devices === 1 ? '' : 's'}`}. The profile is valid until ${esc((w.expires || '').slice(0, 10))}.`)
    : '<span class="state"><span class="led led-idle"></span>Not set up.</span> To use iPhones, run <code>./setup-wda.sh</code> once on the hub machine (see docs/iphone.md).'}</p>
        ${m.hub.selfSigned ? `<h2 class="section">Hub certificate</h2><p>This hub uses a self-signed certificate. Machines check this fingerprint before they send anything:</p>${code(m.hub.fingerprint)}` : ''}`;
      bindCopy(el);
      $('#m-new', el).onclick = async () => {
        const v = await MF.form({ title: 'Add a machine', text: 'Name the computer the phones are plugged into.', ok: 'Create its token', fields: [{ name: 'name', label: 'Machine name', placeholder: 'office-mac-mini' }] });
        if (!v) return;
        const t = await MF.try(() => MF.api('POST', '/api/admin/machines', v));
        if (!t) return;
        await MF.form({ title: `Connect ${t.name}`, text: 'On that machine, install mobilefarm (git clone, npm install), then run this. The token is shown only this once.', ok: 'Done', cancel: null,
          fields: [{ name: 'c', label: 'Run on the machine', type: 'code', value: cmd(t.token), hint: location.hostname === 'localhost' ? 'Replace localhost with this hub\'s address as seen from that machine.' : '' }] });
        reload();
      };
      $$('[data-revoke]', el).forEach((b) => { b.onclick = async () => { if (await MF.confirm(`Remove ${b.dataset.name}?`, 'It is disconnected now and its phones disappear from the farm.', 'Remove machine')) { await MF.try(() => MF.api('DELETE', `/api/admin/machines/${b.dataset.revoke}`)); setTimeout(reload, 400); } }; });
    },
  };
  MF.views.settings = {
    mount(el, rest) {
      this.el = el;
      el.innerHTML = '<div class="settings"><nav class="side" aria-label="Settings" id="s-nav"></nav><div class="page" id="s-pane"></div></div>';
      this.update(rest);
    },
    update([tab = 'account']) {
      const isAdmin = MF.me.role === 'admin';
      const tabs = TABS.filter(([, , adminOnly]) => !adminOnly || isAdmin);
      if (!tabs.some(([k]) => k === tab)) tab = 'account';
      $('#s-nav', this.el).innerHTML = tabs.map(([k, label]) => `<a href="#/settings/${k}" aria-current="${k === tab ? 'page' : 'false'}">${label}</a>`).join('');
      const pane = $('#s-pane', this.el);
      const reload = () => { if (this.el) panes[tab](pane, reload).catch((e) => { pane.innerHTML = `<div class="empty"><p>${esc(e.message)}</p></div>`; }); };
      reload();
    },
    unmount() { this.el = null; },
  };
})();

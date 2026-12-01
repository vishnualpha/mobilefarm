// People, sign-in sessions, API keys and teams. Passwords are scrypt-hashed; session tokens and
// API keys are stored only as SHA-256 hashes.
const crypto = require('crypto');
const store = require('./store');

const db = store.readJson('users.json', { users: [], teams: [], keys: [] });
const access = store.readJson('device-access.json', {}); // serial -> { teams: [teamId] }
const sessions = store.readJson('sessions.json', {}); // sha256(token) -> { userId, expires }
const save = () => store.writeJson('users.json', db);
const saveSessions = () => store.writeJson('sessions.json', sessions);
const SESSION_MS = 30 * 24 * 3600 * 1000;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function hashPw(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}
function checkPw(password, rec) {
  const got = crypto.scryptSync(password, rec.salt, 64);
  return crypto.timingSafeEqual(got, Buffer.from(rec.hash, 'hex'));
}
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, teams: u.teams, disabled: !!u.disabled, created: u.created });
const fail = (status, message) => Object.assign(new Error(message), { status });

const needsSetup = () => db.users.length === 0;
const getUser = (id) => db.users.find((u) => u.id === id);

function validate({ email, name, password }, { passwordRequired = true } = {}) {
  if (email !== undefined && !/^[^@\s]+@[^@\s]+$/.test(email)) throw fail(400, 'Enter a valid email address');
  if (name !== undefined && !String(name).trim()) throw fail(400, 'Enter a name');
  if ((passwordRequired || password) && String(password || '').length < 8) throw fail(400, 'Use a password of at least 8 characters');
}

function createUser({ email, name, password, role = 'member', teams = [] }) {
  validate({ email, name, password });
  email = email.trim().toLowerCase();
  if (db.users.some((u) => u.email === email)) throw fail(409, 'Someone already uses that email');
  const u = { id: crypto.randomUUID(), email, name: String(name).trim().slice(0, 64), role: role === 'admin' ? 'admin' : 'member',
    teams: teams.filter((t) => db.teams.some((x) => x.id === t)), pass: hashPw(password), created: new Date().toISOString() };
  db.users.push(u); save();
  return u;
}

// ---- sign-in ----
const attempts = new Map(); // email -> { fails, until }
function login(email, password) {
  email = String(email || '').trim().toLowerCase();
  const a = attempts.get(email) || { fails: 0, until: 0 };
  if (a.until > Date.now()) throw fail(429, 'Too many tries. Wait a minute and try again');
  const u = db.users.find((x) => x.email === email);
  const ok = u ? checkPw(String(password || ''), u.pass) : (hashPw('x'), false);
  if (!ok || u.disabled) {
    a.fails++; if (a.fails >= 5) { a.until = Date.now() + 60000; a.fails = 0; }
    attempts.set(email, a);
    throw fail(401, 'Wrong email or password');
  }
  attempts.delete(email);
  return u;
}
function newSession(userId) {
  const token = `mfs_${crypto.randomBytes(32).toString('base64url')}`;
  sessions[sha(token)] = { userId, expires: Date.now() + SESSION_MS };
  saveSessions();
  return token;
}
function endSession(token) { if (token && sessions[sha(token)]) { delete sessions[sha(token)]; saveSessions(); } }
function dropSessionsOf(userId) {
  for (const [k, s] of Object.entries(sessions)) if (s.userId === userId) delete sessions[k];
  saveSessions();
}
const cookieToken = (headers) => (/(?:^|;\s*)mf_session=([^;]+)/.exec(headers.cookie || '') || [])[1];

function keyFromHeaders(headers) {
  const h = headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  if (h.startsWith('Basic ')) {
    const [user, ...rest] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    const pass = rest.join(':');
    return pass.startsWith('mfk_') ? pass : user; // key as password (or as username, like other device clouds allow)
  }
  return headers['x-api-key'] || '';
}

let keySaveTimer = null;
// Dashboard requests: the sign-in cookie, or an API key
function fromRequest(headers) {
  const tok = cookieToken(headers);
  if (tok) {
    const s = sessions[sha(tok)];
    if (s && s.expires > Date.now()) { const u = getUser(s.userId); if (u && !u.disabled) return u; }
  }
  return fromKey(headers);
}
// Test runners and agents: API key only (never the browser cookie)
function fromKey(headers) {
  const key = keyFromHeaders(headers);
  if (key && key.startsWith('mfk_')) {
    const k = db.keys.find((x) => x.hash === sha(key));
    const u = k && getUser(k.userId);
    if (u && !u.disabled) {
      k.lastUsed = new Date().toISOString();
      if (!keySaveTimer) keySaveTimer = setTimeout(() => { keySaveTimer = null; save(); }, 60000).unref();
      return u;
    }
  }
  return null;
}

// ---- API keys ----
function createKey(userId, name) {
  const key = `mfk_${crypto.randomBytes(24).toString('base64url')}`;
  const rec = { id: crypto.randomUUID(), userId, name: String(name || 'API key').slice(0, 64), hash: sha(key), hint: `${key.slice(0, 8)}…${key.slice(-4)}`, created: new Date().toISOString() };
  db.keys.push(rec); save();
  return { key, id: rec.id, name: rec.name, hint: rec.hint, created: rec.created };
}
const keysOf = (userId) => db.keys.filter((k) => k.userId === userId).map(({ id, name, hint, created, lastUsed }) => ({ id, name, hint, created, lastUsed }));

// ---- teams and phone access ----
const deviceTeams = (serial) => ((access[serial] || {}).teams || []).filter((t) => db.teams.some((x) => x.id === t));
function canUse(user, serial) {
  const teams = deviceTeams(serial);
  if (!teams.length || user.role === 'admin') return true;
  return teams.some((t) => user.teams.includes(t));
}

function routes(app, { onChange, cookieSecure }) {
  const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: e.message }));
  const admin = (fn) => wrap((req, res) => { if (req.user.role !== 'admin') throw fail(403, 'Only an admin can do this'); return fn(req, res); });
  const setCookie = (res, token) => res.set('Set-Cookie', `mf_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? SESSION_MS / 1000 : 0}${res.req.socket.encrypted || cookieSecure ? '; Secure' : ''}`);

  app.post('/api/setup', wrap((req, res) => {
    if (!needsSetup()) throw fail(409, 'This farm is already set up. Sign in instead');
    const u = createUser({ ...req.body, role: 'admin' });
    setCookie(res, newSession(u.id));
    res.json({ user: publicUser(u) });
  }));
  app.post('/api/login', wrap((req, res) => {
    const u = login(req.body.email, req.body.password);
    setCookie(res, newSession(u.id));
    res.json({ user: publicUser(u) });
  }));
  app.post('/api/logout', wrap((req, res) => { endSession(cookieToken(req.headers)); setCookie(res, ''); res.json({ ok: true }); }));

  app.put('/api/me', wrap((req, res) => {
    const u = req.user; const { name, password, currentPassword } = req.body;
    validate({ name, password }, { passwordRequired: false });
    if (password) {
      if (!checkPw(String(currentPassword || ''), u.pass)) throw fail(403, 'Your current password is wrong');
      u.pass = hashPw(password);
    }
    if (name !== undefined) u.name = String(name).trim().slice(0, 64);
    save(); onChange();
    res.json({ user: publicUser(u) });
  }));

  app.get('/api/keys', wrap((req, res) => res.json(keysOf(req.user.id))));
  app.post('/api/keys', wrap((req, res) => res.json(createKey(req.user.id, req.body.name))));
  app.delete('/api/keys/:id', wrap((req, res) => {
    const i = db.keys.findIndex((k) => k.id === req.params.id && k.userId === req.user.id);
    if (i < 0) throw fail(404, 'No such key');
    db.keys.splice(i, 1); save();
    res.json({ ok: true });
  }));

  app.get('/api/teams', wrap((req, res) => res.json(db.teams.map((t) => ({ ...t, members: db.users.filter((u) => u.teams.includes(t.id)).length })))));
  app.post('/api/admin/teams', admin((req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 64);
    if (!name) throw fail(400, 'Enter a team name');
    if (db.teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw fail(409, 'A team with that name exists');
    const t = { id: crypto.randomUUID(), name }; db.teams.push(t); save();
    res.json(t);
  }));
  app.delete('/api/admin/teams/:id', admin((req, res) => {
    db.teams = db.teams.filter((t) => t.id !== req.params.id);
    db.users.forEach((u) => { u.teams = u.teams.filter((t) => t !== req.params.id); });
    save(); onChange();
    res.json({ ok: true });
  }));

  app.get('/api/admin/users', admin((req, res) => res.json(db.users.map(publicUser))));
  app.post('/api/admin/users', admin((req, res) => { const u = createUser(req.body); onChange(); res.json(publicUser(u)); }));
  app.put('/api/admin/users/:id', admin((req, res) => {
    const u = getUser(req.params.id); if (!u) throw fail(404, 'No such person');
    const { name, role, teams, disabled, password } = req.body;
    validate({ name, password }, { passwordRequired: false });
    const admins = db.users.filter((x) => x.role === 'admin' && !x.disabled);
    const demoting = u.role === 'admin' && ((role && role !== 'admin') || disabled === true);
    if (demoting && admins.length === 1 && admins[0].id === u.id) throw fail(400, 'A farm needs at least one admin');
    if (name !== undefined) u.name = String(name).trim().slice(0, 64);
    if (role) u.role = role === 'admin' ? 'admin' : 'member';
    if (Array.isArray(teams)) u.teams = teams.filter((t) => db.teams.some((x) => x.id === t));
    if (disabled !== undefined) u.disabled = !!disabled;
    if (password) u.pass = hashPw(password);
    if (password || u.disabled) dropSessionsOf(u.id);
    save(); onChange();
    res.json(publicUser(u));
  }));
  app.delete('/api/admin/users/:id', admin((req, res) => {
    const u = getUser(req.params.id); if (!u) throw fail(404, 'No such person');
    if (u.id === req.user.id) throw fail(400, 'You cannot remove yourself');
    db.users = db.users.filter((x) => x.id !== u.id);
    db.keys = db.keys.filter((k) => k.userId !== u.id);
    dropSessionsOf(u.id); save(); onChange();
    res.json({ ok: true });
  }));

  app.put('/api/admin/device-access/:serial', admin((req, res) => {
    const teams = (req.body.teams || []).filter((t) => db.teams.some((x) => x.id === t));
    if (teams.length) access[req.params.serial] = { teams }; else delete access[req.params.serial];
    store.writeJson('device-access.json', access); onChange();
    res.json({ teams });
  }));
}

module.exports = { needsSetup, fromRequest, fromKey, publicUser, canUse, deviceTeams, routes, fail, getUser };

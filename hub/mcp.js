// Agent interface: a Model Context Protocol server at /mcp so an AI agent can use a phone on the farm.
// Stateless Streamable HTTP (POST JSON-RPC, JSON responses). Auth: Authorization: Bearer <API key>.
const express = require('express');

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const IDLE_MS = Number(process.env.AGENT_IDLE_MINUTES || 10) * 60000;
const phone = { type: 'string', description: 'Phone name or serial, from list_phones' };
const xy = { x: { type: 'number', description: 'Horizontal position, 0 (left edge) to 1 (right edge)' }, y: { type: 'number', description: 'Vertical position, 0 (top) to 1 (bottom)' } };
const tool = (name, description, properties = {}, required = Object.keys(properties)) => ({ name, description, inputSchema: { type: 'object', properties, required } });

const TOOLS = [
  tool('list_phones', 'List the phones you can use, with platform, OS version, state and who holds each one.'),
  tool('take_phone', 'Reserve a free phone so you can control it. Release it when you are done; it is released automatically after a while without actions.', { phone }),
  tool('release_phone', 'Give a phone back so others can use it.', { phone }),
  tool('screenshot', 'Take a picture of the phone screen (PNG).', { phone }),
  tool('read_screen', 'List what is on the screen: visible text, buttons and fields, each with its centre position as x,y between 0 and 1. Use these positions with tap. Faster and more exact than a screenshot.', { phone }),
  tool('tap', 'Tap a point on the screen.', { phone, ...xy }),
  tool('long_press', 'Press and hold a point on the screen.', { phone, ...xy, seconds: { type: 'number', description: 'How long to hold (default 1)' } }, ['phone', 'x', 'y']),
  tool('swipe', 'Swipe from one point to another, for example to scroll: from y 0.7 to y 0.3 scrolls down.', { phone, from_x: xy.x, from_y: xy.y, to_x: xy.x, to_y: xy.y }),
  tool('type_text', 'Type text into the focused field. Tap the field first. Use "\\n" for Enter.', { phone, text: { type: 'string' } }),
  tool('press_key', 'Press a hardware or system key.', { phone, key: { type: 'string', enum: ['home', 'back', 'appSwitch', 'power', 'lock', 'unlock', 'volumeUp', 'volumeDown'], description: 'back, appSwitch and power are Android only; lock and unlock are iPhone only' } }),
  tool('open_app', 'Open an installed app by its package name (Android) or bundle ID (iPhone).', { phone, app: { type: 'string' } }),
  tool('list_apps', 'List the apps installed on the phone.', { phone }),
];

module.exports = (app, farm, auth) => {
  const held = new Map(); // serial -> timer, for phones taken through this interface
  const visible = (user) => [...farm.devices.values()].filter((d) => auth.canUse(user, d.serial));

  function find(user, ref) {
    const all = visible(user);
    const q = String(ref || '').toLowerCase();
    const exact = all.filter((d) => d.serial.toLowerCase() === q || String(d.info.name).toLowerCase() === q);
    const hits = exact.length ? exact : all.filter((d) => String(d.info.name).toLowerCase().includes(q));
    if (!q || !hits.length) throw new Error(`No phone called "${ref}". Call list_phones to see the phones.`);
    if (hits.length > 1) throw new Error(`"${ref}" matches several phones: ${hits.map((d) => `${d.info.name} (${d.serial})`).join(', ')}. Use the serial.`);
    return hits[0];
  }
  function touch(d, user) {
    clearTimeout(held.get(d.serial));
    held.set(d.serial, setTimeout(() => { held.delete(d.serial); farm.release(d, user); }, IDLE_MS).unref());
  }
  function mine(user, ref) {
    const d = find(user, ref);
    if (d.owner && d.owner.run) throw new Error(`A test is running on ${d.info.name}.`);
    if (!d.owner || d.owner.userId !== user.id) throw new Error(`Take ${d.info.name} first with take_phone.`);
    touch(d, user);
    return d;
  }
  const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 1) }] });
  const cmd = (d, c, args, timeout) => farm.agentCommand(d.serial, c, args, timeout);

  const impl = {
    list_phones: (user) => text(visible(user).map((d) => ({
      name: d.info.name, serial: d.serial, platform: d.info.platform, version: d.info.version,
      state: d.info.state === 'ready' ? (d.owner ? (d.owner.userId === user.id ? 'yours' : `in use by ${d.owner.user}`) : 'free') : d.info.state,
      problem: d.info.error || undefined,
    }))),
    take_phone: (user, a) => {
      const d = find(user, a.phone);
      if (d.info.state !== 'ready') throw new Error(`${d.info.name} is not ready: ${d.info.error || d.info.state}`);
      if (!farm.acquire(d, user)) throw new Error(`${d.info.name} is in use by ${d.owner.user}.`);
      touch(d, user);
      return text(`You now hold ${d.info.name} (${d.info.platform} ${d.info.version || ''}). Screen size ${d.info.screen ? `${d.info.screen.width}x${d.info.screen.height}` : 'unknown'}.`);
    },
    release_phone: (user, a) => { const d = find(user, a.phone); clearTimeout(held.get(d.serial)); held.delete(d.serial); farm.release(d, user); return text(`Released ${d.info.name}.`); },
    screenshot: async (user, a) => { const d = mine(user, a.phone); const { png } = await cmd(d, 'screenshot', {}, 30000); return { content: [{ type: 'image', data: png, mimeType: 'image/png' }] }; },
    read_screen: async (user, a) => { const d = mine(user, a.phone); return text(await cmd(d, 'source', {}, 30000)); },
    tap: async (user, a) => { const d = mine(user, a.phone); await cmd(d, 'tap', { x: a.x, y: a.y }); return text('Tapped.'); },
    long_press: async (user, a) => { const d = mine(user, a.phone); await cmd(d, 'longpress', { x: a.x, y: a.y, ms: Math.round((a.seconds || 1) * 1000) }); return text('Pressed.'); },
    swipe: async (user, a) => {
      const d = mine(user, a.phone);
      const steps = 8;
      const path = Array.from({ length: steps + 1 }, (_, i) => ({ x: a.from_x + ((a.to_x - a.from_x) * i) / steps, y: a.from_y + ((a.to_y - a.from_y) * i) / steps, t: i * 40 }));
      await cmd(d, 'swipe', { path });
      return text('Swiped.');
    },
    type_text: async (user, a) => { const d = mine(user, a.phone); await cmd(d, 'text', { value: String(a.text) }); return text('Typed.'); },
    press_key: async (user, a) => { const d = mine(user, a.phone); await cmd(d, 'key', { name: a.key }); return text(`Pressed ${a.key}.`); },
    open_app: async (user, a) => { const d = mine(user, a.phone); await cmd(d, 'launch', { app: a.app }); return text(`Opened ${a.app}.`); },
    list_apps: async (user, a) => { const d = mine(user, a.phone); return text(await cmd(d, 'apps', {})); },
  };
  const inRange = (a) => ['x', 'y', 'from_x', 'from_y', 'to_x', 'to_y'].every((k) => a[k] === undefined || (typeof a[k] === 'number' && a[k] >= 0 && a[k] <= 1));

  async function handle(user, m) {
    const reply = (result) => ({ jsonrpc: '2.0', id: m.id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return error(-32600, 'Invalid request');
    if (m.id === undefined) return null; // notification
    switch (m.method) {
      case 'initialize': return reply({
        protocolVersion: VERSIONS.includes(m.params && m.params.protocolVersion) ? m.params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'mobilefarm', version: require('../package.json').version },
        instructions: 'Real iPhones and Android phones. Call list_phones, then take_phone, then act: read_screen to see what is there, tap/type_text/swipe to use it. Positions are fractions of the screen from 0 to 1. Call release_phone when done.',
      });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': {
        const p = m.params || {};
        const fn = impl[p.name];
        if (!fn) return error(-32602, `Unknown tool ${p.name}`);
        try {
          const a = p.arguments || {};
          if (!inRange(a)) throw new Error('Positions must be numbers between 0 and 1.');
          return reply(await fn(user, a));
        } catch (e) { return reply({ content: [{ type: 'text', text: e.message.split('\n')[0] }], isError: true }); }
      }
      default: return error(-32601, `Method ${m.method} not found`);
    }
  }

  app.post('/mcp', express.json({ limit: '4mb' }), async (req, res) => {
    const user = auth.fromKey(req.headers);
    if (!user) return res.status(401).set('WWW-Authenticate', 'Bearer realm="mobilefarm"').json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Send your mobilefarm API key as: Authorization: Bearer <key>' } });
    const batch = Array.isArray(req.body);
    const out = (await Promise.all((batch ? req.body : [req.body]).map((m) => handle(user, m)))).filter(Boolean);
    if (!out.length) return res.status(202).end();
    res.json(batch ? out : out[0]);
  });
  app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST' } }));
};

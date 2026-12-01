#!/usr/bin/env node
// mobilefarm CLI
//   start                 hub + an agent for the phones on this machine (single machine)
//   hub                   hub only
//   agent                 agent only (needs HUB_URL, AGENT_TOKEN, and HUB_FINGERPRINT for self-signed hubs)
//   add-wda <app>         store a signed WebDriverAgent on the hub; agents install it on registered iPhones
//   add-agent <name>      create a token for a new agent machine (shown once)
//   revoke-agent <name>   revoke an agent's token
const [cmd = 'start', ...rest] = process.argv.slice(2);
['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => process.exit(0)));

if (['start', 'hub', 'agent'].includes(cmd)) { const log = require('./shared/log'); log.tee(); console.log(`[log] writing to ${log.file}`); }

switch (cmd) {
  case 'start': require('./hub').start({ withLocalAgent: true }); break;
  case 'hub': require('./hub').start(); break;
  case 'agent': {
    const Agent = require('./agent');
    if (!process.env.AGENT_TOKEN) { console.error('Set AGENT_TOKEN (create one on the hub with: npm run add-agent -- <name>)'); process.exit(1); }
    new Agent().start();
    break;
  }
  case 'add-agent': {
    const name = rest.join(' ').trim();
    if (!name) { console.error('Usage: npm run add-agent -- <name>'); process.exit(1); }
    const store = require('./hub/store');
    const token = store.addAgentToken(name);
    const t = store.tls();
    console.log(`\nAgent token for "${name}" (shown once, store it safely):\n\n  ${token}\n`);
    console.log('On that machine run:\n');
    console.log(`  HUB_URL=https://<hub-address>:${process.env.PORT || 7100} AGENT_TOKEN=${token}${t && t.selfSigned ? ` HUB_FINGERPRINT=${t.fingerprint}` : ''} npm run agent\n`);
    break;
  }
  case 'add-wda': {
    const i = rest.indexOf('--bundle-id');
    const bundleId = i >= 0 ? rest.splice(i, 2)[1] : undefined;
    if (!rest[0]) { console.error('Usage: npm run add-wda -- <path to signed WebDriverAgentRunner-Runner.app>'); process.exit(1); }
    require('./hub/wda').add(rest[0], bundleId).then((m) => {
      console.log(`Stored signed WebDriverAgent ${m.bundleId}${m.team ? ` (${m.team})` : ''}.`);
      console.log(m.allDevices ? 'It installs on any iPhone.' : `It installs on the ${m.devices.length} iPhone(s) registered in its profile.`);
      if (m.expires) console.log(`The profile expires on ${m.expires.slice(0, 10)}.`);
      console.log('Restart the hub. Agents then install it on each registered iPhone when it is plugged in.');
    }).catch((e) => { console.error(e.message); process.exit(1); });
    break;
  }
  case 'revoke-agent': {
    const n = require('./hub/store').revokeAgent(rest.join(' ').trim());
    console.log(n ? 'Revoked. It will be refused on its next connection; restart the hub to drop a live one.' : 'No agent with that name or id.');
    break;
  }
  default:
    console.error(`Unknown command ${cmd}`); process.exit(1);
}

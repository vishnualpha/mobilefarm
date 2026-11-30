#!/usr/bin/env node
// mobilefarm CLI
//   start                 hub + an agent for the phones on this machine (single machine)
//   hub                   hub only
//   agent                 agent only (needs HUB_URL, AGENT_TOKEN, and HUB_FINGERPRINT for self-signed hubs)
//   add-agent <name>      create a token for a new agent machine (shown once)
//   revoke-agent <name>   revoke an agent's token
const [cmd = 'start', ...rest] = process.argv.slice(2);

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
  case 'revoke-agent': {
    const n = require('./hub/store').revokeAgent(rest.join(' ').trim());
    console.log(n ? 'Revoked. It will be refused on its next connection; restart the hub to drop a live one.' : 'No agent with that name or id.');
    break;
  }
  default:
    console.error(`Unknown command ${cmd}`); process.exit(1);
}

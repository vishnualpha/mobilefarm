# Security

## In transit

Everything on the network uses TLS 1.2 or newer:

- browser ↔ hub (pages, live video, taps and typing)
- machine ↔ hub (the agent connection, including video and uploaded apps)
- test runners and AI agents ↔ hub

Phone ↔ machine is USB on the same computer.

One exception that never leaves the machine: the hub also listens on `http://127.0.0.1:7101`, reachable only from the hub computer itself. The local browser and the hub's own agent use it, so they skip TLS for traffic that stays on one machine. It is not reachable from the network. Change the port with `LOCAL_PORT`.

### The hub's certificate

On first start the hub creates a self-signed certificate in `data/tls.json`. Browsers warn about it once. Machines do not trust it blindly: each agent is given the certificate's SHA-256 fingerprint (`HUB_FINGERPRINT`) and refuses to connect, before sending its token, if the hub presents anything else.

For a real certificate (no browser warning, no fingerprint, no client settings for tests):

```bash
TLS_CERT=/etc/letsencrypt/live/farm.example.com/fullchain.pem \
TLS_KEY=/etc/letsencrypt/live/farm.example.com/privkey.pem npm run hub
```

Or run the hub with `TLS=off` behind a reverse proxy that terminates TLS and forwards WebSockets. Never expose `TLS=off` directly.

## Sign-in

- **People** sign in with email and password. Passwords are stored as scrypt hashes with a per-user salt. Five wrong tries locks that email for a minute.
- **Browser sessions** are random tokens in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie, valid 30 days. The hub stores only a hash of each token.
- **API keys** (`mfk_…`) are for tests, agents and scripts. Only a hash is stored. `/wd/hub` and `/mcp` accept keys only, never the browser cookie.
- **Machine tokens** (`mfa_…`) let an agent connect. Only a hash is stored; removing a machine revokes it at once.

## At rest

These are encrypted on the hub with AES-256-GCM, each file with its own random IV and an integrity tag:

- uploaded apps (`data/apps/`), and one-off installs for as long as the install takes
- the signed WebDriverAgent (`data/wda.enc`)
- test runs: video, commands, device log, screenshots, and the run index (`data/runs/`)

The key is in `data/key.json`, or set `DATA_KEY` (base64, 32 bytes) to keep it outside the data folder, for example in a secrets manager. If you lose the key, that data cannot be read.

Not encrypted, because they hold no secrets in clear: the lists of people, teams, keys and tokens (all credentials in them are hashes).

**Protect the `data/` folder.** It holds the TLS private key and, unless you use `DATA_KEY`, the data key. It is created with owner-only permissions.

On machines, apps delivered for tests are cached in `~/.mobilefarm/apps/` in clear, because Appium needs a normal file.

## What this is not

- **Not end-to-end.** The hub relays and records video, so it can see screens. Anyone with admin access to the hub machine can too.
- **Phones are shared hardware.** One person's accounts, files and app data stay on a phone for the next person unless you clear them. Use test accounts, and reset app state in your tests.
- **Screens are visible** to everyone who may use that phone, including during someone else's session. Use teams to limit that.

## Checklist for a farm others can reach

1. Use a real certificate.
2. Give each person their own account; give each pipeline or agent its own key.
3. Use teams if some phones hold sensitive apps or data.
4. Keep `data/` off shared disks and in your backups (encrypted).
5. Keep the hub updated (`git pull && npm install`).

To report a vulnerability, open a private security advisory on the GitHub repository.

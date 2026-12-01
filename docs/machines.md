# Machines: phones on more than one computer

One **hub** serves the dashboard. Every computer with phones plugged in is a **machine** and runs an **agent**. Agents connect *out* to the hub over TLS, so a machine can sit behind a home router or office firewall with no port forwarding. All phones show up in one list.

```
 Browser ──HTTPS──▶ hub ◀──WSS── agent on office Mac    (iPhones, Androids)
                        ◀──WSS── agent on Linux box     (Androids)
                        ◀──WSS── agent on a laptop elsewhere
```

`npm start` runs a hub *and* an agent on the same computer, which is all a small farm needs.

## Hub on a server, phones elsewhere

On the hub:

```bash
npm run hub
```

The hub must be reachable from the machines and from people's browsers on port 7100 (change it with `PORT`).

## Add a machine

1. In the dashboard: **Settings → Machines → Add a machine**. Name it. You get a command with a one-time token.
2. On that computer:
   ```bash
   git clone https://github.com/vishnualpha/mobilefarm && cd mobilefarm && npm install
   HUB_URL=https://hub.example.com:7100 AGENT_TOKEN=mfa_… HUB_FINGERPRINT=AB:CD:… npm run agent
   ```
   Paste the command the dialog gave you; if it says `localhost`, replace that with the hub's address as seen from the machine.
3. Install the phone tools there: adb for Android ([guide](android.md)), go-ios for iPhones ([guide](iphone.md)), and Appium if the machine should run automated tests ([guide](automation.md)).

The same thing from the hub's terminal: `npm run add-agent -- office-mac`.

`HUB_FINGERPRINT` is only needed while the hub uses its self-signed certificate. The agent checks the hub's certificate against it before sending its token, and refuses to connect if it differs.

## Keep an agent running

macOS and Linux, simplest: run it inside `tmux` or `screen`. As a Linux service:

```ini
# /etc/systemd/system/mobilefarm-agent.service
[Service]
WorkingDirectory=/opt/mobilefarm
Environment=HUB_URL=https://hub.example.com:7100
Environment=AGENT_TOKEN=mfa_…
Environment=HUB_FINGERPRINT=AB:CD:…
ExecStart=/usr/bin/npm run agent
Restart=always
[Install]
WantedBy=multi-user.target
```

The agent reconnects by itself if the hub restarts or the network drops.

## Remove a machine

**Settings → Machines → Remove**, or `npm run revoke-agent -- office-mac`. It is disconnected at once and its token stops working.

## Which machine for which phone

| Phones | Machine can be | Notes |
|---|---|---|
| Android | macOS, Linux, Windows | Full video everywhere |
| iPhone | macOS | Full 60 fps video |
| iPhone | Linux, Windows | Works, with the slower screenshot stream |

iPhone signing happens once on the hub, not per machine. See [iPhones](iphone.md).

# mobilefarm

A self-hosted real-device cloud for **iOS and Android**: an open-source alternative to BrowserStack / LambdaTest for mobile devices.

Plug phones into any machine, and use them all from one browser dashboard: live screen at up to 60 fps, tap, swipe, type, hardware buttons, install apps, screenshots, and simple booking so people don't collide.

> **Status:** phase 1 of 4 is done (live control for both platforms across many machines). Coming next: an Appium automation hub, test run history (video, logs, screenshots), and users/teams/API keys. See [Roadmap](#roadmap).

```
                      ┌──────────────── hub ────────────────┐
 Browser ── HTTPS/WSS ─┤ dashboard · booking · video relay     │
                      │ device registry across all agents    │
                      └───────▲──────────────────▲────────────┘
                              │ WSS (dials out)  │ WSS (dials out)
                    ┌─────────┴───────┐  ┌───────┴──────────┐
                    │ agent (Mac)     │  │ agent (Linux)    │
                    │ iPhones, Androids│  │ Androids, iPhones│
                    └─────────────────┘  └──────────────────┘
```

Agents dial **out** to the hub, so device machines can sit behind NAT or a firewall: no port forwarding needed. Every device on every agent shows up in the same dashboard, as if it were plugged into the hub.

| | iOS | Android |
|---|---|---|
| USB / device access | [go-ios](https://github.com/danielpaulus/go-ios) | adb |
| Touch, keys, apps | [WebDriverAgent](https://github.com/appium/WebDriverAgent) | [scrcpy](https://github.com/Genymobile/scrcpy) server (bundled) |
| Live video | H.264 via USB screen mirroring on macOS hosts (same path as QuickTime); screenshot stream elsewhere | H.264 via scrcpy, any host OS |

## Quick start (one machine)

```bash
git clone https://github.com/vishnualpha/mobilefarm && cd mobilefarm
npm install
npm start
```

Open **https://localhost:7100**. The hub creates its own TLS certificate on first start, so your browser will warn once. Plug in phones and they appear within a few seconds.

To try it with no phones at all: `npm run mock` (two fake iPhones and two fake Androids with live test-pattern video).

### Android phones
1. Install adb (`brew install android-platform-tools`, or `apt install adb`).
2. On the phone: Settings → About → tap *Build number* 7 times → Developer options → turn on **USB debugging**.
3. Plug in and tap **Allow** on the phone.

Android 5.0+ works. Emulators work too.

### iPhones
Apple only runs signed apps, so whoever runs the hub signs WebDriverAgent **once** with their own paid Apple developer account. No Xcode needed. After that, every machine in the farm installs it automatically on any registered iPhone that gets plugged in; nobody else needs an Apple account.

1. On each machine with iPhones: `npm install -g go-ios`. iOS 17+: keep `sudo ios tunnel start` running.
2. On the hub machine (a Mac), once:
   ```bash
   ./setup-wda.sh   # 1st run: creates a certificate request + tells you what to do on developer.apple.com
   ./setup-wda.sh   # 2nd run: signs Appium's prebuilt WDA and stores it on the hub
   ```
3. On each iPhone, turn on Developer Mode (Settings → Privacy & Security).

**Adding an iPhone later:** plug it in anywhere. The dashboard shows "not registered yet" with its ID. Add that ID under Devices at developer.apple.com, download the profile again into `wda-signing/`, and rerun `./setup-wda.sh`. A developer account covers up to 100 iPhones a year. With an Apple Enterprise certificate the build installs on any iPhone with no registering, but Apple only allows that for your own organisation's devices.

Already have a signed WebDriverAgent? `npm run add-wda -- path/to/WebDriverAgentRunner-Runner.app`

On a macOS host, `npm install` also builds `bin/ios-screen` for 60 fps H.264 video (needs Command Line Tools: `xcode-select --install`, not Xcode). If macOS asks to let Terminal use the camera, allow it: iPhone screens show up as cameras.

## More machines

On the hub:
```bash
npm run hub                       # hub only (or npm start to also use phones on the hub machine)
npm run add-agent -- office-mac   # prints a one-time token and the exact command for that machine
```

On each machine with phones:
```bash
HUB_URL=https://hub.example.com:7100 AGENT_TOKEN=mfa_… HUB_FINGERPRINT=AB:CD:… npm run agent
```

`HUB_FINGERPRINT` is only needed while the hub uses its self-signed certificate; with a real certificate (`TLS_CERT`, `TLS_KEY`) drop it. Revoke a machine with `npm run revoke-agent -- office-mac`.

## Security

- **Encrypted in transit:** browser ↔ hub and agent ↔ hub are TLS only (HTTPS/WSS, TLS 1.2+), including video and touch input. Self-signed hubs are **pinned** by SHA-256 fingerprint: an agent refuses any other certificate before sending its token.
- **Agent auth:** per-machine tokens; the hub stores only SHA-256 hashes. Revocable.
- **Encrypted at rest:** the signed WebDriverAgent is stored encrypted and only sent to authenticated agents; uploaded apps are encrypted with AES-256-GCM the moment they arrive and deleted right after install (key in `data/key.json`, or `DATA_KEY`). Recordings, logs and screenshots will use the same scheme when they land.
- **Phone ↔ agent** is USB on the same machine.
- The hub sees the video it relays (needed for recording), so this is TLS + at-rest encryption, not end-to-end.
- Optional `ACCESS_TOKEN` puts the dashboard behind a password until accounts arrive (phase 4).

Keep `data/` private: it holds the TLS key, token hashes and the data key.

## Configuration

| Variable | Default | |
|---|---|---|
| `PORT` | 7100 | Hub port |
| `TLS_CERT` / `TLS_KEY` | self-signed | Use a real certificate. `TLS=off` only behind a TLS-terminating proxy |
| `DATA_DIR` | `./data` | Hub state |
| `DATA_KEY` | generated | Base64 32-byte key for at-rest encryption |
| `ACCESS_TOKEN` | empty | Dashboard password (any username) |
| `HUB_URL`, `AGENT_TOKEN`, `HUB_FINGERPRINT`, `AGENT_NAME` | | Agent settings |
| `IOS=0` / `ANDROID=0` | | Disable a platform on an agent |
| `WDA_BUNDLE_ID` | from the hub | Only to override the hub's signed WDA on one agent |
| `SCREEN_MAX` / `SCREEN_BITRATE` / `SCREEN_FPS` | 1280 / 6 Mbps / 60 | Video size (longest edge), bitrate, frame cap |
| `ADB_BIN`, `IOS_BIN` | `adb`, `ios` | Tool paths |

## Roadmap

1. ✅ Hub + agents, iOS and Android live control, encrypted transport
2. Appium hub: one WebDriver URL, `platformName` / `deviceName` / `platformVersion` matching, automatic booking, works with existing Java/Python/JS tests
3. Test history: per-session video, device logs, screenshots, pass/fail, encrypted at rest
4. Users, teams and API keys (replaces name-based booking)

Later: multi-touch, iOS H.264 on Linux hosts, app library, device reservations.

## Design

The dashboard follows a small design system (tokens, components, wording rules) described in [DESIGN.md](DESIGN.md). Light and dark themes are built in.

## Credits

Built on [go-ios](https://github.com/danielpaulus/go-ios) (MIT), [Appium WebDriverAgent](https://github.com/appium/WebDriverAgent) (BSD) and [scrcpy](https://github.com/Genymobile/scrcpy) (Apache 2.0, server binary bundled in `vendor/`, see `NOTICE`). Inspired by [OpenSTF / DeviceFarmer](https://github.com/DeviceFarmer/stf).

## License

MIT

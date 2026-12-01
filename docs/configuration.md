# Configuration

Everything is set with environment variables, for example `PORT=8443 npm start`.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Hub plus an agent for this computer's phones |
| `npm run hub` | Hub only |
| `npm run agent` | Agent only (needs `HUB_URL` and `AGENT_TOKEN`) |
| `npm run add-agent -- <name>` | Create a token for a new machine |
| `npm run revoke-agent -- <name>` | Remove a machine |
| `npm run add-wda -- <path.app>` | Store an already-signed WebDriverAgent on the hub |
| `./setup-wda.sh` | Sign WebDriverAgent with your Apple account and store it |
| `npm run mock` | Farm with stand-in phones |
| `npm test` | End-to-end checks against stand-in phones |
| `npm run doctor` | Tests the iPhone path step by step (tunnel, signing, WebDriverAgent) and prints a report |
| `npm run build:screen` | Rebuild the iPhone video helper (macOS) |

## Hub

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 7100 | Port for the dashboard, API, `/wd/hub` and `/mcp` (HTTPS) |
| `LOCAL_PORT` | `PORT` + 1 | Plain-HTTP port on 127.0.0.1 only, for the browser and agent on the hub computer |
| `TLS_CERT`, `TLS_KEY` | self-signed | Paths to a real certificate and key |
| `TLS` | on | `off` serves plain HTTP, for use behind a TLS proxy only |
| `HUB_HOST` | this computer's name | Name put in the self-signed certificate |
| `DATA_DIR` | `./data` | Where the hub keeps everything |
| `DATA_KEY` | generated | Base64 32-byte key for encryption at rest |
| `RUN_RETENTION_DAYS` | 30 | Test runs older than this are deleted |
| `RUN_VIDEO_MAX_MB` | 300 | Recording stops growing past this size per run |
| `RELEASE_GRACE_MS` | 60000 | How long a phone stays held after its user's tab closes |
| `AGENT_IDLE_MINUTES` | 10 | A phone taken by an AI agent is released after this long without an action |

## Agent (each machine)

| Variable | Default | Meaning |
|---|---|---|
| `HUB_URL` | local hub | Address of the hub |
| `AGENT_TOKEN` | | Token from Settings → Machines |
| `HUB_FINGERPRINT` | | Fingerprint of a self-signed hub certificate |
| `AGENT_NAME` | computer name | Name shown in the dashboard |
| `IOS=0`, `ANDROID=0` | | Turn a platform off on this machine |
| `ADB_BIN`, `IOS_BIN` | `adb`, `ios` | Paths to adb and go-ios |
| `APPIUM_BIN` | `appium` | Path to Appium |
| `APPIUM_URL` | | Use an Appium server you run yourself, instead of letting the agent start one |
| `APPIUM_PORT` | 47230 | Local port for the Appium the agent starts |
| `APPIUM=0` | | Turn automated tests off on this machine |
| `WDA_BUNDLE_ID` | from the hub | Override the WebDriverAgent bundle ID on this machine |
| `POLL_MS` | 3000 | How often to look for plugged and unplugged phones |
| `DEBUG=1` | | Print output from adb, scrcpy, go-ios, Appium and the video helper |

## Video

| Variable | Default | Meaning |
|---|---|---|
| `SCREEN_MAX` | 1280 | Longest edge of the video in pixels |
| `SCREEN_BITRATE` | 6000000 | Bits per second |
| `SCREEN_FPS` | 60 | Frame-rate cap |
| `SCREEN_VIDEO=0` | | iPhones: always use the screenshot stream |
| `MJPEG_FPS`, `MJPEG_QUALITY`, `MJPEG_SCALE` | 30, 60, 50 | iPhone screenshot stream: rate, JPEG quality, percent of full size |
| `SCRCPY_RESET_VIDEO=0` | | Android: do not ask the phone for a fresh keyframe when someone starts watching |

Slow link? Try `SCREEN_MAX=960 SCREEN_BITRATE=2500000 SCREEN_FPS=30`.

## Files

| Path | What |
|---|---|
| `data/` | Hub state: accounts, tokens, certificate, key, apps, test runs |
| `wda-signing/` | Your Apple certificate request, certificate and profile (hub Mac) |
| `vendor/scrcpy-server` | Android helper, bundled |
| `bin/ios-screen` | iPhone video helper, built on macOS |
| `~/.mobilefarm/` | Per-machine cache: delivered apps, which iPhones have WebDriverAgent |

Back up `data/` and `wda-signing/`.

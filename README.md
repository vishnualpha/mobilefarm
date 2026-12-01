# mobilefarm

A self-hosted real-device cloud for **iPhones and Android phones**: an open-source alternative to BrowserStack or LambdaTest for mobile.

Plug phones into any computer. Then, from one dashboard:

- **Use a phone by hand**: live screen at up to 60 fps, tap, swipe, type, hardware buttons, install apps, screenshots.
- **Run your Appium tests**: one address for all phones. The farm picks a free phone that fits, runs the test, and keeps a video, every command, the device log and screenshots.
- **Let an AI agent use a phone**: a built-in MCP server to read the screen, tap, type and swipe.
- **Share it with a team**: accounts, API keys, and teams that limit who can use which phone.
- **Spread it out**: phones can be on any number of computers, behind firewalls. Each connects out to one hub.

Everything on the network is TLS. Uploaded apps and test recordings are encrypted on disk.

```
 Browser ─┐                       ┌─ agent on a Mac ── iPhones, Androids
 Appium ──┼── HTTPS ──▶  hub  ◀───┼─ agent on Linux ── Androids
 AI agent ┘     (accounts, booking, └─ agent anywhere ─ ...
                 video relay, history)
```

## Quick start

```bash
git clone https://github.com/vishnualpha/mobilefarm
cd mobilefarm
npm install
npm start
```

Open **http://localhost:7101** and create the admin account. (From other computers the farm is at `https://<address>:7100`.) Then connect a phone:

- **Android**: install adb, turn on USB debugging, plug in, tap Allow. [Guide](docs/android.md)
- **iPhone**: install go-ios, run `./setup-wda.sh` once to sign the helper app with your Apple developer account (no Xcode), turn on Developer Mode. [Guide](docs/iphone.md)

No phone to hand? `npm run mock` starts the farm with stand-in phones so you can try every screen.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, first phone |
| [Android phones](docs/android.md) · [iPhones](docs/iphone.md) | Per-platform setup |
| [Machines](docs/machines.md) | Phones on other computers |
| [Using phones](docs/using-phones.md) | The dashboard |
| [Automated tests](docs/automation.md) · [Test runs](docs/test-runs.md) | Appium and history |
| [AI agents](docs/agents.md) | The MCP interface |
| [People and teams](docs/people-and-teams.md) | Accounts, access, API keys |
| [Security](docs/security.md) · [Configuration](docs/configuration.md) | Running it for real |
| [API reference](docs/api.md) · [Troubleshooting](docs/troubleshooting.md) | |

## How it works

| | iPhone | Android |
|---|---|---|
| USB access | [go-ios](https://github.com/danielpaulus/go-ios) | adb |
| Touch, keys, apps | [WebDriverAgent](https://github.com/appium/WebDriverAgent), signed once per farm | [scrcpy](https://github.com/Genymobile/scrcpy) server, bundled |
| Live video | H.264 by USB screen mirroring on Mac hosts; screenshot stream elsewhere | H.264 from scrcpy on any host |
| Automated tests | Appium XCUITest, sharing the farm's WebDriverAgent | Appium UiAutomator2 |

The hub is one Node.js process with no database: state is files under `data/`.

## Status

Working and covered by an end-to-end test against stand-in phones (`npm test`): accounts and teams, booking, both platforms' control paths, the Appium hub, recorded test runs, the agent interface, multi-machine connections with certificate pinning.

Proven on real hardware so far: iPhone live control and video on a Mac host. Not yet run on real hardware: Android phones, and Appium sessions on either platform. Expect rough edges there, and please open issues with what you find.

Not built yet: two-finger gestures from the browser, iPhone H.264 on Linux hosts, reservations ahead of time, single sign-on.

## Design

The dashboard follows a small design system (tokens, components, wording) in [DESIGN.md](DESIGN.md). Light and dark themes are built in.

## Credits

Built on [go-ios](https://github.com/danielpaulus/go-ios) (MIT), [Appium](https://appium.io) and [WebDriverAgent](https://github.com/appium/WebDriverAgent) (Apache 2.0 / BSD), and [scrcpy](https://github.com/Genymobile/scrcpy) (Apache 2.0; its server is bundled in `vendor/`, see `NOTICE`). The font is IBM Plex Sans (OFL). Inspired by [OpenSTF / DeviceFarmer](https://github.com/DeviceFarmer/stf).

## License

MIT

# API reference

Base address: your hub, for example `https://farm.example.com:7100`. Send an API key as `Authorization: Bearer mfk_…` (or use the browser session). Bodies and answers are JSON unless noted. Errors look like `{"error": "what went wrong"}`.

## Phones

| Method and path | What |
|---|---|
| `GET /api/devices` | Phones you may use. Each has `serial`, `platform`, `name`, `model`, `version`, `state`, `error`, `screen`, `host`, `automation`, `owner`, `teams`. |
| `POST /api/devices/:serial/acquire` | Take the phone |
| `POST /api/devices/:serial/release` | Release it. `{"force": true}` takes it from someone else. |
| `GET /api/devices/:serial/screenshot` | PNG |
| `GET /api/devices/:serial/apps` | Installed apps (you must hold the phone) |
| `POST /api/devices/:serial/install` | Install: multipart field `app` with the file, or JSON `{"app": "mf://id"}` |
| `GET /api/machines` | Connected machines and whether Appium is ready on each |

Live control and video use WebSockets with the browser session: `/ws` (phone list and commands) and `/ws/screen?serial=` (video frames). For scripts and agents, use `/mcp` or `/wd/hub`.

## Apps

| Method and path | What |
|---|---|
| `GET /api/apps` | The library |
| `POST /api/apps` | Upload: multipart field `app`. Answers `{id, url: "mf://id", name, platform, size}` |
| `DELETE /api/apps/:id` | Remove |

```bash
curl -H "Authorization: Bearer $KEY" -F app=@build/app-release.apk https://farm.example.com:7100/api/apps
```

## Test runs

| Method and path | What |
|---|---|
| `GET /api/runs?status=&platform=&q=&mine=1&limit=` | List, newest first, plus `counts` by status |
| `GET /api/runs/:id` | One run, with `commandLog` |
| `GET /api/runs/:id/log` | Device log (text) |
| `GET /api/runs/:id/video.h264` | Raw H.264 |
| `GET /api/runs/:id/shots/:n` | Screenshot `n` (PNG) |
| `PUT /api/runs/:id` | `{"status": "passed" \| "failed", "reason": "...", "name": "..."}` |
| `POST /api/runs/:id/stop` | Stop a running test |
| `DELETE /api/runs/:id` | Delete |

## Account and keys

| Method and path | What |
|---|---|
| `GET /api/me` | Who you are; `{"setup": true}` on a new farm |
| `POST /api/login`, `POST /api/logout` | Browser sign-in (sets the session cookie) |
| `PUT /api/me` | `{name}` or `{currentPassword, password}` |
| `GET /api/keys`, `POST /api/keys {name}`, `DELETE /api/keys/:id` | Your API keys |
| `GET /api/teams` | Teams |

## Admin

| Method and path | What |
|---|---|
| `GET/POST /api/admin/users`, `PUT/DELETE /api/admin/users/:id` | People: `{name, email, password, role, teams, disabled}` |
| `POST /api/admin/teams {name}`, `DELETE /api/admin/teams/:id` | Teams |
| `PUT /api/admin/device-access/:serial {teams: [ids]}` | Limit a phone to teams; empty list opens it to everyone |
| `GET /api/admin/machines` | Connected machines, allowed machines, iPhone signing, certificate fingerprint |
| `POST /api/admin/machines {name}` | New machine token (shown once) |
| `DELETE /api/admin/machines/:id` | Remove a machine |

## Appium / WebDriver

`/wd/hub` speaks the W3C WebDriver protocol as Appium does: `POST /wd/hub/session`, then `/wd/hub/session/:id/...`. See [Automated tests](automation.md). `GET /wd/hub/status` answers when the hub is up.

## MCP

`POST /mcp` with JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`). See [AI agents](agents.md).

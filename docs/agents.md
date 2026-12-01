# AI agents

mobilefarm has a Model Context Protocol (MCP) server, so an AI agent can use a real phone: look at the screen, tap, type, swipe, open apps. The same endpoint works for AI-driven testing and for building a personal agent on top of a phone.

## Connect

- **Address:** `https://your-hub:7100/mcp` (Streamable HTTP)
- **Sign-in:** an API key from Settings → API keys, sent as `Authorization: Bearer YOUR_API_KEY`

A typical client configuration:

```json
{
  "mcpServers": {
    "mobilefarm": {
      "type": "http",
      "url": "https://your-hub:7100/mcp",
      "headers": { "Authorization": "Bearer YOUR_API_KEY" }
    }
  }
}
```

The Automate screen shows this with your address. With a self-signed hub, the client must trust the hub's certificate.

## Tools

| Tool | What it does |
|---|---|
| `list_phones` | Phones you can use, with platform, version and whether each is free |
| `take_phone` | Reserve a free phone. Needed before any action. |
| `release_phone` | Give it back |
| `read_screen` | What is on screen: text, buttons, fields, each with its centre as x,y from 0 to 1 |
| `screenshot` | A PNG of the screen |
| `tap`, `long_press` | Touch a point (x, y from 0 to 1) |
| `swipe` | From one point to another; from y 0.7 to y 0.3 scrolls down |
| `type_text` | Type into the focused field; `\n` is Enter |
| `press_key` | home, back, appSwitch, power (Android); home, lock, unlock (iPhone); volumeUp, volumeDown |
| `open_app` | Open by package name or bundle ID |
| `list_apps` | Installed apps |

Positions are fractions of the screen, so the same call works on any phone size. `read_screen` returns positions you can pass straight to `tap`, which is faster and more reliable than working from a picture.

## How an agent should work

1. `list_phones`, then `take_phone`.
2. Loop: `read_screen` → decide → `tap` / `type_text` / `swipe` → `read_screen` again.
3. `release_phone` at the end.

A phone taken through this interface is released by itself after 10 minutes without an action (`AGENT_IDLE_MINUTES`). An agent acts as the person whose key it uses: it sees only the phones that person may use, and shows up in the dashboard under their name, where people can watch it work.

## Things to know

- Some apps block screen reading or capture (banking apps are the usual case). `read_screen` then returns little and `screenshot` is black.
- This is the device layer only: there is no approval step or spending limit here. If you build an agent that can pay or message people, add those checks in the agent.
- Automating some apps is against their terms. That is between you and the app.

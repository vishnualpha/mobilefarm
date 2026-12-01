# Automated tests (Appium)

mobilefarm is an Appium hub. Tests you already have, in any language with an Appium or WebDriver client, point at one address. For each test the farm picks a free phone that fits, books it, runs the test through Appium on the machine the phone is plugged into, and keeps a video, the command list, the device log and screenshots.

The **Automate** screen in the dashboard shows all of this with your own address filled in.

## 1. Install Appium on each machine with phones

```bash
npm install -g appium
appium driver install uiautomator2   # Android phones
appium driver install xcuitest       # iPhones
```

Restart mobilefarm on that machine. The agent finds Appium, and the hub shows the machine as ready under Automate and Settings → Machines. You do not start Appium yourself: the agent starts it on first use, on a local-only port.

A phone's details show **Automated tests: Ready** once its machine has the right driver.

## 2. Create an API key

Automate → **Create a key**, or Settings → API keys. A key acts as you and is shown once.

## 3. Point your tests at the farm

```
https://mobilefarm:YOUR_API_KEY@your-hub:7100/wd/hub
```

The key is the password; the user name can be anything. `Authorization: Bearer YOUR_API_KEY` works too.

Python:

```python
from appium import webdriver
from appium.options.common import AppiumOptions

options = AppiumOptions()
options.load_capabilities({
    "platformName": "Android",
    "appium:app": "mf://3f9c2a71d04be6aa",
    "mf:options": {"name": "Login works", "build": "1.4.2"},
})
driver = webdriver.Remote("https://mobilefarm:YOUR_API_KEY@your-hub:7100/wd/hub", options=options)
try:
    ...  # your test
    driver.execute_script("mobilefarm:status", {"status": "passed"})
except Exception as e:
    driver.execute_script("mobilefarm:status", {"status": "failed", "reason": str(e)})
    raise
finally:
    driver.quit()
```

The Automate screen has the same for JavaScript (WebdriverIO) and Java.

**Self-signed hub.** Until the hub has a real certificate, test clients must be told to trust its certificate or to skip the certificate check. Most clients have a setting for this (WebdriverIO: `strictSSL: false`). A real certificate removes the need: see [Security](security.md).

## Choosing the phone

| Capability | Meaning |
|---|---|
| `platformName` | `Android` or `iOS` |
| `appium:deviceName` | Part of the phone's name or model (`Pixel`, `iPhone 15`), or its exact serial. Leave out for any phone. |
| `appium:platformVersion` | Start of the OS version: `18` matches 18.1; `14.1` matches 14.1.2 |
| `appium:udid` | One exact phone |

The farm takes the first free, ready phone that matches and that you are allowed to use. `firstMatch` works as in the WebDriver standard: list several acceptable phones and get whichever is free.

If every matching phone is busy, the request waits `waitSeconds` (30 by default) and then fails with a message that says so. If nothing matches at all, it fails at once and names what you asked for.

## Options (`mf:options`)

| Option | Default | Meaning |
|---|---|---|
| `name` | Untitled test | Name shown under Test runs |
| `build` | | Groups runs, for example a version or CI build number |
| `waitSeconds` | 30 | How long to wait for a busy phone (max 600) |
| `idleTimeout` | 120 | Seconds without a command before the farm ends the run and frees the phone. `appium:newCommandTimeout` is used if this is not set. |
| `video` | true | `false` skips the recording |
| `deviceLogs` | true | `false` skips logcat / syslog |
| `maskCommands` | false | `true` leaves command bodies (typed text) out of the command list |

Everything else you pass goes to Appium unchanged. The farm sets `appium:udid`, the device name, the automation driver (UiAutomator2 or XCUITest unless you set one), and the connection details for the phone.

## Apps

Upload under **Apps** (or `POST /api/apps`, see [API](api.md)) and use the `mf://…` reference as `appium:app`. The farm delivers the file to the phone's machine and gives Appium a local path. A normal `https://` URL also works; Appium downloads it itself.

## Reporting the result

Appium does not know whether your assertions passed, so tell the farm:

```python
driver.execute_script("mobilefarm:status", {"status": "passed"})
driver.execute_script("mobilefarm:status", {"status": "failed", "reason": "Pay button missing"})
driver.execute_script("mobilefarm:name", {"name": "Checkout, saved card"})   # rename the run
```

Without a status the run shows as **Finished**. You can also mark it from the dashboard or with `PUT /api/runs/:id`.

## Running in parallel

Start as many sessions as you have matching phones; each takes one. Extra sessions wait up to `waitSeconds`.

## What happens to the phone

While a test runs the phone shows **Running a test** and nobody can take it. Anyone who can see the phone can watch it live. The owner of the run, or an admin, can **Stop test** under Test runs. When the test calls `quit()`, times out, or is stopped, the phone is free again.

On iPhones the farm's own WebDriverAgent is shared with Appium (`appium:webDriverAgentUrl`), so Appium does not need Xcode or to build anything.

## Status

The hub side (matching, booking, relaying, recording) is covered by `npm test` against a stand-in Appium. It has not yet been run against real phones with a real Appium server, so expect to adjust capabilities for your apps, and please report what you find.

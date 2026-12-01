# Troubleshooting

For iPhones, stop mobilefarm and run `npm run doctor`: it checks the tunnel, signing and WebDriverAgent one step at a time and prints a report.

Start any command with `DEBUG=1` to see what adb, scrcpy, go-ios, Appium and the video helper print: `DEBUG=1 npm start`.

## The dashboard

| What you see | Do this |
|---|---|
| On the hub computer the video flickers between "Connecting" and "Live video" | Use `http://localhost:7101` there instead of the `https://` address. |
| Browser warns about the certificate | Expected with the self-signed certificate. Continue, or set `TLS_CERT` / `TLS_KEY` ([Security](security.md)). |
| "Cannot reach the hub" | Check the terminal running mobilefarm, and that you used `https://`. |
| Top bar says "Reconnecting" | The hub stopped or the network dropped. It reconnects by itself. |
| "This browser cannot play the video" | Use Chrome, Edge, or Safari 17 or newer. |
| Forgot the admin password | Stop the hub, delete `data/users.json` and `data/sessions.json`, start it, and set up again. People and keys are lost; phones, apps and runs are kept. |

## Android

| What you see | Do this |
|---|---|
| Phone not listed | Run `adb devices` on that machine. Nothing listed: cable (many charge-only), USB debugging off, or driver on Windows. |
| "Tap Allow on the phone…" | Unlock the phone and accept the USB debugging prompt. No prompt: Developer options → Revoke USB debugging authorisations, replug. |
| Video shows, taps do nothing | Xiaomi / Oppo / Realme: turn on **USB debugging (Security settings)** or **Disable permission monitoring** ([Android](android.md)). |
| Black screen in one app | The app marks its screen as secure. Nothing can capture it. |
| Video stalls after connecting | Try `SCRCPY_RESET_VIDEO=0`. If that fixes it, please report the phone model. |
| Install fails | Xiaomi: turn on **Install via USB**. Otherwise read the message; `INSTALL_FAILED_…` codes come from Android. |

## iPhone

| What you see | Do this |
|---|---|
| Phone not listed | Run `ios list` on that machine. Empty: unlock the phone and tap **Trust**; on Linux check `usbmuxd` is running. |
| "iOS 17+ needs the tunnel" | Run `sudo ios tunnel start` on that machine and leave it running. |
| "This iPhone is not registered yet" | Add its ID to your Apple profile and rerun `./setup-wda.sh` ([iPhones](iphone.md)). |
| "WebDriverAgent did not start in time" | Check Developer Mode is on, the tunnel is running (iOS 17+), and the phone is unlocked. Then run `ios image auto` on the machine once. Still stuck: `DEBUG=1`. |
| "The signing profile has expired" | Renew at developer.apple.com, rerun `./setup-wda.sh`. |
| Label says "Screenshots", not "Live video" | The video helper is missing or failed. On a Mac: `npm run build:screen`, allow camera access for your terminal, keep the phone unlocked. |
| `setup-wda.sh`: `errSecInternalComponent` | macOS did not let codesign use the key. Run it from a normal Terminal window (not over SSH) and choose **Always Allow** when asked. |
| `build:screen`: "unable to load standard library" | Reinstall the Command Line Tools: `sudo rm -rf /Library/Developer/CommandLineTools && xcode-select --install`. |

## Machines

| What you see | Do this |
|---|---|
| Agent: "fingerprint mismatch… refusing to connect" | `HUB_FINGERPRINT` is wrong or the hub's certificate changed. Copy it again from Settings → Machines. |
| Agent keeps reconnecting with 401 | The token was removed or mistyped. Add the machine again. |
| Agent cannot reach the hub | From the machine: `curl -k https://hub:7100/api/me` should answer. If not, it is the network or a firewall. |

## Automated tests

| What you see | Do this |
|---|---|
| "No phone on this farm matches…" | Check `platformName`, `deviceName` and `platformVersion` against the Phones list. Teams may hide a phone from the key's owner. |
| "…cannot run tests yet: Appium … not installed on X" | Install Appium and the driver on machine X, restart mobilefarm there ([Automated tests](automation.md)). |
| "All N matching phone(s) are in use or not ready" | Wait, raise `mf:options.waitSeconds`, or free a phone. |
| 401 from `/wd/hub` | The address needs the key as the password: `https://any:KEY@hub:7100/wd/hub`. |
| TLS error in the test client | Self-signed hub: tell the client to trust it or skip the check, or use a real certificate. |
| Run shows "Timed out" | The test stopped sending commands (crashed, or a long sleep). Raise `mf:options.idleTimeout`. |
| "The Appium server stopped right after starting" | Run `appium` by hand on that machine to see its error. |
| Run has no video | The recording starts with the first full frame; a run of a second or two can end before it. Otherwise check the phone shows video on the Phones screen. |

## Still stuck

Open an issue at github.com/vishnualpha/mobilefarm with the `DEBUG=1` output, your system, and the phone model and OS version.

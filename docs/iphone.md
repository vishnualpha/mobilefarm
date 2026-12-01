# iPhones

Apple only runs apps that are signed. mobilefarm controls an iPhone through a helper app called WebDriverAgent, so **whoever runs the hub signs it once** with their Apple developer account. After that, every machine in the farm installs it automatically on any registered iPhone. Nobody else needs an Apple account, and you do not need Xcode.

## What you need

- A paid Apple Developer account ($99 a year). It covers up to 100 iPhones a year.
- The hub running on a Mac for the one-time signing step (it uses tools that ship with macOS).
- On every machine with iPhones: go-ios.

## 1. On each machine with iPhones

```bash
npm install -g go-ios
ios list            # shows the phone's ID after you tap "Trust" on it
```

On Linux also install usbmuxd: `sudo apt install usbmuxd`.

**iOS 17 and newer** need a tunnel. Keep this running (a second terminal tab, or a service):

```bash
sudo ios tunnel start
```

## 2. Sign WebDriverAgent, once, on the hub Mac

Plug in at least one iPhone, then in the mobilefarm folder:

```bash
./setup-wda.sh
```

**First run.** It asks for your Apple developer email, creates a certificate request, and lists four things to do at developer.apple.com → Certificates, IDs & Profiles:

1. **Certificates → +** → Apple Development → upload `wda-signing/request.certSigningRequest` → download the `.cer` file.
2. **Devices → +** → register each iPhone. The script prints the IDs of the phones plugged in.
3. **Identifiers → +** → App IDs → App → **Wildcard**. Apple wants a prefix, so use something like `com.yourcompany.*`.
4. **Profiles → +** → iOS App Development → pick that App ID, your certificate and all your devices → download the `.mobileprovision` file.

Put the `.cer` and `.mobileprovision` files in the `wda-signing/` folder (the script opens it).

**Second run.** `./setup-wda.sh` again. It downloads Appium's prebuilt WebDriverAgent, signs it, installs it on the connected iPhones and stores the signed copy on the hub, encrypted. If macOS asks for your login password for "codesign", enter it and click **Always Allow**.

Restart the farm (`npm start`). The terminal prints `iPhones: WebDriverAgent … ready for N registered iPhone(s)`.

## 3. On each iPhone, once

Settings → Privacy & Security → **Developer Mode** → On. The phone restarts and asks you to confirm.

## Adding an iPhone later

Plug it into any machine. The dashboard shows **This iPhone is not registered yet** with its ID. Then:

1. Add that ID under **Devices** at developer.apple.com.
2. Open your profile under **Profiles**, tick the new device, save, and download it again into `wda-signing/` (replace the old file).
3. Run `./setup-wda.sh` on the hub Mac and restart the hub.

## Live video

On a Mac, `npm install` builds `bin/ios-screen`, which mirrors the iPhone screen over USB the way QuickTime does: H.264 at up to 60 fps. It needs Apple's Command Line Tools (`xcode-select --install`, a small download, not Xcode). The first time, macOS asks to let your terminal use the **camera**; allow it, because macOS treats a mirrored iPhone as a camera. Keep the iPhone unlocked.

Mirroring is switched on when the iPhone is plugged in and stays on. Turning it on or off makes the iPhone reconnect on USB, which would drop the tunnel and WebDriverAgent, so mobilefarm does it once, before starting WebDriverAgent.

Without the helper, or on Linux and Windows, iPhones use WebDriverAgent's screenshot stream at about 15 to 30 fps. The dashboard label says which one is in use: *Live video* or *Screenshots*.

## Renewing

The signing profile lasts a year. Settings → Machines shows the expiry date. To renew, create a new profile at developer.apple.com, put it in `wda-signing/`, and run `./setup-wda.sh` again.

## Other ways to sign

- **You already have a signed WebDriverAgent** (from Xcode, say): `npm run add-wda -- path/to/WebDriverAgentRunner-Runner.app`
- **Apple Enterprise certificate**: the build installs on any iPhone with no registering. Apple only allows this for devices your own organisation owns.
- **Free Apple ID**: works through tools like Sideloadly, but the signature expires every 7 days, so it only suits a quick trial.

The App Store and TestFlight are not options: WebDriverAgent uses Apple's testing hooks, which review does not allow.

## Limits

- An iPhone must be registered in your profile before it can be used (unless you sign with an Enterprise certificate).
- Lock and Unlock buttons need the phone to have no passcode, or it stops at the passcode screen.
- Pinch and other two-finger gestures are not supported from the browser yet.

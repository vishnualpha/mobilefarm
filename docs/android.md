# Android phones

Android needs no signing, no account and no app installed by you. mobilefarm copies a small helper (the scrcpy server, bundled in `vendor/`) to the phone each time it connects.

## On the machine the phone plugs into

Install adb:

| System | Command |
|---|---|
| macOS | `brew install android-platform-tools` |
| Debian / Ubuntu | `sudo apt install adb` |
| Windows | Install "SDK Platform-Tools" from developer.android.com and add it to PATH |

Check with `adb version`.

## On the phone, once

1. Settings → About phone → tap **Build number** seven times. This turns on Developer options.
2. Settings → System → Developer options → turn on **USB debugging**.
3. Plug the phone in. Tap **Allow** on the "Allow USB debugging?" prompt and tick **Always allow from this computer**.

The phone shows up in the dashboard as *Starting*, then *Free*.

### Extra switches on some brands

| Brand | Also turn on (Developer options) | Why |
|---|---|---|
| Xiaomi, Redmi, POCO | **USB debugging (Security settings)** and **Install via USB** | Without the first you can see the screen but taps do nothing; without the second, app installs are blocked |
| Oppo, Realme, OnePlus (ColorOS) | **Disable permission monitoring** | Same symptoms |
| Samsung | Nothing extra | |

### Keep the screen on

Developer options → **Stay awake** keeps the screen on while charging, which suits a phone that lives on a farm. mobilefarm also asks the phone to stay awake while someone is watching it.

## What works

Live video (H.264), tap, swipe, long-press, typing, Back / Home / Recent apps / Power / Volume, rotate, screenshots, opening apps, installing `.apk` files, automated tests, the agent interface. Android 5.0 and newer. Emulators work too.

## Limits

- Apps that mark their screens as secure (many banking and payment apps, password fields in some apps) show as black in the video. That is Android protecting the screen, not a fault.
- Pinch and other two-finger gestures are not supported from the browser yet. Appium tests can still do them.

## Status

The Android side is written against scrcpy server 3.3.4 and passes the automated checks with a stand-in phone. If a real phone misbehaves, see [Troubleshooting](troubleshooting.md).

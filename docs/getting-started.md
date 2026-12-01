# Getting started

This gets one computer running as both hub and machine, with a phone in your browser.

## What you need

- Node.js 18 or newer
- macOS, Linux or Windows. iPhone live video at 60 fps needs macOS; elsewhere iPhones use a slower screenshot stream.
- A USB cable that carries data

## 1. Install and start

```bash
git clone https://github.com/vishnualpha/mobilefarm
cd mobilefarm
npm install
npm start
```

The terminal prints the dashboard address, normally **https://localhost:7100**.

## 2. Open the dashboard and create the admin account

The hub makes its own TLS certificate on first start, so the browser shows a warning once. Continue past it (or give the hub a real certificate later, see [Security](security.md)).

The first screen is **Set up your farm**. The account you create there is the admin: it can add people, teams and machines.

## 3. Plug in a phone

- Android: follow [Android phones](android.md). It takes about a minute.
- iPhone: follow [iPhones](iphone.md). The first one takes longer because Apple requires a signed helper app.

The phone appears in the list within a few seconds. Click it, then **Take this phone**. Click the screen to tap, drag to swipe, and type on your keyboard.

## Try it with no phone at all

```bash
npm run mock
```

This starts the farm with two stand-in iPhones and two stand-in Android phones that show a test pattern. Every screen and feature works against them, including automated tests. Its data goes in `data-mock/`, separate from your real farm.

## Next

- More computers with phones: [Machines](machines.md)
- Run your Appium tests: [Automated tests](automation.md)
- Add your team: [People and teams](people-and-teams.md)

## Check your install

```bash
npm test
```

Runs the whole farm against the stand-in phones and checks sign-in, booking, a recorded test run, the agent interface and team access. It takes under a minute.

# Using phones from the browser

## The Phones screen

- **List (left).** Every phone you may use, with a status light. Filter by iOS or Android, or search by name, model, version, machine or serial.
- **Overview.** With no phone selected, all phones are laid out; click one.
- **Phone (centre).** The live screen, with the phone's buttons beside it.
- **Details (right).** What the phone is, who has it, and actions.

| Light | Meaning |
|---|---|
| Green | Free |
| Blue | Yours |
| Hollow ring | Someone else has it (their name is shown) |
| Amber, steady | Running an automated test |
| Amber, pulsing | Starting |
| Red | Needs attention; the phone's screen area says what to do |

## Watch, take, release

Anyone who can see a phone can **watch** it. To control it, click **Take this phone**. Only one person controls a phone at a time. **Release phone** gives it back. If you close the tab, the phone is released after a minute.

**Take it over** takes a phone from someone who left it held. They lose control at once, so ask first. A phone that is running a test cannot be taken; the owner of the test (or an admin) can stop the test under Test runs.

## Controlling it

| You do | The phone gets |
|---|---|
| Click | Tap |
| Click and drag | Swipe |
| Click and hold half a second | Long-press |
| Click the screen, then type | Typing, including Enter and Backspace |
| Paste (Ctrl/Cmd+V) with the screen focused | The pasted text |

The strip beside the phone has its buttons: Back, Home, Recent apps, Power and Volume on Android; Home, Lock, Unlock and Volume on iPhone; plus Rotate and **Save screenshot**.

## Apps

- **Open** an installed app by package name or bundle ID. The field suggests the apps on the phone.
- **Install** an `.apk` (Android) or `.ipa` (iPhone): use the button, drop the file on the phone, or pick one from the app library.
- The **Apps** screen is the library: upload once, reuse on any phone and in tests. Files are stored encrypted.

An `.ipa` must be signed for that iPhone (a development or ad hoc build that includes the device, or an enterprise build), which is Apple's rule for any install outside the App Store.

## Light and dark

The dashboard follows your system setting. The half-circle button in the top bar switches it.

# mobilefarm design system

The dashboard is a device lab bench. Three ideas carry it:

1. **The mat.** Every device lab has an anti-static mat on the bench. The selected phone (and the overview of all phones) sits on one: a blue-grey surface with a fine grid. It is the only loud surface in the product and it keeps the same colour in light and dark themes, because it is an object, not chrome.
2. **Status lights.** A phone's state is a small LED, like the light on a rack port: green free, blue yours, hollow ring in use by someone else, amber pulsing while starting, red needs attention. The same light is used in the list, the overview and the top bar.
3. **Quiet chrome.** Everything around the mat is flat, neutral and separated by hairlines rather than boxed into cards, so the phone's own screen is the most colourful thing on the page.

## Tokens

All values live in `public/tokens.css`. Components in `public/style.css` use tokens only.

| Role | Light | Dark |
|---|---|---|
| `--bench` page background | `#eceef1` | `#131518` |
| `--surface` panels, controls | `#ffffff` | `#1b1e23` |
| `--sunken` wells, segmented control | `#e2e5e9` | `#0e1012` |
| `--ink` / `--ink-2` / `--ink-3` text | `#14171b` / `#4d5661` / `#737c88` | `#eceef1` / `#a9b1bb` / `#7f8893` |
| `--line` hairlines, borders | `#d3d8de` | `#2d3239` |
| `--accent` primary action, "yours" | `#2b3fd6` | `#8c9bff` |
| `--ok` / `--warn` / `--bad` | `#1a8f4e` / `#b86f06` / `#cc3129` | `#4cc985` / `#e9a53c` / `#f0655d` |
| `--mat` | `#27424f` | `#1c313b` |

The theme follows the system setting; the top-bar button overrides it (`data-theme` on `<html>`, saved in `localStorage`).

**Type.** IBM Plex Sans for the interface (400, 500, 600) and IBM Plex Sans Condensed 600 for names and headings: phone names, the brand, dialog titles. Both are bundled in `public/fonts` so the dashboard works with no internet. Scale: 12, 13, 14 (base), 16, 20, 30. Sentence case everywhere; numbers that change use tabular figures (`.num`).

**Space.** 4px base: `--s-1` 4, `--s-2` 8, `--s-3` 12, `--s-4` 16, `--s-5` 24, `--s-6` 32, `--s-7` 48.

**Shape.** `--r-sm` 6 for controls, `--r-md` 10 for groups and dialogs, `--r-lg` 18 for the mat only. Controls are 34px tall.

## Components

| Component | Class | Notes |
|---|---|---|
| Button | `.btn`, `+ .btn-primary / .btn-danger / .btn-quiet / .btn-block / .btn-icon` | One primary per view. Labels say what happens: "Take this phone", "Release phone" |
| Field | `.field` | Text and search inputs |
| Segmented control | `.seg` | Filters with counts |
| Status light | `.led`, `+ .led-ok / -you / -busy / -warn / -bad` | Always next to a text label, never colour alone |
| Phone row | `.slot` | List rows with hairlines; current row gets an accent bar |
| Mat | `.mat` | Holds `.rig` (phone + tool strip) or `.tray` (overview) |
| Phone frame | `.phone`, `+ .android / .ios` | Bezel and corner radius differ per platform |
| Tool strip | `.tools` > `.tool` | The phone's hardware buttons, icon + tooltip + `aria-label` |
| Rail | `.rail` > `section` | Details and actions for the selected phone |
| Dialog | `<dialog>` | Native element; replaces browser prompts |
| Toast | `.toast`, `+ .err` | Confirms an action in the same words as the button |

## Screens

| Screen | Layout |
|---|---|
| Sign in, first-run setup | One panel centred on the mat |
| Phones | List on the left; overview of all phones, or one phone on the mat with a details rail |
| Test runs | Filter bar and a table; rows open a run |
| One test run | Recording on the mat with transport controls (left); name, result, facts, actions and tabs for commands, device log, screenshots (right) |
| Apps | Table of uploaded apps with copyable `mf://` references |
| Automate | Numbered steps (a real sequence) with copyable code |
| Settings | Side list of sections; tables and short forms |

More components: `.nav` (top-level sections, underline marks the current one), `.page` and `.page-head`, `.table` (+ `.rows-link` for clickable rows), `.tabs`, `.code` (with a copy button), `.steps`, `.empty` (says what to do next), `.side`, `.field-row`, `.check`, `.state` (status light plus words), `.transport`, `.cmds`.

Status lights also cover test results: green passed, red failed / error / timed out, amber running, grey finished or stopped.

## Rules of thumb

- Names are in the user's words: "phone", "machine", "take", "release". Not "device session", "agent", "acquire".
- Errors say what happened and what to do next, on the phone itself.
- Motion only answers an action (tap ripple, toast) or signals work in progress (starting light). `prefers-reduced-motion` turns it off.
- Keyboard: every control is reachable and shows a focus ring; the phone screen is focusable and takes typing.
- New icons go in the `ICONS` map in `app.js` as a single 24px stroke path.

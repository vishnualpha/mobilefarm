# People, teams and API keys

## Roles

| | Member | Admin |
|---|---|---|
| Use phones, run tests, upload apps | Yes | Yes |
| Own API keys | Yes | Yes |
| See all phones and all test runs | Only what their teams allow | Yes |
| Add people, teams, machines | No | Yes |

The first account, created on the setup screen, is an admin. A farm always keeps at least one.

## Add a person

Settings → People → **Add a person**: name, email, a first password, role, teams. Give them the email and password; they can change the password under Settings → Your account.

**Edit** a person to rename them, change role or teams, set a new password, or **block** them. Blocking signs them out everywhere at once and stops their API keys.

There is no email sending, so there is no "forgot password" link: an admin sets a new password.

## Teams and phone access

By default everyone can use every phone. To limit a phone:

1. Settings → Teams and access → **Create a team**.
2. Settings → People → edit each person and tick their teams.
3. Back under Teams and access, tick the teams for each phone under **Who can use each phone**.

A phone with no team ticked is open to everyone. A phone with teams ticked is visible only to those teams and to admins: other people do not see it in the list, cannot run tests on it, and do not see test runs made on it.

## API keys

Settings → API keys → **Create a key**. The key is shown once; the list afterwards shows only its first and last characters and when it was last used. **Revoke** stops it at once.

A key acts as the person who made it, with the same phones and rights. Keys are used by:

- Appium tests (`/wd/hub`)
- AI agents (`/mcp`)
- Scripts calling the REST API (`Authorization: Bearer …`)

Give each pipeline or agent its own key so you can revoke one without breaking the rest.

## Signing out

Settings → Your account → **Sign out of this browser**. Sign-in lasts 30 days per browser.

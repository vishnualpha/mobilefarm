# mobilefarm documentation

Start with **Getting started**. After that, pick the guide for what you want to do.

| I want to… | Read |
|---|---|
| Install it and see a phone in my browser | [Getting started](getting-started.md) |
| Connect Android phones | [Android phones](android.md) |
| Connect iPhones (signing, Developer Mode, iOS 17+) | [iPhones](iphone.md) |
| Use phones plugged into other computers | [Machines](machines.md) |
| Use a phone by hand from the browser | [Using phones](using-phones.md) |
| Run my Appium tests on the farm | [Automated tests](automation.md) |
| Look at what a test did (video, commands, log) | [Test runs](test-runs.md) |
| Let an AI agent use a phone | [AI agents](agents.md) |
| Add people, teams and API keys | [People and teams](people-and-teams.md) |
| Understand what is encrypted and how sign-in works | [Security](security.md) |
| Change ports, storage, video quality | [Configuration](configuration.md) |
| Script against the farm | [API reference](api.md) |
| Fix something that isn't working | [Troubleshooting](troubleshooting.md) |

The look and wording of the dashboard are described in [DESIGN.md](../DESIGN.md).

## Words used in these docs

- **Hub**: the one program everyone opens in the browser. It holds accounts, the phone list, test history and uploaded apps.
- **Machine**: any computer with phones plugged in. It runs a small **agent** that connects out to the hub.
- **Phone**: an iPhone, iPad or Android device on a machine.
- **Take / release**: reserve a phone so only you control it, and give it back.
- **Test run**: one automated Appium session, with its recording.

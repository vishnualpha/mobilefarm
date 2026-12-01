# Test runs

Every automated session becomes a test run, kept for 30 days by default.

## The list

**Test runs** shows result, test name and build, phone, who ran it, when, and how long it took. Filter by result, search, or tick **Only mine**. The list refreshes while you watch.

| Result | Meaning |
|---|---|
| Running | In progress; open it and use **Watch live** |
| Passed / Failed | What the test reported, or what someone marked |
| Finished | Ended normally without reporting a result |
| Error | The session could not start, or the phone or machine disconnected |
| Timed out | No command arrived for the idle time, so the phone was released |
| Stopped | Someone stopped it from the dashboard |

## One run

- **Video** of the phone, with play, a scrubber and 1×/2×/4× speed. **Download video** saves raw H.264, which VLC and ffmpeg open (`ffmpeg -i run.h264 -c copy run.mp4`).
- **Commands**: every WebDriver command with its time, duration and outcome. Click a command to jump the video to that moment. Failed commands are red.
- **Device log**: Android logcat or iPhone syslog captured during the run, with a filter box.
- **Screenshots**: each screenshot the test took.
- **Mark passed / Mark failed**, **Delete**: the person who ran it, or an admin.

## Who sees what

You see your own runs and runs on phones you are allowed to use. Admins see everything.

## Storage

Each run lives in `data/runs/<id>/` on the hub: `video.enc`, `commands.enc`, `log.enc`, `shot-N.enc`. All are encrypted (see [Security](security.md)). Limits: 300 MB of video and 8 MB of log per run, 60 screenshots. Change retention and the video cap in [Configuration](configuration.md).

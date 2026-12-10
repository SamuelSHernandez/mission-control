# Changelog

All notable changes. Versions follow [semantic versioning](https://semver.org).

## Unreleased

- **Close sessions from the board:** each finished session in the Done tray has a Close button, and Close all when there are several. The session exits as if you typed `/exit` (its history is kept, so `claude --resume` brings it back), and in Ghostty its tab closes too. A session that isn't finished can be closed from its details, after you confirm. The tray reads "close this" for one session and "close these" for more.
- **No more waiting tally:** the board no longer shows "Sessions waited N on you today". It added every session's wait together (a dozen sessions could show 29 hours in a day), and how long a session waits isn't worth optimizing; your decisions are. Its stored logs are cleared. Reminders after a long wait stay.
- **Account usage on the board:** a strip under the tabs shows your account's 5-hour and weekly limits as bars, with how much is used and when each resets. Every session hears the limits with each reply from Anthropic, so the board shows the newest reading from any of them. On a pay-per-use API key there are no limits; the strip shows what the open sessions have cost so far instead.
- **No dollar figures on a subscription:** a subscription isn't billed per use, so the cost estimate is hidden there, on the cards and on the board. On a pay-per-use key it still shows.
- **Color markers:** each session's color now matches an emoji marker: six circles (🔵 🟢 🟣 🟠 🟤 ⚪), then the same six colors as squares once more than six sessions are open. The marker leads the session's Ghostty tab name, its alerts and its card on the board, so the same session looks the same everywhere. Session colors change once with this update.
- **Alerts open their session:** in Ghostty on macOS, a session's alert comes from its own terminal, so clicking it opens that tab instead of Script Editor. Alerts read at a glance: `🟠 iserve-mail  ⚑`. Turn this off with the `notifyFromTerminal` setting.
- **Tab marks in Ghostty:** a session's tab name starts with ⚑ when it needs you and ✓ when its work is finished (ready to check or done), and the terminal bell rings when a mark appears, so Ghostty adds its 🔔 until you open the tab. The marks are plain symbols, never colors, so they don't clash with each session's color. Turn them off with the `tabMarks` setting.
- The session you run `/mc` from no longer shows up on its own board. A session that opens `/mc` before doing any work is only watching, so it stays off the board until you give it work. `/mc watch` still makes a permanent watch tower.

## 0.3.0

Built around one goal: less time between a session stopping and you acting on it.

- **Answer from any terminal** with 1-4 on the line above your prompt.
- **Three tabs:** To decide (most costly first), Projects, Decided.
- **Live status:** each session reports the moment it starts working, asks something, hits a permission prompt or finishes.
- **Up next:** queue tasks that start the moment a session finishes.
- **Sessions waited N min on you today**, idle time on each tile, and a reminder after 15 minutes.
- **Go ahead after N minutes** (off by default) for questions that are easy to undo, logged as provisional.
- Sessions are asked to finish independent work and batch their questions before stopping.
- A newer answer to the same question replaces the older one; a question you answered can't be answered twice.
- Decided tab: a chart per project and a day-by-day timeline.

## 0.2.0

- Works in terminals, the VS Code extension and the desktop app, on macOS, Linux and Windows.
- Settings, a README, an MIT license, and a security review: prompt-injection defenses with attack tests.

## 0.1.0

- First version: a board of sessions as projects, decision cards, conflict detection, and a decision log.

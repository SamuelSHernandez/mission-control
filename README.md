<div align="center">

# Mission Control

**Never leave a Claude session waiting.**<br>
See every Claude Code session on your machine, what each one needs from you, and answer it from any terminal.

Runs on your machine · No telemetry · No servers of its own · Transcripts go only to your own Claude model

[Install](#install) · [What it does](#what-it-does) · [What it reads and sends](#what-it-reads-what-it-sends-what-it-never-does) · [FAQ](#faq) · [Security](SECURITY.md)

![License: MIT](https://img.shields.io/badge/license-MIT-blue) ![Version](https://img.shields.io/badge/version-0.3.0-informational) ![Tests: 41 including 9 attack tests](https://img.shields.io/badge/tests-41%20incl.%209%20attack-brightgreen)

<img src="assets/board.svg" alt="The Mission Control board: the next decision waiting on you, with its options, and a tile per session with a progress ring" width="860">

</div>

When you run several Claude Code sessions at once, you become the bottleneck. A session stops because it finished or because it needs you, and it waits until you notice. Mission Control is built around one number: **the time between a session stopping and you getting it moving again.**

## Install

In any Claude Code terminal session:

```
/plugin marketplace add SamuelSHernandez/mission-control
/plugin install mission-control@mission-control
/reload-plugins
/mc
```

That's it. Every session you start from now on loads it. Sessions that were already open join after a restart (`claude -c` keeps their conversation).

<details>
<summary>From a shell, or from a folder</summary>

From a shell:

```
claude plugin marketplace add SamuelSHernandez/mission-control
claude plugin install mission-control@mission-control
```

From a folder (no install step, handy for trying changes): put this folder anywhere, and add it to `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/mission-control" } }
```

</details>

<details>
<summary>Update and uninstall</summary>

- **Update:** `claude plugin update mission-control` from a shell, then `/reload-plugins` in open sessions.
- **Uninstall:** `/plugin` and remove Mission Control, or `claude plugin uninstall mission-control` from a shell. It stops in every session; nothing keeps running.

</details>

**Requirements:** Claude Code 2.1.330 or later. Works in the terminal, the VS Code extension and the Claude desktop app, on macOS, Linux and Windows.

## What it does

<img src="assets/band.svg" alt="Above the prompt: one session needs you, with its two options answerable by pressing 1 or 2" width="860">

- **A line above your prompt in every session** shows what's waiting elsewhere. **Press 1, 2 or 3** to answer it without switching terminals. The keys are off while the session you're in is waiting on you itself, so a "1" meant for it never goes elsewhere.
- **`/mc` opens the board**, with three tabs:
  - **To decide**: everything waiting on you, most costly first (conflicts, then choices that can't be undone, then whatever has waited longest). Each card explains the situation, the options and what each leads to, Claude's recommendation and confidence, and whether the choice can be undone.
  - **Projects**: a tile per session, with its stage (Plan › Build › Test › Review › Ship), how long it has been idle, and its **Up next** tasks.
  - **Decided**: your decision record, as a chart and a timeline. If you change your mind, the new answer replaces the old one.
- **The session you watch from isn't one of the sessions.** A session that opens `/mc` before you've asked it for anything is only watching, so it stays off the board instead of taking a slot from real work. Once you give it work, it joins the board. `/mc watch` makes a terminal the watch tower for good: the board fills it, and it stays off the board.
- **Close finished sessions from the board.** The Done tray has Close for each session and Close all; a session that isn't finished closes from its details, after you confirm. It exits as if you typed `/exit`, so `claude --resume` can bring it back, and in Ghostty its tab closes too.
- **Live status.** Each session reports the moment it starts working, asks a question, hits a permission prompt or finishes. You see it within seconds, and get a notification.
- **Up next.** Queue tasks for a session; the next one starts the moment it finishes.
- **Fewer stops.** Sessions are asked to finish everything that doesn't depend on your answer first, ask all their questions at once, and phrase each one so it stands alone.
- **Conflict warnings** when two sessions change the same thing in incompatible ways, or one goes against a decision you made.
- **Account usage**: on a subscription, your 5-hour and weekly limits as bars, with when each resets. On a pay-per-use API key, what the open sessions have cost so far. Dollar figures are hidden on a subscription, since it isn't billed per use.

## What it reads, what it sends, what it never does

| | |
| --- | --- |
| **Reads** | Claude Code's own session list (`~/.claude/sessions/*.json`) and the end of each session's transcript (`~/.claude/projects/*/<session>.jsonl`). Nothing else on disk. |
| **Sends** | The recent part of each session's transcript to **your own Claude model**, through Claude Code's own connection, to summarize it. This uses your account or provider, like any other Claude Code request. |
| **Runs** | `ps` (or `tasklist` on Windows) to see which sessions are still running, and `osascript` (macOS) or `notify-send` (Linux) to show notifications. |
| **Stores** | Summaries, your decision log and queued tasks, as plain JSON in the plugin's local storage on your machine. |
| **Never** | Makes network calls of its own, collects telemetry, reads files outside the paths above, or acts on a question that can't be undone without you. |

Two features act for you, and both are clearly labeled:

- **Answers and queued tasks** you choose are sent into the session you chose them for.
- **Go ahead after N minutes** is **off by default**. When you turn it on, a question that's easy to undo and goes unanswered proceeds with the session's own recommendation, and is logged as provisional so you can reverse it. Choices that can't be undone always wait. The session is also told never to go ahead on anything touching production, deleting data, money, credentials or publishing.

How it resists prompt injection (text in a web page or file trying to use it to reach other sessions) is in [SECURITY.md](SECURITY.md).

## Settings

Change these with `/config` → Mission Control:

| Setting | Default | What it does |
| --- | --- | --- |
| `notifications` | on | A system notification when a session starts waiting, or a conflict appears |
| `remindAfterMinutes` | 15 | Remind you about a session still waiting this long; 0 turns it off |
| `bandHotkeys` | on | Answer the top question with 1-4 from the line above your prompt |
| `autoProceedMinutes` | 0 (off) | Minutes before a reversible question goes ahead with the recommendation |
| `shareContext` | on | Tell each session what other sessions in the same project are changing, and your decisions there |
| `askFormat` | on | Ask sessions to phrase questions so they stand alone |
| `detectConflicts` | on | Look for conflicts between sessions |
| `summaryModel` | `haiku` | The model that summarizes sessions |
| `conflictModel` | `sonnet` | The model that looks for conflicts |

## FAQ

**Does it use my Claude usage?**
Yes, a little. Each session sends one short summary request to `summaryModel` (Haiku by default) when it finishes a turn. A conflict check runs on `conflictModel` at most every 5 minutes, and only when something changed. Both count toward your usage like any other request.

**Does any of my data leave my machine?**
Only the summary requests above, which go to the same Claude model provider your sessions already use. Mission Control has no server, no account and no telemetry.

**Which sessions can it see?**
Every Claude Code session running on this machine: terminals, the VS Code extension, and the desktop app. Not sessions on other computers or in the cloud.

**Can it answer every question?**
It answers questions Claude asks in plain text. When a session shows a question or permission prompt in its own interface, only that session can answer it; the card tells you which terminal it's in.

**Does it change my settings?**
No. You change its settings yourself with `/config`.

**I use Bedrock, Vertex or a gateway.**
Set `summaryModel` and `conflictModel` to model names your provider accepts. If a model can't be used, the board says so.

**How do I turn parts of it off?**
Each feature has a setting above. To remove it entirely, uninstall it.

## How it works

Each session reports on itself the moment its state changes, into local storage that all sessions share. Each session reads everyone's reports every 3 seconds, which only touches local files. When a turn ends, that session summarizes itself. A slower refresh, run by one session at a time, checks for conflicts and covers any session started before you installed the plugin.

<details>
<summary>Code layout</summary>

| File | What it does |
| --- | --- |
| `hooks/register.tsx` | Connects the plugin to Claude Code's events |
| `hooks/live.ts` | Each session reporting its own status as it changes |
| `hooks/sessions.ts` | Finds running sessions and reads their transcripts |
| `hooks/summarize.ts` | The two model calls: describe a session, look for conflicts |
| `hooks/sync.ts` | The shared board, the slower refresh, and the leader lease |
| `hooks/actions.ts`, `hooks/messages.ts` | Sending answers, and the exact words sent |
| `hooks/queue.ts` | The Up next task list |
| `hooks/context.ts` | The note each session gets about related sessions |
| `hooks/notify.ts` | System notifications, with a sound for each kind of alert |
| `hooks/identity.ts` | Each session's name and color |
| `hooks/health.ts` | When a session looks stuck |
| `hooks/jump.ts` | Go to a session's Ghostty terminal, and name and mark its tab |
| `hooks/ghostty.ts` | Find a session's Ghostty terminal by its tty, ring its bell, and raise alerts from it |
| `hooks/ui.tsx`, `hooks/look.ts` | The line above the prompt, the board, the charts |
| `hooks/state.ts`, `hooks/util.ts` | Settings, shared keys, small helpers |

</details>

## Limits

- It reads Claude Code's own session files, which aren't a published interface. If a future Claude Code version changes them, the board shows nothing rather than something wrong, until the plugin is updated.
- Go to and tab names work in Ghostty (1.4 or later, on macOS). In other terminals a session is still told apart by its color and name under the prompt, but Go to can't bring its tab forward. The first Go to asks macOS to let Claude Code control Ghostty. A tab's name starts with ⚑ when its session needs you and ✓ when its work is finished; the `tabMarks` setting turns this off. A session's alerts come from its own terminal, so clicking one opens that tab (`notifyFromTerminal` turns this off).
- On a pay-per-use key, the cost on a card and the total under Account usage are Claude Code's own estimate; your bill is the final word. The usage limits are the last reading any session got with a reply, so with every session idle they can lag until one replies again (the board then says "as of" a time).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

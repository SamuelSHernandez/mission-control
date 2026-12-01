# Contributing

Thanks for helping. Mission Control is small on purpose: one hooks module, no dependencies, no build step.

## Run it from your copy

Point Claude Code at your folder by adding it to `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/your/mission-control" } }
```

Open sessions reload it when you save a file.

## Before you open a pull request

```
claude plugin validate .
claude plugin test .
```

Both must pass. Add a test for what you change. If it touches anything that reads transcripts, sends text into a session, or builds the context note, add or update a "red team" test that tries to abuse it (see [SECURITY.md](SECURITY.md)).

## What we look for

- **It shortens the wait between a session stopping and the person acting**, or keeps the board trustworthy. Features that only add information are a harder sell.
- **Quiet by default.** No new notification or prompt the person didn't ask for.
- **Plain words** in anything the person reads, and in messages sent to sessions.
- **One concern per file** in `hooks/` (the map is in the README).

## Reporting bugs

Use the bug report form. Include your Claude Code version, operating system, and where it went wrong (terminal, VS Code or the desktop app). Report security issues privately, as described in [SECURITY.md](SECURITY.md).

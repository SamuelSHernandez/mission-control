# Notes for AI agents working on this repo

- Validate and test after every change: `claude plugin validate .` and `claude plugin test .`. Both must pass.
- Code lives in `hooks/`, one concern per file; the map is in README.md under "Code layout".
- Engine rules that aren't obvious:
  - A function that takes the engine handle `$` and is called from another file must be a `function` declaration, not an arrow function.
  - Never put `$` in an object; pass it as its own argument.
  - State atoms are read and written only in `hooks/state.ts`, through `readBoard`, `updateBoard`, `readView` and `updateView`.
  - Background work (`void ...`) must end in `.catch(ignore)`.
- Text written by a model (summaries, questions, option labels) is untrusted. Anything that leaves the board, such as messages into sessions or the context note, goes through `oneLine` in `hooks/util.ts`, and must have a red-team test.
- Never add network calls, telemetry, or a step that acts on a one-way choice without the person.

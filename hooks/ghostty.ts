// Talking to Ghostty on macOS: finding a session's terminal by the tty its
// process runs on, and writing to that tty. The tty and any text go as
// arguments, never inside a script's text. Ghostty is only asked while it is
// running, so nothing here ever starts it.
import type { EngineInterface as Engine } from 'claude-code'
import { listSessions } from './sessions'

// Finds the Ghostty terminal on argv's tty and runs one act on it:
// "focus" selects its tab and brings its window forward; "name" sets its
// tab's title (argv's third item; empty clears it); "close" closes it;
// "find" only says it's there.
const SCRIPT = [
  'on run argv',
  '  set want to item 1 of argv',
  '  set act to item 2 of argv',
  '  if application "Ghostty" is not running then return "none"',
  '  tell application "Ghostty"',
  '    repeat with w in windows',
  '      repeat with t in tabs of w',
  '        repeat with term in terminals of t',
  '          if (tty of term) is want then',
  '            if act is "focus" then',
  '              select tab t',
  '              activate window w',
  '              focus term',
  '              activate',
  '            else if act is "close" then',
  '              close term',
  '            else if act is "name" then',
  '              set name override of t to (item 3 of argv)',
  '            end if',
  '            return "ok"',
  '          end if',
  '        end repeat',
  '      end repeat',
  '    end repeat',
  '  end tell',
  '  return "none"',
  'end run',
]

const SAFE_TTY = /^\/dev\/tty[A-Za-z0-9]+$/

/** The tty a process runs on (`/dev/ttys016`), or null when it has none or is gone. */
export async function ttyOfPid($: Engine, pid: number): Promise<string | null> {
  try {
    const r = await $.process.run(['ps', '-o', 'tty=', '-p', String(pid)])
    const name = r.stdout.trim()
    const tty = name && name !== '??' ? `/dev/${name}` : ''
    return r.exitCode === 0 && SAFE_TTY.test(tty) ? tty : null
  } catch {
    return null
  }
}

export async function ghostty($: Engine, args: string[]): Promise<boolean> {
  if ((await $.session.info()).platform !== 'macos') return false
  try {
    const r = await $.process.run(['osascript', ...SCRIPT.flatMap(l => ['-e', l]), ...args])
    return r.exitCode === 0 && r.stdout.trim() === 'ok'
  } catch {
    return false
  }
}

/** Rings the bell on a terminal: one BEL byte written to its tty, the path passed as an argument. */
export async function ringBell($: Engine, tty: string): Promise<void> {
  try {
    await $.process.run(['sh', '-c', 'printf \'\\a\' > "$1"', 'sh', tty])
  } catch {
    /* the terminal closed */
  }
}

/** The tty of a session's process, or null when it has none or is gone. */
export async function ttyOfSession($: Engine, sessionId: string): Promise<string | null> {
  const row = (await listSessions($)).find(s => s.id === sessionId)
  return row?.pid ? ttyOfPid($, row.pid) : null
}

// Control characters would end the escape code early or start another; ";"
// separates its fields.
const plain = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/;/g, ',').replace(/\s+/g, ' ').trim().slice(0, max)

/** The escape code that asks the terminal for a desktop notification: one title, one body, nothing else. */
export function escapeCode(title: string, body: string): string {
  return `\u001b]777;notify;${plain(title, 80)};${plain(body, 200)}\u0007`
}

/**
 * Raises a desktop notification from a session's own Ghostty terminal, so a
 * click on it opens that terminal. False when the session isn't in a Ghostty
 * terminal that can be found, so the caller can notify another way.
 */
export async function notifyFromTerminal($: Engine, sessionId: string, title: string, body: string): Promise<boolean> {
  const tty = await ttyOfSession($, sessionId)
  if (!tty || !(await ghostty($, [tty, 'find']))) return false
  const code = escapeCode(title, body)
  try {
    const r = await $.process.run(['sh', '-c', 'printf \'%s\' "$2" > "$1"', 'sh', tty, code])
    return r.exitCode === 0
  } catch {
    return false
  }
}

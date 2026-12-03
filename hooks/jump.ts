// Bringing a session's terminal to the front, and naming its tab, in Ghostty.
// A session is found by the tty its process runs on; the tty and the name go
// to AppleScript as arguments, never inside the script's text. Ghostty is only
// asked while it is running, so nothing here ever starts it.
import type { EngineInterface as Engine } from 'claude-code'
import { listSessions } from './sessions'
import { readBoard, rt } from './state'
import { labelOf } from './identity'

// Finds the Ghostty terminal on argv's tty and runs one of two acts on it:
// "focus" selects its tab and brings its window forward; "name" sets its
// tab's title (argv's third item; empty clears it).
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
  '            else',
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

async function ghostty($: Engine, args: string[]): Promise<boolean> {
  if ((await $.session.info()).platform !== 'macos') return false
  try {
    const r = await $.process.run(['osascript', ...SCRIPT.flatMap(l => ['-e', l]), ...args])
    return r.exitCode === 0 && r.stdout.trim() === 'ok'
  } catch {
    return false
  }
}

/** Brings a session's terminal to the front; false when it isn't a Ghostty terminal that can be found. */
export async function jumpTo($: Engine, sessionId: string): Promise<boolean> {
  const row = (await listSessions($)).find(s => s.id === sessionId)
  const tty = row?.pid ? await ttyOfPid($, row.pid) : null
  return tty ? ghostty($, [tty, 'focus']) : false
}

/**
 * Names this session's Ghostty tab after what it is doing (the tower, after
 * itself). Each new name is tried once, so a session outside Ghostty asks
 * nothing again until its name changes.
 */
export async function nameMyTab($: Engine): Promise<void> {
  if (!rt.settings.sessionLabel || !rt.me) return
  const b = await readBoard($)
  const name = rt.isTower ? '◆ Mission Control' : labelOf(b.projects.find(p => p.sessionId === rt.me), rt.myCwd).name
  if (!name || name === rt.tabName) return
  rt.tabName = name
  const me = (await listSessions($)).find(s => s.id === rt.me)
  const tty = me?.pid ? await ttyOfPid($, me.pid) : null
  if (tty) await ghostty($, [tty, 'name', name.slice(0, 60)])
}

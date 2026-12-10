// Bringing a session's terminal to the front, and naming its tab, in Ghostty.
// A session is found by the tty its process runs on; the tty and the name go
// to AppleScript as arguments, never inside the script's text. Ghostty is only
// asked while it is running, so nothing here ever starts it.
import type { EngineInterface as Engine } from 'claude-code'
import { listSessions } from './sessions'
import { readBoard, rt } from './state'
import { labelOf } from './identity'
import { readSelf } from './live'
import type { Project } from '../types'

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

// What a tab's name starts with, so the tab bar shows which sessions want the
// person. Plain white symbols, never colors: color belongs to the project.
export const TAB_MARK: Partial<Record<Project['state'], string>> = { needs_you: '⚑', review: '✓', done: '✓' }

/** This session's state as the tab should show it: its own live report first, then the board. */
async function myState($: Engine): Promise<Project['state'] | null> {
  const me = await readSelf($, rt.me)
  if (me?.state === 'working') return 'working'
  if (me?.state === 'asking' || me?.state === 'permission') return 'needs_you'
  const b = await readBoard($)
  return (b.projects.find(p => p.sessionId === rt.me) ?? me?.project)?.state ?? null
}

/**
 * Names this session's Ghostty tab after what it is doing (the tower, after
 * itself), with a mark in front when it needs the person or is finished. Each
 * new name is tried once, so a session outside Ghostty asks nothing again
 * until its name changes. Gaining a mark rings the terminal bell, so Ghostty
 * adds its bell to the tab until the person opens it.
 */
export async function nameMyTab($: Engine): Promise<void> {
  if (!rt.settings.sessionLabel || !rt.me) return
  const b = await readBoard($)
  const label = rt.isTower ? '◆ Mission Control' : labelOf(b.projects.find(p => p.sessionId === rt.me), rt.myCwd).name
  if (!label) return
  const mark = rt.isTower || !rt.settings.tabMarks ? '' : TAB_MARK[(await myState($)) ?? 'working'] ?? ''
  const name = (mark ? `${mark} ${label}` : label).slice(0, 60)
  if (name === rt.tabName) return
  const first = !rt.tabName
  const rang = mark && mark !== rt.tabMark && !first
  rt.tabName = name
  rt.tabMark = mark
  const me = (await listSessions($)).find(s => s.id === rt.me)
  const tty = me?.pid ? await ttyOfPid($, me.pid) : null
  if (!tty) return
  await ghostty($, [tty, 'name', name])
  if (rang) await ringBell($, tty)
}

/** Rings the bell on a terminal: one BEL byte written to its tty, the path passed as an argument. */
async function ringBell($: Engine, tty: string): Promise<void> {
  try {
    await $.process.run(['sh', '-c', 'printf \'\\a\' > "$1"', 'sh', tty])
  } catch {
    /* the terminal closed */
  }
}

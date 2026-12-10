// Bringing a session's terminal to the front, and naming its tab, in Ghostty.
import type { EngineInterface as Engine } from 'claude-code'
import { readBoard, rt } from './state'
import { labelOf, markerOf } from './identity'
import { readSelf } from './live'
import { ghostty, ringBell, ttyOfSession } from './ghostty'
import type { Project } from '../types'

/** Brings a session's terminal to the front; false when it isn't a Ghostty terminal that can be found. */
export async function jumpTo($: Engine, sessionId: string): Promise<boolean> {
  const tty = await ttyOfSession($, sessionId)
  return tty ? ghostty($, [tty, 'focus']) : false
}

// What a tab's name starts with, so the tab bar shows which sessions want the
// person. Plain white symbols, never colors: color is the session's marker.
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
 * itself), behind its color marker, with a mark in front when it needs the person or is finished. Each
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
  const marker = rt.isTower ? '' : markerOf(rt.me)
  const name = [marker, mark, label].filter(Boolean).join(' ').slice(0, 60)
  if (name === rt.tabName) return
  const first = !rt.tabName
  const rang = mark && mark !== rt.tabMark && !first
  rt.tabName = name
  rt.tabMark = mark
  const tty = await ttyOfSession($, rt.me)
  if (!tty) return
  await ghostty($, [tty, 'name', name])
  if (rang) await ringBell($, tty)
}

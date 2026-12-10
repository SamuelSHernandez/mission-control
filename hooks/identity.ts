// Which session is which, at a glance: a name and a color, both worked out
// without the person doing anything. Every open session wears its own color,
// so terminals side by side never look alike; the name is what the session is
// doing (from its summary), with its repository beside it when it has one.
import type { EngineInterface as Engine } from 'claude-code'
import type { Project } from '../types'
import { rt } from './state'
import { hash } from './util'

// Each session's color and the emoji marker that shows it where text can't be
// colored (tab names, notifications): six colors as circles, then the same
// six as squares. Mid-tone, with dark text on them. Red and yellow are left
// out: the board uses them for "needs you". The hex values match the emoji.
export const MARKERS = ['🔵', '🟢', '🟣', '🟠', '🟤', '⚪', '🟦', '🟩', '🟪', '🟧', '🟫', '⬜'] as const
const HUES = ['#3d9bff', '#34c759', '#b45fe0', '#ff9a1f', '#a8825c', '#e5e5ea']
export const PALETTE = [...HUES, ...HUES] as const

const COLORS_KEY = 'colors:v3' // sessionId → palette index, for the sessions open now

/** The repository a folder belongs to (a worktree counts as its main checkout); '' for a home folder, which is no project. */
export function repoOf(cwd: string): string {
  const main = cwd.replace(/\\/g, '/').replace(/\/\.claude\/worktrees\/.*$/, '').replace(/\/+$/, '')
  if (/^(\/(Users|home)\/[^/]+|\/root|~)?$/.test(main)) return ''
  return main.split('/').filter(Boolean).at(-1) ?? ''
}

/** A session's color: the one it was given, else a stable pick until it gets one. */
export function colorOf(sessionId: string): string {
  const i = rt.colors[sessionId] ?? Number.parseInt(hash(sessionId), 36) % PALETTE.length
  return PALETTE[i % PALETTE.length] ?? HUES[0]!
}

/** A session's marker: the emoji of its color, circle or square. */
export function markerOf(sessionId: string): string {
  const i = rt.colors[sessionId] ?? Number.parseInt(hash(sessionId), 36) % PALETTE.length
  return MARKERS[i % MARKERS.length] ?? MARKERS[0]
}

/** What a session is called: its task once a summary names it, else its repository, else a plain word. */
export function labelOf(p: Project | undefined, cwd: string): { name: string; repo: string } {
  const repo = repoOf(cwd || p?.cwd || '')
  const task = p && p.project && p.project !== 'New session' ? p.project : ''
  return { name: task || repo || 'Session', repo: task && repo.toLowerCase() !== task.toLowerCase() ? repo : '' }
}

/**
 * Gives every open session its own color: one already given stays, a new one
 * takes the first color no open session wears. With `open` the full list of
 * open sessions, the colors of sessions that ended are freed for new ones.
 */
export async function assignColors($: Engine, ids: string[], open?: string[]): Promise<void> {
  const held = ((await $.store.get(COLORS_KEY)) ?? {}) as Record<string, number>
  const keep = open ? new Set([...open, ...ids]) : null
  const map: Record<string, number> = {}
  for (const [k, v] of Object.entries(held)) if (Number.isInteger(v) && (!keep || keep.has(k))) map[k] = v
  let changed = Object.keys(map).length !== Object.keys(held).length
  for (const id of ids.filter(Boolean)) {
    if (id in map) continue
    const used = new Set(Object.values(map).map(v => v % PALETTE.length))
    const free = PALETTE.findIndex((_, i) => !used.has(i))
    map[id] = free >= 0 ? free : Object.keys(map).length % PALETTE.length
    changed = true
  }
  if (changed) await $.store.set(COLORS_KEY, map)
  rt.colors = map
}

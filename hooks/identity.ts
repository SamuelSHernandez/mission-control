// Which session is which, at a glance: a name and a color, both worked out
// without the person doing anything. Every open session wears its own color,
// so terminals side by side never look alike; the name is what the session is
// doing (from its summary), with its repository beside it when it has one.
import type { EngineInterface as Engine } from 'claude-code'
import type { Project } from '../types'
import { rt } from './state'
import { hash } from './util'

// Mid-tone hues that read on dark and light terminals, with dark text on them.
// Plain red and yellow are left out: the board uses them for "needs you".
export const PALETTE = [
  '#6cb6ff', '#3fc1a5', '#b392f0', '#f08fc0', '#f0a35e', '#9ccc65',
  '#4dd0e1', '#d4a373', '#ff8a80', '#90a4ae', '#7986cb', '#c5e478',
] as const

const COLORS_KEY = 'colors:v2' // sessionId → palette index, for the sessions open now

/** The repository a folder belongs to (a worktree counts as its main checkout); '' for a home folder, which is no project. */
export function repoOf(cwd: string): string {
  const main = cwd.replace(/\\/g, '/').replace(/\/\.claude\/worktrees\/.*$/, '').replace(/\/+$/, '')
  if (/^(\/(Users|home)\/[^/]+|\/root|~)?$/.test(main)) return ''
  return main.split('/').filter(Boolean).at(-1) ?? ''
}

/** A session's color: the one it was given, else a stable pick until it gets one. */
export function colorOf(sessionId: string): string {
  const i = rt.colors[sessionId] ?? Number.parseInt(hash(sessionId), 36) % PALETTE.length
  return PALETTE[i % PALETTE.length] ?? PALETTE[0]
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

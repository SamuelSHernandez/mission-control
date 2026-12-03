// Which work a session is, at a glance: a name and a color, both worked out
// without the person doing anything. The color belongs to the repository, so
// every session in it (worktrees too) wears the same one; the name adds what
// the session is doing, from its summary.
import type { EngineInterface as Engine } from 'claude-code'
import type { Project } from '../types'
import { rt } from './state'
import { hash } from './util'

// Mid-tone hues that read on dark and light terminals, with dark text on them.
// Plain red and yellow are left out: the board uses them for "needs you".
export const PALETTE = ['#6cb6ff', '#3fc1a5', '#b392f0', '#f08fc0', '#f0a35e', '#9ccc65', '#4dd0e1', '#d4a373', '#ff8a80', '#90a4ae'] as const

const COLORS_KEY = 'colors:v1'

/** The repository a folder belongs to: a worktree under `.claude/worktrees` counts as its main checkout. */
export function repoOf(cwd: string): string {
  const main = cwd.replace(/\\/g, '/').replace(/\/\.claude\/worktrees\/.*$/, '').replace(/\/+$/, '')
  return main.split('/').filter(Boolean).at(-1) ?? ''
}

/** The repository's color: the one it was given, else a stable pick until it gets one. */
export function colorOf(repo: string): string {
  const i = rt.colors[repo] ?? Number.parseInt(hash(repo), 36) % PALETTE.length
  return PALETTE[i % PALETTE.length] ?? PALETTE[0]
}

/** A session's label: its repository (from its own folder when it knows it), then what it is doing once a summary has named that. */
export function labelOf(p: Project | undefined, cwd: string): { repo: string; task: string } {
  const repo = repoOf(cwd || p?.cwd || '')
  const task = p && p.project !== 'New session' && p.project.toLowerCase() !== repo.toLowerCase() ? p.project : ''
  return { repo, task }
}

/**
 * Gives each repository not yet colored the first color no other one has, and
 * keeps the choice across sessions so a repository's color never changes.
 */
export async function assignColors($: Engine, cwds: string[]): Promise<void> {
  const held = ((await $.store.get(COLORS_KEY)) ?? {}) as Record<string, number>
  const map: Record<string, number> = {}
  for (const [k, v] of Object.entries(held)) if (typeof v === 'number' && Number.isInteger(v)) map[k] = v
  let changed = false
  for (const repo of new Set(cwds.map(repoOf).filter(Boolean))) {
    if (repo in map) continue
    const used = new Set(Object.values(map).map(v => v % PALETTE.length))
    const free = PALETTE.findIndex((_, i) => !used.has(i))
    map[repo] = free >= 0 ? free : Object.keys(map).length % PALETTE.length
    changed = true
  }
  if (changed) await $.store.set(COLORS_KEY, map)
  rt.colors = map
}

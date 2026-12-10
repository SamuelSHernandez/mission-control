import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, PluginOptions } from 'claude-code'
import type { Board, Conflict, Decision, Project, View } from '../types'

// Settings, shared state and the keys of what sessions share in $.store.
export const PANE = 'mission-control'
export const PINS_KEY = 'pins:v1' // sessions the person pinned on the board
export const TOWERS_KEY = 'towers:v1' // sessions run as the watch tower, kept off the board
export const TITLE = 'Mission Control'
export const APP_SESSIONS = 'ccd_session_mgmt' // the desktop app's session tools; absent elsewhere
export const SYNC_EVERY_MS = 90_000
export const RESUMMARIZE_AFTER_MS = 3 * 60_000 // a session that keeps changing is re-read at most this often
export const CONFLICT_CHECK_EVERY_MS = 5 * 60_000
export const STALLED_AFTER_MS = 24 * 60 * 60_000
export const FORGET_UNSEEN_AFTER_MS = 7 * 24 * 60 * 60_000
export const PHASES = ['Plan', 'Build', 'Test', 'Review', 'Ship']
export const MAX_DECISIONS = 300

export type Settings = {
  notifications: boolean
  shareContext: boolean
  askFormat: boolean
  detectConflicts: boolean
  summaryModel: string
  conflictModel: string
  autoProceedMinutes: number
  remindAfterMinutes: number
  bandHotkeys: boolean
  sessionLabel: boolean
  tabMarks: boolean
  notifyFromTerminal: boolean
  sounds: boolean
}
export const readSettings = (o: PluginOptions): Settings => ({
  notifications: o.notifications !== false,
  shareContext: o.shareContext !== false,
  askFormat: o.askFormat !== false,
  detectConflicts: o.detectConflicts !== false,
  summaryModel: typeof o.summaryModel === 'string' && o.summaryModel.trim() ? o.summaryModel.trim() : 'haiku',
  conflictModel: typeof o.conflictModel === 'string' && o.conflictModel.trim() ? o.conflictModel.trim() : 'sonnet',
  autoProceedMinutes: minutes(o.autoProceedMinutes, 0),
  remindAfterMinutes: minutes(o.remindAfterMinutes, 15),
  bandHotkeys: o.bandHotkeys !== false,
  sessionLabel: o.sessionLabel !== false,
  tabMarks: o.tabMarks !== false,
  notifyFromTerminal: o.notifyFromTerminal !== false,
  sounds: o.sounds !== false,
})
const minutes = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 24 * 60) : fallback)

export const EMPTY_BOARD: Board = { projects: [], conflicts: [], decisions: [], syncedMs: null, syncing: false, error: null, queues: {}, idleSince: {}, activity: {}, pins: [], account: { limits: [], atMs: null } }
const board = atom({ plugin: 'mission-control', key: 'board' } as const, EMPTY_BOARD, { shape: 'board-7' })
const view = atom({ plugin: 'mission-control', key: 'view' } as const, { tab: 'decide', open: null, query: '', expanded: null, confirmClose: null } as View, {
  shape: 'view-4',
})

// Everything below is shared by every session that loads the mod, in $.store.
// One session at a time (the leader, holding a lease) reads the sessions and
// makes the model calls; the others only read what it stored.
export type CacheEntry = { fp: string; readMs: number; status: string; project: Project; decisions: Decision[] }
export type StoredBoard = { projects: Project[]; conflicts: Conflict[]; syncedMs: number | null; error: string | null }
export type Lease = { id: string; nonce: string; until: number }
export type Answered = Record<string, { q: string; atMs: number }> // sessionId → the ask the person answered
export type Resolved = { id: string; q: string; atMs: number }

export const CACHE_KEY = 'cache-v2'
export const DECISIONS_KEY = 'decisions-v1'
export const RESOLVED_KEY = 'resolved-conflicts-v2'
export const BOARD_KEY = 'board-v2'
export const LEADER_KEY = 'leader-v2'
export const REFRESH_KEY = 'refresh-request-v1'
export const ANSWERED_KEY = 'answered-v1'
export const META_KEY = 'meta-v1' // when conflicts were last checked, and on what
export const TRANSCRIPTS_KEY = 'transcript-paths-v1'
export const ACCOUNT_KEY = 'account-v1' // the account's usage limits, the newest reading any session heard

export const SELF_PREFIX = 'self-v1:' // + session id: what a session reports about itself
export const QUEUE_PREFIX = 'queue-v1:' // + session id: tasks to start when it finishes
export const CLOSE_PREFIX = 'close-v1:' // + session id: the person asked this session to close, from the board
export const CLOSE_WAIT_MS = 20_000 // how long the board waits for a session to exit before saying it didn't
export const OLD_WAIT_PREFIXES = ['waited-v1:', 'waits-v1:'] // logs of time spent waiting on the person, no longer kept; removed on sight
export const TICK_MS = 15_000 // claim the lease, refresh sessions that don't report themselves
export const ANSWER_HOLD_MS = 30 * 60_000 // after an answer, the same question stays off the board this long
export const READ_MS = 3_000 // read every session's own report
export const SELF_SUMMARY_MIN_MS = 5_000 // a session summarizes itself at most this often
export const LEASE_MS = 120_000
export const CLAIM_SETTLE_MS = 1_500

// What this session knows about itself and its own loop. One object, so
// every module reads and writes the same values.
export const rt = {
  settings: readSettings({}),
  me: '', // this session's id
  myCwd: '',
  syncing: false,
  lastSyncStartMs: 0,
  loadedFp: '', // what loadFromStore last copied into the view
  lastContextFp: '', // what the context note last told this session
  timers: [] as { cancel: () => void }[],
  colors: {} as Record<string, number>, // each repository's color (identity.ts)
  isTower: false, // this session runs as the watch tower (`/mc watch`, or `/mc` before any work)
  worked: false, // a turn of this session's own has started
  towerUntilWork: false, // it became the tower by opening /mc first; its first prompt puts it back on the board
  agents: new Set<string>(), // subagents running in this session now
  tabName: '', // what this session last named its terminal tab
  closing: false, // the board asked this session to close, and it ran /exit
  tabMark: '', // the status mark at the front of that name, '' for none
  seen: null as { atMs: number; states: Record<string, string>; stuck: string[] } | null, // the board as the person last saw it
}

// The engine only follows a state value back to its atom inside this file, so
// every read and write of the two goes through these.
export async function readBoard($: Engine): Promise<Board> {
  return read($, board)
}
export async function updateBoard($: Engine, fn: (b: Board) => Board): Promise<void> {
  await update($, board, fn)
}
export async function readView($: Engine): Promise<View> {
  return read($, view)
}
export async function updateView($: Engine, fn: (v: View) => View): Promise<void> {
  await update($, view, fn)
}

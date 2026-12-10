export type State = 'needs_you' | 'working' | 'review' | 'stalled' | 'done'

export type Option = { label: string; outcome: string }

/** A decision someone has to make, written so it reads on its own. */
export type Ask = {
  ctx: string
  q: string
  affects: string[]
  options: Option[]
  recommended: number
  reversible: boolean
  confidence: number
  /** True when the session is showing a prompt of its own (a question, a permission) that only it can answer. */
  answerInSession?: boolean
}

export type Project = {
  sessionId: string
  title: string
  project: string
  goal: string
  phase: number
  state: State
  next: string
  since: string[]
  touches: string[]
  ask: Ask | null
  lastActiveMs: number | null
  /** The session's folder, used to tell related sessions apart. */
  cwd: string
  /** Where its transcript is, and its size and time when last read. */
  transcript: string
  readFp: string
  /** Why the summary thinks the session is stuck (looping on one error, no progress); absent when it isn't. */
  stuck?: string
}

/** What a session is running and spending, as it reports itself. */
export type Activity = {
  /** Subagents running now. */
  agents: number
  /** Git worktrees of its repository, the main checkout left out. */
  worktrees: number
  /** What the session has cost so far, a client-side estimate in US dollars. */
  costUsd: number
  /** When it started working without a break, or null while it isn't working. */
  workingSinceMs: number | null
}

/** One of the account's usage limits, as the last reply from Anthropic reported it. */
export type Limit = {
  /** Which window: `five_hour`, `seven_day`, or a gateway's `spend_limit`. */
  kind: string
  /** How much of it is used, 0 to 100 (past 100 on an exceeded spend limit). */
  percentUsed: number
  /** When it resets, in ms; absent when not reported. */
  resetsMs?: number
}

/** The account's usage, the same for every session: the newest reading any session heard. */
export type Account = { limits: Limit[]; atMs: number | null }

export type Conflict = Ask & { id: string; sessionIds: string[]; kind: 'sessions' | 'decision' }

export type Decision = {
  id: string
  whenMs: number
  sessionIds: string[]
  project: string
  ctx: string
  q: string
  choice: string
  why: string
  reversible: boolean
  affects: string[]
  /** Made by Mission Control after no answer came in time; the person can still reverse it. */
  provisional?: boolean
  /** The earlier answer to the same question that this one replaced. */
  previous?: string
}

/** A task waiting to start in a session once it finishes what it's doing. */
export type Task = { id: string; text: string; addedMs: number }

export type Board = {
  projects: Project[]
  conflicts: Conflict[]
  decisions: Decision[]
  syncedMs: number | null
  syncing: boolean
  error: string | null
  /** Tasks queued per session id. */
  queues: Record<string, Task[]>
  /** When each non-working session stopped, by session id. */
  idleSince: Record<string, number>
  /** Each session's own report of what it runs and spends, by session id. */
  activity: Record<string, Activity>
  /** Sessions the person pinned to keep their full cards. */
  pins: string[]
  /** The account's usage limits, shared by every session. */
  account: Account
}

export type View = {
  tab: 'decide' | 'projects' | 'decided'
  open: string | null
  query: string
  expanded: string | null
  /** The session whose Close was pressed once on its details, waiting for the person to confirm. */
  confirmClose: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'mission-control': { board: Shaped<Board>; view: Shaped<View> }
  }
}

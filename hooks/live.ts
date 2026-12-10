// Each session reports on itself the moment something changes: a turn starts,
// Claude asks a question, a permission prompt appears, a turn ends. Nothing has
// to poll for it. Every session keeps its own key, so two sessions writing at
// once never overwrite each other.
import type { EngineInterface as Engine } from 'claude-code'
import type { Ask, Project } from '../types'
import { listSessions, readTranscript } from './sessions'
import type { SessionRow } from './sessions'
import { ACCOUNT_KEY, ANSWERED_KEY, DECISIONS_KEY, SELF_PREFIX, SELF_SUMMARY_MIN_MS, rt } from './state'
import { takeNext } from './queue'
import { honorClose } from './close'
import { autoProceedMessage } from './messages'
import { extract } from './summarize'
import { notify } from './notify'
import type { AlertKind } from './notify'
import { cut, dedupeDecisions, hash, oneLine, overlap, str, toDecisions, toLimits, wasAnswered, words } from './util'
import type { Account } from '../types'
import type { Answered } from './state'

export type SelfState = 'working' | 'idle' | 'asking' | 'permission'
export type SelfReport = {
  id: string
  state: SelfState
  atMs: number
  project: Project | null // the latest summary, made when a turn ended
  asking: Ask | null // a question Claude is asking right now
  permission: string // the tool waiting for approval, when state is 'permission'
  since: number // when the current state began
  reminded: boolean // a reminder for this wait went out
  autoProceeded: string // the question already answered by its default, so it happens once
  agents?: number // subagents running now
  worktrees?: number // git worktrees of its repository, the main checkout left out
  costUsd?: number // what the session has cost so far, a client-side estimate
}

const isWaiting = (r: SelfReport) => r.state === 'asking' || r.state === 'permission' || (r.state === 'idle' && !!r.project?.ask)

const keyOf = (id: string) => `${SELF_PREFIX}${id}`

export async function readSelf($: Engine, id: string): Promise<SelfReport | null> {
  const r = (await $.store.get(keyOf(id))) as SelfReport | undefined
  return r && typeof r === 'object' && r.id === id ? r : null
}

// Every session's own report, for the board.
export async function readAllSelf($: Engine): Promise<SelfReport[]> {
  const keys = (await $.store.keys()).filter(k => k.startsWith(SELF_PREFIX))
  const out: SelfReport[] = []
  for (const k of keys) {
    const r = await readSelf($, k.slice(SELF_PREFIX.length))
    if (r) out.push(r)
  }
  return out
}

export async function forgetSelf($: Engine, id: string): Promise<void> {
  await $.store.delete(keyOf(id))
}

// Writes this session's state; every session, this one included, sees it on
// its next read, within a few seconds.
export async function report($: Engine, patch: Partial<SelfReport>): Promise<void> {
  if (!rt.me) return
  const now = await $.clock.now()
  const prior = await readSelf($, rt.me)
  const next: SelfReport = {
    id: rt.me,
    state: 'idle',
    project: null,
    asking: null,
    permission: '',
    since: now,
    reminded: false,
    autoProceeded: '',
    ...prior,
    ...patch,
    atMs: now,
  }
  if (prior && prior.state !== next.state) {
    next.since = now
    next.reminded = false
  }
  await $.store.set(keyOf(rt.me), next)
  const becameWaiting = (next.state === 'asking' || next.state === 'permission') && prior?.state !== next.state
  if (becameWaiting) {
    const name = next.project?.project ?? 'A session'
    await notify($, `${name} needs you`, next.state === 'permission' ? `Approve ${next.permission}` : next.asking?.q ?? 'It has a question', 'needs', { sessionId: rt.me, name })
  }
}

// Claude's own multiple-choice question becomes a decision card as it is asked,
// with no model call: its options are already there.
export function askFromQuestionTool(input: unknown): Ask | null {
  const q = (input as { questions?: unknown })?.questions
  const first = Array.isArray(q) ? (q[0] as Record<string, unknown> | undefined) : undefined
  if (!first) return null
  const options = (Array.isArray(first.options) ? first.options : [])
    .map(o => (o ?? {}) as Record<string, unknown>)
    .map(o => ({ label: cut(str(o.label), 60), outcome: cut(str(o.description), 300) }))
    .filter(o => o.label)
    .slice(0, 4)
  const question = cut(str(first.question), 300)
  if (!question || !options.length) return null
  const rec = options.findIndex(o => /recommended/i.test(o.label))
  return {
    ctx: cut(str(first.header), 200),
    q: question,
    affects: [],
    options,
    recommended: rec >= 0 ? rec : 0,
    reversible: true,
    confidence: 2,
    answerInSession: true,
  }
}

// A permission prompt is answered in the session itself; the card says where.
export function askForPermission(tool: string): Ask {
  return {
    ctx: 'Claude is waiting for you to approve a tool in that session.',
    q: `Approve ${oneLine(tool, 60)}?`,
    affects: [],
    options: [],
    recommended: 0,
    reversible: true,
    confidence: 2,
    answerInSession: true,
  }
}

// When a turn ends, this session summarizes itself: what it's doing, and the
// decision it now needs. Only one at a time, and not more than every few seconds.
let summarizing = false
let lastSummaryMs = 0
export async function summarizeSelf($: Engine): Promise<void> {
  const now = await $.clock.now()
  if (summarizing || now - lastSummaryMs < SELF_SUMMARY_MIN_MS) return
  if (rt.isTower) return // the tower watches; there is nothing of its own to summarize
  summarizing = true
  lastSummaryMs = now
  try {
    const info = await $.session.info()
    const row: SessionRow = (await listSessions($)).find(s => s.id === rt.me) ?? {
      id: rt.me,
      title: rt.myCwd.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || 'This session',
      cwd: rt.myCwd,
      status: 'idle',
      hostSessionId: '',
      transcript: info.transcriptPath,
      meta: {},
      lastActiveMs: now,
      pid: null,
    }
    row.status = 'idle'
    const t = await readTranscript($, row.transcript ?? info.transcriptPath)
    if (!t.text.trim()) return
    const stored = toDecisions(await $.store.get(DECISIONS_KEY))
    const got = await extract($, row, t.text, now, stored.filter(d => d.sessionIds.includes(rt.me)).slice(-30))
    if ('error' in got) return
    // Same rule as everywhere: a decision counts only if the person's own words back it.
    const backed = words(t.personSaid)
    const fresh = got.entry.decisions.filter(d => overlap(words(d.choice), backed) >= 0.5)
    if (fresh.length) await $.store.set(DECISIONS_KEY, dedupeDecisions([...toDecisions(await $.store.get(DECISIONS_KEY)), ...fresh]))
    const project = { ...got.entry.project, lastActiveMs: now }
    // A turn that ended while the session was already working again keeps "working".
    const current = await readSelf($, rt.me)
    const state: SelfState = current?.state === 'working' ? 'working' : 'idle'
    const wasAsking = current?.project?.ask?.q
    const wasState = current?.project?.state
    await report($, { project, state, asking: current?.state === 'asking' ? current.asking : null })
    const about = { sessionId: rt.me, name: project.project }
    if (state === 'idle' && project.ask && project.ask.q !== wasAsking) await notify($, `${project.project} needs you`, project.ask.q, 'needs', about)
    else if (state === 'idle' && project.state !== wasState) {
      const alert = finishAlert(project)
      if (alert) await notify($, alert.title, alert.body, alert.kind, about)
    }
    if (project.stuck && project.stuck !== current?.project?.stuck) await notify($, `${project.project} looks stuck`, project.stuck, 'stuck', about)
  } catch {
    /* the next turn tries again */
  } finally {
    summarizing = false
  }
}

// What the person hears when a session's work changes hands back to them:
// ready to check, finished (its terminal can close), or stopped short.
export function finishAlert(p: Project): { title: string; body: string; kind: AlertKind } | null {
  if (p.state === 'review') return { title: `${p.project} is ready to check`, body: p.since[0] ?? p.next, kind: 'ready' }
  if (p.state === 'done') return { title: `${p.project} is done`, body: 'Nothing left to do. You can close its terminal.', kind: 'done' }
  if (p.state === 'stalled') return { title: `${p.project} stopped`, body: p.next || 'It stopped before finishing.', kind: 'stuck' }
  return null
}

// What the session runs and spends, measured when a turn ends: its
// repository's worktrees (local git, no network) and its cost so far.
export async function measureSelf($: Engine): Promise<void> {
  let worktrees = 0
  try {
    const r = await $.process.run(['git', '-C', rt.myCwd, 'worktree', 'list', '--porcelain'])
    if (r.exitCode === 0) worktrees = Math.max(0, r.stdout.split('\n').filter(l => l.startsWith('worktree ')).length - 1)
  } catch {
    /* not a repository, or no git */
  }
  const costUsd = (await $.session.usage().catch(() => null))?.cost?.usd ?? 0
  await report($, { worktrees, costUsd: Math.round(costUsd * 100) / 100 })
}

// The account's usage limits are the same in every session, so whichever
// session heard them last writes them for all. Off a subscription there are
// none, and nothing is written.
export async function recordLimits($: Engine, limits: unknown): Promise<void> {
  const clean = toLimits(limits)
  if (!clean.length) return
  await $.store.set(ACCOUNT_KEY, { limits: clean, atMs: await $.clock.now() } satisfies Account)
}

// The board's view of a session that reports on itself.
export function projectFrom(r: SelfReport, fallback: Project | undefined): Project {
  const base: Project = r.project ??
    fallback ?? {
      sessionId: r.id,
      title: 'Session',
      project: 'New session',
      goal: '',
      phase: 0,
      state: 'working',
      next: 'Starting',
      since: [],
      touches: [],
      ask: null,
      lastActiveMs: r.atMs,
      cwd: '',
      transcript: '',
      readFp: '',
    }
  if (r.state === 'working') return { ...base, state: 'working', ask: null, lastActiveMs: r.atMs }
  if (r.state === 'asking' && r.asking) return { ...base, state: 'needs_you', ask: r.asking, lastActiveMs: r.atMs }
  if (r.state === 'permission') return { ...base, state: 'needs_you', ask: askForPermission(r.permission), lastActiveMs: r.atMs }
  return base
}

// What a session checks about itself every few seconds, so nothing waits on a
// slower loop: a reminder when it has waited too long, going ahead with a
// reversible recommendation when allowed, and starting the next queued task.
// One check at a time: the timer, a refresh and a turn ending can all ask for
// one, and two running together would both send the same reminder or go-ahead.
let checking = false
export async function selfCheck($: Engine): Promise<void> {
  if (!rt.me || summarizing || checking) return
  checking = true
  try {
    await honorClose($)
    await checkSelf($)
  } finally {
    checking = false
  }
}

async function checkSelf($: Engine): Promise<void> {
  const me = await readSelf($, rt.me)
  if (!me) return
  const now = await $.clock.now()
  const waitedMs = now - (me.since ?? me.atMs)
  const answered = ((await $.store.get(ANSWERED_KEY)) ?? {}) as Answered
  const raw = me.state === 'asking' ? me.asking : me.project?.ask ?? null
  // An answer the person already gave counts, even if this session's summary
  // still shows the question: no reminder about it, and never go ahead on it.
  const ask = raw && wasAnswered(answered, rt.me, raw.q, now) ? null : raw

  const remindMs = rt.settings.remindAfterMinutes * 60_000
  if (isWaiting(me) && (ask || me.state === 'permission') && remindMs > 0 && !me.reminded && waitedMs >= remindMs) {
    await report($, { reminded: true })
    const name = me.project?.project ?? 'A session'
    await notify($, `Still waiting · ${name}`, `Still waiting · ${me.state === 'permission' ? `Approve ${me.permission}` : ask?.q ?? 'It needs you'}`, 'needs', { sessionId: rt.me, name })
  }

  const autoMs = rt.settings.autoProceedMinutes * 60_000
  const pick = ask?.options[ask.recommended]
  if (me.state === 'idle' && ask && pick && autoMs > 0 && waitedMs >= autoMs && ask.reversible && !ask.answerInSession && me.autoProceeded !== ask.q) {
    await report($, { autoProceeded: ask.q })
    const decisions = toDecisions(await $.store.get(DECISIONS_KEY))
    await $.store.set(DECISIONS_KEY, dedupeDecisions([...decisions, {
      id: hash(`${rt.me}|auto|${ask.q.toLowerCase()}`), whenMs: now, sessionIds: [rt.me], project: me.project?.project ?? '',
      ctx: ask.ctx, q: ask.q, choice: pick.label, why: `No answer after ${rt.settings.autoProceedMinutes} minutes; went with the recommendation.`,
      reversible: true, affects: ask.affects, provisional: true,
    }]))
    await $.prompt.submit({ text: autoProceedMessage(ask.q, pick.label, rt.settings.autoProceedMinutes) })
    return
  }

  const done = me.project && !me.project.ask && (me.project.state === 'done' || me.project.state === 'review')
  if (me.state === 'idle' && done) {
    const task = await takeNext($, rt.me)
    if (task) await $.prompt.submit({ text: task.text, asUser: true })
  }
}

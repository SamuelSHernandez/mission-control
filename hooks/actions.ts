import type { EngineInterface as Engine } from 'claude-code'
import type { Ask, Conflict, Decision, Project } from '../types'
import { listSessions, readTranscript } from './sessions'
import { PINS_KEY, TOWERS_KEY, ANSWERED_KEY, APP_SESSIONS, BOARD_KEY, DECISIONS_KEY, PANE, RESOLVED_KEY, TITLE, readBoard, rt, updateView } from './state'
import type { Answered, Resolved, StoredBoard } from './state'
import { getBoard, loadFromStore, tick } from './sync'
import { answerMessage, conflictMessage } from './messages'
import { dedupeDecisions, hash, toDecisions, wasAnswered } from './util'
import { stuckReason } from './health'

// Delivers to any local session over the peer channel; a desktop-app session
// that refuses peers is tried once more through the app's own tools.
export async function send($: Engine, sessionId: string, message: string): Promise<boolean> {
  try {
    const r = await $.session.send({ to: { sessionId }, text: message })
    if (r.isDelivered) return true
  } catch {
    /* fall through */
  }
  try {
    const host = (await listSessions($)).find(s => s.id === sessionId)?.hostSessionId
    if (!host) return false
    const r = await $.mcp.call(APP_SESSIONS, 'send_message', { session_id: host, message })
    return !r.isError
  } catch {
    return false
  }
}

// True when the session wrote nothing since its question was read, so an
// answer still applies. Otherwise the board refreshes and the person is told.
export async function stillWaiting($: Engine, p: Project): Promise<boolean> {
  if (!p.transcript || !p.readFp) return true
  try {
    const st = await $.fs.stat(p.transcript)
    if (`${st.size}:${st.mtimeMs}` === p.readFp) return true
  } catch {
    return true
  }
  $.ui.toast(`${p.project} has moved on since this was read. Refreshing; check the question again.`)
  void tick($, true)
  return false
}

// Everything an answer leaves behind, once the message got through: the
// decision in the log, the question marked answered so the next sync doesn't
// bring it back, and the board changed for every session.
async function settle($: Engine, d: Decision, answeredQ: string | null, change: (b: StoredBoard) => StoredBoard, toast: string): Promise<void> {
  await $.store.set(DECISIONS_KEY, dedupeDecisions([...toDecisions(await $.store.get(DECISIONS_KEY)), d]))
  if (answeredQ !== null) {
    const answered = ((await $.store.get(ANSWERED_KEY)) ?? {}) as Answered
    for (const id of d.sessionIds) answered[id] = { q: answeredQ, atMs: d.whenMs }
    await $.store.set(ANSWERED_KEY, answered)
  }
  await $.store.set(BOARD_KEY, change(await getBoard($)))
  await loadFromStore($, true)
  $.ui.toast(toast)
}

const decision = (id: string, whenMs: number, sessionIds: string[], project: string, a: Ask, label: string, why: string): Decision => ({
  id, whenMs, sessionIds, project, ctx: a.ctx, q: a.q, choice: label, why, reversible: a.reversible, affects: a.affects,
})

export async function answerProject($: Engine, p: Project, index: number): Promise<void> {
  const ask = p.ask
  const opt = ask?.options[index]
  if (!ask || !opt) return
  const answered = ((await $.store.get(ANSWERED_KEY)) ?? {}) as Answered
  if (wasAnswered(answered, p.sessionId, ask.q, await $.clock.now())) {
    $.ui.toast(`Already answered: ${p.project} has your choice.`)
    return
  }
  if (!(await stillWaiting($, p))) return
  if (!(await send($, p.sessionId, answerMessage(ask.q, opt.label)))) {
    $.ui.toast(`Couldn't reach "${p.title}". Answer it in the session instead.`)
    return
  }
  const id = hash(`${p.sessionId}|${ask.q.toLowerCase()}|${opt.label.toLowerCase()}`)
  await settle(
    $,
    decision(id, await $.clock.now(), [p.sessionId], p.project, ask, opt.label, opt.outcome),
    ask.q,
    b => ({ ...b, projects: b.projects.map(x => (x.sessionId === p.sessionId ? { ...x, state: 'working' as const, ask: null, next: `Working on: ${opt.label}` } : x)) }),
    `Sent "${opt.label}" to ${p.project}`,
  )
}

export async function answerConflict($: Engine, c: Conflict, index: number, projects: Project[]): Promise<void> {
  const opt = c.options[index]
  if (!opt) return
  const names = c.sessionIds.map(id => projects.find(p => p.sessionId === id)?.project ?? 'another session')
  let sent = 0
  for (const [i, id] of c.sessionIds.entries()) {
    if (await send($, id, conflictMessage(c.q, opt.label, names.filter((_, j) => j !== i)))) sent++
  }
  if (sent === 0) {
    $.ui.toast("Couldn't reach those sessions. Resolve it in them directly.")
    return
  }
  const now = await $.clock.now()
  const resolved = ((await $.store.get(RESOLVED_KEY)) ?? []) as Resolved[]
  await $.store.set(RESOLVED_KEY, [...resolved, { id: c.id, q: c.q, atMs: now }].slice(-200))
  await settle(
    $,
    decision(hash(`conflict|${c.id}|${opt.label.toLowerCase()}`), now, c.sessionIds, names.join(' ↔ '), c, opt.label, opt.outcome),
    null,
    b => ({ ...b, conflicts: b.conflicts.filter(x => x.id !== c.id) }),
    `Sent "${opt.label}" to ${sent} session${sent > 1 ? 's' : ''}`,
  )
}

// ---------------------------------------------------------------------------

/** Makes this session the watch tower: the board stays its whole window, and the session itself is left off it. */
export async function becomeTower($: Engine): Promise<void> {
  const towers = ((await $.store.get(TOWERS_KEY)) ?? []) as string[]
  if (!towers.includes(rt.me)) await $.store.set(TOWERS_KEY, [...towers, rt.me].slice(-20))
  rt.isTower = true
}
export async function forgetTower($: Engine, id: string): Promise<void> {
  const towers = ((await $.store.get(TOWERS_KEY)) ?? []) as string[]
  if (towers.includes(id)) await $.store.set(TOWERS_KEY, towers.filter(t => t !== id))
}

/**
 * Whether the person has asked this session for anything yet. A session that
 * opens /mc before that is there to watch: on the board it would take a slot
 * that belongs to real work. Typed slash commands don't count; neither does
 * anything that isn't the person's own words.
 */
export async function hasOwnWork($: Engine): Promise<boolean> {
  if (rt.worked) return true
  const path = (await $.session.info()).transcriptPath
  if (!path) return false
  try {
    return (await readTranscript($, path)).personSaid.trim() !== ''
  } catch {
    return false // no transcript yet: nothing was asked
  }
}

/** Pins a session to keep its full card while the rest go quiet, or unpins it. */
export async function togglePin($: Engine, sessionId: string): Promise<void> {
  const pins = ((await $.store.get(PINS_KEY)) ?? []) as string[]
  await $.store.set(PINS_KEY, pins.includes(sessionId) ? pins.filter(p => p !== sessionId) : [...pins, sessionId].slice(-12))
}

/** Remembers the board as the person sees it now, for "while you were away". */
export async function markSeen($: Engine): Promise<void> {
  const b = await readBoard($)
  const now = await $.clock.now()
  rt.seen = {
    atMs: now,
    states: Object.fromEntries(b.projects.map(p => [p.sessionId, p.state])),
    stuck: b.projects.filter(p => stuckReason(p, b.activity[p.sessionId], now)).map(p => p.sessionId),
  }
  await updateView($, v => ({ ...v })) // redraws without the summary
}

export async function openBoard($: Engine): Promise<void> {
  // Open where the work is: what's waiting, if anything is.
  const b = await readBoard($)
  const waiting = b.conflicts.length + b.projects.filter(p => p.ask && p.sessionId !== rt.me).length
  await updateView($, v => ({ ...v, open: null, tab: waiting ? 'decide' : v.tab === 'decide' ? 'projects' : v.tab }))
  if (!rt.seen) await markSeen($)
  // The board takes the whole window while the person is on it. Escape,
  // a dialog or a question for them returns it to its ordinary seat.
  await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true, placement: 'full' })
  void tick($, true)
}

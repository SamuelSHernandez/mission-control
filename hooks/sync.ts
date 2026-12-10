import type { EngineInterface as Engine } from 'claude-code'
import type { Conflict, Decision, Project } from '../types'
import { listSessions, readTranscript } from './sessions'
import { ACCOUNT_KEY, PINS_KEY, TOWERS_KEY, ANSWERED_KEY, BOARD_KEY, OLD_WAIT_PREFIXES, CACHE_KEY, CLAIM_SETTLE_MS, CONFLICT_CHECK_EVERY_MS, DECISIONS_KEY, LEADER_KEY, LEASE_MS, META_KEY, REFRESH_KEY, RESOLVED_KEY, RESUMMARIZE_AFTER_MS, SYNC_EVERY_MS, rt, updateBoard } from './state'
import type { Answered, CacheEntry, Lease, Resolved, StoredBoard } from './state'
import { forgetSelf, projectFrom, readAllSelf, selfCheck } from './live'
import type { SelfReport } from './live'
import { notify } from './notify'
import type { About } from './notify'
import { readAllQueues } from './queue'
import { detectConflicts, extract } from './summarize'
import { assignColors } from './identity'
import { nameMyTab } from './jump'
import { closingIds } from './close'
import { dedupeDecisions, hash, overlap, toAccount, toDecisions, wasAnswered, words } from './util'

export async function getBoard($: Engine): Promise<StoredBoard> {
  return ((await $.store.get(BOARD_KEY)) ?? { projects: [], conflicts: [], syncedMs: null, error: null }) as StoredBoard
}

// The store has no compare-and-set, so a claim is written, left to settle, and
// read back: of two sessions claiming at once, the later write wins and the
// other sees someone else's nonce.
export async function holdsLease($: Engine): Promise<boolean> {
  const lease = (await $.store.get(LEADER_KEY)) as Lease | undefined
  return !!lease && lease.id === rt.me && lease.until > (await $.clock.now())
}

export async function claimLease($: Engine): Promise<boolean> {
  const now = await $.clock.now()
  const lease = (await $.store.get(LEADER_KEY)) as Lease | undefined
  if (lease && lease.id === rt.me) {
    await $.store.set(LEADER_KEY, { ...lease, until: now + LEASE_MS } satisfies Lease)
    return true
  }
  if (lease && lease.until > now) return false
  const nonce = `${rt.me}:${now}:${Math.random().toString(36).slice(2)}`
  await $.store.set(LEADER_KEY, { id: rt.me, nonce, until: now + LEASE_MS } satisfies Lease)
  await $.clock.sleep(CLAIM_SETTLE_MS)
  return ((await $.store.get(LEADER_KEY)) as Lease | undefined)?.nonce === nonce
}

export async function sync($: Engine): Promise<void> {
  if (rt.syncing) return
  rt.syncing = true
  rt.lastSyncStartMs = await $.clock.now()
  await updateBoard($, b => ({ ...b, syncing: true }))
  let error: string | null = null
  try {
    const now = rt.lastSyncStartMs
    const sessions = await listSessions($)
    await forgetWaitLogs($)
    // Sessions that report on themselves need no reading; ones that ended are forgotten.
    const selves = await readAllSelf($)
    const live = new Set(sessions.map(s => s.id))
    for (const r of selves) if (!live.has(r.id)) await forgetSelf($, r.id)
    const selfReporting = new Set(selves.filter(r => live.has(r.id)).map(r => r.id))
    const cache = ((await $.store.get(CACHE_KEY)) ?? {}) as Record<string, CacheEntry>
    const storedDecisions = toDecisions(await $.store.get(DECISIONS_KEY))
    const next: Record<string, CacheEntry> = {}
    const fresh: Decision[] = []
    const errors: string[] = []

    for (const s of sessions) {
      if (!(await holdsLease($))) return // another session took over; it will finish the job
      if (!s.transcript || selfReporting.has(s.id)) continue
      try {
        const st = await $.fs.stat(s.transcript)
        const fp = `${st.size}:${st.mtimeMs}`
        const hit = cache[s.id]
        const changed = !hit || hit.fp !== fp
        const statusChanged = !hit || hit.status !== s.status
        // A session that keeps changing is re-read at most every few minutes,
        // unless its status flipped (it just started or stopped waiting).
        if (hit && (!changed || (!statusChanged && now - hit.readMs < RESUMMARIZE_AFTER_MS))) {
          next[s.id] = { ...hit, project: { ...hit.project, title: s.title, cwd: s.cwd } }
          continue
        }
        const t = await readTranscript($, s.transcript)
        if (t.lastMs !== null) s.lastActiveMs = t.lastMs
        if (!t.text.trim()) continue
        const known = storedDecisions.filter(d => d.sessionIds.includes(s.id)).slice(-30)
        const got = await extract($, s, t.text, now, known)
        if ('error' in got) {
          errors.push(got.error)
          if (hit) next[s.id] = hit
          continue
        }
        const backed = words(t.personSaid)
        got.entry.decisions = got.entry.decisions.filter(d => overlap(words(d.choice), backed) >= 0.5)
        got.entry.fp = fp
        got.entry.project.readFp = fp
        next[s.id] = got.entry
        fresh.push(...got.entry.decisions)
      } catch {
        const kept = cache[s.id]
        if (kept) next[s.id] = kept
      }
      await claimLease($) // renews: this session still holds it
    }
    if (!(await holdsLease($))) return
    await $.store.set(CACHE_KEY, next)
    if (Object.keys(next).length === 0) error = errors[0] ?? null

    // Merge with what was written meanwhile (answers given in other sessions).
    let decisions = toDecisions(await $.store.get(DECISIONS_KEY))
    if (fresh.length) {
      decisions = dedupeDecisions([...decisions, ...fresh])
      await $.store.set(DECISIONS_KEY, decisions)
    }

    // Drop asks the person already answered from the pane, until the session's
    // transcript shows something newer.
    const answered = ((await $.store.get(ANSWERED_KEY)) ?? {}) as Answered
    const projects = compose(Object.values(next).map(e => e.project), [], answered, now)

    // Conflicts: only when what sessions are changing moved on, and not too often.
    const resolved = ((await $.store.get(RESOLVED_KEY)) ?? []) as Resolved[]
    const resolvedIds = new Set(resolved.map(r => r.id))
    const meta = ((await $.store.get(META_KEY)) ?? {}) as { conflictsAt?: number; conflictsOn?: string }
    const prior = await getBoard($)
    let conflicts = prior.conflicts.filter(c => !resolvedIds.has(c.id) && c.sessionIds.some(id => live.has(id)))
    const everyone = compose(projects, selves.filter(r => live.has(r.id)), answered, now)
    const on = hash(JSON.stringify(everyone.map(p => [p.sessionId, p.goal, p.touches])) + decisions.length)
    if (rt.settings.detectConflicts && on !== meta.conflictsOn && now - (meta.conflictsAt ?? 0) >= CONFLICT_CHECK_EVERY_MS && everyone.length > 1) {
      const found = await detectConflicts($, everyone, decisions, conflicts, resolved)
      if (found) {
        conflicts = found.filter(c => !resolvedIds.has(c.id))
        await $.store.set(META_KEY, { conflictsAt: now, conflictsOn: on })
      }
    }
    if (!rt.settings.detectConflicts) conflicts = []

    // Re-read right before writing, so a conflict resolved during this sync stays resolved.
    const resolvedNow = new Set((((await $.store.get(RESOLVED_KEY)) ?? []) as Resolved[]).map(r => r.id))
    conflicts = conflicts.filter(c => !resolvedNow.has(c.id))
    await $.store.set(BOARD_KEY, { projects, conflicts, syncedMs: now, error } satisfies StoredBoard)
    await notifyNew($, prior, projects, conflicts)
  } catch (err) {
    error = String((err as Error)?.message ?? err).slice(0, 200)
    const prior = await getBoard($)
    await $.store.set(BOARD_KEY, { ...prior, error } satisfies StoredBoard)
  } finally {
    rt.syncing = false
    await updateBoard($, b => ({ ...b, syncing: false }))
    await loadFromStore($, true)
  }
}

// The board every session draws: what the leader read, with each self-reporting
// session's own report in its place.
// A question the person answered stays off the board for a while, whichever
// way the session reports, so a summary that brings it back can't get it
// answered twice. The same question asked again much later shows as new.
export function compose(read: Project[], selves: SelfReport[], answered: Answered, now: number): Project[] {
  const byId = new Map(read.map(p => [p.sessionId, p]))
  for (const r of selves) byId.set(r.id, projectFrom(r, byId.get(r.id)))
  return [...byId.values()].map(p => (p.ask && wasAnswered(answered, p.sessionId, p.ask.q, now) ? { ...p, ask: null, state: 'working' as const } : p))
}


// One step of the shared loop, run by every session every 15 seconds.
export async function tick($: Engine, force = false): Promise<void> {
  try {
    const now = await $.clock.now()
    if (force) await $.store.set(REFRESH_KEY, now)
    if (!rt.syncing && (await claimLease($))) {
      const asked = Number((await $.store.get(REFRESH_KEY)) ?? 0)
      if (force || asked > rt.lastSyncStartMs || now - rt.lastSyncStartMs >= SYNC_EVERY_MS) await sync($)
    }
    await loadFromStore($)
    await selfCheck($)
    await nameMyTab($) // a summary may have renamed this session
  } catch {
    /* the next tick tries again */
  }
}

// Copies the shared board, and every session's own report, into this session's
// view. Cheap (local reads only), so it runs every few seconds.
export async function loadFromStore($: Engine, always = false): Promise<void> {
  const stored = await getBoard($)
  const selves = await readAllSelf($)
  const queues = await readAllQueues($)
  const answered = ((await $.store.get(ANSWERED_KEY)) ?? {}) as Answered
  const now = await $.clock.now()
  const decisions = toDecisions(await $.store.get(DECISIONS_KEY))
  const account = toAccount(await $.store.get(ACCOUNT_KEY))
  const idleSince = Object.fromEntries(selves.filter(r => r.state !== 'working').map(r => [r.id, r.since ?? r.atMs]))
  const pins = ((await $.store.get(PINS_KEY)) ?? []) as string[]
  // A session the person closed leaves the board at once, not when it has exited.
  const closing = await closingIds($, now)
  const fp = `${JSON.stringify((await $.store.get(TOWERS_KEY)) ?? [])}|${pins.join(',')}|${stored.syncedMs ?? 0}|${stored.error ?? ''}|${hash(JSON.stringify(stored.projects) + JSON.stringify(stored.conflicts) + JSON.stringify(selves) + JSON.stringify(queues) + JSON.stringify(answered))}|${decisions.length}|${decisions.at(-1)?.id ?? ''}|${JSON.stringify(account)}|${[...closing].join(',')}`
  if (!always && fp === rt.loadedFp) return
  rt.loadedFp = fp
  // A watch-tower session watches; it is not work, so it stays off the board.
  const towers = new Set(((await $.store.get(TOWERS_KEY)) ?? []) as string[])
  const projects = compose(Array.isArray(stored.projects) ? stored.projects : [], selves, answered, now).filter(p => !towers.has(p.sessionId) && !closing.has(p.sessionId))
  // Colors first, so the redraw the board's update brings already has them.
  const open = [rt.me, ...projects.map(p => p.sessionId)]
  await assignColors($, open, open)
  await updateBoard($, b => ({
    ...b,
    projects,
    conflicts: Array.isArray(stored.conflicts) ? stored.conflicts : [],
    decisions: dedupeDecisions(decisions),
    syncedMs: stored.syncedMs ?? null,
    error: stored.error ?? null,
    queues,
    idleSince,
    activity: Object.fromEntries(
      selves.map(r => [r.id, { agents: r.agents ?? 0, worktrees: r.worktrees ?? 0, costUsd: r.costUsd ?? 0, workingSinceMs: r.state === 'working' ? (r.since ?? r.atMs) : null }]),
    ),
    pins: pins.filter(id => projects.some(p => p.sessionId === id)),
    account,
  }))
}

// A notification for a session that doesn't report itself starting to wait,
// or a new conflict. Goes by the change in state, not the wording, so a
// reworded question doesn't notify twice.
export async function notifyNew($: Engine, prior: StoredBoard, projects: Project[], conflicts: Conflict[]): Promise<void> {
  const wasWaiting = new Set(prior.projects.filter(p => p.ask).map(p => p.sessionId))
  const wasConflict = new Set(prior.conflicts.map(c => c.id))
  const fresh = [
    ...projects.filter(p => p.ask && !wasWaiting.has(p.sessionId)).map(p => ({ title: `${p.project} needs you`, body: p.ask!.q, about: { sessionId: p.sessionId, name: p.project } as About | undefined })),
    ...conflicts.filter(c => !wasConflict.has(c.id)).map(c => ({ title: 'Conflict between sessions', body: c.q, about: undefined })),
  ]
  for (const n of fresh.slice(0, 3)) await notify($, n.title, n.body, 'needs', n.about)
}

// Earlier versions logged how long sessions waited on the person; the board
// no longer shows it, so the leader clears what's left.
export async function forgetWaitLogs($: Engine): Promise<void> {
  for (const k of await $.store.keys()) if (OLD_WAIT_PREFIXES.some(p => k.startsWith(p))) await $.store.delete(k)
}

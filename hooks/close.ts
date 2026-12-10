// Closing a session from the board. The board asks the session to exit as if
// the person typed /exit, so it ends cleanly and its transcript stays
// (`claude --resume` brings it back). Once it is gone, the board closes its
// Ghostty terminal. Only the person's press starts this, one session a press.
import type { EngineInterface as Engine } from 'claude-code'
import { CLOSE_PREFIX, CLOSE_WAIT_MS, REFRESH_KEY, rt } from './state'
import { listSessions } from './sessions'
import { ghostty, ttyOfSession } from './ghostty'

// `gone`: it exited; the mark stays until the board's next full refresh drops
// the session, so it doesn't reappear in between.
export type CloseRequest = { atMs: number; gone?: true }
const GONE_KEPT_MS = 10 * 60_000

const ignore = () => undefined

/** A close request still in time, or null. */
export async function closeRequestOf($: Engine, sessionId: string, now: number): Promise<CloseRequest | null> {
  const r = (await $.store.get(`${CLOSE_PREFIX}${sessionId}`)) as CloseRequest | undefined
  return r && typeof r.atMs === 'number' && now - r.atMs < (r.gone ? GONE_KEPT_MS : CLOSE_WAIT_MS) ? r : null
}

/** Ids of the sessions on their way out, so the board drops them at once. */
export async function closingIds($: Engine, now: number): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const k of await $.store.keys()) {
    if (!k.startsWith(CLOSE_PREFIX)) continue
    const id = k.slice(CLOSE_PREFIX.length)
    if (await closeRequestOf($, id, now)) ids.add(id)
    else await $.store.delete(k) // expired
  }
  return ids
}

/**
 * The board's side: asks one session to close, then closes its Ghostty
 * terminal once the session has exited. Resolves once the request is stored;
 * the rest goes on in the background and says so if the session didn't close.
 */
export async function requestClose($: Engine, sessionId: string, name: string): Promise<void> {
  if (!sessionId || sessionId === rt.me) return
  const tty = await ttyOfSession($, sessionId) // before it exits: its process holds the tty
  await $.store.set(`${CLOSE_PREFIX}${sessionId}`, { atMs: await $.clock.now() } satisfies CloseRequest)
  $.ui.toast(`Closing ${name}…`)
  void finishClose($, sessionId, name, tty).catch(ignore)
}

async function finishClose($: Engine, sessionId: string, name: string, tty: string | null): Promise<void> {
  let gone = false
  for (let tries = CLOSE_WAIT_MS / 1_000; !gone && tries > 0; tries--) {
    await $.clock.sleep(1_000)
    gone = !(await listSessions($)).some(s => s.id === sessionId)
  }
  if (!gone) {
    await $.store.delete(`${CLOSE_PREFIX}${sessionId}`)
    $.ui.toast(`${name} didn't close. Go to its terminal and type /exit.`)
    return
  }
  const now = await $.clock.now()
  await $.store.set(`${CLOSE_PREFIX}${sessionId}`, { atMs: now, gone: true } satisfies CloseRequest)
  await $.store.set(REFRESH_KEY, now) // the leader re-reads the sessions on its next tick
  // Only the shell is left in its terminal now. Started without a shell, the tab already closed.
  if (tty) await ghostty($, [tty, 'close'])
}

/**
 * The session's own side, checked every few seconds: when the board asked it
 * to close, it runs /exit, which waits for any turn to finish.
 */
export async function honorClose($: Engine): Promise<void> {
  if (!rt.me || rt.closing || rt.isTower) return
  const r = await closeRequestOf($, rt.me, await $.clock.now())
  if (!r || r.gone) return
  rt.closing = true
  await $.command.run({ command: 'exit' }).catch(ignore)
}

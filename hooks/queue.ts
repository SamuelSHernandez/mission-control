// "Up next": tasks the person lines up for a session, started the moment it
// finishes what it's doing, so a done session doesn't sit idle.
import type { EngineInterface as Engine } from 'claude-code'
import type { Task } from '../types'
import { QUEUE_PREFIX } from './state'
import { cut, hash } from './util'

const keyOf = (id: string) => `${QUEUE_PREFIX}${id}`

export async function readQueue($: Engine, sessionId: string): Promise<Task[]> {
  const q = await $.store.get(keyOf(sessionId))
  return Array.isArray(q) ? (q as Task[]).filter(t => t && typeof t.text === 'string' && typeof t.id === 'string') : []
}

// Every session's queue, for the board.
export async function readAllQueues($: Engine): Promise<Record<string, Task[]>> {
  const out: Record<string, Task[]> = {}
  for (const k of (await $.store.keys()).filter(k => k.startsWith(QUEUE_PREFIX))) {
    const id = k.slice(QUEUE_PREFIX.length)
    const q = await readQueue($, id)
    if (q.length) out[id] = q
  }
  return out
}

export async function addTask($: Engine, sessionId: string, text: string): Promise<void> {
  const clean = cut(text.trim(), 2000)
  if (!clean) return
  const now = await $.clock.now()
  const q = await readQueue($, sessionId)
  await $.store.set(keyOf(sessionId), [...q, { id: hash(`${sessionId}|${now}|${clean}`), text: clean, addedMs: now }].slice(-20))
}

export async function removeTask($: Engine, sessionId: string, taskId: string): Promise<void> {
  const q = await readQueue($, sessionId)
  const rest = q.filter(t => t.id !== taskId)
  if (rest.length) await $.store.set(keyOf(sessionId), rest)
  else await $.store.delete(keyOf(sessionId))
}

// Takes the first task off a session's queue, for that session to start.
export async function takeNext($: Engine, sessionId: string): Promise<Task | null> {
  const [first, ...rest] = await readQueue($, sessionId)
  if (!first) return null
  if (rest.length) await $.store.set(keyOf(sessionId), rest)
  else await $.store.delete(keyOf(sessionId))
  return first
}

export async function forgetQueue($: Engine, sessionId: string): Promise<void> {
  await $.store.delete(keyOf(sessionId))
}

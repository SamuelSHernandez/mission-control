import type { Account, Ask, Decision, Limit, Project } from '../types'
import { ANSWER_HOLD_MS, MAX_DECISIONS } from './state'
import type { Answered } from './state'

// Small, pure helpers: text, paths, parsing, and matching reworded text.
export const hash = (s: string): string => {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

export const parseJson = (raw: string): unknown => {
  const cleaned = raw.replace(/^```(?:json)?\s*/m, '').replace(/```\s*$/m, '').trim()
  const start = cleaned.search(/[[{]/)
  if (start < 0) return undefined
  try {
    return JSON.parse(cleaned.slice(start))
  } catch {
    const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'))
    try {
      return JSON.parse(cleaned.slice(start, end + 1))
    } catch {
      return undefined
    }
  }
}

export const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
export const strs = (v: unknown, max = 6): string[] => (Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, max) : [])
export const clamp = (n: unknown, lo: number, hi: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback
export const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)
// Model-written text that leaves the board (messages into sessions, the context
// block) goes out as one plain line: no line breaks to fake a new instruction,
// no angle brackets to open or close a tag.
export const oneLine = (s: string, n = 200) => cut(String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/g, ' ').replace(/\s+/g, ' ').trim(), n)
// A session id names a file: letters, digits, dashes and underscores only.
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
export const noReason = (why: string) => (/not (stated|given|mentioned)|no reason|unknown|n\/a/i.test(why) ? '' : why)

export const toAsk = (v: unknown): Ask | null => {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const options = Array.isArray(o.options)
    ? o.options
        .map(x => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {}))
        .map(x => ({ label: cut(str(x.label), 60), outcome: cut(str(x.outcome), 300) }))
        .filter(x => x.label)
        .slice(0, 4)
    : []
  const q = cut(str(o.q), 300)
  if (!q || options.length === 0) return null
  return {
    ctx: cut(str(o.ctx), 600),
    q,
    affects: strs(o.affects, 5),
    options,
    recommended: clamp(o.recommended, 0, options.length - 1, 0),
    reversible: o.reversible !== false,
    confidence: clamp(o.confidence, 1, 3, 2),
  }
}

// Decisions written by an older version may lack fields; the drawing assumes them.
export const toDecision = (v: unknown): Decision | null => {
  if (!v || typeof v !== 'object') return null
  const d = v as Record<string, unknown>
  const q = str(d.q)
  const choice = str(d.choice)
  if (!q || !choice) return null
  return {
    id: str(d.id) || hash(q + choice),
    whenMs: typeof d.whenMs === 'number' ? d.whenMs : 0,
    sessionIds: strs(d.sessionIds, 8),
    project: str(d.project),
    ctx: cut(str(d.ctx), 600),
    q: cut(q, 300),
    choice: cut(choice, 200),
    why: noReason(cut(str(d.why), 300)),
    reversible: d.reversible !== false,
    affects: strs(d.affects, 5),
    ...(d.provisional === true ? { provisional: true } : {}),
    ...(typeof d.previous === 'string' && d.previous ? { previous: cut(d.previous, 200) } : {}),
  }
}
export const toDecisions = (v: unknown): Decision[] => (Array.isArray(v) ? v.map(toDecision).filter((d): d is Decision => d !== null) : [])

export const ago = (ms: number | null, now: number): string => {
  if (ms === null) return ''
  const m = Math.max(0, Math.round((now - ms) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  return `${Math.floor(m / 1440)}d`
}

// A local calendar day, YYYY-MM-DD, for keys that collect a day's totals.
export const dayKey = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// "Today", "Yesterday", or a short date, for grouping a timeline by day.
export const dayLabel = (ms: number, now: number): string => {
  const day = (t: number) => Math.floor((t - new Date(t).getTimezoneOffset() * 60_000) / 86_400_000)
  const diff = day(now) - day(ms)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  try {
    return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}
export const timeLabel = (ms: number): string => {
  try {
    return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  } catch {
    return new Date(ms).toISOString().slice(11, 16)
  }
}

// Paths: the same code runs on macOS, Linux and Windows.
export const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
export const join = (...parts: string[]) => parts.map((p, i) => (i === 0 ? norm(p) : norm(p).replace(/^\/+/, ''))).join('/')
export const depth = (p: string) => norm(p).split('/').filter(Boolean).length

// Two sessions are related when one works inside the other's folder, as long as
// that folder is deeper than a home folder (so "~" does not relate everything).
export const related = (a: string, b: string): boolean => {
  const x = norm(a).toLowerCase()
  const y = norm(b).toLowerCase()
  if (!x || !y) return false
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  return depth(short) >= 3 && (long === short || long.startsWith(short + '/'))
}

// Projects waiting on the person, oldest first: one order for the band and the pane.
export const byWaiting = (a: Project, b: Project) => (a.lastActiveMs ?? Infinity) - (b.lastActiveMs ?? Infinity)

// The same decision gets reworded each time a transcript is re-read. Two
// entries for overlapping sessions whose question and choice share most of
// their words are one decision; the first one recorded is kept.
export const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}.]{3,}/gu) ?? [])
export const overlap = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0
  let n = 0
  for (const w of a) if (b.has(w)) n++
  return n / Math.min(a.size, b.size)
}
export function dedupeDecisions(list: Decision[]): Decision[] {
  const byId = new Map<string, Decision>()
  for (const d of list) if (!byId.has(d.id)) byId.set(d.id, d)
  const kept: { d: Decision; topic: Set<string>; q: Set<string>; c: Set<string> }[] = []
  for (const d of [...byId.values()].sort((a, b) => a.whenMs - b.whenMs)) {
    const topic = words(`${d.ctx} ${d.q}`)
    const q = words(d.q)
    const c = words(d.choice)
    const sameSession = (k: (typeof kept)[number]) => k.d.sessionIds.some(id => d.sessionIds.includes(id))
    // The same decision reworded: keep the first one recorded.
    const twin = kept.find(k => sameSession(k) && overlap(k.c, c) >= 0.6 && overlap(k.topic, topic) >= 0.35)
    if (twin) {
      if (!twin.d.why && d.why) twin.d = { ...twin.d, why: d.why }
      continue
    }
    // The same question answered differently later: the person changed their
    // mind, so the newer answer replaces the older and remembers it.
    const changed = kept.find(k => sameSession(k) && overlap(k.q, q) >= 0.7)
    if (changed) {
      Object.assign(changed, { d: { ...d, previous: changed.d.choice }, topic, q, c })
      continue
    }
    kept.push({ d, topic, q, c })
  }
  return kept.map(k => k.d).slice(-MAX_DECISIONS)
}

// True when the person answered this question in this session recently: it
// stays answered for a while however the session's summary brings it back.
export function wasAnswered(answered: Answered, sessionId: string, q: string, now: number): boolean {
  const a = answered[sessionId]
  return !!a && now - a.atMs <= ANSWER_HOLD_MS && overlap(words(a.q), words(q)) >= 0.6
}

// The account's usage limits, from the engine (resetsAt as ISO text) or from
// the store (resetsMs), kept only when every figure is sane.
export const toLimits = (v: unknown): Limit[] =>
  (Array.isArray(v) ? v : [])
    .map((x): Limit | null => {
      if (!x || typeof x !== 'object') return null
      const r = x as { kind?: unknown; percentUsed?: unknown; resetsAt?: unknown; resetsMs?: unknown }
      const kind = str(r.kind).replace(/[^a-z0-9_]/gi, '').slice(0, 40)
      const pct = Number(r.percentUsed)
      if (!kind || !Number.isFinite(pct)) return null
      const resetsMs = typeof r.resetsMs === 'number' ? r.resetsMs : typeof r.resetsAt === 'string' ? Date.parse(r.resetsAt) : NaN
      const limit: Limit = { kind, percentUsed: Math.round(Math.min(Math.max(pct, 0), 999) * 10) / 10 }
      if (Number.isFinite(resetsMs)) limit.resetsMs = resetsMs
      return limit
    })
    .filter((x): x is Limit => x !== null)
    .slice(0, 6)

export const toAccount = (v: unknown): Account => {
  const r = (v && typeof v === 'object' ? v : {}) as { limits?: unknown; atMs?: unknown }
  return { limits: toLimits(r.limits), atMs: typeof r.atMs === 'number' && Number.isFinite(r.atMs) ? r.atMs : null }
}

import type { EngineInterface as Engine } from 'claude-code'
import type { Decision } from '../types'
import { FORGET_UNSEEN_AFTER_MS, TRANSCRIPTS_KEY } from './state'
import { SAFE_ID, cut, join, norm, str } from './util'

// Every running Claude Code session on this machine (terminal, editor or app)
// keeps a small file in <config>/sessions/<pid>.json with its id, folder, name
// and live status, and its conversation in <config>/projects/<folder>/<id>.jsonl.
// These are the engine's own files and may change between versions; anything
// unexpected is skipped rather than shown wrong.
export type SessionRow = {
  id: string
  title: string
  cwd: string
  status: string
  hostSessionId: string
  transcript: string | null
  meta: Record<string, unknown>
  lastActiveMs: number | null
  /** The session's process, to find its terminal by; null when unknown. */
  pid: number | null
}

// The config folder is where this session's own transcript lives: <config>/projects/<folder>/<id>.jsonl.
export async function configRoot($: Engine): Promise<string | null> {
  const t = norm((await $.session.info()).transcriptPath ?? '')
  const i = t.lastIndexOf('/projects/')
  return i > 0 ? t.slice(0, i) : null
}

// Which process ids are still running, or null where that can't be told.
export async function alivePids($: Engine, pids: number[], platform: string | undefined): Promise<Set<number> | null> {
  if (!pids.length) return new Set()
  try {
    if (platform === 'windows') {
      const r = await $.process.run(['tasklist', '/FO', 'CSV', '/NH'])
      return new Set([...r.stdout.matchAll(/^"[^"]*","(\d+)"/gm)].map(m => Number(m[1])))
    }
    const r = await $.process.run(['ps', '-o', 'pid=', '-p', pids.join(',')])
    return new Set(r.stdout.split(/\s+/).filter(Boolean).map(Number))
  } catch {
    return null
  }
}

export async function listSessions($: Engine): Promise<SessionRow[]> {
  const root = await configRoot($)
  if (!root) throw new Error("Couldn't find Claude Code's config folder")
  const info = await $.session.info()
  let entries: { name: string; kind: string }[] = []
  try {
    entries = await $.fs.list(join(root, 'sessions'))
  } catch {
    return [] // no other sessions have ever registered
  }
  const rows: Record<string, unknown>[] = []
  for (const f of entries) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    try {
      const o = JSON.parse(await $.fs.read(join(root, 'sessions', f.name)))
      if (o && typeof o === 'object' && str(o.sessionId)) rows.push(o)
    } catch {
      /* a file mid-write; the next sync reads it */
    }
  }
  const now = await $.clock.now()
  const alive = await alivePids($, rows.map(r => r.pid).filter((p): p is number => typeof p === 'number'), info.platform)
  const known = ((await $.store.get(TRANSCRIPTS_KEY)) ?? {}) as Record<string, string>
  let projectDirs: string[] | null = null
  const out: SessionRow[] = []
  for (const r of rows) {
    const updated = typeof r.updatedAt === 'number' ? r.updatedAt : null
    if (alive ? typeof r.pid === 'number' && !alive.has(r.pid) : updated !== null && now - updated > FORGET_UNSEEN_AFTER_MS) continue
    const id = str(r.sessionId)
    if (!SAFE_ID.test(id)) continue
    const cwd = str(r.cwd)
    // Find the transcript: remembered, then the folder named after the session's
    // folder, then (once per sync) every project folder.
    const remembered = known[id]
    let transcript: string | null = remembered && (await $.fs.exists(remembered)) ? remembered : null
    if (!transcript && cwd) {
      const guess = join(root, 'projects', norm(cwd).replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
      if (await $.fs.exists(guess)) transcript = guess
    }
    if (!transcript) {
      projectDirs ??= (await $.fs.list(join(root, 'projects')).catch(() => [])).filter(d => d.kind === 'dir').map(d => d.name)
      for (const d of projectDirs) {
        const p = join(root, 'projects', d, `${id}.jsonl`)
        if (await $.fs.exists(p)) {
          transcript = p
          break
        }
      }
    }
    if (transcript) known[id] = transcript
    const where = norm(cwd).split('/').filter(Boolean).slice(-2).join('/') || cwd
    out.push({
      pid: typeof r.pid === 'number' ? r.pid : null,
      id,
      title: `${str(r.name) || 'Session'} (${r.entrypoint === 'cli' ? 'terminal' : str(r.entrypoint) || 'session'}, in ${where})`,
      cwd,
      status: str(r.status),
      hostSessionId: str(r.hostSessionId),
      transcript,
      meta: { name: r.name, status: r.status, entrypoint: r.entrypoint },
      lastActiveMs: updated,
    })
  }
  const live = new Set(out.map(s => s.id))
  await $.store.set(TRANSCRIPTS_KEY, Object.fromEntries(Object.entries(known).filter(([id]) => live.has(id))))
  return out
}

// The tail of a transcript as plain text a model can read.
// Only what the person typed can make a decision. Tool results, files, web
// pages and other sessions' messages can say "the user decided…" too, so a
// decision the summarizer reports is kept only when the person's own words
// back it: their message, or a short reply ("yes", "2") to the question just before it.
export const isPersonsOwn = (t: string) => !/^\s*(<cross-session-message|<system-reminder|<task-notification|Decision from Mission Control|Mission Control:)/i.test(t)

export async function readTranscript($: Engine, path: string): Promise<{ text: string; lastMs: number | null; personSaid: string }> {
  const st = await $.fs.stat(path)
  const length = Math.min(st.size, 400_000)
  const raw = await $.fs.read(path, { offset: st.size - length, length })
  const lines = raw.split('\n')
  if (st.size > length) lines.shift()
  const out: string[] = []
  const said: string[] = []
  let lastClaude = ''
  let lastMs: number | null = null
  const heard = (t: string) => {
    if (!isPersonsOwn(t)) return
    said.push(t)
    if (t.trim().length <= 40 && lastClaude) said.push(lastClaude) // "yes" / "the second one" confirms what was just asked
  }
  for (const line of lines) {
    let o: any
    try {
      o = JSON.parse(line)
    } catch {
      continue
    }
    if (!o || (o.type !== 'user' && o.type !== 'assistant') || o.isSidechain) continue
    const ts = Date.parse(o.timestamp)
    if (Number.isFinite(ts)) lastMs = ts
    const who = o.type === 'user' ? 'USER' : 'CLAUDE'
    const c = o.message?.content
    if (typeof c === 'string') {
      if (!c.startsWith('<local-command') && !c.startsWith('<command-')) {
        out.push(`${who}: ${cut(c, 1500)}`)
        if (who === 'USER') heard(c)
        else lastClaude = c
      }
      continue
    }
    if (!Array.isArray(c)) continue
    for (const b of c) {
      if (b?.type === 'text' && b.text) {
        out.push(`${who}: ${cut(String(b.text), who === 'USER' ? 1500 : 2000)}`)
        if (who === 'USER') heard(String(b.text))
        else lastClaude = String(b.text)
      }
      else if (b?.type === 'tool_use') {
        const big = /AskUserQuestion|wrap_up|ExitPlanMode/.test(String(b.name))
        out.push(`  [Claude used tool ${b.name}] ${cut(JSON.stringify(b.input ?? {}), big ? 2500 : 300)}`)
      } else if (b?.type === 'tool_result') {
        const t = Array.isArray(b.content) ? b.content.map((x: any) => x?.text ?? '').join(' ') : String(b.content ?? '')
        out.push(`  [tool result${b.is_error ? ', error' : ''}] ${cut(t.replace(/\s+/g, ' '), 200)}`)
      }
    }
  }
  // Mark where Claude's last reply starts: only a question in it can be waiting.
  // Earlier questions in the transcript were already answered.
  const lastUser = out.map(l => l.startsWith('USER:')).lastIndexOf(true)
  const lastReply = out.findIndex((l, i) => i > lastUser && (l.startsWith('CLAUDE:') || l.startsWith('  [Claude used tool')))
  if (lastReply >= 0) out.splice(lastReply, 0, "=== Claude's last reply starts here. Only a question in this last reply can be waiting on the user. ===")
  return { text: out.slice(-80).join('\n').slice(-24000), lastMs, personSaid: said.join('\n').slice(-40000) }
}

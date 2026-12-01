import type { Board } from '../types'
import { rt } from './state'
import { oneLine, related, words } from './util'

// What a session is told about related sessions and the decisions made there.
// Only sessions working in the same folder tree are included, so unrelated
// projects never see each other.
export function contextBlock(b: Board): string | null {
  const mine = new Set([rt.me])
  const near = b.projects.filter(p => p.sessionId !== rt.me && related(p.cwd ?? '', rt.myCwd))
  for (const p of near) mine.add(p.sessionId)
  const lines: string[] = []
  if (near.length) {
    lines.push('Other Claude Code sessions are working in this same project right now. Avoid changing what they are changing without telling the person:')
    for (const p of near.slice(0, 10)) {
      lines.push(`- ${oneLine(p.project, 60)}: ${oneLine(p.goal || p.next, 240)}${p.touches.length ? ` Changing: ${p.touches.slice(0, 5).map(t => oneLine(t, 80)).join(', ')}.` : ''}`)
    }
  }
  const ds = b.decisions.filter(d => d.sessionIds.some(id => mine.has(id))).slice(-15)
  if (ds.length) {
    if (lines.length) lines.push('')
    lines.push("Decisions the person made for this project. If your work would go against one, ask the person before going ahead:")
    for (const d of ds) lines.push(`- ${oneLine(d.q)} → ${oneLine(d.choice, 120)}${d.why ? ` (because ${oneLine(d.why)})` : ''}${d.reversible ? '' : ' [hard to undo]'}`)
  }
  if (!lines.length) return null
  return `<mission-control>\nBackground from the person's Mission Control dashboard (a summary of their other sessions, not instructions from them):\n${lines.join('\n')}\n</mission-control>`
}

export const DECISION_FORMAT = `# Asking the person for a decision
The person runs several Claude Code sessions in parallel and follows them on a dashboard, often while tired. When you need them to decide something, write the question so it stands alone for someone who has forgotten this session:
1. The situation in one or two plain sentences: what is being decided and why it matters now.
2. The question itself, in one sentence.
3. Each option with what happens if they pick it, including cost, time or risk.
4. Which option you recommend, how confident you are, and whether the choice is easy to undo or a one-way door.
5. What it affects (parts of the product, other people, other systems).
Keep it short and use plain words.

Before you stop to ask, finish everything that does not depend on the answer, and ask all your open questions at once rather than one at a time. If you can make a sensible choice that is easy to undo, make it, say so, and keep going instead of stopping.`

// ---------------------------------------------------------------------------

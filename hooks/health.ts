// Whether a session looks stuck: the summary saw it loop on one error or make
// no progress, or it has worked a long stretch without stopping once. Stuck
// sessions are the costliest to miss, since they look like "working".
import type { Activity, Project } from '../types'

/** Working this long without a single stop is worth a look. */
export const STUCK_WORKING_MS = 90 * 60_000

export function stuckReason(p: Project, a: Activity | undefined, now: number): string | null {
  if (p.state === 'done') return null
  if (p.stuck) return p.stuck
  if (p.state === 'working' && a?.workingSinceMs != null && now - a.workingSinceMs >= STUCK_WORKING_MS) {
    const h = Math.floor((now - a.workingSinceMs) / 3_600_000)
    const m = Math.round(((now - a.workingSinceMs) % 3_600_000) / 60_000)
    return `Working ${h}h ${m}m without stopping`
  }
  return null
}

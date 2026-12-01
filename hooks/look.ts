import type { Project, State } from '../types'
import { PHASES } from './state'
import { ago } from './util'

// How a project's state looks: labels, colors, and the progress ring.
export const STATE_LABEL: Record<State, string> = {
  needs_you: 'Needs you',
  working: 'Claude working',
  review: 'Ready for review',
  stalled: 'Stalled',
  done: 'Done',
}
export const STATE_THEME: Record<State, 'warning' | 'suggestion' | 'success' | 'inactive'> = {
  needs_you: 'warning',
  working: 'suggestion',
  review: 'success',
  stalled: 'inactive',
  done: 'success',
}
export const STATE_HEX: Record<State, [string, string]> = {
  needs_you: ['#b97a12', '#d6a24a'],
  working: ['#4c6fb8', '#8aa6d8'],
  review: ['#3a8a5c', '#74ad8a'],
  stalled: ['#8b939c', '#6b727a'],
  done: ['#3a8a5c', '#74ad8a'],
}
export const ORDER: Record<State, number> = { needs_you: 0, stalled: 1, review: 2, working: 3, done: 4 }

export function ringSvg(p: Project, hasConflict: boolean, now: number): string {
  const [light, dark] = STATE_HEX[p.state]
  const cx = 42, cy = 42, r = 35
  const pt = (a: number): [number, number] => [cx + r * Math.cos(((a - 90) * Math.PI) / 180), cy + r * Math.sin(((a - 90) * Math.PI) / 180)]
  const segs = PHASES.map((_, i) => {
    const [x1, y1] = pt(i * 72 + 4)
    const [x2, y2] = pt(i * 72 + 68)
    const cls = i < p.phase ? 'd' : i === p.phase ? 's' : 'f'
    return `<path class="${cls}" d="M${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}"/>`
  }).join('')
  const icon =
    p.state === 'needs_you'
      ? '<circle class="i" cx="42" cy="33" r="4.5"/><path class="i" d="M33 47c1.5-5 5-7.5 9-7.5s7.5 2.5 9 7.5"/>'
      : p.state === 'working'
        ? '<path class="ifill" d="M37 30v16l13-8z"/>'
        : p.state === 'stalled'
          ? '<path class="i" d="M38 30v16M46 30v16"/>'
          : '<path class="i" d="M34 38.5l5.5 5.5L51 32"/>'
  const sub = p.state === 'needs_you' || p.state === 'stalled' ? ago(p.lastActiveMs, now) : (PHASES[p.phase] ?? '').toLowerCase()
  const badge = hasConflict
    ? '<circle class="bb" cx="72" cy="12" r="10"/><path class="bi" d="M72 5.5 79 18H65z"/><path class="bl" d="M72 10v3.5M72 15.6v.2"/>'
    : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 84" width="84" height="84"><style>
path{fill:none}.d{stroke:#8a929b;stroke-width:7}.s{stroke:${light};stroke-width:7}.f{stroke:#d4d8dd;stroke-width:7}
.i{stroke:${light};stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;fill:none}.ifill{fill:${light}}
.t{font:500 10px -apple-system,system-ui,sans-serif;fill:#6b737c;text-anchor:middle}
.bb{fill:#fff;stroke:#c0473f;stroke-width:1.6}.bi{fill:#c0473f}.bl{stroke:#fff;stroke-width:1.8;stroke-linecap:round}
@media (prefers-color-scheme:dark){.s{stroke:${dark}}.f{stroke:#3a3f46}.d{stroke:#858c94}.i{stroke:${dark}}.ifill{fill:${dark}}.t{fill:#a0a7b0}.bb{fill:#17191c;stroke:#df7a70}.bi{fill:#df7a70}.bl{stroke:#17191c}}
</style>${segs}${icon}<text class="t" x="42" y="60">${sub}</text>${badge}</svg>`
}

// Decisions per project as horizontal bars: the one-way share drawn in the
// warning color, the rest in a quiet grey. Readable in light and dark.
export function decisionsChartSvg(rows: { project: string; total: number; oneWay: number }[]): string {
  const max = Math.max(1, ...rows.map(r => r.total))
  const rowH = 22, labelW = 150, barW = 220, w = labelW + barW + 40, h = rows.length * rowH + 4
  const esc = (t: string) => t.replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c)
  const bars = rows.map((r, i) => {
    const y = i * rowH + 4
    const full = Math.max(2, Math.round((r.total / max) * barW))
    const hard = r.oneWay ? Math.max(2, Math.round((r.oneWay / max) * barW)) : 0
    const name = r.project.length > 22 ? r.project.slice(0, 21) + '…' : r.project
    return `<text class="l" x="0" y="${y + 12}">${esc(name)}</text>` +
      `<rect class="b" x="${labelW}" y="${y + 3}" width="${full}" height="11" rx="2"/>` +
      (hard ? `<rect class="h" x="${labelW}" y="${y + 3}" width="${hard}" height="11" rx="2"/>` : '') +
      `<text class="n" x="${labelW + full + 6}" y="${y + 12}">${r.total}</text>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><style>
.l,.n{font:500 11px -apple-system,system-ui,sans-serif;fill:#4b535c}.n{fill:#7d858e}.b{fill:#c9ced4}.h{fill:#c0473f}
@media (prefers-color-scheme:dark){.l{fill:#c9ced4}.n{fill:#8b939c}.b{fill:#3a3f46}.h{fill:#df7a70}}
</style>${bars}</svg>`
}

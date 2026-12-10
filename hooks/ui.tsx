// The two drawings: the line above the prompt, and the board pane.
import type { EngineInterface as Engine, RenderElement, RenderInput, ThemeKey } from 'claude-code'
import type { Ask, Board, Conflict, Decision, Limit, Project, View } from '../types'
import { answerConflict, answerProject, markSeen, openBoard, send, togglePin } from './actions'
import { ORDER, STATE_LABEL, STATE_THEME, decisionsChartSvg, ringSvg } from './look'
import { PHASES, readBoard, readView, rt, updateView } from './state'
import { addTask, removeTask } from './queue'
import { loadFromStore, tick } from './sync'
import { requestClose } from './close'
import { byWaiting, dayLabel, timeLabel } from './util'
import { colorOf, labelOf, markerOf, repoOf } from './identity'
import { stuckReason } from './health'
import { jumpTo } from './jump'

// Something waiting on the person: a conflict, or one session's question.
type Item = { kind: 'conflict'; c: Conflict; waitMs: null } | { kind: 'ask'; p: Project; waitMs: number | null }

const conflictsFor = (b: Board, id: string) => b.conflicts.filter(c => c.sessionIds.includes(id))
const askItem = (p: Project, since?: number): Item => ({ kind: 'ask', p, waitMs: since ?? p.lastActiveMs })
const conflictItem = (c: Conflict): Item => ({ kind: 'conflict', c, waitMs: null })

// What to look at first is what costs most to leave: conflicts, then choices
// that can't be undone, then whatever has waited longest. Excluding this
// session's own is the band's choice: the person is already looking at it.
function queueOf(b: Board, excludeSelf: boolean): Item[] {
  const since = (p: Project) => b.idleSince[p.sessionId] ?? p.lastActiveMs ?? Infinity
  const asks = b.projects
    .filter(p => p.ask && !(excludeSelf && p.sessionId === rt.me))
    .sort((x, y) => Number(x.ask!.reversible) - Number(y.ask!.reversible) || since(x) - since(y))
  return [...b.conflicts.map(conflictItem), ...asks.map(p => askItem(p, b.idleSince[p.sessionId]))]
}
const minutes = (ms: number) => (ms < 60_000 ? '<1m' : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`)
const askOf = (it: Item): Ask => (it.kind === 'conflict' ? it.c : it.p.ask!)

// ---------------------------------------------------------------------------
// The band above the prompt
// ---------------------------------------------------------------------------

export async function renderBand($: Engine, e: RenderInput<'AbovePrompt'>, next: (e: RenderInput<'AbovePrompt'>) => Promise<RenderElement>) {
  if (e.props.hasSurvey) return next(e)
  const b = await readBoard($)
  if (b.projects.length === 0) return next(e)
  const { Box, Text, Button } = $.ui.resolve(e)
  const queue = queueOf(b, true)
  const top = queue[0]
  const others = b.projects.filter(p => p.sessionId !== rt.me)
  const working = others.filter(p => p.state === 'working').length
  const n = queue.length
  // Number keys answer the top question from here, unless this session is
  // itself waiting on the person: then a typed "1" is meant for it.
  const iAmWaiting = !!b.projects.find(p => p.sessionId === rt.me)?.ask
  const keys = top && rt.settings.bandHotkeys && !iAmWaiting && !askOf(top).answerInSession && askOf(top).options.length > 0
  const answer = (i: number) => (top!.kind === 'conflict' ? answerConflict($, top!.c, i, b.projects) : answerProject($, top!.p, i))
  return (
    <Box flexDirection="column">
    <Box flexDirection="row" gap={1}>
      {top ? (
        <Text wrap="truncate-end">
          <Text color={b.conflicts.length ? 'error' : 'warning'} bold>● {n} need{n === 1 ? 's' : ''} you</Text>
          {top.kind === 'conflict' ? (
            <Text dimColor> · ⚠ {top.c.q}</Text>
          ) : (
            <Text>
              <Text dimColor> · </Text>
              <Text color={colorOf(top.p.sessionId)} bold>{top.p.project}</Text>
              <Text dimColor>: {askOf(top).q}</Text>
            </Text>
          )}
        </Text>
      ) : (
        <Text dimColor wrap="truncate-end">✓ Nothing needs you · {others.length} other session{others.length === 1 ? '' : 's'}, {working} working</Text>
      )}
      <Button key="mc-open" label="/mc" dimColor={n === 0} onPress={() => openBoard($)} />
    </Box>
    {keys && (
      <Box flexDirection="row" gap={2} flexWrap="wrap">
        {askOf(top).options.map((o, i) => (
          <Button key={`band-${i}`} plain hotkey={String(i + 1)} label={o.label} onPress={() => answer(i)} />
        ))}
      </Box>
    )}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// The status line: which work this window is
// ---------------------------------------------------------------------------

// What the session is doing on its own color, then its repository, so windows
// side by side tell apart at a glance; the watch tower says it is the tower. A statusLine command of the person's
// own, and what other mods draw here, keep their rows under this one.
export async function renderStatusLine($: Engine, e: RenderInput<'StatusLine'>, next: (e: RenderInput<'StatusLine'>) => Promise<RenderElement>) {
  if (!rt.settings.sessionLabel) return next(e)
  const b = await readBoard($)
  const { Box, Text } = $.ui.resolve(e)
  // The watch tower is not one of the sessions: it says what it is.
  const line = rt.isTower ? (
    <Text wrap="truncate-end">
      <Text backgroundColor="#e6e6e6" color="#111111" bold> ◆ Mission Control </Text>
      <Text dimColor> watching {b.projects.length} session{b.projects.length === 1 ? '' : 's'}</Text>
    </Text>
  ) : (() => {
    const { name, repo } = labelOf(b.projects.find(p => p.sessionId === rt.me), rt.myCwd)
    return (
      <Text wrap="truncate-end">
        <Text>{markerOf(rt.me)} </Text>
        <Text backgroundColor={colorOf(rt.me)} color="#111111" bold> {name} </Text>
        {repo && <Text color={colorOf(rt.me)}> {repo}</Text>}
      </Text>
    )
  })()
  return (
    <Box flexDirection="column">
      {line}
      {await next(e)}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// The board pane
// ---------------------------------------------------------------------------

// What every piece of the pane draws with.
type Ui = {
  el: ReturnType<Engine['ui']['resolve']>
  svg: boolean // the terminal draws text in place of the ring
  b: Board
  v: View
  now: number
  queue: Item[]
}
// The engine handle ($) is passed on its own: the engine never lets it ride in an object.
async function setView($: Engine, patch: Partial<View>): Promise<void> {
  await updateView($, x => ({ ...x, ...patch }))
}
const nameOf = (ui: Ui, id: string) => ui.b.projects.find(p => p.sessionId === id)?.project ?? 'Another session'

export async function renderPane($: Engine, e: RenderInput<'Pane'>) {
  const b = await readBoard($)
  const ui: Ui = {
    el: $.ui.resolve(e),
    svg: e.surface !== 'terminal', // the terminal's table may still name Svg, so go by surface
    b,
    v: await readView($),
    now: await $.clock.now(),
    queue: queueOf(b, false),
  }
  const props = e.props as { bodyColumns?: number; placement?: string }
  if (props.placement === 'widget') return glance(ui)
  const open = ui.v.open ? b.projects.find(p => p.sessionId === ui.v.open) : undefined
  if (open) return detail($, ui, open)
  if (ui.v.tab === 'decided') return decisionsView($, ui)
  if (ui.v.tab === 'decide') return decideView($, ui)
  return projectsView($, ui, props.bodyColumns ?? e.viewport?.columns ?? 100)
}

function header($: Engine, ui: Ui) {
  const { Box, Text, Button } = ui.el
  const { b, v } = ui
  return (
    <Box flexDirection="column" gap="xs">
    <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
      <Box flexDirection="row" gap="xs">
        <Button key="tab-decide" label={`To decide (${ui.queue.length})`} variant={v.tab === 'decide' && !v.open ? 'primary' : 'secondary'} onPress={() => setView($, { tab: 'decide', open: null })} />
        <Button key="tab-projects" label="Projects" variant={v.tab === 'projects' && !v.open ? 'primary' : 'secondary'} onPress={() => setView($, { tab: 'projects', open: null })} />
        <Button key="tab-decided" label={`Decided (${b.decisions.length})`} variant={v.tab === 'decided' ? 'primary' : 'secondary'} onPress={() => setView($, { tab: 'decided', open: null })} />
      </Box>
      <Box flexDirection="row" gap="sm" alignItems="center">
        {b.syncing && <Text dimColor size="caption">updating…</Text>}
        <Button key="refresh" label="Refresh" dimColor onPress={() => tick($, true)} />
      </Box>
    </Box>
    {usageStrip(ui)}
    </Box>
  )
}

// The account's usage: a bar for each limit (the 5-hour and weekly windows on
// a subscription), when it resets, and what the open sessions cost so far.
const LIMIT_NAME: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'Weekly limit', spend_limit: 'Spend limit' }
const limitName = (kind: string) => LIMIT_NAME[kind] ?? `${kind.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())} limit`
const BAR_CELLS = 20

function resetLabel(l: Limit, now: number): string {
  if (l.resetsMs === undefined) return ''
  const left = l.resetsMs - now
  if (left <= 0) return 'reset since, new reading after the next reply'
  if (left < 24 * 3_600_000) return `resets in ${minutes(left)}`
  try {
    return `resets ${new Date(l.resetsMs).toLocaleDateString(undefined, { weekday: 'short' })} ${timeLabel(l.resetsMs)}`
  } catch {
    return `resets ${new Date(l.resetsMs).toISOString().slice(0, 10)}`
  }
}

// A subscription (it reports 5-hour or weekly limits) isn't billed per use, so
// a dollar figure there means nothing; on a pay-per-use key it is the bill.
const isSubscription = (b: Board) => b.account.limits.some(l => l.kind === 'five_hour' || l.kind === 'seven_day')

export function sessionsCostUsd(b: Board): number {
  if (isSubscription(b)) return 0
  return b.projects.reduce((t, p) => t + (b.activity[p.sessionId]?.costUsd ?? 0), 0)
}

function usageStrip(ui: Ui) {
  const { Box, Text } = ui.el
  const { limits, atMs } = ui.b.account
  const cost = sessionsCostUsd(ui.b)
  if (!limits.length && cost < 0.01) return null
  const stale = atMs !== null && ui.now - atMs > 30 * 60_000 ? ` · as of ${timeLabel(atMs)}` : ''
  return (
    <Box key="usage" flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
      <Text dimColor size="caption" weight="semibold">ACCOUNT USAGE{stale}</Text>
      {limits.map(l => {
        const reset = l.resetsMs !== undefined && l.resetsMs <= ui.now
        const filled = reset ? 0 : Math.min(BAR_CELLS, Math.round((l.percentUsed / 100) * BAR_CELLS))
        const tone = reset ? undefined : l.percentUsed >= 90 ? 'error' : l.percentUsed >= 75 ? 'warning' : 'claude'
        return (
          <Text key={`limit-${l.kind}`} wrap="truncate-end">
            <Text>{limitName(l.kind).padEnd(14)}</Text>
            <Text color={tone}>{'█'.repeat(filled)}</Text>
            <Text dimColor>{'░'.repeat(BAR_CELLS - filled)}</Text>
            <Text bold> {reset ? '—' : `${Math.round(l.percentUsed)}%`}</Text>
            <Text dimColor>  {resetLabel(l, ui.now)}</Text>
          </Text>
        )
      })}
      {cost >= 0.01 && (
        <Text dimColor size="caption">
          ~${cost.toFixed(2)} across {ui.b.projects.length} open session{ui.b.projects.length === 1 ? '' : 's'} so far (an estimate; your bill is the final word)
        </Text>
      )}
    </Box>
  )
}

function ring(ui: Ui, p: Project, size: number) {
  const { Text } = ui.el
  const conflicted = conflictsFor(ui.b, p.sessionId).length > 0
  if (!ui.svg || !('Svg' in ui.el)) {
    // Five cells: done, current (in the state's color), still ahead.
    return (
      <Text>
        {PHASES.map((_, i) => (
          <Text color={i === p.phase ? STATE_THEME[p.state] : undefined} dimColor={i > p.phase}>{i <= p.phase ? '■' : '□'}</Text>
        ))}
        {conflicted && <Text color="error"> ⚠</Text>}
      </Text>
    )
  }
  const { Svg } = ui.el
  return <Svg source={ringSvg(p, conflicted, ui.now)} alt={`${p.project}: ${STATE_LABEL[p.state]}, ${PHASES[p.phase]} stage (${p.phase + 1} of 5)`} width={size} height={size} />
}

function chips(ui: Ui, a: Ask) {
  const { Box, Text } = ui.el
  return (
    <Box flexDirection="row" gap="md" flexWrap="wrap">
      {a.reversible ? <Text dimColor size="footnote">↺ Reversible</Text> : <Text color="error" size="footnote" weight="medium">→| One-way</Text>}
      <Text dimColor size="footnote">{'▮'.repeat(a.confidence)}{'▯'.repeat(3 - a.confidence)} {['', 'Low', 'Medium', 'High'][a.confidence]} confidence</Text>
      {a.affects.length > 0 && <Text dimColor size="footnote">Affects: {a.affects.join(' · ')}</Text>}
    </Box>
  )
}

function askCard($: Engine, ui: Ui, item: Item, showMeta: boolean, hotkeys = false) {
  const { Box, Text, Button } = ui.el
  const isConflict = item.kind === 'conflict'
  const a = askOf(item)
  const who = item.kind === 'conflict' ? item.c.sessionIds.map(id => nameOf(ui, id)).join(' ↔ ') + (item.c.kind === 'decision' ? ' ↔ your decision' : '') : item.p.project
  const keyBase = item.kind === 'conflict' ? `c-${item.c.id}` : `a-${item.p.sessionId}`
  const pick = (i: number) => (item.kind === 'conflict' ? answerConflict($, item.c, i, ui.b.projects) : answerProject($, item.p, i))
  return (
    <Box flexDirection="column" gap="sm" borderStyle="round" borderColor={isConflict ? 'error' : 'warning'} padding={1}>
      <Box flexDirection="row" gap="md" flexWrap="wrap">
        <Text color={isConflict ? 'error' : 'warning'} weight="semibold" size="caption">{isConflict ? '⚠ CONFLICT' : '● NEXT DECISION'}</Text>
        <Text weight="semibold" size="caption" color={item.kind === 'ask' ? colorOf(item.p.sessionId) : undefined}>{who}</Text>
        {showMeta && (
          <Text dimColor size="caption">
            {item.waitMs !== null ? `waiting ${minutes(ui.now - item.waitMs)}` : ''}
          </Text>
        )}
      </Box>
      {a.ctx && <Text>{a.ctx}</Text>}
      <Text size="heading" weight="semibold">{a.q}</Text>
      {chips(ui, a)}
      {a.answerInSession && (
        <Text color="warning" size="footnote">That session is showing this prompt now. Answer it there: {item.kind === 'ask' ? item.p.title : 'see the session'}.</Text>
      )}
      <Box flexDirection="column" gap="xs">
        {a.options.map((o, i) => (
          <Box key={`${keyBase}-o${i}`} flexDirection="row" gap="sm" alignItems="center" borderStyle="round" borderDimColor paddingX={1}>
            <Box flexDirection="column" flexGrow={1} flexShrink={1}>
              <Text weight="semibold">
                {o.label}
                {i === a.recommended && <Text dimColor size="caption">  Claude recommends</Text>}
              </Text>
              {o.outcome && <Text dimColor size="footnote">{o.outcome}</Text>}
            </Box>
            {!a.answerInSession && <Button key={`${keyBase}-b${i}`} label={hotkeys ? `${i + 1} Choose` : 'Choose'} hotkey={hotkeys ? String(i + 1) : undefined} variant={i === a.recommended ? 'primary' : 'secondary'} onPress={() => pick(i)} />}
          </Box>
        ))}
      </Box>
    </Box>
  )
}

// One decision on the timeline: a marker (● one-way, ○ reversible), what was
// chosen, and its project. The situation, reason and what it affects open on click.
function decisionRow($: Engine, ui: Ui, d: Decision, isLast: boolean) {
  const { Box, Text, Button } = ui.el
  const open = ui.v.expanded === d.id
  return (
    <Box key={`d-${d.id}`} flexDirection="row" gap="sm">
      <Box flexDirection="column" alignItems="center" width={2}>
        <Text color={d.provisional ? 'warning' : d.reversible ? undefined : 'error'} dimColor={d.reversible && !d.provisional}>{d.provisional ? '◐' : d.reversible ? '○' : '●'}</Text>
        {!isLast && <Text dimColor>│</Text>}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Button key={`dx-${d.id}`} plain label={d.choice} onPress={() => setView($, { expanded: open ? null : d.id })} />
          <Text dimColor size="caption">{d.project} · {timeLabel(d.whenMs)}{d.provisional ? ' · went ahead on its own' : ''}{d.previous ? ' · changed' : ''}</Text>
        </Box>
        {open && (
          <Box flexDirection="column" gap="xs" paddingTop={1} paddingBottom={1}>
            <Text dimColor size="footnote">{d.q}</Text>
            {d.previous && <Text dimColor size="footnote">Changed from: <Text strikethrough>{d.previous}</Text></Text>}
            {d.ctx && <Text size="footnote">{d.ctx}</Text>}
            {d.why && <Text dimColor size="footnote">Because {d.why.charAt(0).toLowerCase() + d.why.slice(1)}</Text>}
            {d.affects.length > 0 && <Text dimColor size="caption">Affects {d.affects.join(', ')}</Text>}
          </Box>
        )}
      </Box>
    </Box>
  )
}

// Decisions per project: a chart where one can be drawn, text bars in a terminal.
function decisionsChart(ui: Ui, ds: Decision[]) {
  const { Box, Text } = ui.el
  const by = new Map<string, { project: string; total: number; oneWay: number }>()
  for (const d of ds) {
    const r = by.get(d.project || 'Other') ?? { project: d.project || 'Other', total: 0, oneWay: 0 }
    r.total++
    if (!d.reversible) r.oneWay++
    by.set(r.project, r)
  }
  const rows = [...by.values()].sort((a, b) => b.total - a.total).slice(0, 8)
  const oneWay = ds.filter(d => !d.reversible).length
  const summary = `${ds.length} decision${ds.length === 1 ? '' : 's'} · ${oneWay} one-way`
  if (ui.svg && 'Svg' in ui.el) {
    const { Svg } = ui.el
    return (
      <Box flexDirection="column" gap="xs">
        <Text dimColor size="caption">{summary}</Text>
        <Svg source={decisionsChartSvg(rows)} alt={`${summary}. ${rows.map(r => `${r.project}: ${r.total}`).join(', ')}`} />
      </Box>
    )
  }
  const max = Math.max(1, ...rows.map(r => r.total))
  const name = (t: string) => (t.length > 18 ? t.slice(0, 17) + '…' : t.padEnd(18))
  return (
    <Box flexDirection="column">
      <Text dimColor>{summary}</Text>
      {rows.map(r => {
        const len = Math.max(1, Math.round((r.total / max) * 20))
        const hard = r.oneWay ? Math.max(1, Math.round((r.oneWay / max) * 20)) : 0
        return (
          <Text>
            <Text dimColor>{name(r.project)} </Text>
            <Text color="error">{'█'.repeat(hard)}</Text>
            <Text dimColor>{'█'.repeat(len - hard)}</Text>
            <Text dimColor> {r.total}</Text>
          </Text>
        )
      })}
    </Box>
  )
}

// Each kind of section keeps one color wherever it shows, so the eye finds
// it before reading: what's happening now in the session's state color, the
// goal blue, decisions purple, progress green, what's queued orange.
type Tone = ThemeKey
const TONE = { goal: 'suggestion', decided: 'permission', progress: 'success', next: 'claude' } as const satisfies Record<string, Tone>

function section(ui: Ui, label: string, children: RenderElement | RenderElement[], tone?: Tone) {
  const { Box, Text } = ui.el
  return (
    <Box flexDirection="column" gap="xs">
      {tone ? (
        <Text size="caption" weight="semibold"><Text backgroundColor={tone} color="inverseText" bold> {label} </Text></Text>
      ) : (
        <Text dimColor size="caption" weight="semibold">{label}</Text>
      )}
      {children}
    </Box>
  )
}

// A minimized pane: just the count and the next question.
function glance(ui: Ui) {
  const { Box, Text } = ui.el
  const n = ui.queue.length
  return (
    <Box flexDirection="column" gap="xs" padding={1}>
      <Text weight="semibold" color={n ? 'warning' : 'success'}>{n ? `${n} waiting on you` : 'Nothing needs you'}</Text>
      {ui.queue[0] && <Text dimColor wrap="end" maxLines={2}>{askOf(ui.queue[0]).q}</Text>}
      {ui.b.account.limits.length > 0 && (
        <Text dimColor size="caption">{ui.b.account.limits.map(l => `${limitName(l.kind)} ${Math.round(l.percentUsed)}%`).join(' · ')}</Text>
      )}
    </Box>
  )
}

function detail($: Engine, ui: Ui, p: Project) {
  const { Box, Text, Button, Input } = ui.el
  const decided = ui.b.decisions.filter(d => d.sessionIds.includes(p.sessionId)).reverse().slice(0, 8)
  const items = [...conflictsFor(ui.b, p.sessionId).map(conflictItem), ...(p.ask ? [askItem(p)] : [])]
  return (
    <Box flexDirection="column" gap="md" padding={1}>
      {header($, ui)}
      <Button key="back" label="‹ All projects" dimColor onPress={() => setView($, { open: null })} />
      <Box flexDirection="row" gap="md" alignItems="center">
        {ring(ui, p, 72)}
        <Box flexDirection="column" flexShrink={1}>
          <Text size="title" weight="semibold"><Text backgroundColor={colorOf(p.sessionId)} color="#111111" bold> {p.project} </Text></Text>
          <Text color={STATE_THEME[p.state]} weight="medium">● {STATE_LABEL[p.state]}</Text>
          <Text dimColor size="caption">{repoOf(p.cwd) || 'home folder'} · {p.title}</Text>
          {activityLine(ui.b, p) && <Text color="claude" size="caption">⑂ {activityLine(ui.b, p)}</Text>}
        </Box>
        <Box flexDirection="column" gap="xs">
          <Button key={`go-d-${p.sessionId}`} label="Go to its terminal" onPress={() => goTo($, p)} />
          {p.state === 'done' ? (
            <Button key={`close-d-${p.sessionId}`} label="Close it" onPress={() => closeSession($, p)} />
          ) : ui.v.confirmClose === p.sessionId ? (
            <Box flexDirection="row" gap="xs" alignItems="center">
              <Text color="warning" size="caption">{p.state === 'working' ? "It's still working. Close anyway?" : 'It isn\'t finished. Close anyway?'}</Text>
              <Button key={`close-yes-${p.sessionId}`} label="Close" onPress={() => closeSession($, p)} />
              <Button key={`close-no-${p.sessionId}`} plain dimColor label="Cancel" onPress={() => setView($, { confirmClose: null })} />
            </Box>
          ) : (
            <Button key={`close-d-${p.sessionId}`} dimColor label="Close session" onPress={() => setView($, { confirmClose: p.sessionId })} />
          )}
        </Box>
      </Box>
      {stuckReason(p, ui.b.activity[p.sessionId], ui.now) && (
        <Text color="error" weight="semibold"><Text backgroundColor="error" color="inverseText" bold> LOOKS STUCK </Text> {stuckReason(p, ui.b.activity[p.sessionId], ui.now)}</Text>
      )}
      <Text size="footnote">
        {PHASES.map((s, i) => (
          <Text color={i < p.phase ? 'success' : i === p.phase ? STATE_THEME[p.state] : undefined} weight={i === p.phase ? 'bold' : 'regular'} dimColor={i > p.phase}>
            {i < p.phase ? '✓ ' : i === p.phase ? '● ' : ''}{s}{i < PHASES.length - 1 ? '  ›  ' : ''}
          </Text>
        ))}
      </Text>
      {items.length ? items.map(it => askCard($, ui, it, false)) : section(ui, 'NOW', <Text color={STATE_THEME[p.state]}>{p.next}</Text>, STATE_THEME[p.state])}
      {p.goal && section(ui, 'GOAL', <Text>{p.goal}</Text>, TONE.goal)}
      {decided.length > 0 &&
        section(ui, 'DECIDED', decided.map(d => (
          <Box key={`dd-${d.id}`} flexDirection="column">
            <Text dimColor size="footnote">{d.q}</Text>
            <Text weight="semibold">
              <Text color={TONE.decided}>→ </Text>{d.choice}
              {d.reversible ? <Text color="success" size="footnote">  ↺ reversible</Text> : <Text color="error" size="footnote">  →| one-way</Text>}
            </Text>
            {d.why && <Text dimColor size="footnote">Because: {d.why}</Text>}
          </Box>
        )), TONE.decided)}
      {p.since.length > 0 && section(ui, 'RECENT PROGRESS', p.since.map(s => <Text><Text color={TONE.progress}>✓ </Text>{s}</Text>), TONE.progress)}
      {section(ui, 'UP NEXT', [
        ...(ui.b.queues[p.sessionId] ?? []).map((t, i) => (
          <Box key={`q-${t.id}`} flexDirection="row" gap="sm" alignItems="center">
            <Text color={TONE.next} bold>{i + 1}.</Text>
            <Text wrap="end" maxLines={2}>{t.text}</Text>
            <Button key={`rm-${t.id}`} plain dimColor label="remove" onPress={() => removeTask($, p.sessionId, t.id).then(() => tick($))} />
          </Box>
        )),
        <Input
          key={`queue-${p.sessionId}`}
          placeholder="Add a task to start as soon as this one finishes"
          submitLabel="add"
          onSubmit={async (text: string) => {
            await addTask($, p.sessionId, text)
            await tick($)
          }}
        />,
      ], TONE.next)}
      <Input
        key={`reply-${p.sessionId}`}
        label="Message this session"
        placeholder="Type a reply and press Enter"
        submitLabel="send"
        onSubmit={async (text: string) => {
          if (!text.trim()) return
          const ok = await send($, p.sessionId, text)
          $.ui.toast(ok ? `Sent to ${p.project}` : `Couldn't reach ${p.project}`)
        }}
      />
    </Box>
  )
}

// A chart of where decisions were made, then a timeline grouped by day,
// newest first. Search filters both.
function decisionsView($: Engine, ui: Ui) {
  const { Box, Text, Input } = ui.el
  const term = ui.v.query.trim().toLowerCase()
  const rows = ui.b.decisions
    .filter(d => !term || [d.project, d.ctx, d.q, d.choice, d.why, ...d.affects].join(' ').toLowerCase().includes(term))
    .reverse()
    .slice(0, 100)
  const days = new Map<string, Decision[]>()
  for (const d of rows) {
    const day = dayLabel(d.whenMs, ui.now)
    days.set(day, [...(days.get(day) ?? []), d])
  }
  return (
    <Box flexDirection="column" gap="md" padding={1}>
      {header($, ui)}
      <Input key="search" placeholder="Search decisions" value={ui.v.query} submitLabel="search" onInput={(t: string) => setView($, { query: t })} onSubmit={(t: string) => setView($, { query: t })} />
      {rows.length === 0 && <Text dimColor>{ui.b.decisions.length ? 'No decisions match.' : 'No decisions yet. Answers you give here, or in your sessions, will collect here.'}</Text>}
      {rows.length > 0 && decisionsChart(ui, rows)}
      {[...days].map(([day, ds]) => (
        <Box key={`day-${day}`} flexDirection="column">
          <Text dimColor size="caption" weight="semibold">{day.toUpperCase()}</Text>
          {ds.map((d, i) => decisionRow($, ui, d, i === ds.length - 1))}
        </Box>
      ))}
      {rows.length > 0 && <Text dimColor size="caption">● one-way   ○ reversible   ◐ went ahead with the recommendation   Click for details.</Text>}
    </Box>
  )
}

// Triage: everything waiting on the person, most costly first. The top card
// answers with 1-4; answering slides the next one up.
function decideView($: Engine, ui: Ui) {
  const { Box, Text } = ui.el
  const working = ui.b.projects.filter(p => p.state === 'working').length
  return (
    <Box flexDirection="column" gap="md" padding={1}>
      {header($, ui)}
      {ui.b.error && <Text color="error" size="footnote">Couldn't refresh: {ui.b.error}</Text>}
      {ui.queue.length === 0 ? (
        <Text color="success" weight="medium">✓ Nothing waiting on you. {working} session{working === 1 ? '' : 's'} working.</Text>
      ) : (
        ui.queue.map((it, i) => askCard($, ui, it, true, i === 0))
      )}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// The projects board: what needs looking at first, calm about the rest
// ---------------------------------------------------------------------------

// What a session is running and spending, on one line; empty when it runs
// nothing extra and has spent nothing yet. The cost is the client's estimate.
function activityLine(b: Board, p: Project): string {
  const a = b.activity[p.sessionId]
  if (!a) return ''
  const parts = [
    a.agents ? `${a.agents} agent${a.agents === 1 ? '' : 's'}` : '',
    a.worktrees ? `${a.worktrees} worktree${a.worktrees === 1 ? '' : 's'}` : '',
    a.costUsd >= 0.01 && !isSubscription(b) ? `~$${a.costUsd.toFixed(2)} so far` : '',
  ].filter(Boolean)
  return parts.join(' · ')
}

// Closes a session the person pressed Close on; the board drops it at once.
async function closeSession($: Engine, p: Project): Promise<void> {
  await requestClose($, p.sessionId, p.project)
  await setView($, { confirmClose: null, open: null })
  await loadFromStore($, true)
}

async function goTo($: Engine, p: Project): Promise<void> {
  const ok = await jumpTo($, p.sessionId)
  if (!ok) $.ui.toast(`Couldn't find ${p.project}'s terminal. Jumping works for sessions running in Ghostty.`)
}

// One session's card: its color (red while it looks stuck), the ring, where
// it stands, what it runs, and the one line that matters most.
function card($: Engine, ui: Ui, p: Project, width: string) {
  const { Box, Text, Button } = ui.el
  const { b } = ui
  const conflict = conflictsFor(b, p.sessionId)[0]
  const stuck = stuckReason(p, b.activity[p.sessionId], ui.now)
  const activity = activityLine(b, p)
  const pinned = b.pins.includes(p.sessionId)
  return (
    <Box key={`t-${p.sessionId}`} width={width} flexDirection="row" gap="sm" alignItems="center" borderStyle={stuck ? 'bold' : 'round'} borderColor={stuck ? 'error' : colorOf(p.sessionId)} padding={1}>
      {ring(ui, p, 64)}
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Button key={`open-${p.sessionId}`} label={p.project} plain onPress={() => setView($, { open: p.sessionId })} />
        <Text size="caption">
          <Text>{markerOf(p.sessionId)}</Text>
          <Text dimColor> {repoOf(p.cwd) || 'home folder'}{p.sessionId === rt.me ? ' · this session' : ''}</Text>
        </Text>
        <Text size="footnote" color={STATE_THEME[p.state]} weight="medium">
          ● {STATE_LABEL[p.state]}
          {b.idleSince[p.sessionId] !== undefined && p.state !== 'working' && <Text dimColor> · idle {minutes(ui.now - b.idleSince[p.sessionId]!)}</Text>}
          {conflict && <Text color="error">  ⚠ Conflict</Text>}
        </Text>
        {stuck && <Text color="error" size="footnote" weight="semibold" wrap="end" maxLines={1}>⚠ Looks stuck: {stuck}</Text>}
        {activity && <Text color="claude" size="caption">⑂ {activity}</Text>}
        {(b.queues[p.sessionId]?.length ?? 0) > 0 && <Text dimColor size="caption">Up next: {b.queues[p.sessionId]!.length}</Text>}
        <Text dimColor size="footnote" wrap="end" maxLines={1}>{conflict ? conflict.q : p.ask ? p.ask.q : p.next}</Text>
        <Box flexDirection="row" gap="sm">
          <Button key={`go-${p.sessionId}`} plain label="Go to" onPress={() => goTo($, p)} />
          <Button key={`pin-${p.sessionId}`} plain dimColor label={pinned ? 'Unpin' : 'Pin'} onPress={() => togglePin($, p.sessionId).then(() => tick($))} />
        </Box>
      </Box>
    </Box>
  )
}

// A quiet session while others are pinned: its color, its name, its state.
function tile($: Engine, ui: Ui, p: Project) {
  const { Box, Text, Button } = ui.el
  return (
    <Box key={`tile-${p.sessionId}`} flexDirection="row" gap="xs" alignItems="center" borderStyle="round" borderColor={colorOf(p.sessionId)} paddingX={1}>
      <Text>{markerOf(p.sessionId)}</Text>
      <Button key={`open-${p.sessionId}`} label={p.project} plain onPress={() => setView($, { open: p.sessionId })} />
    </Box>
  )
}

// What changed since the person last looked: shown once a while has passed
// and something did, until "Got it".
const AWAY_MS = 10 * 60_000
function awayDigest($: Engine, ui: Ui) {
  const { Box, Text, Button } = ui.el
  const seen = rt.seen
  if (!seen || ui.now - seen.atMs < AWAY_MS) return null
  const changed = (state: Project['state']) => ui.b.projects.filter(p => p.state === state && seen.states[p.sessionId] !== state)
  const finished = changed('done')
  const ready = changed('review')
  const needs = changed('needs_you')
  const stuck = ui.b.projects.filter(p => stuckReason(p, ui.b.activity[p.sessionId], ui.now) && !seen.stuck.includes(p.sessionId))
  if (!finished.length && !ready.length && !needs.length && !stuck.length) return null
  const names = (ps: Project[]) => ps.map(p => p.project).join(', ')
  return (
    <Box key="away" flexDirection="column" gap="xs" borderStyle="round" borderColor="suggestion" paddingX={1}>
      <Text size="caption" weight="semibold"><Text backgroundColor="suggestion" color="inverseText" bold> WHILE YOU WERE AWAY </Text><Text dimColor>  {minutes(ui.now - seen.atMs)}</Text></Text>
      {needs.length > 0 && <Text color="warning">● {needs.length} need{needs.length === 1 ? 's' : ''} you: {names(needs)}</Text>}
      {stuck.length > 0 && <Text color="error">⚠ {stuck.length} look{stuck.length === 1 ? 's' : ''} stuck: {names(stuck)}</Text>}
      {ready.length > 0 && <Text color="success">◆ {ready.length} ready to check: {names(ready)}</Text>}
      {finished.length > 0 && <Text color="success">✓ {finished.length} finished: {names(finished)}</Text>}
      <Button key="away-ok" plain dimColor label="Got it" onPress={() => markSeen($)} />
    </Box>
  )
}

function projectsView($: Engine, ui: Ui, cols: number) {
  const { Box, Text, Button } = ui.el
  const { b } = ui
  const width = cols >= 120 ? '32%' : cols >= 76 ? '48%' : '100%'
  const stuckOf = (p: Project) => stuckReason(p, b.activity[p.sessionId], ui.now)
  const urgent = (p: Project) => conflictsFor(b, p.sessionId).length > 0 || !!stuckOf(p)
  const sorted = [...b.projects].sort((x, y) => Number(urgent(y)) - Number(urgent(x)) || ORDER[x.state] - ORDER[y.state] || byWaiting(x, y))
  const live = sorted.filter(p => p.state !== 'done')
  const done = sorted.filter(p => p.state === 'done')
  // With pins, the pinned and anything needing attention keep full cards; the rest are tiles.
  const full = b.pins.length ? live.filter(p => b.pins.includes(p.sessionId) || urgent(p) || p.state === 'needs_you') : live
  const quiet = b.pins.length ? live.filter(p => !full.includes(p)) : []
  return (
    <Box flexDirection="column" gap="md" padding={1}>
      {header($, ui)}
      {b.error && <Text color="error" size="footnote">Couldn't refresh: {b.error}</Text>}
      {awayDigest($, ui)}
      {ui.queue.length > 0 && <Button key="go-decide" plain label={`● ${ui.queue.length} waiting on you · open To decide`} onPress={() => setView($, { tab: 'decide' })} />}
      {b.projects.length === 0 && (
        <Text dimColor>{b.syncing ? 'Reading your sessions…' : "No other sessions yet. Start sessions and they'll show up here within a couple of minutes."}</Text>
      )}
      <Box flexDirection="row" flexWrap="wrap" gap="sm">
        {full.map(p => card($, ui, p, width))}
      </Box>
      {quiet.length > 0 && (
        <Box flexDirection="column" gap="xs">
          <Text dimColor size="caption" weight="semibold">QUIET · {quiet.length}</Text>
          <Box flexDirection="row" flexWrap="wrap" gap="xs">{quiet.map(p => tile($, ui, p))}</Box>
        </Box>
      )}
      {done.length > 0 && (
        <Box key="done-tray" flexDirection="column" gap="xs" borderStyle="round" borderColor="success" paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
            <Text size="caption" weight="semibold"><Text backgroundColor="success" color="inverseText" bold> DONE · {done.length === 1 ? 'CLOSE THIS' : 'CLOSE THESE'} </Text><Text dimColor>  {done.length} finished</Text></Text>
            {done.length > 1 && <Button key="close-all-done" label={`Close all ${done.length}`} onPress={async () => { for (const p of done) await closeSession($, p) }} />}
          </Box>
          <Box flexDirection="row" flexWrap="wrap" gap="sm">
            {done.map(p => (
              <Box key={`done-${p.sessionId}`} flexDirection="row" gap="xs" alignItems="center">
                <Text>{markerOf(p.sessionId)}</Text>
                <Button key={`open-${p.sessionId}`} plain label={p.project} onPress={() => setView($, { open: p.sessionId })} />
                <Button key={`go-${p.sessionId}`} plain dimColor label="Go to" onPress={() => goTo($, p)} />
                <Button key={`close-${p.sessionId}`} plain label="Close" onPress={() => closeSession($, p)} />
              </Box>
            ))}
          </Box>
        </Box>
      )}
      {b.projects.length > 0 && <Text dimColor size="caption">Ring: Plan › Build › Test › Review › Ship. Click a project name for details, Go to for its terminal, Pin to keep it in view.</Text>}
    </Box>
  )
}

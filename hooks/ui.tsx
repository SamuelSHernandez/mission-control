// The two drawings: the line above the prompt, and the board pane.
import type { EngineInterface as Engine, RenderElement, RenderInput } from 'claude-code'
import type { Ask, Board, Conflict, Decision, Project, View } from '../types'
import { answerConflict, answerProject, openBoard, send } from './actions'
import { ORDER, STATE_LABEL, STATE_THEME, decisionsChartSvg, ringSvg } from './look'
import { PHASES, readBoard, readView, rt, updateView } from './state'
import { addTask, removeTask } from './queue'
import { tick } from './sync'
import { byWaiting, dayLabel, timeLabel } from './util'
import { colorOf, labelOf, repoOf } from './identity'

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
              <Text color={colorOf(repoOf(top.p.cwd))} bold>{top.p.project}</Text>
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

// The session's repository on its color, then what it is doing, so windows
// side by side tell apart at a glance. A statusLine command of the person's
// own, and what other mods draw here, keep their rows under this one.
export async function renderStatusLine($: Engine, e: RenderInput<'StatusLine'>, next: (e: RenderInput<'StatusLine'>) => Promise<RenderElement>) {
  if (!rt.settings.sessionLabel) return next(e)
  const b = await readBoard($)
  const { repo, task } = labelOf(b.projects.find(p => p.sessionId === rt.me), rt.myCwd)
  if (!repo) return next(e)
  const { Box, Text } = $.ui.resolve(e)
  const line = (
    <Text wrap="truncate-end">
      <Text backgroundColor={colorOf(repo)} color="#111111" bold> {repo} </Text>
      {task && <Text color={colorOf(repo)} bold> {task}</Text>}
    </Text>
  )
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
    <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
      <Box flexDirection="row" gap="xs">
        <Button key="tab-decide" label={`To decide (${ui.queue.length})`} variant={v.tab === 'decide' && !v.open ? 'primary' : 'secondary'} onPress={() => setView($, { tab: 'decide', open: null })} />
        <Button key="tab-projects" label="Projects" variant={v.tab === 'projects' && !v.open ? 'primary' : 'secondary'} onPress={() => setView($, { tab: 'projects', open: null })} />
        <Button key="tab-decided" label={`Decided (${b.decisions.length})`} variant={v.tab === 'decided' ? 'primary' : 'secondary'} onPress={() => setView($, { tab: 'decided', open: null })} />
      </Box>
      <Box flexDirection="row" gap="sm" alignItems="center">
        <Text dimColor size="caption">{waitedLabel(ui)}{b.syncing ? ' · updating…' : ''}</Text>
        <Button key="refresh" label="Refresh" dimColor onPress={() => tick($, true)} />
      </Box>
    </Box>
  )
}

// The day's total of sessions waiting on the person, finished waits plus the ones still going.
function waitedLabel(ui: Ui): string {
  const ongoing = ui.queue.reduce((t, it) => t + (it.waitMs !== null ? Math.max(0, ui.now - it.waitMs) : 0), 0)
  const total = ui.b.waitedTodayMs + ongoing
  return total < 60_000 ? 'No waiting today' : `Sessions waited ${minutes(total)} on you today`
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
        <Text weight="semibold" size="caption" color={item.kind === 'ask' ? colorOf(repoOf(item.p.cwd)) : undefined}>{who}</Text>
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

function section(ui: Ui, label: string, children: RenderElement | RenderElement[]) {
  const { Box, Text } = ui.el
  return (
    <Box flexDirection="column" gap="xs">
      <Text dimColor size="caption" weight="semibold">{label}</Text>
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
          <Text size="title" weight="semibold">{p.project}</Text>
          <Text color={STATE_THEME[p.state]} weight="medium">● {STATE_LABEL[p.state]}</Text>
          <Text dimColor size="caption">Session: {p.title}</Text>
        </Box>
      </Box>
      <Text size="footnote">
        {PHASES.map((s, i) => (
          <Text weight={i === p.phase ? 'bold' : 'regular'} dimColor={i !== p.phase}>{s}{i < PHASES.length - 1 ? '  ›  ' : ''}</Text>
        ))}
      </Text>
      {items.length ? items.map(it => askCard($, ui, it, false)) : <Text>{p.next}</Text>}
      {p.goal && section(ui, 'GOAL', <Text>{p.goal}</Text>)}
      {decided.length > 0 &&
        section(ui, 'DECIDED', decided.map(d => (
          <Box key={`dd-${d.id}`} flexDirection="column">
            <Text dimColor size="footnote">{d.q}</Text>
            <Text weight="medium">→ {d.choice}{d.reversible ? '' : '  (one-way)'}</Text>
            {d.why && <Text dimColor size="footnote">Because: {d.why}</Text>}
          </Box>
        )))}
      {p.since.length > 0 && section(ui, 'RECENT PROGRESS', p.since.map(s => <Text>· {s}</Text>))}
      {section(ui, 'UP NEXT', [
        ...(ui.b.queues[p.sessionId] ?? []).map((t, i) => (
          <Box key={`q-${t.id}`} flexDirection="row" gap="sm" alignItems="center">
            <Text dimColor>{i + 1}.</Text>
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
      ])}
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

// Past this many sessions the cards give way to one row each, so a dozen or
// more fit on one screen.
const CARDS_UP_TO = 6

// Where a session stands, in the words the person acts on.
const ROW_STATE: Record<Project['state'], string> = {
  needs_you: 'needs you',
  working: 'working',
  review: 'ready to check',
  stalled: 'stopped',
  done: 'done · can close',
}

// One row per session: its color and repository, what it is doing, where it
// stands, how long it has sat, and the line that matters most (a conflict, a
// question, or what's next).
function sessionRows($: Engine, ui: Ui, sorted: Project[]) {
  const { Box, Text, Button } = ui.el
  const { b } = ui
  return (
    <Box flexDirection="column">
      {sorted.map(p => {
        const repo = repoOf(p.cwd) || 'session'
        const conflict = conflictsFor(b, p.sessionId)[0]
        const idle = b.idleSince[p.sessionId] !== undefined && p.state !== 'working' ? minutes(ui.now - b.idleSince[p.sessionId]!) : ''
        return (
          <Box key={`r-${p.sessionId}`} flexDirection="row" gap="sm" alignItems="center">
            <Text color={colorOf(repo)} bold wrap="truncate-end">■ {repo.slice(0, 16).padEnd(16)}</Text>
            <Box width={26}>
              <Button key={`open-${p.sessionId}`} label={p.project} plain onPress={() => setView($, { open: p.sessionId })} />
            </Box>
            <Text color={STATE_THEME[p.state]} weight="medium">{`● ${ROW_STATE[p.state]}`.padEnd(17)}</Text>
            <Text dimColor>{(idle ? `${idle}` : '').padStart(6)}</Text>
            <Text dimColor>{PHASES.map((_, i) => (i <= p.phase ? '■' : '□')).join('')}</Text>
            <Text color={conflict ? 'error' : undefined} dimColor={!conflict && !p.ask} wrap="truncate-end">
              {conflict ? `⚠ ${conflict.q}` : p.ask ? p.ask.q : p.next}{p.sessionId === rt.me ? ' · this session' : ''}
            </Text>
          </Box>
        )
      })}
    </Box>
  )
}

function projectsView($: Engine, ui: Ui, cols: number) {
  const { Box, Text, Button } = ui.el
  const { b } = ui
  const width = cols >= 120 ? '32%' : cols >= 76 ? '48%' : '100%'
  const hasConflict = (p: Project) => (conflictsFor(b, p.sessionId).length ? 0 : 1)
  const sorted = [...b.projects].sort((x, y) => hasConflict(x) - hasConflict(y) || ORDER[x.state] - ORDER[y.state] || byWaiting(x, y))
  return (
    <Box flexDirection="column" gap="md" padding={1}>
      {header($, ui)}
      {b.error && <Text color="error" size="footnote">Couldn't refresh: {b.error}</Text>}
      {ui.queue.length > 0 && <Button key="go-decide" plain label={`● ${ui.queue.length} waiting on you · open To decide`} onPress={() => setView($, { tab: 'decide' })} />}
      {b.projects.length === 0 && (
        <Text dimColor>{b.syncing ? 'Reading your sessions…' : "No other sessions yet. Start sessions and they'll show up here within a couple of minutes."}</Text>
      )}
      {sorted.length > CARDS_UP_TO || cols < 76 ? sessionRows($, ui, sorted) : (
      <Box flexDirection="row" flexWrap="wrap" gap="sm">
        {sorted.map(p => {
          const conflict = conflictsFor(b, p.sessionId)[0]
          return (
            <Box key={`t-${p.sessionId}`} width={width} flexDirection="row" gap="sm" alignItems="center" borderStyle="round" borderColor={colorOf(repoOf(p.cwd))} padding={1}>
              {ring(ui, p, 64)}
              <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                <Button key={`open-${p.sessionId}`} label={p.project} plain onPress={() => setView($, { open: p.sessionId })} />
                <Text size="caption">
                  <Text color={colorOf(repoOf(p.cwd))} bold>■ {repoOf(p.cwd) || 'session'}</Text>
                  {p.sessionId === rt.me && <Text dimColor> · this session</Text>}
                </Text>
                <Text size="footnote" color={STATE_THEME[p.state]} weight="medium">
                  ● {STATE_LABEL[p.state]}
                  {b.idleSince[p.sessionId] !== undefined && p.state !== 'working' && <Text dimColor> · idle {minutes(ui.now - b.idleSince[p.sessionId]!)}</Text>}
                  {conflict && <Text color="error">  ⚠ Conflict</Text>}
                </Text>
                {(b.queues[p.sessionId]?.length ?? 0) > 0 && <Text dimColor size="caption">Up next: {b.queues[p.sessionId]!.length}</Text>}
                <Text dimColor size="footnote" wrap="end" maxLines={1}>{conflict ? conflict.q : p.ask ? p.ask.q : p.next}</Text>
              </Box>
            </Box>
          )
        })}
      </Box>
      )}
      {b.projects.length > 0 && <Text dimColor size="caption">{sorted.length > CARDS_UP_TO || cols < 76 ? 'Plan › Build › Test › Review › Ship. Click a session for details.' : 'Ring: Plan › Build › Test › Review › Ship. Click a project name for details.'}</Text>}
    </Box>
  )
}

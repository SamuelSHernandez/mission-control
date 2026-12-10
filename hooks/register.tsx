import type { Register } from 'claude-code'
import { becomeTower, forgetTower, hasOwnWork, openBoard } from './actions'
import { DECISION_FORMAT, contextBlock } from './context'
import { CLOSE_PREFIX, TOWERS_KEY, PANE, READ_MS, TICK_MS, TITLE, readBoard, readSettings, rt } from './state'
import { askFromQuestionTool, forgetSelf, measureSelf, readSelf, recordLimits, report, selfCheck, summarizeSelf } from './live'
import { forgetQueue } from './queue'
import { loadFromStore, tick } from './sync'
import { renderBand, renderPane, renderStatusLine } from './ui'
import { assignColors } from './identity'
import { nameMyTab } from './jump'
import { hash } from './util'

const COMMANDS = ['mc', 'mission-control'] as const
// Background work may fail (the session closing, the store busy); the next tick retries.
const ignore = () => undefined


export const register: Register = (on, options) => {
  rt.settings = readSettings(options)

  on('session.start', async ($, e, next) => {
    rt.me = await $.session.id()
    rt.myCwd = await $.session.cwd()
    rt.isTower = (((await $.store.get(TOWERS_KEY)) ?? []) as string[]).includes(rt.me)
    $.ui.status(undefined) // the band above the prompt says it; clears what an older version set
    await assignColors($, [rt.me]).catch(ignore) // this session's color, from its first drawing
    for (const name of COMMANDS) await $.command.register({ name, description: 'Mission Control: every session at a glance' })
    // The desktop app docks the pane beside the chat, so open it there unasked.
    // In a terminal or the VS Code panel it opens with /mc.
    if ((await $.session.surfaces()).includes('desktop')) void $.ui.open({ id: PANE, title: TITLE }).catch(ignore)
    await report($, { state: 'idle' }) // on the board from the first second
    void nameMyTab($).catch(ignore)
    void tick($)
    // session.start runs again after /clear; keep one of each timer
    for (const t of rt.timers) t.cancel()
    rt.timers = [$.clock.every(TICK_MS, () => void tick($)), $.clock.every(READ_MS, () => void loadFromStore($).then(() => selfCheck($)).catch(ignore))]
    return next(e)
  })

  // Live status: each session says what it's doing the moment it changes.
  // Subagents' turns and tools are the session's own work, not a change of state.
  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      rt.worked = true
      // A session that opened /mc before any work was only watching; now it works, so it's back on the board.
      if (rt.towerUntilWork) {
        rt.towerUntilWork = false
        rt.isTower = false
        await forgetTower($, rt.me)
      }
      await report($, { state: 'working', asking: null, permission: '' })
      void nameMyTab($).catch(ignore) // working: no mark
    }
    else if (!rt.agents.has(e.agentId)) {
      rt.agents.add(e.agentId)
      await report($, { agents: rt.agents.size })
    }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) {
      rt.agents.clear() // a main turn's end leaves no subagent of it running
      await report($, { state: 'idle', asking: null, permission: '', agents: 0 })
      if (!rt.isTower) void measureSelf($).catch(ignore)
      void summarizeSelf($).then(() => loadFromStore($, true)).then(() => selfCheck($)).then(() => nameMyTab($)).catch(ignore)
    } else if (rt.agents.delete(e.agentId)) await report($, { agents: rt.agents.size })
    return r
  })
  on('tool.call', async ($, e, next) => {
    if (e.agentId) return next(e)
    const asking = e.tool === 'AskUserQuestion' ? askFromQuestionTool(e) : null
    if (asking) {
      await report($, { state: 'asking', asking })
      void nameMyTab($).catch(ignore)
    }
    const r = await next(e) // a question resolves once answered; any tool once approved and run
    if (asking || (await readSelf($, rt.me))?.state === 'permission') {
      await report($, { state: 'working', asking: null, permission: '' })
      void nameMyTab($).catch(ignore)
    }
    return r
  })
  // The account's usage limits, pushed when one moves a whole point. Every
  // session hears them, the watch tower too, so the board has the newest.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) await recordLimits($, e.rateLimits).catch(ignore)
    return next(e)
  })
  on('classic.PermissionRequest', async ($, e, next) => {
    await report($, { state: 'permission', permission: String(e.tool_name ?? 'a tool') })
    void nameMyTab($).catch(ignore)
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    await forgetSelf($, rt.me)
    await forgetQueue($, rt.me)
    await forgetTower($, rt.me)
    await $.store.delete(`${CLOSE_PREFIX}${rt.me}`)
    return next(e)
  })

  for (const command of COMMANDS) {
    on('command.run', { command }, async ($, e) => {
      if (/^\s*watch\s*$/i.test(e.args ?? '')) {
        await becomeTower($)
        rt.towerUntilWork = false // asked for by name: it stays the tower
        await openBoard($)
        void nameMyTab($).catch(ignore)
        return { text: 'This terminal is now the watch tower: the board fills it, and this session stays off the board. Esc lets you type; click the board to go back.' }
      }
      // Opened before any work of its own, this session is only watching, and
      // stays off the board rather than take a slot from a session that works.
      if (!rt.isTower && !(await hasOwnWork($))) {
        await becomeTower($)
        rt.towerUntilWork = true
        void nameMyTab($).catch(ignore)
      }
      await openBoard($)
      return { text: rt.isTower ? 'Mission Control opened.' : 'Mission Control opened. Esc closes it. Run /mc watch to make this terminal the watch tower.' }
    })
  }

  // The standing rule on how to ask for decisions, the same every turn so it
  // stays in the prompt cache.
  on('prompt.compose', async ($, e, next) => {
    if (!rt.settings.askFormat) return next(e)
    const r = await next(e)
    const n = rt.settings.autoProceedMinutes
    const timing = n > 0 ? `\n\nIf nobody answers a question that is easy to undo within ${n} minutes, you will be told to go ahead with your recommendation, so always state one.` : ''
    return { sections: [...r.sections, { id: 'mission-control:decision-format', text: DECISION_FORMAT + timing, scope: 'session' as const }] }
  })

  // What the other sessions are doing and what's been decided, attached to a
  // prompt only when it changed since this session last saw it.
  on('prompt.submit', async ($, e, next) => {
    if (!rt.settings.shareContext || e.command || e.isMeta) return next(e)
    const block = contextBlock(await readBoard($))
    if (!block) return next(e)
    const fp = hash(block)
    if (fp === rt.lastContextFp) return next(e)
    rt.lastContextFp = fp
    return next({ ...e, context: [...(e.context ?? []), block] })
  }).catch(($, e, next) => next(e))


  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => renderBand($, e, next))
  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => renderPane($, e))
  on('ui.render', { component: 'StatusLine' }, ($, e, next) => renderStatusLine($, e, next))
}

// One way to raise a notification: the person's own Claude Code channel first,
// then the system's tool where that channel can't reach them (no terminal, or
// an editor's terminal that shows nothing).
import type { EngineInterface as Engine } from 'claude-code'
import { rt } from './state'
import { markerOf } from './identity'
import { notifyFromTerminal } from './ghostty'

const appleString = (s: string) => `"${s.replace(/[\\"]/g, '\\$&').replace(/\s+/g, ' ').slice(0, 220)}"`

/** What an alert is about; each kind has its own sound, so it is told apart without looking. */
export type AlertKind = 'needs' | 'ready' | 'done' | 'stuck'

/** The plugin's own sound file for a kind of alert. */
export const soundOf = (kind: AlertKind) => `assets/sounds/${kind}.wav`

/** The plain symbol that says what an alert is about, the same as on the tab. */
export const KIND_MARK: Record<AlertKind, string> = { needs: '⚑', ready: '✓', done: '✓', stuck: '!' }
const KIND_WORDS: Record<AlertKind, string> = { needs: 'Needs you', ready: 'Ready to check', done: 'Done, you can close it', stuck: 'Looks stuck' }

/** Who an alert is about, so it can wear that session's marker and open its terminal. */
export type About = { sessionId: string; name: string }

/**
 * Raises an alert. One about a session reads at a glance (its color marker,
 * its name, what it wants) and comes from that session's Ghostty terminal, so
 * a click opens it; elsewhere the system's own notification is used.
 */
export async function notify($: Engine, title: string, body: string, kind: AlertKind = 'needs', about?: About): Promise<void> {
  if (!rt.settings.notifications) return
  if (rt.settings.sounds) void $.audio.play({ asset: soundOf(kind) }).catch(() => undefined)
  const platform = (await $.session.info()).platform
  if (about) {
    title = `${markerOf(about.sessionId)} ${about.name}  ${KIND_MARK[kind]}`
    body = `${KIND_WORDS[kind]} · ${body}`
    if (platform === 'macos' && rt.settings.notifyFromTerminal && (await notifyFromTerminal($, about.sessionId, title, body))) return
  }
  try {
    // A terminal "sends" a notification as a bell or escape code that an editor
    // may not show, so the system's own notification is used where there is one.
    if (platform === 'macos') {
      await $.process.run(['osascript', '-e', `display notification ${appleString(body)} with title "Mission Control" subtitle ${appleString(title)}`])
      return
    }
    if (platform === 'linux' || platform === 'wsl') {
      await $.process.run(['notify-send', `Mission Control · ${title}`, body])
      return
    }
  } catch {
    /* fall back to the person's own channel */
  }
  await $.ui.notify(body, { title: `Mission Control · ${title}` }).catch(() => undefined)
}

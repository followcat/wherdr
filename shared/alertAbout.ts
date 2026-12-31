// What a push tells about, kept with the notification a device shows: the open app
// closes it once that is read or settled (app/utils/openAlerts.ts, server/utils/alertsOver.ts).
// at: when it was sent, so that a later push about the same thing is another one.
export type AlertAbout = { at: number } & (
  // The agent its tag names (paneTag): it needs you, asks what only its screen shows, or ended this turn.
  | { kind: 'needs-you' | 'screen' }
  | { kind: 'finished', turn: number }
  // Every decision the grouped push counts (opaque keys: decisionKey).
  | { decisions: string[] }
)
export interface ShownAlert { tag: string, about: AlertAbout }

const PANE = 'pane-'
export const paneTag = (pane: string) => PANE + pane
export const taggedPane = (tag: string) => tag.startsWith(PANE) ? tag.slice(PANE.length) : null

// A push holds 4 KB: a longer list is not sent, and that notification stays until swiped or replaced.
export const ABOUT_DECISIONS_MAX = 100
// Asked about in one request: each came in a push of at most 4 KB, and a request holds 256 KB.
export const ABOUT_ALERTS_MAX = 50
const TAG_MAX = 4096 // in characters: a push holds no longer one
const DECISION_KEY = /^[\w-]{12}$/ // decisionKey

export function isShownAlert(v: { tag?: unknown, about?: unknown } | null | undefined): v is ShownAlert {
  if (typeof v?.tag !== 'string' || v.tag.length > TAG_MAX || typeof v.about !== 'object' || v.about === null) return false
  const a = v.about as Record<string, unknown>
  if (!Number.isFinite(a.at)) return false
  // One kind or the other: a grouped push names no agent's need.
  if ('decisions' in a) return !('kind' in a) && Array.isArray(a.decisions) && a.decisions.length > 0 && a.decisions.length <= ABOUT_DECISIONS_MAX && a.decisions.every(k => typeof k === 'string' && DECISION_KEY.test(k))
  return taggedPane(v.tag) !== null && (a.kind === 'needs-you' || a.kind === 'screen' || (a.kind === 'finished' && Number.isInteger(a.turn)))
}

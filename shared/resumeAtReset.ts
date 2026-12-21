// Resume a plain conversation at its usage limit's reset (WHR-750, task 2):
// the pure rules. The person arms a pane that shows a live limit
// (Pane.usageLimit) either to be told when it lifts ('snooze', sends nothing)
// or to have one message typed at the reset ('resume', the text they confirmed).
// An arm fires once, RESUME_DELAY_MS after the reset, after the checks of
// `decide`; anything that makes it unsafe cancels it. The store and the tick
// are in server/utils/resumeAtReset.ts.
import type { NotificationEvent } from './notificationRules'
import type { Pane, Quota, Quotas } from './types'
import { limitEnds } from './quotaLimit'

export type ResumeMode = 'snooze' | 'resume'
export interface ResumeArm {
  terminal: string // core address
  mode: ResumeMode
  text?: string // 'resume': exactly what is typed
  program: 'claude' | 'codex'
  resetsAt: number
  account: string | null // account key when armed (null: unknown)
  armedAt: number
  // The conversation it was set on (WHR-813): core reuses addresses, and a new
  // program can start in the same terminal. `born`: the terminal's creation
  // time; `pid`: its program's process (core's terminal.get). Not the pane id:
  // it follows the terminal's space or tab (shared/coreState.ts), not its conversation.
  born?: number
  pid?: number
  // Being typed: a restart finds it so and never types it again ('unseen').
  sending?: true
}
// What the app shows on the pane (Pane.resumeAt).
export type ResumeShown = Pick<ResumeArm, 'mode' | 'text' | 'resetsAt' | 'armedAt'>

// What core says of the terminal at that address now (terminal.get).
export interface Identity { born?: number, pid?: number }

export const RESUME_DELAY_MS = 60_000
// A reset moved by more than this cancels the arm: the person confirms again.
const MOVED_MS = 5 * 60_000
// wherdr down at the reset: fired on return within this window, else expired.
export const LATE_MS = 6 * 3_600_000
export const RESUME_TEXT = 'Continue where you left off.'
const MAX_TEXT = 16 * 1024

type ArmRefusal = 'no-limit' | 'no-reset' | 'passed' | 'automatic' | 'busy' | 'empty' | 'unknown'
// Why an arm can not be set on this pane now (null: it can). Claude continuing
// by itself ("Continuing automatically at …") takes no second resume: snooze only.
// A resume needs the conversation's identity: without it, the text could be typed into another.
export function armRefusal(p: Pick<Pane, 'usageLimit' | 'status'>, mode: ResumeMode, text: string | undefined, now: number, id?: Identity | null): ArmRefusal | null {
  const l = p.usageLimit
  if (!l) return 'no-limit'
  if (l.resetsAt === null) return 'no-reset'
  if (l.resetsAt <= now) return 'passed'
  if (p.status === 'working' || p.status === 'blocked') return 'busy'
  if (mode === 'resume') {
    if (l.automatic) return 'automatic'
    if (!text?.trim() || text.length > MAX_TEXT) return 'empty'
    if (id?.born === undefined || id.pid === undefined) return 'unknown'
  }
  return null
}

// The account a machine's program uses now (key from the quota readings), null when unknown.
export function accountOf(q: Quotas | null | undefined, program: ResumeArm['program'], machine: string): string | null {
  return q?.accounts?.find(a => a.program === program && a.machines.includes(machine))?.key ?? null
}

// Cancelled silently: 'user' (Cancel), 'wrote' (a message or terminal input
// since the arm), 'working', 'gone' (terminal, agent or conversation gone). With a push to
// the person: 'moved' (reset moved), 'account' (another account), 'late'
// (wherdr was down past LATE_MS), 'unseen' (a send a restart cut: may have
// been typed, never again), 'failed' (the send failed: never retried).
export type CancelReason = 'user' | 'wrote' | 'working' | 'gone' | 'moved' | 'account' | 'late' | 'unseen' | 'failed'
const SILENT: readonly CancelReason[] = ['user', 'wrote', 'working', 'gone']

export interface Now {
  pane?: Pick<Pane, 'agent' | 'status' | 'usageLimit'> // the pane at that terminal, if any
  identity?: Identity | null // core's terminal.get there (null: unread)
  account: string | null
  readings: { limited?: { resetsAt: number | null }, at: number }[] // the account readings of that machine
  now: number
}
type Decision = { do: 'wait' } | { do: 'fire' } | { do: 'cancel', reason: CancelReason }

// The tick's decision for one arm, the rows in order.
export function decide(a: ResumeArm, n: Now): Decision {
  const p = n.pane
  if (a.sending) return { do: 'wait' } // typing now: the store settles it
  if (!p || p.agent !== a.program) return { do: 'cancel', reason: 'gone' }
  // Another conversation at that address: another terminal or program run.
  // A resume set before identities were kept (no born/pid) is not typed either.
  const id = n.identity
  const differs = (k: keyof Identity) => a[k] !== undefined && id?.[k] !== undefined && id[k] !== a[k]
  if (differs('born') || differs('pid')) return { do: 'cancel', reason: 'gone' }
  if (a.mode === 'resume' && (a.born === undefined || a.pid === undefined)) return { do: 'cancel', reason: 'gone' }
  if (p.status === 'working') return { do: 'cancel', reason: 'working' }
  if (a.account && n.account && a.account !== n.account) return { do: 'cancel', reason: 'account' }
  // Only before the reset: past it, a screen read again resolves its bare time
  // ("3pm") to the next day (claudeReset, codexLimitReset), which is no move.
  const shown = p.usageLimit?.resetsAt
  if (n.now < a.resetsAt && typeof shown === 'number' && Math.abs(shown - a.resetsAt) > MOVED_MS) return { do: 'cancel', reason: 'moved' }
  const due = a.resetsAt + RESUME_DELAY_MS
  if (n.now < due) return { do: 'wait' }
  if (n.now > due + LATE_MS) return { do: 'cancel', reason: 'late' }
  // An account reading taken after the arm that still puts the end well past it.
  const later = n.readings.some((q) => {
    const end = limitEnds(q)
    return q.at > a.armedAt && end !== null && end > a.resetsAt + MOVED_MS && end > n.now
  })
  if (later) return { do: 'cancel', reason: 'moved' }
  // A question or menu on screen: never typed into; waits (until 'late').
  if (p.status === 'blocked') return { do: 'wait' }
  // Typed only into the very conversation it was set on: unread now, waits (until 'late').
  if (a.mode === 'resume' && (id?.born !== a.born || id?.pid !== a.pid)) return { do: 'wait' }
  return { do: 'fire' }
}

// Restored after a restart: an arm whose send was cut may have been typed.
export function restored(list: unknown): { arms: ResumeArm[], unseen: ResumeArm[] } {
  const ok = (Array.isArray(list) ? list : []).filter((a): a is ResumeArm =>
    !!a && typeof a.terminal === 'string' && (a.mode === 'snooze' || a.mode === 'resume')
    && typeof a.resetsAt === 'number' && typeof a.armedAt === 'number' && (a.program === 'claude' || a.program === 'codex'))
  return { arms: ok.filter(a => !a.sending), unseen: ok.filter(a => a.sending) }
}

// The push for an arm that ended (null: none). The limit lifted, a cancel the
// person must know of, a failed or cut send: 'needs-you'; typed: 'finished'.
// Never one when arming nor for a silent cancel.
export function endPush(a: Pick<ResumeArm, 'mode' | 'text'>, outcome: 'fired' | CancelReason): { event: NotificationEvent, title: string, body: string } | null {
  if (outcome === 'fired') {
    return a.mode === 'snooze'
      ? { event: 'needs-you', title: 'Usage limit lifted', body: 'You can write to this conversation again.' }
      : { event: 'finished', title: 'Resumed at the reset', body: `Sent: ${(a.text ?? '').trim().slice(0, 120)}` }
  }
  if (SILENT.includes(outcome)) return null
  const what = a.mode === 'snooze' ? 'Snooze' : 'Resume at reset'
  const body: Record<string, string> = {
    moved: 'The limit\'s reset time moved: set it again.',
    account: 'The conversation uses another account now: set it again.',
    late: 'wherdr was not running at the reset.',
    unseen: 'wherdr restarted while typing the message: it may have been sent, and is not sent again.',
    failed: 'The message could not be typed, and is not tried again.',
  }
  return { event: 'needs-you', title: outcome === 'unseen' ? `${what}: may have been sent` : outcome === 'failed' ? `${what} failed` : `${what} cancelled`, body: body[outcome]! }
}

// A coordinator's wakes wait (server/utils/pmWakes.ts) while its pane shows a
// limit whose reset is ahead, or an arm waits on it: a wake typed then would
// hit the limit, and its turn would cancel the arm ('working'). An unknown
// reset holds nothing: no end to wait for. A bare time re-read after it passed
// rolls over to the next day (claudeReset, codexLimitReset): the reset counted
// is the first one seen for this limit (`first`), or a day earlier when an
// account reading's reset (its limit's, or its 5-hour or weekly window's:
// Claude readings have no `limited`) passed a day before the screen's.
const DAY = 86_400_000
export function wakeHeld(p: Pick<Pane, 'usageLimit'> | undefined, armed: boolean, now: number, first?: number, readings: Pick<Quota, 'limited' | 'at' | 'five' | 'week'>[] = []) {
  if (armed) return true
  const r = p?.usageLimit?.resetsAt
  if (typeof r !== 'number') return false
  const rolled = readings.some(q => [limitEnds(q), q.five?.resetsAt, q.week?.resetsAt]
    .some(end => typeof end === 'number' && end <= now && Math.abs(r - DAY - end) <= 3_600_000))
  return (rolled ? r - DAY : Math.min(r, first ?? r)) + RESUME_DELAY_MS > now
}

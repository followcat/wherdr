// What happened to the tasks since a time, for a consumer that was not connected (GET /api/pm/events). Read
// from the marks each task already keeps (times.ts): one mark per change of step or turn, saved in the same
// atomic write as the change. Nothing else is stored. A wait is classified by the automations' own code
// (automations.ts: markOf and taskEvents, so needs-you and failed are theirs, and a failed wait is both,
// as there); resumed and done are added. Differences, on purpose: a stop (cause stopped) is a needs-you
// here, where automations leave it out (it is the user's own choice), because a consumer that was away
// should hear of it; and merged is not told, `done` with end `landed` is its mark.
// Metadata only: a task id, a step number, a fixed word. Never a title, a question or a log line.
import { taskEvents, type TaskEvent } from './automations'
import type { Task } from './run'
import type { StepState } from './steps'
import { MAX_MARKS, type EndOutcome, type Mark, type WaitCause } from './times'

// needs-you: the task waits for the user (cause says why). failed: it waits because an action failed
// or for no reason it knows (cause action, waiting); a failed wait is also a needs-you. resumed: it goes
// on after a wait. done: it ended (end says how).
type WaitEvent = Extract<TaskEvent['event'], 'needs-you' | 'failed'>
export type PmEventKind = WaitEvent | 'resumed' | 'done'
export interface PmEvent { at: number, task: string, project: string, event: PmEventKind, step: number, cause?: WaitCause, end?: EndOutcome }
export interface PmEventsPage {
  events: PmEvent[] // oldest first
  next: number // send it back as `since`
  more: boolean // events after `next` are kept: ask again now
  now: number // the server's clock when it read, to start from
  gap?: true // `since` is older than what some task still keeps: reconcile with the board
}

export const EVENTS_DEFAULT_LIMIT = 50
export const EVENTS_MAX_LIMIT = 200

// The task as a mark says it stood, for the automations' classification (markOf reads a Task).
function standing(m: Mark | undefined): Task {
  const c = m?.you ? m.cause : undefined
  const turn = (reason: 'user' | 'timeout' | 'rounds' | 'action') => ({ reason, badge: '' })
  const step: StepState = { at: m?.step ?? 0, started: true, proofs: {}, rounds: {}, ...(m?.you && (!c || c === 'review' || c === 'timeout' || c === 'rounds' || c === 'action') ? { yourTurn: turn(c === 'review' || !c ? 'user' : c) } : {}) }
  const waiting = c === 'question' || c === 'permission' || c === 'auth' || c === 'waiting'
  return {
    id: 'mark', project: '', title: '', description: '', type: '', createdAt: 0, step,
    state: waiting ? 'waiting' : 'working',
    ...(c === 'question' || c === 'permission' || c === 'auth' ? { waitKind: c } : {}),
    ...(c === 'stopped' ? { stopped: { by: '', why: '', at: m!.at } } : {}),
  }
}

// The events a mark makes, if any: its step or turn changed to a wait, a resumption or the end.
// A wait follows the wait before it as a new one (its cause changed), so it is classified from "working".
function kindsOf(m: Mark, before: Mark | undefined): PmEventKind[] {
  if (m.done) return ['done']
  if (!m.you) return before?.you ? ['resumed'] : []
  if (m.cause === 'stopped') return ['needs-you']
  const seen = { mark: taskEvents([standing(undefined)], undefined).seen.mark! }
  return taskEvents([standing(m)], seen).events.map(e => e.event).filter((e): e is WaitEvent => e === 'needs-you' || e === 'failed')
}

// `since`: only events saved after it (milliseconds). `limit`: a page of that many, oldest first, plus any
// others saved in the same millisecond as its last, so `next` never skips one. `shown`: a stored task
// id and its project as the user sees them. Each mark is judged by its own time: a clock set back leaves
// later marks with earlier times, and a retained mark after `since` is never dropped for those after it.
export function markEvents(tasks: Task[], q: { since: number, limit: number }, ctx: { now: number, shown: (id: string) => { id: string, project: string } }): PmEventsPage {
  const all: PmEvent[] = []
  let gap = false
  for (const t of tasks) {
    const marks = t.marks ?? []
    if (!marks.length) continue
    // A task keeps its last MAX_MARKS marks: with that many, older ones may be gone.
    if (marks.length >= MAX_MARKS && marks[0]!.at > q.since) gap = true
    let s: ReturnType<typeof ctx.shown> | undefined
    marks.forEach((m, i) => {
      if (m.at <= q.since) return
      for (const event of kindsOf(m, marks[i - 1])) {
        s ??= ctx.shown(t.id)
        all.push({ at: m.at, task: s.id, project: s.project, event, step: m.step, ...(m.cause ? { cause: m.cause } : {}), ...(m.end ? { end: m.end } : {}) })
      }
    })
  }
  // The same millisecond: by task, then by the order of its marks (the sort is stable).
  all.sort((a, b) => a.at - b.at || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0))
  let n = Math.min(q.limit, all.length)
  while (n < all.length && all[n]!.at === all[n - 1]!.at) n++
  const events = all.slice(0, n)
  return { events, next: events.at(-1)?.at ?? q.since, more: n < all.length, now: ctx.now, ...(gap ? { gap: true as const } : {}) }
}

// ?since= and ?limit=: whole numbers, once each (milliseconds; 1 to EVENTS_MAX_LIMIT). since is required, so a
// consumer that means "all that is kept" says so with 0, and a misspelt name is never read as that.
export function parseEventsQuery(q: Record<string, unknown>): { since: number, limit: number } | { refused: string } {
  const { since, limit } = q // a repeated one arrives as a list: refused
  if (!(typeof since === 'string' && /^\d{1,15}$/.test(since))) return { refused: 'since: milliseconds since the epoch (0 for all that is kept)' }
  if (limit !== undefined && !(typeof limit === 'string' && /^\d{1,6}$/.test(limit) && Number(limit) >= 1)) return { refused: `limit: 1 to ${EVENTS_MAX_LIMIT}` }
  return { since: Number(since), limit: limit === undefined ? EVENTS_DEFAULT_LIMIT : Math.min(Number(limit), EVENTS_MAX_LIMIT) }
}

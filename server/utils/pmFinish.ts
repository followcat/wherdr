// What an agent that ended its turn tells the user (state.ts notifyCorePane): one
// notification type (shared/notificationRules.ts), or nothing.
import { askedLines } from '../../shared/askedLines'
import type { NotificationEvent } from '../../shared/notificationRules'
import { LABEL } from '../../shared/pm/run'
import type { CoordinatorRecord, PmStore } from './pmStore'

// On a coordinator's record. turn: the user's message (wroteAt) whose answer was told.
// asks: the questions told since the user, or Alfred or a card for them (relayedAt), last wrote.
export interface Pushed { turn?: number, relayedAt?: number, asks: string[] }
// or: what it counts as for someone who switched `event` off. task: its task's agent.
// asks: the questions it is the first to tell.
export interface Finish { event: NotificationEvent, or?: NotificationEvent, task?: string, asks?: string[] }

// The user's message reached this terminal (or may have): a coordinator's next finish answers it.
// Apart from its turn (noteTurn), which is noted before the send, for what the user allows.
export async function userWroteTo(store: Pick<PmStore, 'coordinators' | 'updateCoordinator'>, terminal: string | undefined, at = Date.now()) {
  const c = terminal && (await store.coordinators()).find(x => x.terminal === terminal)
  if (c) await store.updateCoordinator(c.project, f => f.terminal === terminal ? { ...f, wroteAt: at } : null)
}

type Store = Pick<PmStore, 'coordinators' | 'updateCoordinator' | 'task'>
// said: the agent's last message.
export async function finishOf(store: Store, address: string, labels: Record<string, string> | undefined, said: () => Promise<string>): Promise<Finish | null> {
  const id = labels?.[LABEL.task]
  if (id) {
    const t = await store.task(id).catch(() => null)
    // It ended its turn on a wait the user was already told of, and that still waits. A told
    // needs-human is left to holdFinish: a turn begun after it (follow-up work) still tells its finish.
    if (t && t.state === 'waiting' && t.waitKind && asked.has(id)) return null
    return { event: t?.auto ? 'scheduled' : 'task-finished', task: id }
  }
  const c = (await store.coordinators().catch(() => [])).find(x => x.terminal === address)
  if (!c) return { event: 'finished' }
  const questions = askedLines(await said().catch(() => ''))
  // What it is and what is now told, from a record of its conversation.
  const tell = (f: CoordinatorRecord) => {
    const open = f.pushed && f.pushed.turn === f.wroteAt && f.pushed.relayedAt === f.relayedAt ? f.pushed.asks : []
    const fresh = questions.filter(q => !open.includes(q))
    // One answer per message of the user (or click on its card): a turn that ends later was started by wherdr or another agent.
    const kind: NotificationEvent = f.wroteAt !== f.pushed?.turn ? 'finished' : 'scheduled'
    const finish: Finish | null = fresh.length ? { event: 'ask', or: kind, asks: fresh } : questions.length && kind === 'scheduled' ? null : { event: kind }
    return { finish, pushed: { turn: f.wroteAt, relayedAt: f.relayedAt, asks: [...open, ...fresh].slice(-20) } }
  }
  let finish: Finish | null | undefined
  await store.updateCoordinator(c.project, (f) => {
    // Its conversation replaced while its last message was read: the new one's record is left alone.
    if (f.terminal !== address) return null
    const t = tell(f)
    finish = t.finish
    return { ...f, pushed: t.pushed }
  }).catch(() => {})
  // Not saved (projects switched off, or a conversation since replaced): what the record read says;
  // nothing is noted, so no answer either.
  if (finish === undefined) {
    const t = tell(c).finish
    finish = t && (t.event === 'ask' ? { ...t, or: 'scheduled' } : { event: 'scheduled' })
  }
  return finish
}

// Questions no push told after all (switched off, muted, no device reached): told when it repeats them.
export const asksNotTold = async (store: Pick<PmStore, 'coordinators' | 'updateCoordinator'>, terminal: string, asks: string[]) => {
  const c = (await store.coordinators()).find(x => x.terminal === terminal)
  if (c) await store.updateCoordinator(c.project, f => f?.pushed ? { ...f, pushed: { ...f.pushed, asks: f.pushed.asks.filter(q => !asks.includes(q)) } } : null)
}

// The finish of a task's agent, held until the engine has read its report (a pass
// every minute): a task that then waits for the user says it itself, in one push
// (pmDecisions.ts). told: tasks told already, whose finish of a turn begun before that
// goes. later: those whose question is left to its coordinator, whose finish stays held
// until it is told or answered. In memory: a restart drops what is held.
export const FINISH_HOLD_MS = 90_000
let held: { task: string, at: number, since: number, send: () => Promise<unknown> }[] = []
// What the user was told, for a finish that comes after it (the agent's last words, the settle):
// handed: when a task was last told of (a review, a stop, its agent's wait, a needs-human push);
// the finish of a turn begun before is that tell's, answered or not. asked: the tasks whose
// agent's wait was told and still waits.
const handed = new Map<string, number>()
let asked: ReadonlySet<string> = new Set()
const DAY = 24 * 3600_000
export const handedOver = (task: string, at: number) => {
  // A turn begun a day before a finish is not followed.
  for (const [k, t] of handed) if (at - t > DAY) handed.delete(k)
  handed.set(task, Math.max(at, handed.get(task) ?? at))
}
export const stillAsked = (tasks: ReadonlySet<string>) => { asked = tasks }
export const resetTold = () => { handed.clear(); asked = new Set() }
const told = (task: string, since: number) => since <= (handed.get(task) ?? -1)
// since: when the turn that ended began (0: not known, before wherdr saw it).
export const holdFinish = (task: string, send: () => Promise<unknown>, at = Date.now(), since = 0) => {
  if (!told(task, since)) held.push({ task, at, since, send })
}
// The finishes of turns begun up to at (a needs-human said then): a later turn's stays.
export const dropFinishes = (task: string, at: number) => { held = held.filter(f => f.task !== task || f.since > at) }
export function dueFinishes(now: number, tasks: ReadonlySet<string> = new Set(), later: ReadonlySet<string> = new Set()) {
  held = held.filter(f => !(tasks.has(f.task) && told(f.task, f.since)))
  const due = held.filter(f => now - f.at >= FINISH_HOLD_MS && !later.has(f.task))
  held = held.filter(f => !due.includes(f))
  return due
}

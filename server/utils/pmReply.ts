// The user answers a task's agent directly, from its conversation (prompt.post.ts). Nobody else
// would learn it, so it is told:
// - the task's log line and `Task.replied` (its sheet: "You replied to the agent at 14:05"),
// - an `Elsewhere` entry on the task's coordinator and on Alfred (shared/pm/elsewhere.ts), said in
//   their next ordinary wake (noticeLines, pmWakes.ts). It never wakes them by itself.
//   Kept apart from the coordinator's record, in the store's queue (updateReplies): replies at once all
//   stay, and no save of the record from an older copy drops one.
// Nothing here moves a task's step, guards or state, or its agent's labels.
import { randomUUID } from 'node:crypto'
import { MAIN } from '../../shared/pm/coordinator'
import { noticeText, recordElsewhere, type Elsewhere } from '../../shared/pm/elsewhere'
import { showIds } from '../../shared/pm/projectKey'
import { isSlashCommand } from '../../shared/queuedMatch'
import { coordinatorKey } from '../../shared/pm/workspace'
import type { Run, Task } from '../../shared/pm/run'
import type { PmStore } from './pmStore'

export const SAID_CHARS = 80
// The first words of what the user said, on one line.
export const saidOf = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > SAID_CHARS ? `${one.slice(0, SAID_CHARS - 1).trimEnd()}…` : one
}

// Sends the user's message (`send`: coreSend given this beforeSend) and logs it as a reply only when
// this request typed it: not a retry of one already typed or being typed, not one held while the agent installs.
export async function sendThenLog<R>(send: (beforeSend: () => Promise<void>) => Promise<R>, before: () => Promise<void>, log: () => Promise<unknown>): Promise<R> {
  let typing = false
  const sent = await send(async () => { typing = true; await before() })
  if (typing && !(sent && typeof sent === 'object' && 'queued' in sent && sent.queued)) await log().catch(() => {})
  return sent
}

// What the engine accepted last from a task's agent: a report, a verdict (its step) or a question.
// A change while the user's message is being sent means the agent answered meanwhile.
const responseOf = (t: Task) => JSON.stringify([t.workReports?.length, t.workReports?.at(-1), t.work, t.step, t.question])

// The run the user's message to the agent in `terminal` answers: the newest run of a task there (worker or
// reviewer, not ended) only; a slash command answers none. With its task's response state, noted before the send.
export interface ReplyTarget { run: Run, response: string }
export async function replyTarget(store: PmStore, terminal: string | undefined, text: string): Promise<ReplyTarget | undefined> {
  if (!terminal || !saidOf(text) || isSlashCommand(text) || !(await store.enabled())) return undefined
  const run = (await store.runs())
    .filter(r => r.terminal === terminal && r.state !== 'ended' && (r.role === 'worker' || r.role === 'reviewer'))
    .reduce<Run | undefined>((a, r) => (!a || r.startedAt > a.startedAt || (r.startedAt === a.startedAt && r.id > a.id) ? r : a), undefined)
  const task = run && await store.task(run.task)
  return run && task ? { run, response: responseOf(task) } : undefined
}

// Logs the user's message once sent (`target`: noted before the send, else now). Returns whether it was
// logged. The sheet's mark is set only when the agent's response did not change during the send.
export async function userRepliedTo(store: PmStore, terminal: string | undefined, text: string, now = Date.now(), target?: ReplyTarget | null): Promise<boolean> {
  const t = target === undefined ? await replyTarget(store, terminal, text) : target
  if (!t) return false
  const said = saidOf(text), role = t.run.role as 'worker' | 'reviewer'
  const task = await store.updateTask(t.run.task, x => ({ ...x, ...(responseOf(x) === t.response ? { replied: { at: now, role, said } } : {}) }), { by: 'user', text: `you replied to the ${role}: ${said}` })
  if (!task) return false
  const projects = await store.projects()
  const entry: Elsewhere = { id: randomUUID(), task: task.id, shown: showIds(projects, task.id), at: now, role, said }
  for (const key of new Set([coordinatorKey(task.project, projects), MAIN]))
    await store.updateReplies(key, list => recordElsewhere(list, entry, now))
  return true
}

const pad = (n: number) => String(n).padStart(2, '0')
// In UTC: the server's zone need not be the user's (noticeText says UTC).
export const hhmm = (at: number) => { const d = new Date(at); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` }

const NOTICES = 10
// What a wake says of the entries not said yet, one line each, oldest first, and the ids it says:
// only those are dropped once sent; the ones past the cap are counted and wait for the next wake.
export function noticeLines(list: readonly Elsewhere[] | undefined): { lines: string[], ids: string[] } {
  const all = list ?? [], said = all.slice(0, NOTICES)
  return {
    lines: [...said.map(e => noticeText(e, hhmm(e.at))), ...(all.length > NOTICES ? [`and ${all.length - NOTICES} more direct replies of the user to tasks' agents, said at your next wake`] : [])],
    ids: said.map(e => e.id),
  }
}

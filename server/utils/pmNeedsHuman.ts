// A worker's `needs-human: <kind> <url>` report carried out (rules in
// shared/pm/needsHuman.ts): saved on the task, and a push straight to the user
// with a link to the task, sent again at 5 and 15 minutes while it is not cleared.
import { NEEDS_HUMAN_CMD, needsHumanDue, needsHumanOpen, parseNeedsHuman, type NeedsHuman } from '../../shared/pm/needsHuman'
import type { Run, Task } from '../../shared/pm/run'
import { showIds, shownTaskId } from '../../shared/pm/projectKey'
import type { PmLaunchDeps } from './pmLaunch'
import type { PmStore } from './pmStore'
import { notificationAllowed } from './notificationRules'
import { HerdrError } from './herdr'
import { dropFinishes, handedOver } from './pmFinish'
import { pushSend } from './push'

export async function needsHumanReport(deps: PmLaunchDeps, run: Run, label: string, now: number) {
  const { store } = deps
  const task = await store.task(run.task)
  if (!task || task.step?.done) return
  const said = parseNeedsHuman(label)
  if (!said) return void await deps.call('terminal.send', { terminal: run.terminal, text: `Not understood. Say it as: ${NEEDS_HUMAN_CMD}` }, 30000)
  if (said === 'clear') {
    if (task.needsHuman) await store.logTask({ ...task, needsHuman: undefined }, 'engine', `needs a person: over (${task.needsHuman.kind})`)
    return
  }
  // The same ask said again keeps its clock: no second first push.
  if (task.needsHuman?.kind === said.kind && task.needsHuman.url === said.url) return
  await store.logTask({ ...task, needsHuman: { ...said, at: now, pushed: 0, step: task.step!.at } }, 'engine', `needs a person: ${said.kind}${said.url ? ` ${said.url}` : ''}`)
  await needsHumanTick(store, now)
}

// The user's Done, go on (Tasks to review, the To do tab): the person did what was
// needed. The ask ends as with `needs-human: clear`, and its worker, when running, is told.
export const needsHumanDoneText = (kind: string) => `I did it: ${kind}. Go on.`
export async function needsHumanDone(deps: Pick<PmLaunchDeps, 'store' | 'call'>, id: unknown): Promise<Task> {
  const { store } = deps
  const task = await store.task(id)
  const n = task && needsHumanOpen(task)
  if (!task || !n) throw new HerdrError('stale', 'The task no longer needs a person')
  const run = (await store.runs()).find(r => r.id === task.run)
  if (run?.terminal && run.state !== 'ended') await deps.call('terminal.send', { terminal: run.terminal, text: showIds(await store.projects(), needsHumanDoneText(n.kind)) }, 30000)
  // On the task as it is now (the send may take a while): only this ask ends, whatever else changed meanwhile.
  const same = (x: Task) => x.needsHuman?.kind === n.kind && x.needsHuman.url === n.url && x.needsHuman.at === n.at
  const done = await store.updateTask(task.id, x => (same(x) ? { ...x, needsHuman: undefined } : null), { by: 'user', text: `needs a person: done (${n.kind})` })
  return done ?? (await store.task(task.id)) ?? task
}

type Notify = (task: Task, n: NeedsHuman, shown: string, again: boolean) => Promise<number>

const askAllowed = (task: Pick<Task, 'machine' | 'project'>) =>
  notificationAllowed('ask', { workspaces: [] }, undefined, { machine: task.machine ?? '', project: task.project, board: true })
const pushNotify: Notify = (task, n, shown, again) => pushSend({
  title: `${shown} needs you now${again ? ' (again)' : ''}`, body: `${task.title}: ${n.kind}${n.url ? ` ${n.url}` : ''}`.slice(0, 200),
  tag: `pm-needs-human-${task.id}`, url: `/#/board?task=${encodeURIComponent(task.id)}`,
})

// The pushes due: noted on the task before sending, so a failure never repeats one.
// Whether it went is noted too: its agent's finish and the grouped push give way to it only then.
// One that is done, stopped or archived, or whose step moved on, is over.
export async function needsHumanTick(store: PmStore, now = Date.now(), notify: Notify = pushNotify, allow: (task: Task) => Promise<boolean> = askAllowed) {
  const projects = await store.projects()
  for (const task of await store.tasks()) {
    const n = task.needsHuman
    if (!n) continue
    if (task.step?.done || task.stopped || task.archived || !needsHumanOpen(task)) { await store.logTask({ ...task, needsHuman: undefined }, 'engine', `needs a person: over (${n.kind})`); continue }
    // Its finish gives way for the turn that said it, never a later one (also after a restart).
    if (n.told) handedOver(task.id, n.at)
    if (!needsHumanDue(n, now)) continue
    const allowed = await allow(task).catch(() => false)
    await store.saveTask({ ...task, needsHuman: { ...n, pushed: n.pushed + 1, ...(allowed ? { told: true as const } : {}) } })
    if (!allowed) continue
    if (await notify(task, n, shownTaskId(projects, task.id), n.pushed > 0).catch(() => 0)) { dropFinishes(task.id, n.at); handedOver(task.id, n.at) }
    // No device reached: told only if an earlier one did.
    else if (!n.told) await store.updateTask(task.id, t => t.needsHuman?.at === n.at ? { ...t, needsHuman: { ...t.needsHuman, told: undefined } } : null)
  }
}

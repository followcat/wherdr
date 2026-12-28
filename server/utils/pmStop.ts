// Stops a task (its agents end through herdr-core; worktree, branch and work
// stay), takes a stopped one up again, and removes one never started. Never
// merges, never deletes a branch; Archive removes the worktree (pmCleanup.ts).
import { HerdrError } from './herdr'
import { startTask, type PmLaunchDeps } from './pmLaunch'
import { cleanTask } from './pmCleanup'
import { onEvent } from '../../shared/pm/steps'
import { archiveRefusal, archivedStep, continueText, doneTurnRepair, stepShapeRepair, handoverText, removeRefusal, resumeRefusal, stopRefusal, stoppedTask, type Resume, type Stopper } from '../../shared/pm/stop'
import { taskPlan, type Run, type Task } from '../../shared/pm/run'
import { ownLast, taskWorker } from '../../shared/pm/attempts'
import { killTerminal } from './pmProcs'
import { keptSession, lostNote, noteSession } from './pmSession'
import { roomParked, roomPauseRefusal, roomResumeText } from '../../shared/pm/park'
import { currentStep } from '../../shared/pm/steps'
import { interruptedWhy } from '../../shared/pm/recovery'
import { loginStopped } from '../../shared/pm/incident'

export async function load(deps: PmLaunchDeps, id: unknown) {
  const task = await deps.store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  const p = (await deps.store.projects()).find(x => x.key === task.project)
  const t = p ? await deps.store.workflow(p.key) : null
  return { task, plan: t ? taskPlan(t, task, p) : [] }
}

// logBy: the task log's author ('user', 'coordinator KEY').
export async function stopTask(deps: PmLaunchDeps, id: unknown, by: Stopper, why: string, logBy: string): Promise<Task> {
  const { store } = deps
  const { task } = await load(deps, id)
  const refused = stopRefusal(task, by)
  if (refused) throw new HerdrError('refused', refused)
  const reason = why.trim().slice(0, 300) || 'no reason given'
  // Saved first: from now on the engine's passes leave the task alone.
  const saved = await store.logTask(stoppedTask(task, { by: by.who === 'user' ? 'the user' : 'the coordinator', why: reason, at: Date.now() }), logBy, `stopped: ${reason}`)
  return endAgents(deps, saved, 'stopped')
}

// A coordinator pauses a started task to free its machine (task stop --for-room):
// parked, its agents end, nothing asked of the user; resumeParked (pmPark.ts) takes it up again once there is room.
export async function pauseForRoom(deps: PmLaunchDeps, id: string, why: string, by: string) {
  const { store } = deps
  const { task, plan } = await load(deps, id)
  const holder = task.step ? currentStep(plan, task.step)?.holder : undefined
  const live = await Promise.all((await store.runs()).filter(r => r.task === task.id && r.state !== 'ended').map(r => noteSession(deps, r)))
  const worker = taskWorker(live, task)
  const refused = roomPauseRefusal(task, holder, live.length > 0, worker)
  if (refused) throw new HerdrError('refused', refused)
  const machine = worker!.machine // refused without one
  const label = deps.machines().find(m => m.key === machine)?.label || machine || 'its machine'
  const reason = why.trim().slice(0, 300) || 'no reason given'
  const saved = await store.logTask(roomParked(task, machine, label, reason, Date.now()), by, `paused for room on ${label}: ${reason}`)
  return endAgents(deps, saved, 'released', ' to free room on its machine')
}

// Ends the task's agents through herdr-core, one log line each; the worktree,
// the branch and the files stay. `why`: added to the line ("after 10 minutes idle").
export async function endAgents(deps: Pick<PmLaunchDeps, 'store' | 'call'> & Parameters<typeof noteSession>[0], task: Task, endedBy: 'stopped' | 'released', why = '', extra: Partial<Run> = {}): Promise<Task> {
  const { store } = deps
  let saved = task
  // An omp worker's session is only readable while it runs: noted on each before the worker is picked.
  const live = await Promise.all((await store.runs()).filter(x => x.task === task.id && x.state !== 'ended').map(x => noteSession(deps, x)))
  for (const r of ownLast(live, [task])) {
    const err = r.terminal ? await killTerminal(deps, r.terminal).then(() => '', (e: Error) => e.message) : ''
    await store.saveRun({ ...r, state: 'ended', endedBy, ...(endedBy === 'released' ? { endedAt: Date.now() } : {}), ...extra })
    saved = await store.logTask(saved, 'engine', err ? `could not end the ${r.role} (${err}): close its terminal by hand` : `ended the ${r.role} (${r.program} ${r.model})${why}; its worktree stays`)
  }
  return saved
}

// Once at start: a stored step missing its proofs or rounds gets them empty,
// and done tasks archived while their step waited for the user leave Your turn.
export async function repairDoneTasks(store: Pick<PmLaunchDeps['store'], 'tasks' | 'saveTask'>) {
  for (const task of await store.tasks()) {
    const shaped = stepShapeRepair(task)
    const fixed = doneTurnRepair(shaped ?? task) ?? shaped
    if (fixed) await store.saveTask(fixed)
  }
}

// A task never started, removed from the board; the project's log keeps who and why.
export async function removeTask(deps: Pick<PmLaunchDeps, 'store'>, id: unknown, by: Stopper, why: string, logBy: string) {
  const { store } = deps
  const task = await store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  const refused = removeRefusal(task, await store.runs(), await store.tasks(), by)
  if (refused) throw new HerdrError('refused', refused)
  await store.removeTask(task, logBy, `removed ${task.id} "${task.title}": ${why.trim().slice(0, 300) || 'no reason given'}`)
  return { removed: task.id }
}

export async function resumeTask(deps: PmLaunchDeps, id: unknown, how: Resume, by: Stopper, logBy: string): Promise<Task> {
  const { store } = deps
  const { task: loaded, plan } = await load(deps, id)
  // Stopped on a login failure (no longer resumed by itself): Start again takes it up as a stopped task.
  const login = loginStopped(loaded) && !loaded.stopped ? loaded.recovery! : undefined
  const task = login ? { ...loaded, stopped: { by: 'the engine', why: interruptedWhy(login), at: login.at } } : loaded
  const s = task.step!
  const refused = resumeRefusal(task, how, by, plan[s?.at ?? -1])
  if (refused) throw new HerdrError('refused', refused)
  // Paused for room (park.ts): no longer once it goes on, whichever way.
  const room = task.parked?.room ? task.parked : undefined
  const going = { ...task, stopped: undefined, waiting: undefined, waitKind: undefined, ...(room ? { parked: undefined } : {}) }
  if (how === 'archive') return archiveGoing(deps, going, logBy, 'archived; its worktree goes, its branch stays')
  if (how === 'as-is') {
    const r = onEvent(plan, s, { kind: 'skip' }, Date.now())
    if (r.refused) throw new HerdrError('refused', r.refused)
    const next = r.state.done ? 'done' : `on to ${plan[r.state.at]!.id}`
    return store.logTask({ ...going, state: 'working', step: r.state }, logBy, `${plan[s.at]!.id}: taken as it is, ${next}`)
  }
  // Continue: a new agent for the step, in the same worktree; a worker reads a handover note first.
  const runs = await store.runs()
  // The agent still on its login prompt ends first, as the engine's restart does (pmRecovery.ts).
  const stuck = login && runs.find(r => r.id === login.run && r.state !== 'ended')
  if (stuck) {
    if (stuck.terminal) await killTerminal(deps, stuck.terminal).catch(() => {})
    await store.saveRun({ ...stuck, state: 'ended', endedBy: 'exit' })
  }
  const worker = taskWorker(runs, task)
  const paused = room && !task.stopped ? { ...task, stopped: { by: 'the coordinator', why: `it paused the task to free room on ${room.room}: ${room.need}`, at: room.at } } : undefined
  const atWorker = plan[s.at]?.holder === 'worker' && !!worker
  // A stopped omp worker goes on in its conversation, unless the task's agent or model changed meanwhile (keptSession).
  const omp = atWorker && worker.program === 'omp'
  const kept = worker && (paused || omp) ? await keptSession(deps, worker) : {}
  const handover = atWorker ? handoverText(paused ?? task, plan, worker.branch, omp && kept.session ? undefined : worker) : undefined
  const resume = kept.session ? { resume: { session: kept.session, text: paused ? roomResumeText(room!) : continueText(task, worker!.instructions), program: worker!.program, agent: worker!.agent, model: worker!.model } } : {}
  // Paused, not stopped: still working, its worker started again (the same conversation when it can).
  if (paused) await store.saveTask(going)
  let started = await startTask(deps, task.id, { handover, by: logBy, ...(paused ? { revive: true as const } : {}), ...resume })
  if (paused && started.state !== 'working') started = await store.saveTask({ ...started, parked: room })
  // It could not start: now a failure of its own, no longer the stop.
  if (started.stopped) started = await store.saveTask({ ...started, stopped: undefined })
  return store.logTask(started, logBy, started.state === 'working' ? `${plan[s.at]?.id ?? 'step'}: continued${lostNote(kept.lost)}` : `could not continue: ${started.waiting ?? ''}`)
}

// Saved first (the engine's passes then leave it alone), its agents end, its worktree goes.
async function archiveGoing(deps: PmLaunchDeps, going: Task, logBy: string, text: string) {
  const archived = await endAgents(deps, await deps.store.logTask({ ...going, state: 'working', step: archivedStep(going.step!) }, logBy, text), 'stopped')
  void cleanTask(deps, going.id).catch(() => {})
  return archived
}

// The coordinator archives a task on the user's words (task archive, task stop --archive),
// as the sheet's Archive does, stopping it first when it runs. Never merges anything.
export async function archiveTask(deps: PmLaunchDeps, id: unknown, c: { said: string, why?: string, userTurn: boolean }, logBy: string): Promise<Task> {
  const { task } = await load(deps, id)
  const refused = archiveRefusal(task, await deps.store.tasks(), c.userTurn)
  if (refused) throw new HerdrError('refused', refused)
  const parked = task.parked?.room ? undefined : task.parked
  // archived: off the board at once, in the Archived list (the sheet's Archive leaves it in Done until its delay).
  const going = { ...task, stopped: undefined, waiting: undefined, waitKind: undefined, parked, archived: Date.now() }
  const why = c.why?.trim() ? ` (${c.why.trim().slice(0, 300)})` : ''
  return archiveGoing(deps, going, logBy, `archived on the user's message "${c.said.slice(0, 500)}"${why}; its worktree goes, its branch stays`)
}

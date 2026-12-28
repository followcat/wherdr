// Continue with another agent (WHR-944): a task's worker or reviewer on a usage
// limit hands its step to another agent through the existing actions: the
// limited one stops (task stop), the task's agent changes (task edit --agent,
// with the workflow's model for that program), and the task goes on (Continue)
// in the same worktree, in a new conversation told that the earlier work is there.
import { HerdrError } from './herdr'
import { holdStart, type PmLaunchDeps } from './pmLaunch'
import { currentStep } from '../../shared/pm/steps'
import { switchPrefs, taskPlan, type Run, type Task } from '../../shared/pm/run'
import { PROGRAMS } from '../../shared/pm/workflow'
import { taskRun } from '../../shared/pm/attempts'
import type { NamedAgent } from '../../shared/pm/namedAgents'

export const LIMIT_WHY = 'usage limit'
export interface SwitchDeps {
  store: PmLaunchDeps['store']
  named: () => Promise<NamedAgent[]>
  // Its pane shows a live usage limit.
  limited: (terminal: string) => boolean
  // The user's Stop (why: LIMIT_WHY), then Continue.
  stop: (id: string) => Promise<Task>
  resume: (id: string) => Promise<Task>
}

// Tasks whose worker changes, and by what: the user's switch (its stop, or its
// start) or the engine's fallback (pmAdvance.ts). One at a time: the other is
// refused with a message, or (the engine's) left for the next tick.
const moving = new Map<string, string>()
export function holdSwitch(id: string, what: string): (() => void) | undefined {
  if (moving.has(id)) return
  moving.set(id, what)
  return () => { if (moving.get(id) === what) moving.delete(id) }
}

// Answers once the limited agent stopped and the agent changed; the start goes on behind.
export async function switchAgent(deps: SwitchDeps, id: unknown, role: unknown, agent: unknown): Promise<Task> {
  const { store } = deps
  const asked = await store.task(id)
  if (!asked) throw new HerdrError('not_found', 'Unknown task')
  if (role !== 'worker' && role !== 'reviewer') throw new HerdrError('bad_input', 'role: worker or reviewer')
  if (typeof agent !== 'string' || !agent.trim()) throw new HerdrError('bad_input', 'agent: a program or a named agent')
  const what = `the user's switch to ${agent.trim()}`
  const release = holdSwitch(asked.id, what)
  if (!release) throw new HerdrError('refused', `${asked.id} is moving (${moving.get(asked.id)}): try again in a moment`)
  // No start of that agent runs meanwhile (a Continue, the engine's, with its own pick of agent):
  // its older copy of the task would be saved over the pick. Freed before the switch's own start.
  const unstart = holdStart(asked.id, role, what)
  if (!unstart) {
    release()
    throw new HerdrError('refused', `${asked.id}'s ${role} is starting: try again in a moment`)
  }
  let task: Task, from: string, saved: Task | null
  try {
    ({ task, from } = await checked(deps, asked.id, role, agent.trim()))
    if (!task.stopped) await deps.stop(task.id)
    // The user's pick holds for the rest of the step: no worker fallback after it.
    saved = await store.updateTask(task.id, x => ({ ...x, prefs: task.prefs, ...(role === 'worker' && x.step ? { picked: x.step.since } : {}) }), { by: 'user', text: `switched the ${role} from ${from} to ${agent.trim()} (${LIMIT_WHY}), in a new conversation` })
  } catch (e) {
    release()
    throw e
  } finally { unstart() }
  void deps.resume(task.id)
    .catch(async (e: Error) => { const x = await store.task(task.id); if (x) await store.logTask(x, 'engine', `could not start ${agent.trim()}: ${e.message}`) })
    .catch(() => {})
    .finally(release)
  return saved ?? task
}

// The task, read again once held, its new prefs in it, and the agent it leaves; or why the switch is refused.
async function checked(deps: SwitchDeps, id: string, role: 'worker' | 'reviewer', agent: string): Promise<{ task: Task, from: string }> {
  const { store } = deps
  const task = (await store.task(id))!
  if (task.step?.acting) throw new HerdrError('refused', `${task.id} is moving: try again in a moment`)
  if (!task.step?.started || task.step.done) throw new HerdrError('refused', `${task.id} is not at a step`)
  const run: Run | undefined = taskRun(await store.runs(), task, role)
  const live = run && run.state !== 'ended' && run.terminal ? run.terminal : undefined
  if (!(live && deps.limited(live)) && task.stopped?.why !== LIMIT_WHY) throw new HerdrError('refused', `${task.id}'s ${role} is not on a usage limit`)
  const p = (await store.projects()).find(x => x.key === task.project)
  const t = p ? await store.workflow(p.key) : null
  if (!t) throw new HerdrError('refused', `${task.id}'s project has no workflow`)
  if (currentStep(taskPlan(t, task, p), task.step)?.holder !== role) throw new HerdrError('refused', `${task.id} is at a step its ${role} does not hold`)
  // The workflow's model for the new agent's program, as task edit --agent picks it.
  const r = switchPrefs(t, task, role, agent, await deps.named())
  if ('reason' in r) throw new HerdrError('refused', r.reason)
  return { task: { ...task, prefs: r.prefs }, from: run ? run.agent || run.program : 'its agent' }
}

// The agents Continue with… offers for a task's worker or reviewer: the programs
// and named agents its switch accepts (switchPrefs), the machine's set is the menu's.
export async function switchable(deps: Pick<SwitchDeps, 'store' | 'named'>, id: unknown, role: unknown): Promise<string[]> {
  const task = await deps.store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  if (role !== 'worker' && role !== 'reviewer') throw new HerdrError('bad_input', 'role: worker or reviewer')
  const t = await deps.store.workflow(task.project)
  if (!t) return []
  const named = await deps.named()
  return [...PROGRAMS, ...named.map(a => a.name)].filter(a => !('reason' in switchPrefs(t, task, role, a, named)))
}

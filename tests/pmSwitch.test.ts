import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { LIMIT_WHY, switchAgent, switchable, type SwitchDeps } from '../server/utils/pmSwitch'
import { stoppedTask } from '../shared/pm/stop'
import { initialState } from '../shared/pm/steps'
import type { Run } from '../shared/pm/run'
import type { Template } from '../shared/pm/workflow'

const template: Template = {
  id: 'vibe', instructions: '', prefs: { agent: 'claude', model: 'opus', models: { codex: 'gpt-5.5' } },
  taskTypes: { simple: { steps: [{ id: 'work', holder: 'worker', ends: 'report' }, { id: 'review', holder: 'reviewer', ends: 'verdict', sendBack: 'work' }] } },
  steps: {},
}
const run = (role: Run['role'], over: Partial<Run> = {}): Run => ({
  id: `r-${role}`, task: 'WEB-1', role, program: 'claude', model: 'opus', machine: '', worktree: '/w', branch: 'task/WEB-1',
  instructions: '/i.md', attempt: 1, state: 'running', startedAt: 1, terminal: `t-${role}`, ...over,
})

let dir = '', n = 0
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-switch-')) })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

async function setup(at = 0, limited = true) {
  const store: PmStore = createPmStore(path.join(dir, String(++n)))
  await store.setEnabled(true)
  await store.saveTemplate(template)
  await store.addProject({ key: 'WEB', machine: 'm1', path: '/home/u/web', template: 'vibe' }, async (_m, p) => p)
  const added = await store.addTask({ project: 'WEB', title: 'Fix it', type: 'simple' })
  await store.saveTask({ ...added, state: 'working', step: { ...initialState(), started: true, at, since: 5, told: 5 } })
  await store.saveRun(run('worker'))
  await store.saveRun(run('reviewer', { program: 'codex', model: 'gpt-5.5' }))
  const calls: string[] = []
  let release: () => void = () => {}
  const held = new Promise<void>((r) => { release = r })
  const deps: SwitchDeps = {
    store, named: async () => [], limited: () => limited,
    stop: vi.fn(async (id: string) => { calls.push('stop'); return store.saveTask(stoppedTask((await store.task(id))!, { by: 'the user', why: LIMIT_WHY, at: 9 })) }),
    resume: vi.fn(async (id: string) => { calls.push('resume'); await held; return (await store.task(id))! }),
  }
  return { store, deps, calls, release }
}

it('stops the limited worker, changes its agent to the workflow\'s model for it, starts it again, and logs who switched and why', async () => {
  const { deps, calls, release } = await setup()
  const task = await switchAgent(deps, 'WEB-1', 'worker', 'codex')
  expect(task.prefs).toEqual({ agent: 'codex' })
  expect(task.log!.at(-1)).toMatchObject({ by: 'user', text: 'switched the worker from claude to codex (usage limit), in a new conversation' })
  // Answered before the start ends; a second click meanwhile is refused.
  expect(calls).toEqual(['stop', 'resume'])
  await expect(switchAgent(deps, 'WEB-1', 'worker', 'claude')).rejects.toThrow(/moving/)
  release()
})

it('switches the reviewer at its review step; refused off a limit, at a step the role does not hold, or while an action runs', async () => {
  const { deps, release } = await setup(1)
  await expect(switchAgent(deps, 'WEB-1', 'worker', 'codex')).rejects.toThrow(/does not hold/)
  expect((await switchAgent(deps, 'WEB-1', 'reviewer', 'claude')).prefs).toEqual({ reviewAgent: 'claude' })
  release()
  const off = await setup(0, false)
  await off.store.saveTask({ ...(await off.store.task('WEB-1'))!, stopped: undefined })
  await expect(switchAgent(off.deps, 'WEB-1', 'worker', 'codex')).rejects.toThrow(/not on a usage limit/)
  const t = (await off.store.task('WEB-1'))!
  await off.store.saveTask({ ...t, stopped: { by: 'the user', why: LIMIT_WHY, at: 9 }, step: { ...t.step!, acting: true } })
  await expect(switchAgent(off.deps, 'WEB-1', 'worker', 'codex')).rejects.toThrow(/moving/)
  expect(off.deps.stop).not.toHaveBeenCalled()
})

it('offers only the agents its switch accepts: on a workflow without prefs.models, no other program than the workflow\'s', async () => {
  const { store, deps, release } = await setup()
  const { models: _, ...prefs } = template.prefs!
  await store.saveWorkflow('WEB', { ...template, prefs })
  // omp, Qwen and Copilot take any provider's model.
  expect(await switchable(deps, 'WEB-1', 'worker')).toEqual(['claude', 'omp', 'qwen', 'copilot'])
  await expect(switchAgent(deps, 'WEB-1', 'worker', 'codex')).rejects.toThrow(/Claude model; codex needs a Codex model/)
  release()
})

it('picks the agent of the task\'s own fallback: not checked against the pick, the fallback is off for the step', async () => {
  const { store, deps, release } = await setup()
  const fallback = { fallbackAgent: 'codex', fallbackModel: 'gpt-6.1-sol' }
  await store.saveTask({ ...(await store.task('WEB-1'))!, prefs: fallback })
  expect(await switchable(deps, 'WEB-1', 'worker')).toContain('codex')
  expect(await switchAgent(deps, 'WEB-1', 'worker', 'codex')).toMatchObject({ prefs: { ...fallback, agent: 'codex' }, picked: 5 })
  release()
})

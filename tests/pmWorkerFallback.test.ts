// The worker's fallback (prefs fallbackAgent, fallbackModel): started instead
// when the worker's account is out at a start, or when a running worker hits
// its usage limit (once per step); none set, nothing changes.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { advanceTick } from '../server/utils/pmAdvance'
import { wherdr } from '../shared/pm/examples'
import { modelRefusal, taskAgents, workerFallback, type Task } from '../shared/pm/run'
import { switchAgent } from '../server/utils/pmSwitch'
import { stoppedTask } from '../shared/pm/stop'
import { validateTemplate, type Prefs } from '../shared/pm/workflow'

const FALLBACK = { fallbackAgent: 'codex', fallbackModel: 'gpt-6.1-sol' }

describe('the worker fallback pair', () => {
  const task = (prefs: Task['prefs'] = {}) => ({ type: 'simple', prefs })
  it('both or none, under the reviewer\'s rules, checked at save and at task add', () => {
    const errors = (prefs: Prefs) => validateTemplate({ ...wherdr, prefs: { ...wherdr.prefs, ...prefs } }, []).map(e => [e.path, e.message])
    expect(errors(FALLBACK)).toEqual([])
    expect(errors({ fallbackAgent: 'codex' })).toEqual([['prefs.fallbackAgent', 'fallbackAgent and fallbackModel go together']])
    expect(errors({ fallbackAgent: 'codex', fallbackModel: 'sonnet' })).toContainEqual(['prefs.fallbackModel', 'model sonnet is a Claude model; codex needs a Codex model: set prefs.fallbackModel (task type simple)'])
    // Never the worker's account (it is out when the fallback starts); a named agent may wrap another.
    const named = [{ name: 'claude-b', program: 'claude', command: 'claude-b', machines: ['m1'] }]
    expect(errors({ fallbackAgent: 'claude', fallbackModel: 'claude-sonnet-5-5' })).toContainEqual(['prefs.fallbackAgent', 'The fallback worker must use another account than the worker (claude): it starts when the worker\'s account is out (task type simple)'])
    expect(workerFallback(wherdr, task({ fallbackAgent: 'claude-b', fallbackModel: 'claude-sonnet-5-5' }), named)).toMatchObject({ program: 'claude', agent: 'claude-b' })
    // Its named agent is one the task's machine needs.
    expect(taskAgents(wherdr, task({ fallbackAgent: 'claude-b', fallbackModel: 'claude-sonnet-5-5' }) as Task, named)).toEqual(['claude-b'])
    // Not the reviewer's model when the reviewer is another model than the worker.
    const review = { reviewAgent: 'codex', reviewModel: 'gpt-6.1-sol' }
    expect(errors({ ...review, ...FALLBACK })).toContainEqual(['prefs.fallbackModel', 'The fallback worker must use another model than the reviewer (gpt-6.1-sol) (task type simple)'])
    expect(modelRefusal(wherdr, task({ ...review, ...FALLBACK }))).toBe('The fallback worker must use another model than the reviewer (gpt-6.1-sol)')
    expect(workerFallback(wherdr, task(FALLBACK))).toEqual({ program: 'codex', model: 'gpt-6.1-sol' })
    expect(workerFallback(wherdr, task())).toBeUndefined()
    expect(modelRefusal(wherdr, task({ fallbackModel: 'gpt-6.1-sol' }))).toBe('fallbackAgent and fallbackModel go together')
  })
})

describe('the worker fallback on the server', () => {
  let dir = '', n = 0
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-fallback-')) })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  // A task on m1 whose Claude account is `out` (the engine's reading), its panes' usage limits in `limited`.
  async function setup(prefs: Prefs, out = false, opts: { kill?: () => Promise<unknown>, run?: (n: number) => void, read?: () => Promise<unknown> } = {}) {
    const store = createPmStore(path.join(dir, String(++n)))
    await store.setEnabled(true)
    await store.saveTemplate({ ...wherdr, prefs: { ...wherdr.prefs, ...prefs } })
    await store.addProject({ key: 'WH', machine: 'm1', path: '/home/u/wh', template: 'wherdr' }, async (_m, p) => p)
    await store.addTask({ project: 'WH', title: 'Fix it', type: 'simple' })
    const calls: [string, Record<string, unknown>][] = [], files: Record<string, string> = {}, limited = new Set<string>()
    const call = async (method: string, p: Record<string, unknown>) => {
      calls.push([method, p])
      if (method === 'machine.exec') {
        const [, , script, , ...args] = p.argv as string[]
        if (script!.includes('command -v')) return { code: 0, stdout: Buffer.from('claude\ncodex').toString('base64') }
        if (script!.includes('$HOME')) return { code: 0, stdout: Buffer.from('/home/u').toString('base64') }
        if (p.input) files[args[0]!] = Buffer.from(p.input as string, 'base64').toString()
        return { code: 0, stdout: '' }
      }
      if (method === 'terminal.run') opts.run?.(calls.filter(c => c[0] === 'terminal.run').length)
      if (method === 'terminal.run') return { address: `m1/t${calls.filter(c => c[0] === 'terminal.run').length}` }
      if (method === 'terminal.list') return { terminals: (await store.runs()).filter(r => r.state !== 'ended').map(r => ({ address: r.terminal, labels: { 'wherdr.install': install, 'wherdr.task': r.task, 'wherdr.run': r.id, 'wherdr.role': r.role }, state: 'running' })) }
      if (method === 'terminal.kill' && opts.kill) return opts.kill()
      if (['terminal.get', 'terminal.kill', 'terminal.label', 'terminal.send', 'terminal.read'].includes(method)) return { state: 'running' }
      throw new Error(`unexpected ${method}`)
    }
    const install = await store.install(), now = Date.now()
    const quotas = async () => (await opts.read?.(), { claude: out ? { at: now, five: null, week: null, limited: { resetsAt: now + 3_600_000 } } : null, codex: null, accounts: [] })
    const panes = () => [...limited].map(coreAddress => ({ coreAddress, usageLimit: { program: 'claude', resetsAt: null, automatic: false, source: 'screen' } }))
    const deps = { call, store, quotas, panes, machines: () => [{ key: 'm1', label: 'm1', local: false, status: 'online' }], launchWatchMs: 0 } as unknown as PmLaunchDeps
    const started = () => calls.filter(c => c[0] === 'terminal.run').map(c => String(c[1].line).match(/exec (\w+) /)?.[1])
    const log = async () => (await store.task('WH-1'))!.log!.map(e => e.text)
    return { store, deps, limited, started, log, files }
  }

  it('the worker\'s account out at the start: the fallback starts instead, the log says why', async () => {
    const { deps, started, log } = await setup(FALLBACK, true)
    expect(await startTask(deps, 'WH-1')).toMatchObject({ state: 'working' })
    expect(started()).toEqual(['codex'])
    expect(await log()).toContainEqual(expect.stringMatching(/^Claude out of quota until \d\d:\d\d: the fallback worker starts instead \(codex gpt-6\.1-sol\)$/))
  })

  it('a worker on its usage limit mid-step: ended, the fallback takes the step over once, in the same worktree', async () => {
    const { store, deps, limited, started, log, files } = await setup(FALLBACK)
    await startTask(deps, 'WH-1')
    limited.add('m1/t1')
    await advanceTick(deps)
    expect(started()).toEqual(['claude', 'codex'])
    expect((await store.runs()).find(r => r.terminal === 'm1/t1')).toMatchObject({ state: 'ended', endedBy: 'stopped' })
    expect(await log()).toContain('work: Claude hit its usage limit (claude claude-opus-5-5): the fallback worker takes the step over in the same worktree')
    expect(files['/home/u/.wherdr/pm/tasks/WH-1/instructions.md']).toMatch(/## Handover[\s\S]*An earlier agent \(claude, claude-opus-5-5\)[\s\S]*Claude hit its usage limit/)
    // The fallback on a limit too, at the same step: no second switch.
    limited.add('m1/t2')
    await advanceTick(deps)
    expect(started()).toEqual(['claude', 'codex'])
  })

  it('no fallback set: a worker on its usage limit is left as today', async () => {
    const { deps, limited, started } = await setup({})
    await startTask(deps, 'WH-1')
    limited.add('m1/t1')
    await advanceTick(deps)
    expect(started()).toEqual(['claude'])
  })

  it('the user\'s pick (Continue with…, task edit --agent) wins over the fallback for the rest of the step', async () => {
    const { store, deps, limited, started } = await setup(FALLBACK, true)
    await startTask(deps, 'WH-1')
    expect(started()).toEqual(['codex'])
    const t = (await store.task('WH-1'))!
    await store.saveTask({ ...t, prefs: { agent: 'claude', model: 'claude-sonnet-5-5' }, picked: t.step!.since })
    for (const r of await store.runs()) await store.saveRun({ ...r, state: 'ended' })
    await startTask(deps, 'WH-1', { revive: true })
    expect(started()).toEqual(['codex', 'claude'])
    // Its pick on a limit too: left as it is.
    limited.add('m1/t2')
    await advanceTick(deps)
    expect(started()).toEqual(['codex', 'claude'])
  })

  it('a Continue with… during the fallback is refused with a message; the fallback waits while the user\'s switch runs', async () => {
    let unkill: (() => void) | undefined
    const kill = () => new Promise((r) => { unkill = () => r({}) })
    const { store, deps, limited, started } = await setup(FALLBACK, false, { kill })
    await startTask(deps, 'WH-1')
    limited.add('m1/t1')
    let stopped: (() => void) | undefined
    const sw = { store, named: async () => [], limited: () => true, resume: async (id: string) => (await store.task(id))! }
    const tick = advanceTick(deps)
    await vi.waitFor(() => expect(unkill).not.toBe(undefined))
    await expect(switchAgent({ ...sw, stop: async id => (await store.task(id))! }, 'WH-1', 'worker', 'claude')).rejects.toThrow('WH-1 is moving (the engine starts the fallback worker): try again in a moment')
    unkill!()
    await tick
    expect(started()).toEqual(['claude', 'codex'])
    // The other way: the user's switch holds the task, the engine's fallback leaves it be.
    const other = await setup(FALLBACK)
    await startTask(other.deps, 'WH-1')
    other.limited.add('m1/t1')
    const stop = (id: string) => new Promise<Task>((r) => { stopped = async () => r(await other.store.saveTask(stoppedTask((await other.store.task(id))!, { by: 'the user', why: 'usage limit', at: 9 }))) })
    const switching = switchAgent({ ...sw, store: other.store, stop }, 'WH-1', 'worker', 'claude')
    await vi.waitFor(() => expect(stopped).not.toBe(undefined))
    await advanceTick(other.deps)
    expect(other.started()).toEqual(['claude'])
    stopped!()
    expect((await switching).picked).toBe((await other.store.task('WH-1'))!.step!.since)
  })

  it('a Continue with… while the worker starts (its fallback picked, the quota read pending) is refused, not saved under that start', async () => {
    let reading: (() => void) | undefined
    const read = () => new Promise<void>((r) => { reading = r })
    const { store, deps, started } = await setup(FALLBACK, true, { read })
    const first = startTask(deps, 'WH-1')
    await vi.waitFor(() => expect(reading).toBeDefined())
    const sw = { store, named: async () => [], limited: () => true, stop: async (id: string) => (await store.task(id))!, resume: async (id: string) => (await store.task(id))! }
    await expect(switchAgent(sw, 'WH-1', 'worker', 'claude')).rejects.toThrow('WH-1\'s worker is starting: try again in a moment')
    reading!()
    await first
    expect(started()).toEqual(['codex'])
  })

  it('a failed kill of the limited worker: it keeps the step, the fallback waits and the log says why, once', async () => {
    const { store, deps, limited, started, log } = await setup(FALLBACK, false, { kill: async () => { throw new Error('no answer from m1') } })
    await startTask(deps, 'WH-1')
    limited.add('m1/t1')
    await advanceTick(deps)
    await advanceTick(deps)
    expect(started()).toEqual(['claude'])
    expect((await store.runs()).find(r => r.terminal === 'm1/t1')).toMatchObject({ state: 'running' })
    expect((await log()).filter(l => l.includes('waits'))).toEqual(['work: Claude hit its usage limit: the fallback worker waits, the limited worker\'s terminal could not be ended (no answer from m1)'])
  })

  it('a stop saved while the limited worker\'s terminal is being ended wins: the fallback does not start', async () => {
    let stop = async () => {}
    const { store, deps, limited, started } = await setup(FALLBACK, false, { kill: () => stop() })
    stop = async () => { await store.updateTask('WH-1', x => ({ ...x, stopped: { by: 'user', why: 'stop', at: Date.now() } })) }
    await startTask(deps, 'WH-1')
    limited.add('m1/t1')
    await advanceTick(deps)
    expect(started()).toEqual(['claude'])
    expect(await store.task('WH-1')).toMatchObject({ stopped: { by: 'user' } })
    expect((await store.task('WH-1'))!.fellBack).toBeUndefined()
  })

  it('a failed fallback start waits like any failed start, not held on the fallback', async () => {
    const run = (n: number) => { if (n > 1) throw new Error('m1 is offline') }
    const { store, deps, limited } = await setup(FALLBACK, false, { run })
    await startTask(deps, 'WH-1')
    limited.add('m1/t1')
    await advanceTick(deps)
    expect(await store.task('WH-1')).toMatchObject({ state: 'waiting', waiting: 'herdr-core refused to start codex: m1 is offline' })
    expect((await store.task('WH-1'))!.fellBack).toBeUndefined()
  })
})

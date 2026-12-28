import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { startTask, type PmLaunchDeps } from '../server/utils/pmLaunch'
import { mechanicTick } from '../server/utils/pmMechanic'
import { sentinelTick } from '../server/utils/pmSentinel'
import { actionRunning, actionsSettled, startAction } from '../server/utils/pmBoard'
import { resetGhBudget } from '../server/utils/ghBudget'
import { cardOf, cardStatus } from '../shared/pm/board'
import { taskPlan } from '../shared/pm/run'
import { READ_HOLD, SENTINEL_MS } from '../shared/pm/sentinel'
import type { Task } from '../shared/pm/run'
import type { Template } from '../shared/pm/workflow'

const flow: Template = {
  id: 'flow', prefs: { agent: 'claude', model: 'sonnet' },
  taskTypes: { simple: { steps: [{ id: 'todo', column: 'To do' },
    { id: 'work', column: 'Working', holder: 'worker', ends: 'report' },
    { id: 'pr', column: 'Working', holder: 'none', ends: 'action', action: { kind: 'github.pr', base: 'v3' } },
    { id: 'merge', column: 'Working', holder: 'none', ends: 'action', action: { kind: 'github.merge' } },
    { id: 'done', column: 'Done' }] } },
}

describe('engine liveness', () => {
  let dir = ''
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-sentinel-')) })
  afterEach(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  // Two tasks at their merge step; prInfo(branch) answers each task's PR read.
  // batch(branches): the batched read's answer (SCRIPT.prBatch), when given; head: the worktrees' commit.
  async function setup(prInfo: (branch: string) => { code: number, text: string } = () => ({ code: 1, text: '' }), batch?: (branches: string[]) => string, head = '') {
    const store = createPmStore(dir)
    await store.setEnabled(true)
    await store.saveTemplate(flow)
    await store.addProject({ key: 'WH', machine: 'm1', path: '/home/u/wh', template: 'flow' }, async (_m, p) => p)
    const out = (code: number, text: string) => ({ code, stdout: Buffer.from(text).toString('base64') })
    let n = 0
    const call = async (method: string, p: Record<string, unknown>) => {
      if (method === 'machine.exec') {
        const [, , script, , , branch] = p.argv as string[]
        if (batch && script!.includes('-F owner=')) return out(0, batch((p.argv as string[]).slice(6)))
        if (script!.includes('gh pr list')) { const r = prInfo(String(branch)); return out(r.code, r.text) }
        if (head && /git rev-parse HEAD$/.test(script!)) return out(0, head)
        if (script!.includes('command -v')) return out(0, 'claude')
        if (script!.includes('$HOME')) return out(0, '/home/u')
        return out(0, '')
      }
      if (method === 'terminal.run') return { address: `m1/t${++n}` }
      if (method === 'terminal.list') return { terminals: [] }
      return { state: 'running' }
    }
    const deps = { call, store, machines: () => [{ key: 'm1', label: 'm1', local: false, status: 'online' }], launchWatchMs: 0, graceMs: 0 } as unknown as PmLaunchDeps
    for (const id of ['WH-1', 'WH-2']) {
      await store.addTask({ project: 'WH', title: `Fix ${id}`, type: 'simple' })
      await startTask(deps, id)
      const t = (await store.task(id))!
      await store.saveTask({ ...t, step: { ...t.step!, at: 3, since: 1 } })
    }
    const at = async (id: string, more: Partial<Task>) => store.saveTask({ ...(await store.task(id))!, ...more })
    const log = async (id: string) => (await store.task(id))!.log!.map(e => e.text)
    return { store, deps, at, log }
  }

  it('logs a task whose tick throws, and still reads the next one, whose unreadable PR is said once', async () => {
    const { store, deps, log } = await setup((branch) => {
      if (branch.endsWith('WH-1')) throw new Error('herdr-core went away')
      return { code: 1, text: 'gh: HTTP 502' }
    })
    await mechanicTick(deps)
    await mechanicTick(deps)
    expect((await log('WH-1')).filter(l => l.includes('the engine hit an error on this task: herdr-core went away'))).toHaveLength(1)
    expect((await store.task('WH-2'))!.held).toBe(`${READ_HOLD}could not read the PR: gh: HTTP 502`)
    expect((await log('WH-2')).filter(l => l.startsWith(READ_HOLD))).toHaveLength(1)
  })

  // WHR-854: the tasks' PRs are read in one batched call; a base that moves
  // has its quiet PRs read in a second batch of the same tick, never one by one.
  it('reads the PRs whose base moved in a second batch of the same tick, not one gh read each', async () => {
    resetGhBudget()
    let tip = 'tip1'
    const calls: string[] = []
    const node = (branch: string) => ({ url: `https://pr/${branch}`, baseRefName: 'v3', headRefOid: 'abc', mergeStateStatus: 'BLOCKED', baseRef: { target: { oid: tip } },
      // WH-1's checks run (read each tick); WH-2 is green and quiet (read every few minutes).
      tip: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [branch.endsWith('WH-1') ? { name: 'ci', status: 'IN_PROGRESS' } : { name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] } } } }] } })
    const batch = (branches: string[]) => {
      calls.push(`batch ${branches.map(b => b.slice(-4)).join(' ')}`)
      return JSON.stringify({ data: { repository: Object.fromEntries(branches.map((b, i) => [`p${i}`, { nodes: [node(b)] }])) } })
    }
    const { deps } = await setup((branch) => { calls.push(`prInfo ${branch.slice(-4)}`); return { code: 1, text: '' } }, batch, 'abc')
    const t0 = Date.now()
    for (let i = 0; i < 3; i++) await mechanicTick(deps, t0 + i * 1000) // the queue's log lines settle
    calls.length = 0
    await mechanicTick(deps, t0 + 3000)
    expect(calls).toEqual(['batch WH-1']) // only the PR whose checks run is due
    calls.length = 0
    tip = 'tip2' // a merge moved v3
    await mechanicTick(deps, t0 + 4000)
    expect(calls).toEqual(['batch WH-1', 'batch WH-2'])
  })

  it('gives back a spent merge move once, backs off, and wakes the coordinator once', async () => {
    const { store, deps, at } = await setup()
    await at('WH-2', { state: 'waiting', waiting: 'asked' })
    const quiet = Date.now() + SENTINEL_MS + 60_000
    await at('WH-1', { mech: { 'merge:abc1234': 1 } })
    const woken: string[] = []
    const opts = { wake: async (_t: Task, why: string) => { woken.push(why); return ['the project\'s coordinator'] } }
    expect(await sentinelTick(deps, quiet, opts)).toEqual(['WH-1'])
    const t = (await store.task('WH-1'))!
    expect(t.mech?.['merge:abc1234']).toBeUndefined()
    expect(t.log!.at(-1)!.text).toMatch(/^no progress for 20 min: at step merge .*gave back its spent move merge:abc1234.*looks again in 40 min\. Woke the project's coordinator\.$/)
    // Before its backoff: left alone; after it, looked at again without giving the move back twice nor waking again.
    expect(await sentinelTick(deps, quiet + 60_000, opts)).toEqual([])
    await at('WH-1', { mech: { 'merge:abc1234': 1 } })
    expect(await sentinelTick(deps, quiet + 2 * SENTINEL_MS, opts)).toEqual(['WH-1'])
    expect((await store.task('WH-1'))!.mech?.['merge:abc1234']).toBe(1)
    expect(woken).toHaveLength(1)
    expect(woken[0]).toContain('WH-1')
  })

  it('runs a stuck or stranded action again, and clears its running mark when that fails', async () => {
    const { store, deps, at } = await setup()
    const t = (await store.task('WH-1'))!
    await at('WH-1', { step: { ...t.step!, acting: true } })
    const acted: [string, boolean | undefined][] = []
    const act = async (id: string) => { acted.push([id, (await store.task(id))!.step!.acting]); throw new Error('refused') }
    await sentinelTick(deps, Date.now() + SENTINEL_MS + 60_000, { act, wake: async () => [] })
    // WH-1 marked running with none running; WH-2 at its action step with no mark and no move spent: both run again.
    expect(acted).toEqual([['WH-1', true], ['WH-2', true]])
    for (const id of ['WH-1', 'WH-2']) {
      const after = (await store.task(id))!
      expect(after.step!.acting).toBeUndefined()
      expect(after.log!.at(-1)!.text).toContain('cleared its running mark (running its action again failed: refused)')
    }
    expect((await store.task('WH-2'))!.step!.tries?.merge).toBe(1)
  })

  it('leaves a merge waiting out a long GitHub rate limit alone past its 30-minute hold: no wake, no rerun, the card says when it goes on', async () => {
    resetGhBudget()
    let limited = true
    const merged = `abc\n${JSON.stringify([{ url: 'https://pr/1', baseRefName: 'v3', headRefOid: 'abc', merged: true }])}`
    const { store, deps, at } = await setup(() => (limited ? { code: 1, text: 'You have exceeded a secondary rate limit. Retry-After: 2400' } : { code: 0, text: merged }))
    await at('WH-2', { state: 'waiting', waiting: 'asked' })
    await at('WH-1', { step: { ...(await store.task('WH-1'))!.step!, acting: true } })
    // The store's writes are real (fsync): each fake millisecond leaves them a few real ones.
    const realTimeout = globalThis.setTimeout
    const until = async (done: () => Promise<boolean> | boolean) => {
      for (let i = 0; i < 1000 && !await done(); i++) { await new Promise(r => realTimeout(r, 5)); await vi.advanceTimersByTimeAsync(1) }
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const t0 = Date.now()
      startAction(deps, 'WH-1')
      // Asleep once the limit is on its card (its save done).
      await until(async () => !!(await store.task('WH-1'))!.step!.limited)
      await until(() => vi.getTimerCount() > 0)
      await vi.advanceTimersByTimeAsync(31 * 60_000)
      expect(actionRunning('WH-1')).toBe(true)
      const woken: string[] = []
      expect(await sentinelTick(deps, Date.now() + SENTINEL_MS, { wake: async (_t, why) => { woken.push(why); return ['c'] } })).toEqual([])
      await mechanicTick(deps)
      const task = (await store.task('WH-1'))!
      expect(task.held).toBeUndefined()
      expect(task.step!.limited! - t0).toBeGreaterThanOrEqual(2_400_000)
      expect(task.step!.limited! - t0).toBeLessThan(2_460_000)
      expect(cardStatus(cardOf(task, taskPlan(flow, task), []))?.text).toMatch(/^Waiting for GitHub's limit, retries at \d\d:\d\d$/)
      // The limit over: it goes on by itself and ends merged, the card's line gone.
      limited = false
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      let settled = false
      void actionsSettled().then(() => { settled = true })
      await until(() => settled)
      const done = (await store.task('WH-1'))!
      expect(done.step!.at).toBe(4)
      expect(done.step!.limited).toBeUndefined()
      expect(woken).toEqual([])
    } finally { vi.useRealTimers() }
  })
})

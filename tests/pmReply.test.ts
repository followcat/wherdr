// A direct reply from a task's agent conversation: logged on the task once it is typed, shown on its
// card until the agent reports again, and said once in its coordinators' next ordinary wake (pmReply.ts).
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(async () => { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/wherdr-pm-reply-`) })
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { hhmm, noticeLines, replyTarget, sendThenLog, userRepliedTo, type ReplyTarget } from '../server/utils/pmReply'
import { coreSend, type CoreInputDeps } from '../server/utils/coreInput'
import { createDelivered, type DeliveredRecord } from '../server/utils/delivered'
import { createHeld } from '../server/utils/coreHeld'
import { wakeTick } from '../server/utils/pmWakes'
import { MAIN } from '../shared/pm/coordinator'
import { cardOf } from '../shared/pm/board'
import { enqueue } from '../shared/pm/wakes'
import { signalKept } from '../shared/pm/advance'
import { planSteps, type StepState } from '../shared/pm/steps'
import { common, company } from '../shared/pm/examples'
import type { Run } from '../shared/pm/run'
import type { Pane } from '../shared/types'

let dir = '', store: PmStore
const NOW = Date.now()
const state = (at: number): StepState => ({ at, started: true, proofs: {}, rounds: {} })
const run = (task: string, over: Partial<Run> = {}): Run => ({ id: `r-${task}-${over.role ?? 'worker'}`, task, role: 'worker', program: 'claude', model: 'm', machine: '', worktree: '/w', branch: 'b', instructions: 'i', terminal: 'host/t1', attempt: 1, state: 'running', startedAt: 1, ...over })

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-reply-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(company)
  await store.saveTemplate(common)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'Company', machine: '', path: '/src/co', template: 'company', addedAt: 1 }] }))
  await store.saveCoordinator({ project: 'CO', tokenHash: '', terminal: 'host/co' })
  await store.saveCoordinator({ project: MAIN, tokenHash: '', terminal: 'host/alfred' })
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const working = async () => {
  const task = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
  await store.saveTask({ ...task, state: 'working', step: state(1) })
  await store.saveRun(run(task.id))
  return task.id
}
const userLines = async (id: string) => ((await store.task(id))!.log ?? []).filter(l => l.by === 'user').map(l => l.text)

describe('a message sent from the conversation', () => {
  // coreSend as prompt.post.ts calls it: a delivery memory (retries), the queue held while installing, and
  // the reply's run noted before the send; `typing` runs while terminal.send types it.
  const send = (installing = false, typing?: () => Promise<unknown>) => {
    let saved: DeliveredRecord[] | null = null
    const delivered = createDelivered({ load: () => saved, save: (l) => { saved = l } })
    const pane = { id: 't1', workspace: 'w1', coreAddress: 'host/t1', agent: 'codex', installing } as Pane
    const call = async (method: string) => { if (method === 'terminal.send') await typing?.(); return { started: true } as never }
    const d: CoreInputDeps = { call, pane: () => pane, panes: () => [pane], refresh: () => {}, turnSettleMs: 0, delivered, held: createHeld(async () => {}) }
    return (text: string, client_id?: string) => {
      let target: ReplyTarget | undefined
      return sendThenLog(beforeSend => coreSend(d, { pane_id: 't1', text, client_id }, { holdWhileInstalling: true, beforeSend }), async () => { target = await replyTarget(store, 'host/t1', text) }, () => userRepliedTo(store, 'host/t1', text, NOW, target ?? null))
    }
  }

  it('is logged once delivered, and once for a retry with the same client id', async () => {
    const id = await working()
    const s = send()
    await Promise.all([s('use squash', 'w-a'), s('use squash', 'w-a')])
    expect(await s('use squash', 'w-a')).toMatchObject({ delivered: true })
    expect(await userLines(id)).toEqual(['you replied to the worker: use squash'])
  })

  it('is not logged while held for an installing agent, nor as a slash command', async () => {
    const id = await working()
    expect(await send(true)('use squash', 'w-b')).toMatchObject({ queued: expect.anything() })
    await send()('/compact')
    expect(await userLines(id)).toEqual([])
    expect((await store.task(id))!.replied).toBeUndefined()
  })

  it('leaves the mark off when the agent\'s report is accepted while it is typed, but logs and tells it', async () => {
    const id = await working()
    const report = () => store.updateTask(id, t => ({ ...t, ...signalKept(t, 'work', { kind: 'report' }, { note: 'done', verdict: '' }) }))
    expect(await send(false, report)('go on')).toMatchObject({ started: true })
    const task = (await store.task(id))!
    expect(task.workReports).toHaveLength(1)
    expect(cardOf(task, planSteps(company, { type: 'feature' }), [], NOW).replied).toBeUndefined()
    expect(await userLines(id)).toEqual(['you replied to the worker: go on'])
    expect((await store.replies('CO')).map(e => e.said)).toEqual(['go on'])
  })
})

describe('the run it answers', () => {
  it('is the newest live worker or reviewer run behind the terminal', async () => {
    const id = await working()
    const other = (await store.addTask({ project: 'CO', title: 'Other', type: 'feature' })).id
    await store.saveRun(run(other, { id: 'r-new', role: 'reviewer', startedAt: 5 }))
    expect(await userRepliedTo(store, 'host/t1', `  go\n  on ${'x'.repeat(200)}`, NOW)).toBe(true)
    expect(await userLines(id)).toEqual([])
    expect((await userLines(other))[0]).toMatch(/^you replied to the reviewer: go on x+…$/)
  })

  it('ignores an ended run and a coordinator\'s terminal', async () => {
    const id = await working()
    await store.saveRun(run(id, { state: 'ended' }))
    expect(await userRepliedTo(store, 'host/t1', 'hi', NOW)).toBe(false)
    expect(await userRepliedTo(store, 'host/co', 'hi', NOW)).toBe(false)
    expect(await userLines(id)).toEqual([])
  })
})

it('shows on the card until the agent reports again', async () => {
  const id = await working()
  await userRepliedTo(store, 'host/t1', 'go on', NOW)
  const plan = planSteps(company, { type: 'feature' }), task = (await store.task(id))!
  expect(cardOf(task, plan, [], NOW).replied).toEqual({ at: NOW, role: 'worker', said: 'go on' })
  expect(cardOf({ ...task, ...signalKept(task, 'work', { kind: 'report' }, { note: 'done', verdict: '' }) }, plan, [], NOW).replied).toBeUndefined()
})

// The engine's wake tick, with what it typed into each coordinator; `during` runs while a wake is being typed.
const wakes = (during?: () => Promise<unknown>) => {
  const sent: string[] = []
  const call = async (method: string, params: Record<string, string>) => {
    if (method === 'terminal.get') return { status: 'idle' }
    if (method === 'terminal.send') { sent.push(params.text!); await during?.() }
    return {}
  }
  let n = 0
  const wake = async (key: string) => {
    const at = NOW + 100_000 * ++n
    await store.saveWakes([enqueue([], key, ['hello'], at, `w${n}`, true)])
    expect(await wakeTick({ store, call, machines: () => [], panes: () => [] } as unknown as Parameters<typeof wakeTick>[0], at + 1000)).toEqual([key])
    return sent.at(-1)!
  }
  return { sent, wake }
}

it('creates no wake; the next ordinary wake of the coordinator and of Alfred says it once', async () => {
  const id = await working()
  await userRepliedTo(store, 'host/t1', 'take the second option', NOW)
  expect(await store.wakes(NOW)).toEqual([])
  const { sent, wake } = wakes()
  const notice = `User replied directly to ${id}'s worker at ${hhmm(NOW)} UTC: take the second option`
  for (const key of ['CO', MAIN, 'CO']) await wake(key)
  expect(sent.map(s => s.includes(notice))).toEqual([true, true, false])
})

it('keeps every reply made at once, for the coordinator and for Alfred', async () => {
  await working()
  await Promise.all(['a', 'b', 'c'].map((said, i) => userRepliedTo(store, 'host/t1', said, NOW + i)))
  for (const key of ['CO', MAIN]) expect((await store.replies(key)).map(e => e.said).sort()).toEqual(['a', 'b', 'c'])
})

it('tells at the next wake a reply made while a wake is typed, even at the same millisecond', async () => {
  const id = await working()
  await userRepliedTo(store, 'host/t1', 'first', NOW)
  let once = true
  const { wake } = wakes(async () => { if (once) { once = false; await userRepliedTo(store, 'host/t1', 'second', NOW) } })
  expect(await wake('CO')).toContain(`${id}'s worker at ${hhmm(NOW)}`)
  const next = await wake('CO')
  expect(next).toContain(': second')
  expect(next).not.toContain(': first')
})

it('says ten replies a wake and keeps the rest for the next one', async () => {
  await working()
  for (let i = 1; i <= 11; i++) await userRepliedTo(store, 'host/t1', `reply ${i}`, NOW + i)
  const { wake } = wakes()
  const first = await wake('CO')
  expect(first).toContain(': reply 10')
  expect(first).not.toContain(': reply 11')
  expect(first).toContain('and 1 more')
  const second = await wake('CO')
  expect(second).toContain(': reply 11')
  expect(second).not.toContain(': reply 1\n')
})

it('ends the mark at the next report once the kept reports are full', async () => {
  const id = await working()
  const full = Array.from({ length: 20 }, (_, i) => ({ step: 'work', text: `r${i}` }))
  await store.updateTask(id, t => ({ ...t, workReports: full }))
  await userRepliedTo(store, 'host/t1', 'go on', NOW)
  const plan = planSteps(company, { type: 'feature' })
  const after = await store.updateTask(id, t => ({ ...t, ...signalKept(t, 'work', { kind: 'report' }, { note: 'r20', verdict: '' }) }))
  expect(after!.workReports).toHaveLength(20)
  expect(cardOf(after!, plan, [], NOW).replied).toBeUndefined()
})

it('gives the time in UTC, whatever the server\'s zone', () => {
  expect(hhmm(Date.UTC(2026, 0, 2, 14, 32))).toBe('14:32')
})

it('keeps a reply recorded while the tick writes the coordinator\'s record', async () => {
  const id = await working()
  const update = store.updateCoordinator
  let once = true
  store.updateCoordinator = async (key, change) => {
    if (once && key === 'CO') { once = false; await userRepliedTo(store, 'host/t1', 'during gather', NOW) }
    return update(key, change)
  }
  const { wake } = wakes()
  const said = [await wake('CO'), await wake('CO')].join('\n')
  expect(once).toBe(false)
  expect(said).toContain(`${id}'s worker at ${hhmm(NOW)} UTC: during gather`)
})

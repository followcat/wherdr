import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedLines } from '../shared/askedLines'
import { HOLD, decisionEvent, type Decision } from '../shared/pm/decisions'
import { tellCardOutcome } from '../server/utils/cardOutcome'
import { noteTurn } from '../server/utils/coordinatorTurn'
import { decisionsTick, resetDecisionsTold } from '../server/utils/pmDecisions'
import { needsHumanTick } from '../server/utils/pmNeedsHuman'
import { FINISH_HOLD_MS, dueFinishes, asksNotTold, finishOf, holdFinish, userWroteTo } from '../server/utils/pmFinish'
import { createPmStore, type PmStore } from '../server/utils/pmStore'

let dir = '', store: PmStore, clock = 1000
beforeEach(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-finish-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'GH', name: 'Website', machine: '', path: '/src/gh', template: 'github', addedAt: 1 }] }))
  await store.saveCoordinator({ project: 'GH', tokenHash: '', terminal: 't1' })
})
afterEach(async () => { vi.restoreAllMocks(); dueFinishes(Infinity); await fs.rm(dir, { recursive: true, force: true }) })
const card = (...lines: string[]) => `Two ways.\n\n\`\`\`wherdr\n${lines.join('\n')}\n\`\`\`\n`
const ends = (text = 'Done.') => finishOf(store, 't1', undefined, async () => text)
const PORT = 'choices "Port 80" | "Port 81"'

it('reads the questions of a message\'s cards, not of other blocks', () => {
  expect(askedLines(`${card('questions', '1 "Which one?" | "A" | "B"', '2 "When?" | "Now" | "Later"')}\n\`\`\`sh\nchoices "x"\n\`\`\`\n${card('task CO-1')}`))
    .toEqual(['"Which one?" | "A" | "B"', '"When?" | "Now" | "Later"'])
  expect(askedLines('Shall I go on?')).toEqual([])
})

it('a coordinator finished answering the user once per message; woken by wherdr or another agent, it did not', async () => {
  await noteTurn(store, 'GH', 'wake')
  expect(await ends()).toEqual({ event: 'scheduled' })
  // Noted, then refused: nothing was typed, so the wake after it answers nobody.
  await noteTurn(store, 'GH', 'user', 'How is it going?')
  expect(await ends()).toEqual({ event: 'scheduled' })
  await userWroteTo(store, 't1')
  // A wake typed before the answer was told does not hide it.
  await noteTurn(store, 'GH', 'wake')
  expect(await ends()).toEqual({ event: 'finished' })
  expect(await ends()).toEqual({ event: 'scheduled' }) // `hc send` from another agent: no turn noted
  await noteTurn(store, 'GH', 'relay', 'Alfred says')
  expect(await ends()).toEqual({ event: 'scheduled' })
})

it('a woken coordinator that ends with a question asks it, once while it stays open', async () => {
  await noteTurn(store, 'GH', 'wake')
  expect(await ends(card(PORT))).toMatchObject({ event: 'ask', or: 'scheduled' })
  await noteTurn(store, 'GH', 'wake')
  expect(await ends(card(PORT))).toBeNull()
  expect(await ends()).toEqual({ event: 'scheduled' })
  // Repeated after a restart, and by a save from an older copy of the record.
  const old = (await store.coordinator('GH'))!
  await store.saveCoordinator({ ...old, pushed: undefined })
  expect(await finishOf(createPmStore(dir), 't1', undefined, async () => card(PORT))).toBeNull()
  // A new question beside it is told; an answer closes both.
  expect(await ends(card(PORT, 'choices "Ship it"'))).toMatchObject({ event: 'ask', or: 'scheduled' })
  // A refused message leaves the question open, a delivered one closes it.
  await noteTurn(store, 'GH', 'user', 'Port 80')
  expect(await ends(card(PORT))).toBeNull()
  await userWroteTo(store, 't1')
  expect(await ends(card(PORT))).toMatchObject({ event: 'ask', or: 'finished' })
})

const YES_NO = 'choices "Yes" | "No"'
const asks = (question: string) => ends(`${question}\n\n\`\`\`wherdr\n${YES_NO}\n\`\`\`\n`)

it('another question with the same options is told; the same one said again is not', async () => {
  await noteTurn(store, 'GH', 'wake')
  expect(await asks('Merge PR #1 now?')).toMatchObject({ event: 'ask', or: 'scheduled' })
  await noteTurn(store, 'GH', 'wake')
  expect(await asks('Delete the production branch?')).toMatchObject({ event: 'ask', or: 'scheduled' })
  expect(await asks('Merge  PR #1\nnow?')).toBeNull()
})

it('a new conversation starts with nothing told; a Make Home undo keeps what was', async () => {
  expect(await asks('Merge PR #1 now?')).toMatchObject({ event: 'ask' })
  const rec = (await store.coordinator('GH'))!
  await store.restoreCoordinator({ ...rec, pushed: undefined, wroteAt: undefined })
  expect(await asks('Merge PR #1 now?')).toBeNull()
  await store.saveCoordinator({ ...rec, terminal: 't2' })
  expect(await finishOf(store, 't2', undefined, async () => `Merge PR #1 now?\n\n\`\`\`wherdr\n${YES_NO}\n\`\`\``)).toMatchObject({ event: 'ask', or: 'scheduled' })
})

it('a finish read while its conversation was replaced leaves the new one\'s record alone', async () => {
  let said = (_: string) => {}
  const old = finishOf(store, 't1', undefined, () => new Promise<string>((r) => { said = r }))
  await new Promise(r => setTimeout(r, 0))
  await store.saveCoordinator({ ...(await store.coordinator('GH'))!, terminal: 't2' })
  await userWroteTo(store, 't2')
  said(`Merge PR #1 now?\n\n\`\`\`wherdr\n${YES_NO}\n\`\`\``)
  expect(await old).toMatchObject({ event: 'ask', or: 'scheduled' })
  expect(await finishOf(store, 't2', undefined, async () => `Merge PR #1 now?\n\n\`\`\`wherdr\n${YES_NO}\n\`\`\``)).toMatchObject({ event: 'ask', or: 'finished' })
})

it('a click on its card is answered like a message; with projects switched off, a finish answers nobody', async () => {
  await tellCardOutcome({ call: (async () => ({ state: 'idle' })) as never, store }, 'GH', 'Applied')
  expect(await ends()).toEqual({ event: 'finished' })
  await userWroteTo(store, 't1')
  await store.setEnabled(false)
  expect(await ends()).toEqual({ event: 'scheduled' })
  expect(await ends()).toEqual({ event: 'scheduled' })
  expect(await asks('Merge PR #1 now?')).toMatchObject({ event: 'ask', or: 'scheduled' })
})

it('tells a task\'s agent, an automation\'s and the user\'s own apart', async () => {
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const of = (id?: string) => finishOf(store, 't9', id ? { 'wherdr.task': id } : {}, async () => '')
  expect(await of(task.id)).toEqual({ event: 'task-finished', task: task.id })
  await store.saveTask({ ...task, auto: 'nightly' })
  expect(await of(task.id)).toEqual({ event: 'scheduled', task: task.id })
  expect(await of()).toEqual({ event: 'finished' })
})

it('gives each waiting decision its type', () => {
  const type = (group: Decision['group'], failed?: true) => decisionEvent({ group, failed })
  expect([type('agent'), type('proposal'), type('arbitrate'), type('step'), type('step', true), type('stopped'), type('overdue'), type('coordinator')])
    .toEqual(['ask', 'ask', 'review', 'review', 'stuck', 'stuck', 'stuck', 'stuck'])
})

it('one push for one thing: a task that waits for the user speaks for its agent; a type switched off does not; every new need pushes', async () => {
  resetDecisionsTold()
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  let types = ['ask'], base = 0
  const tick = (at = 0) => decisionsTick(store, notify, async (_, e) => types.includes(e), now + base + at)
  // A turn that began at this segment's start ends.
  const hold = () => holdFinish(task.id, send, now + base, now + base)
  const counts = () => [notify.mock.calls.length, send.mock.calls.length]
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const waits = { ...task, state: 'waiting' as const, waitKind: 'question' as const, waiting: 'Which port?' }
  await tick()
  hold()
  await store.saveTask(waits)
  await tick()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 0])
  // Never told, its type being off, even if it is switched on since: the finish is.
  base += 1_000_000
  await store.saveTask(task)
  await tick()
  types = []
  await store.saveTask(waits)
  hold()
  await tick()
  types = ['ask']
  await tick(30_000)
  expect(send).not.toHaveBeenCalled()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 1])
  // A permission while a told needs-human is open is a new need: pushed, and its turn's finish gives way.
  base += 1_000_000
  const step = { at: 0, started: true, since: 1, proofs: {}, rounds: {} }, login = { kind: 'login', at: now + base, pushed: 1, step: 0, told: true as const }
  await store.saveTask({ ...task, step, needsHuman: login })
  await tick()
  hold()
  await store.saveTask({ ...task, step, needsHuman: login, state: 'waiting', waitKind: 'permission', waitAt: now + base })
  await tick(30_000)
  // The needs-human ends while the permission still waits: no second push.
  await store.saveTask({ ...task, step, state: 'waiting', waitKind: 'permission', waitAt: now + base })
  await tick(60_000)
  await tick(FINISH_HOLD_MS + 30_000)
  expect(counts()).toEqual([2, 1])
  // A needs-human push switched off told nothing: the finish is told.
  base += 1_000_000
  await store.saveTask({ ...task, needsHuman: { kind: 'login', at: 1, pushed: 1, step: 0 } })
  hold()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([2, 2])
})

it('told, then answered before the finish was due: still one push', async () => {
  resetDecisionsTold()
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  const tick = (at: number) => decisionsTick(store, notify, async () => true, at)
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  await tick(now)
  holdFinish(task.id, send, now)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  await tick(now + 30_000)
  await store.saveTask(task)
  for (const at of [60_000, FINISH_HOLD_MS, 2 * FINISH_HOLD_MS]) await tick(now + at)
  expect([notify.mock.calls.length, send.mock.calls.length]).toEqual([1, 0])
})

it('a question left to its coordinator holds the finish: one push, the question\'s, or the finish once it was answered', async () => {
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  let ask = true, base = 0
  const tick = (at: number) => decisionsTick(store, notify, async (_, e) => e !== 'ask' || ask, now + base + at)
  await store.saveCoordinator({ project: 'GH', tokenHash: '', terminal: 't1', autopilot: { on: true } as never })
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const counts = () => [notify.mock.calls.length, send.mock.calls.length]
  // Each segment is a turn begun at its start, that ends on a question.
  const asks = async () => {
    await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?', waitAt: now + base })
    holdFinish(task.id, send, now + base, now + base)
  }
  resetDecisionsTold()
  await tick(0)
  await asks()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([0, 0])
  await tick(HOLD.question + 1000)
  await tick(HOLD.question + 31_000)
  expect(counts()).toEqual([1, 0])
  base += 1_000_000
  await asks()
  await tick(FINISH_HOLD_MS)
  await store.saveTask(task)
  await tick(FINISH_HOLD_MS + 30_000)
  expect(counts()).toEqual([1, 1])
  // Muted for now, the question may be told once it shows: still held. Then it is.
  base += 1_000_000
  ask = false
  await asks()
  await tick(FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 1])
  ask = true
  await tick(HOLD.question + 1000)
  await tick(HOLD.question + 31_000)
  expect(counts()).toEqual([2, 1])
  // Still off once it shows: the finish is told.
  base += 1_000_000
  await store.saveTask(task)
  await tick(0)
  ask = false
  await asks()
  await tick(FINISH_HOLD_MS)
  await tick(HOLD.question + 1000)
  expect(counts()).toEqual([2, 2])
})

it('told before its agent\'s finish: that finish says nothing, the next turn\'s does', async () => {
  resetDecisionsTold()
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), now = Date.now()
  const tick = (at: number) => decisionsTick(store, notify, async () => true, now + at)
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const of = () => finishOf(store, 't9', { 'wherdr.task': task.id }, async () => '')
  const counts = () => [notify.mock.calls.length, send.mock.calls.length]
  await tick(0)
  // Handed over at 30 s, its turn (begun at 1 s) ends at 33 s, the user answers at 50 s.
  await store.saveTask({ ...task, stopped: { by: 'coordinator', why: 'x', at: 1 } })
  await tick(30_000)
  holdFinish(task.id, send, now + 33_000, now + 1000)
  await store.saveTask(task)
  for (const at of [60_000, 150_000]) await tick(at)
  expect(counts()).toEqual([1, 0])
  holdFinish(task.id, send, now + 160_000, now + 100_000)
  await tick(160_000 + FINISH_HOLD_MS)
  expect(counts()).toEqual([1, 1])
  // A question told: its finish says nothing while it waits, a later one does.
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  expect(await of()).toEqual({ event: 'task-finished', task: task.id })
  await tick(300_000)
  expect(counts()).toEqual([2, 1])
  expect(await of()).toBeNull()
  await store.saveTask(task)
  expect(await of()).toEqual({ event: 'task-finished', task: task.id })
  // Stopped and told at 400 s; asked for a fix, the worker's turn begun at 450 s ends while the stop still waits: it goes.
  await store.saveTask({ ...task, stopped: { by: 'coordinator', why: 'x', at: 2 } })
  await tick(400_000)
  holdFinish(task.id, send, now + 500_000, now + 450_000)
  await tick(500_000 + FINISH_HOLD_MS)
  expect(counts()).toEqual([3, 2])
})

it('a login gives way or not as its own push did, whatever the switches say later', async () => {
  const notify = vi.fn(async () => {}), send = vi.fn(async () => {}), login = vi.fn(async () => 1)
  for (const allowed of [false, true]) {
    resetDecisionsTold()
    send.mockClear(); login.mockClear()
    const now = Date.now(), task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
    await store.saveTask({ ...task, step: { at: 0, started: true, since: 1, proofs: {}, rounds: {} }, needsHuman: { kind: 'login', at: now, pushed: 0, step: 0 } })
    await decisionsTick(store, notify, async () => !allowed, now)
    if (allowed) holdFinish(task.id, send, now)
    await needsHumanTick(store, now + 5000, login, async () => allowed)
    // The turn that said it (begun before) ends after the push.
    expect(await finishOf(store, 't9', { 'wherdr.task': task.id }, async () => '')).toEqual({ event: 'task-finished', task: task.id })
    holdFinish(task.id, send, now + 8000, now - 1000)
    for (const at of [30_000, 120_000]) await decisionsTick(store, notify, async () => !allowed, now + at)
    expect([login.mock.calls.length, send.mock.calls.length]).toEqual(allowed ? [1, 0] : [0, 1])
    // Follow-up work while the login still waits: that later turn's finish goes, after a restart too.
    resetDecisionsTold()
    await needsHumanTick(store, now + 130_000, login, async () => allowed)
    holdFinish(task.id, send, now + 150_000, now + 140_000)
    await decisionsTick(store, notify, async () => !allowed, now + 150_000 + FINISH_HOLD_MS)
    expect(send).toHaveBeenCalledTimes(allowed ? 1 : 2)
  }
})

it('a push that reached no device told nothing: the finish goes', async () => {
  resetDecisionsTold()
  const send = vi.fn(async () => {}), now = Date.now(), none = async () => 0
  const task = await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })
  const tick = (at: number) => decisionsTick(store, none, async () => true, now + at)
  await tick(0)
  holdFinish(task.id, send, now)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  for (const at of [30_000, FINISH_HOLD_MS]) await tick(at)
  expect(send).toHaveBeenCalledTimes(1)
  await store.saveTask({ ...task, step: { at: 0, started: true, since: 1, proofs: {}, rounds: {} }, needsHuman: { kind: 'login', at: now, pushed: 0, step: 0 } })
  holdFinish(task.id, send, now)
  await needsHumanTick(store, now + 5000, none, async () => true)
  expect((await store.task(task.id))!.needsHuman).toMatchObject({ pushed: 1 })
  await tick(FINISH_HOLD_MS)
  expect(send).toHaveBeenCalledTimes(2)
})

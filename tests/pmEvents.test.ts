// GET /api/pm/events?since=&limit=: what happened to the tasks, read from the marks they keep.
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => {
  const d = `${process.env.TMPDIR || '/tmp'}/pm-events-${process.pid}`
  process.env.DATA_DIR = d
  return d
})
const open = vi.hoisted(() => ({ store: undefined as unknown }))
vi.mock('../server/utils/pmStore', async importOriginal => ({ ...await importOriginal<typeof import('../server/utils/pmStore')>(), pmStore: () => open.store }))

const { createPmStore } = await import('../server/utils/pmStore')
import { EVENTS_MAX_LIMIT, markEvents, parseEventsQuery, type PmEventsPage } from '../shared/pm/markEvents'
import { markOf, taskEvents } from '../shared/pm/automations'
import { MAX_MARKS, type Mark, type WaitCause } from '../shared/pm/times'
import type { Task } from '../shared/pm/run'
import { company } from '../shared/pm/examples'

const task = (id: string, marks: Mark[]): Task => ({ id, project: id.slice(0, id.lastIndexOf('-')), title: 'private title', description: 'private text', type: 'feature', state: 'working', createdAt: 1, marks })
const shown = (id: string) => ({ id: id.replace('OLD', 'NEW'), project: id.startsWith('OLD') ? 'NEW' : id.slice(0, id.lastIndexOf('-')) })
const read = (tasks: Task[], since = 0, limit = 50) => markEvents(tasks, { since, limit }, { now: 999, shown })

describe('the events of marks', () => {
  const waits = task('WEB-1', [
    { at: 10, step: 0 }, // started: nothing to tell
    { at: 20, step: 0, you: true, cause: 'question' },
    { at: 30, step: 0 },
    { at: 40, step: 1, you: true, cause: 'action' },
    { at: 50, step: 2 }, // a step that follows a step: nothing
    { at: 60, step: 2, you: true, cause: 'review' },
    { at: 70, step: 2, done: true, end: 'landed' },
  ])

  it('tells a wait, a failure, a resumption and the end, oldest first, with fixed words only', () => {
    const page = read([waits])
    expect(page.events).toEqual([
      { at: 20, task: 'WEB-1', project: 'WEB', event: 'needs-you', step: 0, cause: 'question' },
      { at: 30, task: 'WEB-1', project: 'WEB', event: 'resumed', step: 0 },
      { at: 40, task: 'WEB-1', project: 'WEB', event: 'failed', step: 1, cause: 'action' }, // a failed wait is also a wait, as in automations
      { at: 40, task: 'WEB-1', project: 'WEB', event: 'needs-you', step: 1, cause: 'action' },
      { at: 50, task: 'WEB-1', project: 'WEB', event: 'resumed', step: 2 },
      { at: 60, task: 'WEB-1', project: 'WEB', event: 'needs-you', step: 2, cause: 'review' },
      { at: 70, task: 'WEB-1', project: 'WEB', event: 'done', step: 2, end: 'landed' },
    ])
    expect(JSON.stringify(page)).not.toMatch(/private/)
    expect(page).toMatchObject({ next: 70, more: false, now: 999 })
    expect(page.gap).toBeUndefined()
  })

  it('answers with the project and task as the user sees them', () => {
    expect(read([task('OLD-7', [{ at: 5, step: 0, you: true, cause: 'stopped' }])]).events).toEqual([{ at: 5, task: 'NEW-7', project: 'NEW', event: 'needs-you', step: 0, cause: 'stopped' }])
  })

  it('merges tasks in time order, and equal times by task', () => {
    const b = task('API-2', [{ at: 25, step: 0, you: true, cause: 'auth' }, { at: 40, step: 0, done: true, end: 'abandoned' }])
    const page = read([waits, b])
    expect(page.events.map(e => `${e.at} ${e.task}`)).toEqual(['20 WEB-1', '25 API-2', '30 WEB-1', '40 API-2', '40 WEB-1', '40 WEB-1', '50 WEB-1', '60 WEB-1', '70 WEB-1'])
  })

  it('tells what came after `since`, pages by `limit`, and next moves on from the last event', () => {
    const first = read([waits], 0, 2)
    expect(first).toMatchObject({ next: 30, more: true })
    expect(first.events.map(e => e.at)).toEqual([20, 30])
    const second = read([waits], first.next, 2) // 40 is two events: the page holds both
    expect(second.events.map(e => e.at)).toEqual([40, 40])
    expect(read([waits], second.next, 2).events.map(e => e.at)).toEqual([50, 60])
    expect(read([waits], 60, 2)).toMatchObject({ events: [{ at: 70 }], more: false })
    expect(read([waits], 70)).toMatchObject({ events: [], next: 70, more: false }) // nothing new: the same time to ask again
  })

  it('never splits events of one millisecond across pages, so `next` skips none', () => {
    const tied = ['A-1', 'B-1', 'C-1'].map(id => task(id, [{ at: 100, step: 0, you: true, cause: 'question' }]))
    const late = task('D-1', [{ at: 101, step: 0, you: true, cause: 'question' }])
    const page = read([...tied, late], 0, 1) // limit 1: the page holds the whole of millisecond 100
    expect(page.events.map(e => e.task)).toEqual(['A-1', 'B-1', 'C-1'])
    expect(page).toMatchObject({ next: 100, more: true })
    expect(read([...tied, late], page.next, 1).events.map(e => e.task)).toEqual(['D-1'])
  })

  it('skips a task with no marks, and a mark with no change to tell', () => {
    expect(read([task('WEB-2', []), { ...waits, marks: undefined } as Task, task('WEB-3', [{ at: 1, step: 0 }, { at: 2, step: 1 }])]).events).toEqual([])
  })

  it('a mark written before causes existed tells a wait and an end with no cause', () => {
    expect(read([task('WEB-4', [{ at: 1, step: 0, you: true }, { at: 2, step: 1, done: true }])]).events).toEqual([
      { at: 1, task: 'WEB-4', project: 'WEB', event: 'needs-you', step: 0 },
      { at: 2, task: 'WEB-4', project: 'WEB', event: 'done', step: 1 },
    ])
  })

  // The wait kinds are the automations' own (markOf, taskEvents), asked of a task standing as each cause says.
  it('classifies a wait as the automations do, but for a stop', () => {
    const real: Record<Exclude<WaitCause, 'stopped'>, Partial<Task>> = {
      question: { state: 'waiting', waitKind: 'question' }, permission: { state: 'waiting', waitKind: 'permission' }, auth: { state: 'waiting', waitKind: 'auth' }, waiting: { state: 'waiting' },
      review: { step: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Review' } } },
      timeout: { step: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'timeout', badge: 'x' } } },
      rounds: { step: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'rounds', badge: 'x' } } },
      action: { step: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: 'x' } } },
    }
    const working = task('WEB-1', [])
    for (const [cause, fields] of Object.entries(real) as [WaitCause, Partial<Task>][]) {
      const theirs = taskEvents([{ ...working, ...fields }], { 'WEB-1': markOf(working) }).events.map(e => e.event).filter(e => e === 'needs-you' || e === 'failed')
      const ours = read([task('WEB-1', [{ at: 5, step: 1, you: true, cause }])]).events.map(e => e.event)
      expect(ours, cause).toEqual(theirs)
    }
    // A stop is the user's own choice: automations tell nothing, a consumer that was away is told.
    const stopped = { ...working, stopped: { by: 'the user', why: 'later', at: 1 } }
    expect(taskEvents([stopped], { 'WEB-1': markOf(working) }).events).toEqual([])
    expect(read([task('WEB-1', [{ at: 5, step: 1, you: true, cause: 'stopped' }])]).events.map(e => e.event)).toEqual(['needs-you'])
  })

  it('tells a second cause on the same step and millisecond as its own event', () => {
    const t = task('WEB-1', [{ at: 100, step: 0, you: true, cause: 'question' }, { at: 100, step: 0, you: true, cause: 'permission' }])
    expect(read([t]).events.map(e => e.cause)).toEqual(['question', 'permission'])
  })

  it('judges each mark by its own time, so a clock set back hides no retained event after since', () => {
    const t = task('WEB-1', [{ at: 120, step: 0, you: true, cause: 'question' }, { at: 99, step: 0 }]) // the resume was saved after, with an earlier clock
    const page = read([t], 100)
    expect(page.events.map(e => [e.at, e.event])).toEqual([[120, 'needs-you']])
    expect(page.next).toBe(120)
  })

  it('signals a gap only where a task may have dropped marks after `since`', () => {
    const full = (from: number) => task('WEB-5', Array.from({ length: MAX_MARKS }, (_, i): Mark => ({ at: from + i, step: 0, ...(i % 2 ? {} : { you: true as const, cause: 'question' as const }) })))
    expect(read([full(1000)], 500).gap).toBe(true) // its oldest kept mark is after `since`
    expect(read([full(1000)], 1000).gap).toBeUndefined() // `since` is inside what it keeps
    expect(read([task('WEB-6', [{ at: 1000, step: 0, you: true }])], 0).gap).toBeUndefined() // few marks: none dropped
  })
})

describe('the query', () => {
  it('reads whole numbers, since from 0, limit from 1', () => {
    expect(parseEventsQuery({ since: '0' })).toEqual({ since: 0, limit: 50 })
    expect(parseEventsQuery({ since: '1700000000000', limit: '5' })).toEqual({ since: 1_700_000_000_000, limit: 5 })
    expect(parseEventsQuery({ since: '0', limit: '100000' })).toEqual({ since: 0, limit: EVENTS_MAX_LIMIT })
  })

  it('refuses what it cannot read, so a typo never reads as from the start', () => {
    const refused = (q: Record<string, unknown>) => (parseEventsQuery(q) as { refused?: string }).refused
    expect(refused({})).toMatch(/^since/) // none: not "from the start"
    for (const since of ['', 'x', '-1', '1.5', '1e3', ['1', '2'], 12]) expect(refused({ since })).toMatch(/^since/)
    for (const limit of ['', '0', '-1', 'x', '2.5', 7, ['1', '2']]) expect(refused({ since: '0', limit })).toMatch(/^limit/)
  })
})

describe('the route', () => {
  const store = createPmStore(path.join(dir, 'events'))
  const step = (s: object) => ({ at: 1, started: true, since: 1, proofs: {}, rounds: {}, ...s })
  beforeAll(async () => {
    open.store = store
    await store.setEnabled(true)
    await store.saveTemplate(company)
    await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'WEB', name: 'WEB', machine: '', path: '/src/web', template: 'company', addedAt: 1 }] }))
  })
  afterAll(() => fs.rm(dir, { recursive: true, force: true }))
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  const route = async () => {
    vi.stubGlobal('defineApi', (h: unknown) => h)
    vi.stubGlobal('getQuery', (e: { query: Record<string, unknown> }) => e.query)
    const handler = (await import('../server/api/pm/events.get')).default as unknown as (e: { query: Record<string, unknown> }) => Promise<PmEventsPage>
    return (query: Record<string, unknown> = {}) => handler({ query })
  }

  it('tells the transitions the store saved, and stays readable while a save is under way', async () => {
    const get = await route()
    const t = await store.addTask({ project: 'WEB', title: 'Private title', type: 'feature', description: 'Private text' })
    // Each save a few milliseconds after the last: saves in one millisecond are read together (the tie test above).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const save = async (change: Partial<Task>) => { vi.advanceTimersByTime(5); await store.saveTask({ ...t, ...change }) }
    await save({ state: 'working', step: step({ at: 1 }) })
    await save({ state: 'waiting', waitKind: 'question', step: step({ at: 1 }) })
    await save({ state: 'working', step: step({ at: 1 }) })
    await save({ state: 'working', step: step({ at: 6, done: true, markedDone: true }) })
    vi.useRealTimers()
    const page = await get({ since: '0' })
    expect(page.events.map(e => [e.event, e.cause ?? e.end])).toEqual([['needs-you', 'question'], ['resumed', undefined], ['done', 'marked']])
    expect(page.events.every(e => e.task === t.id && e.project === 'WEB')).toBe(true)
    expect(JSON.stringify(page)).not.toMatch(/Private/)
    expect((await get({ since: String(page.events[1]!.at) })).events.map(e => e.event)).toEqual(['done'])

    // A save holds the store's queue (its folder is made late here): the read does not wait for it, a second save does.
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const mkdir = fs.mkdir.bind(fs)
    const held = vi.spyOn(fs, 'mkdir').mockImplementationOnce(async (...a: Parameters<typeof fs.mkdir>) => { await gate; return mkdir(...a) })
    const slow = store.addShot(t.id, 'abcdef012345.png', Buffer.from('x'), x => x)
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    let queued = false
    const next = store.saveTask({ ...t, tags: ['a'] }).then(() => { queued = true })
    await expect(get({ since: '0' })).resolves.toMatchObject({ events: expect.any(Array) })
    expect(queued).toBe(false)
    release()
    await Promise.all([slow, next])
    held.mockRestore()
  })

  // A read writes nothing: the store's usual project read first runs migrations that save files.
  it('leaves a store it finds as it is, migrations included', async () => {
    const cold = createPmStore(path.join(dir, 'cold'))
    await cold.setEnabled(true)
    await cold.saveTemplate(company)
    await fs.writeFile(cold.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'WEB', name: 'WEB', machine: '', path: '/src/web', template: 'company', addedAt: 1 }] }))
    const files = async () => Object.fromEntries(await Promise.all((await fs.readdir(path.join(dir, 'cold'), { recursive: true })).sort().map(async n => [n, await fs.readFile(path.join(dir, 'cold', n)).then(String, () => '')])))
    const before = await files()
    open.store = cold
    const get = await route()
    await expect(get({ since: '0' })).resolves.toMatchObject({ events: [] })
    expect(await files()).toEqual(before)
    await cold.projects() // the control: this read does migrate, so the check above could fail
    expect(await files()).not.toEqual(before)
    open.store = store
  })

  it('refuses a bad query with bad_input', async () => {
    const get = await route()
    await expect(get({ since: 'soon' })).rejects.toMatchObject({ code: 'bad_input' })
  })
})

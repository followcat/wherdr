// The board's summary view (GET /api/pm/board?view=summary&projects=A,B): the same cards as the full
// board, in its order, filtered by project, without a sheet's heavy fields.
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => {
  const d = `${process.env.TMPDIR || '/tmp'}/pm-summary-${process.pid}`
  process.env.DATA_DIR = d
  return d
})
const open = vi.hoisted(() => ({ store: undefined as unknown }))
vi.mock('../server/utils/pmStore', async importOriginal => ({ ...await importOriginal<typeof import('../server/utils/pmStore')>(), pmStore: () => open.store }))
vi.mock('../server/utils/coreAdminDeps', () => ({ coreAdminDeps: () => ({ machines: () => [] }) }))

const { createPmStore } = await import('../server/utils/pmStore')
const { board } = await import('../server/utils/pmBoard')
import { SUMMARY_MAX_PROJECTS, parseBoardQuery, summaryCard, type BoardSummary } from '../shared/pm/boardSummary'
import type { Board } from '../shared/pm/board'
import { company } from '../shared/pm/examples'

const store = createPmStore(path.join(dir, 'board'))
// Three invented projects, each with a task to do, one working, one done and one archived.
beforeAll(async () => {
  open.store = store
  await store.setEnabled(true)
  await store.saveTemplate(company)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: ['WEB', 'API', 'OPS'].map(key => ({ key, name: key, machine: '', path: `/src/${key.toLowerCase()}`, template: 'company', addedAt: 1 })) }))
  const step = (s: object) => ({ at: 1, started: true, since: 1, proofs: {}, rounds: {}, ...s })
  for (const project of ['WEB', 'API', 'OPS']) {
    for (const [i, kind] of ['todo', 'working', 'done', 'archived'].entries()) {
      const t = await store.addTask({ project, title: `${kind} in ${project}`, type: 'feature', description: 'A long description only the sheet shows.' })
      const done = { state: 'working' as const, step: step({ at: 6, done: true, merged: true }) }
      await store.saveTask({ ...t, createdAt: 1_700_000_000_000 + i,
        ...(kind === 'working' ? { state: 'working', step: step({ at: 1 }) } : {}),
        ...(kind === 'done' ? done : {}),
        ...(kind === 'archived' ? { ...done, archived: 5000 } : {}) })
    }
  }
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const route = async () => {
  vi.stubGlobal('defineApi', (h: unknown) => h)
  vi.stubGlobal('getQuery', (e: { query: Record<string, unknown> }) => e.query)
  const handler = (await import('../server/api/pm/board.get')).default as unknown as (e: { query: Record<string, unknown> }) => Promise<unknown>
  return async (query: Record<string, unknown> = {}) => handler({ query })
}
const ids = (cards: { id: string }[]) => cards.map(c => c.id)

describe('the query', () => {
  const refused = (q: Record<string, unknown>) => (parseBoardQuery(q) as { refused?: string }).refused

  it('keeps the full board for no query, and for view=full', () => {
    expect(parseBoardQuery({})).toEqual({ view: 'full' })
    expect(parseBoardQuery({ view: 'full' })).toEqual({ view: 'full' })
    expect(parseBoardQuery({ other: 'x' })).toEqual({ view: 'full' }) // any other parameter is ignored there, as ever
  })

  it('reads the summary and the project keys, once each, any case', () => {
    expect(parseBoardQuery({ view: 'summary' })).toEqual({ view: 'summary' })
    expect(parseBoardQuery({ view: 'summary', projects: 'web' })).toEqual({ view: 'summary', projects: ['WEB'] })
    expect(parseBoardQuery({ view: 'summary', projects: 'WEB, api,WEB' })).toEqual({ view: 'summary', projects: ['WEB', 'API'] })
  })

  it('refuses what it cannot read, so a typo never reads as no filter', () => {
    expect(refused({ view: 'sumary' })).toBe('view: summary or full')
    expect(refused({ view: ['summary', 'full'] })).toBe('view: summary or full')
    expect(refused({ view: '' })).toBe('view: summary or full')
    expect(refused({ projects: 'WEB' })).toMatch(/only with view=summary/) // the full board has no filter
    expect(refused({ view: 'full', projects: 'WEB' })).toMatch(/only with view=summary/)
    expect(refused({ view: 'summary', project: 'WEB' })).toBe('Unknown parameter: project')
    expect(refused({ view: 'summary', projects: '' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: 'WEB,' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: 'WEB;API' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: '../x' })).toMatch(/comma-separated project keys/)
    expect(refused({ view: 'summary', projects: ['WEB', 'API'] })).toBe('projects: one comma-separated list')
    const many = Array.from({ length: SUMMARY_MAX_PROJECTS + 1 }, (_, i) => `P${i}`).join(',')
    expect(refused({ view: 'summary', projects: many })).toBe(`projects: at most ${SUMMARY_MAX_PROJECTS}`)
  })
})

it('lists the full board\'s cards of the named projects, in the board\'s order, lighter', async () => {
  const call = await route()
  const full = await board(store)
  const only = (keys: string[]) => full.cards.filter(c => keys.includes(c.project))
  for (const keys of [['API'], ['WEB', 'OPS'], ['WEB', 'API', 'OPS']]) {
    const got = (await call({ view: 'summary', projects: keys.join(',') })) as BoardSummary
    expect(ids(got.cards), keys.join()).toEqual(ids(only(keys)))
    expect(got.cards).toEqual(only(keys).map(c => summaryCard(c)))
    expect(got.archived).toEqual(Object.fromEntries(keys.map(k => [k, 1])))
  }
  expect(full.cards[0]).toHaveProperty('description')
  expect(((await call({ view: 'summary' })) as BoardSummary).cards[0]).not.toHaveProperty('description')
})

it('answers no query and view=full with the board it always gave', async () => {
  const call = await route()
  vi.useFakeTimers({ toFake: ['Date'] }) // the full card's times are read against the clock
  vi.setSystemTime(Date.now())
  const legacy = (await call({})) as Board
  expect(legacy).toEqual(await board(store))
  expect(await call({ view: 'full' })).toEqual(legacy)
  expect(await call({ cacheBust: '1' })).toEqual(legacy)
  expect(legacy).not.toHaveProperty('v')
})

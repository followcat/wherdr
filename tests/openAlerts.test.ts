import { afterEach, expect, it, vi } from 'vitest'
import { askInBatches, closeOpenAlerts } from '../app/utils/openAlerts'
import { alertsOver, decisionKey } from '../server/utils/alertsOver'
import { HerdrError } from '../server/utils/herdr'
import { ABOUT_ALERTS_MAX, ABOUT_DECISIONS_MAX, isShownAlert, paneTag, type AlertAbout, type ShownAlert } from '../shared/alertAbout'

vi.mock('../server/utils/state', () => ({ alertAgent: () => undefined }))
vi.mock('../server/utils/pmStore', () => ({ pmStore: () => ({}) }))
vi.mock('../server/utils/pmDecisions', () => ({ openDecisions: async () => [] }))
afterEach(() => { vi.unstubAllGlobals() })

// A device's notifications: one per tag, listed as new objects each time, as browsers do.
function device(alerts: (ShownAlert | { tag: string })[]) {
  const shown = new Map(alerts.map(a => [a.tag, 'about' in a ? a.about : undefined]))
  const reg = { getNotifications: async () => [...shown].map(([tag, about]) => ({ tag, data: { url: '/', about }, close: () => { shown.delete(tag) } } as unknown as Notification)) }
  return { shown, reg, tags: () => [...shown.keys()] }
}
const of = (pane: string, about: AlertAbout): ShownAlert => ({ tag: paneTag(pane), about })
const asks = (pane: string, at = 1) => of(pane, { at, kind: 'needs-you' })
const ended = (pane: string, turn: number) => of(pane, { at: 1, kind: 'finished', turn })
const nowhere = () => null
const none = async (list: ShownAlert[]) => list.map(() => false)

it('closes only the notification of the conversation being read, without asking the server about it', async () => {
  const d = device([asks('p1'), ended('p2', 3), { tag: paneTag('p1-older') }, { tag: 'test' }])
  const ask = vi.fn(none)
  await closeOpenAlerts(d.reg, () => 'p1', ask)
  expect(d.tags()).toEqual(['pane-p2', 'pane-p1-older', 'test'])
  expect(ask).toHaveBeenCalledWith([ended('p2', 3)])
})
it('keeps it when the conversation was left while the notifications were listed', async () => {
  const d = device([asks('p1')])
  let reading: string | null = 'p1'
  const closing = closeOpenAlerts(d.reg, () => reading, none)
  reading = 'p2'
  await closing
  expect(d.tags()).toEqual(['pane-p1'])
})
it('closes the one of an agent in a very long folder path', async () => {
  const pane = `core:cwd:${'2f'.repeat(700)}:t1`
  const d = device([asks(pane)])
  await closeOpenAlerts(d.reg, () => pane, none)
  expect(d.tags()).toEqual([])
})
it('closes what the server says is over, and nothing when it does not answer', async () => {
  const d = device([asks('p1'), asks('p2')])
  await expect(closeOpenAlerts(d.reg, nowhere, async () => { throw new Error('offline') })).rejects.toThrow('offline')
  expect(d.tags()).toEqual(['pane-p1', 'pane-p2'])
  await closeOpenAlerts(d.reg, nowhere, async list => list.map(a => a.tag === 'pane-p2'))
  expect(d.tags()).toEqual(['pane-p1'])
})
it('asks about every one, however many are shown and however long their folder paths', async () => {
  const long = 'x'.repeat(3400), last = paneTag(`${long}119`)
  const d = device(Array.from({ length: 120 }, (_, i) => asks(long + i)))
  await closeOpenAlerts(d.reg, nowhere, list => askInBatches(list, async (some) => {
    expect(JSON.stringify({ alerts: some }).length).toBeLessThan(256 * 1024)
    return some.map(a => a.tag === last)
  }))
  expect(d.tags()).toHaveLength(119)
  expect(d.tags()).not.toContain(last)
})
it('keeps a newer notification that replaced one while the server was asked', async () => {
  const d = device([asks('p1', 1)])
  await closeOpenAlerts(d.reg, nowhere, async () => { d.shown.set('pane-p1', asks('p1', 2).about); return [true] })
  expect(d.tags()).toEqual(['pane-p1'])
})

it('an agent\'s question is over once core says it no longer waits, never when core does not say', async () => {
  const over = async (state: string | undefined, kind: 'needs-you' | 'screen' = 'needs-you') =>
    (await alertsOver([of('p', { at: 1, kind })], { agent: () => ({ status: state ? { state } : null }), decisions: async () => { throw new Error('not asked') } }))[0]
  for (const state of ['working', 'idle', 'done']) expect(await over(state)).toBe(true)
  for (const state of ['blocked', 'error', 'unknown', undefined]) expect(await over(state)).toBe(false)
  // Core reports the agent as working, or nothing, all along.
  for (const state of ['working', undefined]) expect(await over(state, 'screen')).toBe(false)
  expect(await alertsOver([asks('gone'), ended('gone', 1)], { agent: () => undefined, decisions: async () => null })).toEqual([false, false])
})
it('a finish is over once that turn is read, not because the agent worked since', async () => {
  const over = async (seen?: string) => (await alertsOver([ended('p', 4)], { agent: () => ({ status: { state: 'working' }, labels: seen === undefined ? {} : { 'herdr.seen': seen } }), decisions: async () => null }))[0]
  expect([await over('4'), await over('5'), await over('3'), await over()]).toEqual([true, true, false, false])
})
it('the grouped decisions are over once none of them waits, not while that is unknown', async () => {
  const alert = { tag: 'pm-decisions', about: { at: 1, decisions: ['one', 'two'].map(decisionKey) } }
  const over = (open: string[] | null) => alertsOver([alert], { agent: () => undefined, decisions: async () => open })
  expect(await over(['two', 'three'])).toEqual([false])
  expect(await over(null)).toEqual([false])
  expect(await over(['three'])).toEqual([true])
})
it('takes nothing else for what a notification tells about', () => {
  for (const about of [undefined, null, 'p1', {}, { at: 1 }, { at: 1, kind: 'finished' }, { at: 1, decisions: [] }, { at: 1, decisions: [1] }, { kind: 'needs-you' }]) expect(isShownAlert({ tag: 'pane-p1', about })).toBe(false)
  expect(isShownAlert({ tag: 'test', about: { at: 1, kind: 'needs-you' } })).toBe(false)
})
it('the server refuses a null, malformed or oversized body as bad input (a 400)', async () => {
  vi.stubGlobal('defineApi', (h: unknown) => h)
  vi.stubGlobal('HerdrError', HerdrError)
  const over = (await import('../server/api/push/over.post')).default as unknown as (e: unknown, b: unknown) => Promise<unknown>
  const key = decisionKey('one'), grouped = (decisions: string[]) => ({ alerts: [{ tag: 'pm-decisions', about: { at: 1, decisions } }] })
  expect(await over({}, grouped([key]))).toEqual({ over: [true] })
  for (const body of [null, [], 'x', {}, { alerts: [null] }, { alerts: Array(ABOUT_ALERTS_MAX + 1).fill(asks('p')) }, { alerts: [asks('x'.repeat(5000))] },
    { alerts: [{ ...asks('p'), about: { at: 1, kind: 'needs-you', decisions: null } }] }, { alerts: [{ ...asks('p'), about: { at: 1, kind: 'needs-you', decisions: [key] } }] },
    grouped([key.repeat(100)]), grouped(Array(ABOUT_DECISIONS_MAX + 1).fill(key))]) await expect(over({}, body)).rejects.toMatchObject({ code: 'bad_input' })
})

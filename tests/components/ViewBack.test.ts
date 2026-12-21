import { nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { useRouter } from '#app'
import type { Pane } from '#shared/types'
import { useViewBack } from '~/composables/useViewBack'
import { desk, herdrState } from '~/composables/useHerdr'
import { LAST_VIEW_KEY } from '~/utils/viewHistory'

const original = history.state
afterEach(() => {
  history.replaceState(original, '')
  vi.restoreAllMocks()
})

// The header and browser share one stack: header must pop, never push or
// replace a valid predecessor, including after task/chat switches.
it.each(['/', '/board', '/board?machine=&task=demo%2F9', '/board?task=demo%2F9&view=chat', '/a/w1%3Ap1', '/t/w1%3At1'])(
  'header back traverses each internal predecessor: %s', back => {
    const router = useRouter()
    const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
    const replace = vi.spyOn(router, 'replace').mockResolvedValue()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    history.replaceState({ back }, '')
    useViewBack()()
    expect(pop).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  },
)

it.each([null, {}, { back: null }, { back: '//example.org' }, { back: 'https://example.org' }])(
  'header back replaces an absent or external predecessor with Home: %j', state => {
    const router = useRouter()
    const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
    const replace = vi.spyOn(router, 'replace').mockResolvedValue()
    history.replaceState(state, '')
    useViewBack()()
    expect(replace).toHaveBeenCalledExactlyOnceWith('/')
    expect(pop).not.toHaveBeenCalled()
  },
)

// The board's back (lastView): opened with no in-app place behind it, a
// computer reopens the last conversation if it is still there, else Home.
it.each([
  ['/a/w1%3Ap1', [{ id: 'w1:p1' }], '/a/w1%3Ap1'],
  ['/a/w1%3Ap1', [{ id: 'w1:p2' }], '/'],
  [null, [{ id: 'w1:p1' }], '/'],
])('board back with no history: last view %s, panes %j → %s', (last, panes, to) => {
  const router = useRouter()
  const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
  const replace = vi.spyOn(router, 'replace').mockResolvedValue()
  history.replaceState(null, '')
  if (last) localStorage.setItem(LAST_VIEW_KEY, last)
  else localStorage.removeItem(LAST_VIEW_KEY)
  herdrState.value = { ok: true, workspaces: [], panes: panes as Pane[] }
  desk.value = true
  useViewBack({ lastView: true })()
  expect(replace).toHaveBeenCalledExactlyOnceWith(to)
  expect(pop).not.toHaveBeenCalled()
  desk.value = false
})

it('board back keeps the in-app place behind it first, and Home on a phone', () => {
  const router = useRouter()
  const pop = vi.spyOn(router, 'back').mockImplementation(() => {})
  const replace = vi.spyOn(router, 'replace').mockResolvedValue()
  localStorage.setItem(LAST_VIEW_KEY, '/a/w1%3Ap1')
  herdrState.value = { ok: true, workspaces: [], panes: [{ id: 'w1:p1' } as Pane] }
  history.replaceState({ back: '/t/w1%3At1' }, '')
  desk.value = true
  useViewBack({ lastView: true })()
  expect(pop).toHaveBeenCalledOnce()
  history.replaceState(null, '')
  desk.value = false
  useViewBack({ lastView: true })()
  expect(replace).toHaveBeenCalledExactlyOnceWith('/')
})

// Cold start: the saved view opens at once; once the state answers, a gone
// pane gives way to Home, unless a newer click already left that view.
it.each([[false, false, '/'], [true, false, '/t/w1%3At2'], [false, true, '/']])('board back on a cold start, newer click %s, state before the view loads %s: ends on %s', async (newer, early, end) => {
  const router = useRouter()
  let current = '/board'
  vi.spyOn(router.currentRoute, 'value', 'get').mockImplementation(() => ({ fullPath: current }) as never)
  let land = () => {}
  const replace = vi.spyOn(router, 'replace').mockImplementation(to => new Promise<void>((done) => {
    land = () => { current = String(to); done() }
    if (!early || replace.mock.calls.length > 1) land()
  }) as never)
  history.replaceState(null, '')
  localStorage.setItem(LAST_VIEW_KEY, '/a/w1%3Agone')
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  desk.value = true
  useViewBack({ lastView: true })()
  expect(replace).toHaveBeenCalledExactlyOnceWith('/a/w1%3Agone')
  await Promise.resolve()
  if (newer) current = '/t/w1%3At2'
  herdrState.value = { ok: true, workspaces: [], panes: [{ id: 'w1:other' } as Pane] }
  if (early) { await nextTick(); land() }
  await vi.waitFor(() => expect(current).toBe(end))
  await nextTick()
  expect(current).toBe(end)
  desk.value = false
})

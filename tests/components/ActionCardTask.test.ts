// WHR-1024: a task's action card says what is decided (live title, what the
// button does) and lets the user look first; looking never runs the action.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useRouter } from '#app'
import ActionCard from '~/components/ActionCard.vue'
import { uiShown } from '~/composables/useHerdr'
import type { UiCard } from '#shared/uiActions'

const { api } = vi.hoisted(() => ({ api: vi.fn() }))
mockNuxtImport('api', () => api)

const shot = (n: number) => ({ file: `a1d4c0de000${n}.png`, phase: 'after', at: n })
const plan = [{ id: 'work', holder: 'worker', ends: 'report', evidence: ['screenshots'] }, { id: 'merge', ends: 'user', userLabel: 'Merge', action: { kind: 'github.merge' } }]
let n = 0, ui: UiCard, task: Record<string, unknown>, folder: string[]
// A new task id each time: useArchivedCard keeps the cards it read.
beforeEach(() => {
  const id = `WEB-${++n}`
  folder = []
  ui = { id: 'a1b2c3d4e5f60718', by: 'Grace', at: Date.now(), kind: 'step', task: id, shown: id, label: 'Accept', stamp: 's', state: 'open' }
  task = { id, shown: id, project: 'WEB', title: 'Dark mode toggle', plan, pr: { base: 'main' }, state: { at: 1, since: 5, shots: { work: [shot(1), shot(2)] } } }
  api.mockImplementation(async (url: string) => {
    if (url === '/api/ui/act') return { card: ui = { ...ui, state: 'done', outcome: { text: 'Accept: done by you', at: Date.now() } } }
    return url.startsWith('/api/ui/card') ? { card: ui } : url.startsWith('/api/pm/archived') ? { card: task } : { files: folder, cut: false }
  })
})
afterEach(async () => { uiShown.value = null; api.mockReset(); await useRouter().replace('/') })

async function mount() {
  const w = await mountSuspended(ActionCard, { props: { id: ui.id } })
  await vi.waitFor(() => expect(w.find('[data-testid="action-title"]').text()).toBe('Dark mode toggle'))
  return { w, at: (id: string) => w.find(`[data-testid="${id}"]`) }
}
const acted = () => api.mock.calls.filter(c => c[0] === '/api/ui/act').length

it('with screenshots: looks first, without running anything, then accepts', async () => {
  const { w, at } = await mount()
  expect(at('action-does').text()).toBe('Accept: merges the PR into main once it is ready')
  expect(w.findAll('button').map(b => b.text())).toEqual(['Open the task', 'Screenshots (2)', 'Accept'])
  await at('action-shots').trigger('click')
  expect(uiShown.value).toMatchObject({ what: 'shots', arg: ui.shown })
  await at('action-open-task').trigger('click')
  await vi.waitFor(() => expect(useRouter().currentRoute.value.query.task).toBe(ui.shown))
  expect(acted()).toBe(0)

  await at('action-card-run').trigger('click')
  await vi.waitFor(() => expect(at('action-outcome').text()).toContain('Accept: done by you'))
  expect(acted()).toBe(1)
  expect(w.findAll('button').map(b => b.text())).toEqual(['Open the task'])
  expect(at('action-title').exists()).toBe(true)
  w.unmount()
}, 40000) // the first mount loads the app

it('without screenshots of a step: none offered, or its folder\'s images', async () => {
  task.state = { at: 1, since: 5 }
  const none = await mount()
  await vi.waitFor(() => expect(api).toHaveBeenCalledWith(`/api/pm/shots-folder?task=${ui.task}`))
  expect(none.w.findAll('button').map(b => b.text())).toEqual(['Open the task', 'Accept'])
  none.w.unmount()
  folder = ['before.png', 'after.png', 'phone.png']
  const some = await mount()
  await vi.waitFor(() => expect(some.at('action-shots').text()).toBe('Screenshots (3)'))
  some.w.unmount()
})

it('resume: says the agent starts again, with the sheet to look at', async () => {
  Object.assign(ui, { kind: 'resume', label: `Resume ${ui.shown}` })
  Object.assign(task, { state: { at: 0, since: 5 }, stopped: { by: 'the user', why: 'x', at: 9 } })
  const { w, at } = await mount()
  expect(at('action-does').text()).toContain('Its agent starts again')
  expect(w.findAll('button').map(b => b.text())).toEqual(['Open the task', `Resume ${ui.shown}`])
  w.unmount()
})

it('changed since: keeps the title and the way to the task, no action', async () => {
  ui.state = 'stale'
  const { w, at } = await mount()
  expect(at('action-stale').text()).toBe('This changed since')
  expect(at('action-does').exists()).toBe(false)
  expect(w.findAll('button').map(b => b.text())).toEqual(['Open the task'])
  w.unmount()
})

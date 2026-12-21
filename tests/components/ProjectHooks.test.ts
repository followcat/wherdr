import { afterEach, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody } from 'h3'
import ProjectHooks from '~/components/ProjectHooks.vue'
import type { Hook } from '#shared/pm/hooks'

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }))
mockNuxtImport('askConfirm', () => confirm)

const posts: Record<string, unknown>[] = []
let list: Hook[] = []
// One handler for both methods: a second registration of the URL replaces the first.
registerEndpoint('/api/pm/hooks', async (e) => {
  if (e.method === 'GET') return { hooks: list }
  const b = await readBody(e)
  posts.push(b)
  if (b.create) { const hook: Hook = { id: 'abc', project: 'WEB', ...b.create, createdAt: 1 }; list = [hook]; return { hook, token: 'whk_abc_secret' } }
  return { ok: true }
})

let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
const mount = async () => (w = await mountSuspended(ProjectHooks, { props: { project: 'WEB', name: 'web' } }))
afterEach(() => { w?.unmount(); w = null; posts.length = 0; list = []; confirm.mockClear() })

it('creates a hook (a message hook by default) and shows its token once, until Done', async () => {
  const b = await mount()
  await vi.waitFor(() => expect(b.find('[data-testid="hooks-empty"]').exists()).toBe(true))
  await b.find('[data-testid="hook-name"]').setValue('Health check')
  await b.find('[data-testid="hook-new"]').trigger('submit')
  await vi.waitFor(() => expect(b.find('[data-testid="hook-token"]').text()).toContain('whk_abc_secret'))
  // Tokens are case-sensitive: shown as they are, never uppercased.
  const shown = b.find('[data-testid="hook-token-value"]')
  expect(shown.classes()).not.toContain('mono-label')
  expect(getComputedStyle(shown.element).textTransform).not.toBe('uppercase')
  expect(posts).toEqual([{ project: 'WEB', create: { name: 'Health check', kind: 'message' } }])
  expect(b.findAll('[data-testid="hook"]')).toHaveLength(1)
  expect(b.find('[data-testid="hook-manual-merge"]').exists()).toBe(false)
  await b.find('[data-testid="hook-token-done"]').trigger('click')
  expect(b.find('[data-testid="hook-token"]').exists()).toBe(false)
})

it('a task hook\'s manual merge approval is on; turning it off asks first and posts only on yes', async () => {
  list = [{ id: 'abc', project: 'WEB', name: 'Tracker', kind: 'task', createdAt: 1 }]
  const b = await mount()
  await vi.waitFor(() => expect(b.find('[data-testid="hook-manual-merge"]').exists()).toBe(true))
  expect(b.find('[data-testid="hook-manual-merge"]').attributes('aria-checked')).toBe('true')
  confirm.mockResolvedValueOnce(false)
  await b.find('[data-testid="hook-manual-merge"]').trigger('click')
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  expect(posts).toEqual([])
  await b.find('[data-testid="hook-manual-merge"]').trigger('click')
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'WEB', id: 'abc', manualMerge: false }]))
  expect(String(confirm.mock.calls[1]![0])).toContain('accept the risk')
})

it('a task hook does not start tasks automatically; turning it on asks first; its calls a day saves a whole number', async () => {
  list = [{ id: 'abc', project: 'WEB', name: 'Tracker', kind: 'task', createdAt: 1 }]
  const b = await mount()
  await vi.waitFor(() => expect(b.find('[data-testid="hook-auto-start"]').exists()).toBe(true))
  expect(b.find('[data-testid="hook-auto-start"]').attributes('aria-checked')).toBe('false')
  await b.find('[data-testid="hook-auto-start"]').trigger('click')
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'WEB', id: 'abc', autoStart: true }]))
  expect(String(confirm.mock.calls[0]![0])).toContain('without your Start')
  const field = b.find('[data-testid="hook-per-day"]')
  expect((field.element as HTMLInputElement).value).toBe('20')
  await field.setValue('0')
  await field.trigger('change')
  expect((field.element as HTMLInputElement).value).toBe('20')
  await field.setValue('50')
  await field.trigger('change')
  await vi.waitFor(() => expect(posts.at(-1)).toEqual({ project: 'WEB', id: 'abc', perDay: 50 }))
})

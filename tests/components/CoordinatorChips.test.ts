// #1174, WHR-739: an active coordinator row's chips: id only, side by side; a tap opens the task.
import { afterEach, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CoordinatorChips from '~/components/CoordinatorChips.vue'
import type { WorkChip } from '~/utils/coordinatorChips'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
mockNuxtImport('navigateTo', () => navigate)

const chip = (n: number, more: Partial<WorkChip> = {}): WorkChip => ({ key: `ABC-${n}`, task: `ABC-${n}`, shown: `ABC-${n}`, column: 'Working', where: 'laptop', waiting: false, title: 'Fix the checkout', pane: `p${n}`, ...more })
afterEach(() => { navigate.mockReset(); document.body.innerHTML = '' })

it('every chip shows, its id only; its tooltip gives its title, column and machine; a tap opens its task, or its conversation', async () => {
  const w = await mountSuspended(CoordinatorChips, { props: { chips: [chip(1, { task: undefined, waiting: true, column: 'Your turn' }), ...[2, 3, 4, 5].map(n => chip(n))] } })
  const all = w.findAll('[data-testid="coordinator-chip"]')
  expect(all.map(x => x.text())).toEqual(['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4', 'ABC-5'])
  const c = all[0]!
  expect(c.attributes('title')).toBe('ABC-1 · Fix the checkout · Your turn · on laptop')
  expect(c.classes()).toContain('waiting')
  await c.trigger('click')
  expect(navigate).toHaveBeenCalledWith('/a/p1')
  expect(w.emitted('open')).toBeUndefined()
  // Beside the chips, on their line: the row's own click (its coordinator).
  await w.find('[data-testid="coordinator-chips-line"]').trigger('click')
  expect(w.emitted('open')).toHaveLength(1)
  w.unmount()
}, 60_000) // the file's first mount starts the Nuxt app

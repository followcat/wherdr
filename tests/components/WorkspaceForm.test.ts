import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody } from 'h3'
import WorkspaceForm from '~/components/WorkspaceForm.vue'
import { appConfig } from '~/composables/useHerdr'

const posts: Record<string, unknown>[] = []
registerEndpoint('/api/pm/project', { method: 'POST', handler: async (e) => { posts.push(await readBody(e)); return { project: {} } } })
registerEndpoint('/api/pm/coordinator-start', { method: 'POST', handler: () => ({ terminal: 'host/t1' }) })
const was = appConfig.value
afterEach(() => { appConfig.value = was; posts.length = 0 })

// The first machine checked is the home, wherever it sits in the list.
it('makes the first machine checked the home, though This machine comes first in the list', async () => {
  appConfig.value = { ...was, machines: [{ key: 'big', label: 'Big' }] } as typeof was
  const w = await mountSuspended(WorkspaceForm, { props: { taken: [], machine: 'big' } })
  const rows = () => w.findAll('[data-testid="add-workspace-machine"]')
  expect(rows()[1]!.find('[data-testid="add-workspace-home"]').exists()).toBe(true)
  await rows()[0]!.find('button[role="checkbox"]').trigger('click')
  expect(w.findAll('[data-testid="add-workspace-home"]')).toHaveLength(1)
  expect(rows()[1]!.find('[data-testid="add-workspace-home"]').exists()).toBe(true)
  await w.get('#add-workspace-name').setValue('Payroll apps')
  await w.get('form').trigger('submit')
  await vi.waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toMatchObject({ machine: 'big', path: '~/work', shared: { machines: [''] } })
  w.unmount()
})

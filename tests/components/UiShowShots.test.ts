// WHR-618: a task with no screenshots of a step shows its folder's shots/.
import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import UiShowShots from '~/components/UiShowShots.vue'

registerEndpoint('/api/pm/board', () => ({ projects: [], cards: [{ id: 'WEB-3', plan: [{ id: 'work' }], state: {} }] }))
registerEndpoint('/api/pm/shots-folder', () => ({ files: ['home.png', 'phone/home.png'], cut: false }))

it('shows the folder\'s images as a gallery, loaded one by one', async () => {
  const w = await mountSuspended(UiShowShots, { props: { task: 'WEB-3' } })
  await vi.waitFor(() => expect(w.findAll('[data-testid="ui-show-folder"] img')).toHaveLength(2))
  const img = w.findAll('img')[1]!
  expect(img.attributes('src')).toBe('/api/pm/shots-folder?task=WEB-3&file=phone%2Fhome.png')
  expect(img.attributes('loading')).toBe('lazy')
  expect(w.text()).toContain('phone/home.png')
  w.unmount()
})

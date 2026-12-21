import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { setResponseStatus } from 'h3'
import SetupProject from '~/components/SetupProject.vue'

registerEndpoint('/api/pm/repos', () => ({ home: '/repos', repos: [] }))
// ~/notes.txt: a file, refused late (after the next folder's answer).
registerEndpoint('/api/pm/folder', async (e) => {
  const at = String(new URL(e.node.req.url!, 'http://x').searchParams.get('path'))
  if (at.endsWith('.txt')) { await new Promise(r => setTimeout(r, 500)); setResponseStatus(e, 400); return { error: 'This path is a file, not a folder' } }
  return { path: at, exists: true, git: true, remote: true, empty: false }
})

it('a folder check says its refusal under the folder, and a late one never overrides the folder typed after it', async () => {
  const w = await mountSuspended(SetupProject, { props: { projects: [] } })
  const path = w.get('[data-testid="setup-path"] input, input[data-testid="setup-path"]')
  await path.setValue('~/notes.txt')
  await vi.waitFor(() => expect(w.find('[data-testid="setup-path-error"]').text()).toBe('This path is a file, not a folder'), { timeout: 2000 })
  await path.setValue('~/other.txt')
  await new Promise(r => setTimeout(r, 350)) // its check sent
  await path.setValue('~/web')
  await vi.waitFor(() => expect(w.get('[data-testid="setup-add-project"]').attributes('disabled')).toBeUndefined(), { timeout: 2000 })
  await new Promise(r => setTimeout(r, 400)) // the late refusal is in
  expect(w.text()).not.toContain('This path is a file')
  w.unmount()
})

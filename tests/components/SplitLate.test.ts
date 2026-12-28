import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useRouter } from '#app'
import { herdrState, eventsOpen } from '~/composables/useHerdr'
import { splitPane } from '~/composables/useSpaces'
import type { Pane } from '#shared/types'

// Split right waits for the new shell: a late answer still places it in the
// tab's split tree, but never moves a user who went elsewhere meanwhile.
const { navigate, addSplit, answer } = vi.hoisted(() => ({
  navigate: vi.fn(),
  addSplit: vi.fn(),
  answer: { resolve: null as null | ((r: unknown) => void) },
}))
mockNuxtImport('navigateTo', () => navigate)
mockNuxtImport('addSplit', () => addSplit)
mockNuxtImport('api', () => () => new Promise((resolve) => { answer.resolve = resolve }))

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: null, name: 'sh', label: null, status: 'idle', title: '', cwd: '/', agentSession: null }

// A live link: splits start only from a live screen (useSpaces splitOff).
beforeEach(() => { eventsOpen.value = true })
afterEach(() => {
  eventsOpen.value = false
  navigate.mockReset()
  addSplit.mockReset()
  herdrState.value = { ok: false, panes: [], workspaces: [] }
})

it.each([
  ['stays on the pane', false, 1],
  ['opens another agent before the answer', true, 0],
])('Split right: the user %s', async (_, leave, navigations) => {
  herdrState.value = { ok: true, panes: [pane], workspaces: [{ id: 'w1', label: 'api', number: 1, status: null, worktree: false }] } as never
  const router = useRouter()
  await router.push('/split-from')
  expect(splitPane(pane, 'right')).toBe(true)
  if (leave) await router.push('/a/other')
  answer.resolve!({ pane_id: 'w1:p2', tab_id: 'w1:t1', address: 'a2' })
  await vi.waitFor(() => expect(addSplit).toHaveBeenCalledWith('w1:t1', pane, 'a2', 'right'))
  expect(navigate).toHaveBeenCalledTimes(navigations)
})

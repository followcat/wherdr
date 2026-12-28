import { expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSlashCommands } from '~/composables/useSlashCommands'
import type { Pane } from '#shared/types'

// The slash menu never keeps another agent's commands: a pane switched from Claude to pi
// whose answer is an error shows pi's failure, not Claude's list.
const { answers } = vi.hoisted(() => ({ answers: [] as unknown[] }))
mockNuxtImport('api', () => async () => answers.shift())

it('an error answer for another agent replaces the list it kept', async () => {
  let pane: Pane = { id: 'w1:p9', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: 'claude', label: null, status: 'idle', title: '', cwd: '/', agentSession: null }
  const s = useSlashCommands(() => pane)
  answers.push({ agent: 'claude', commands: [{ name: 'compact' }] }, { agent: 'pi', commands: [], error: 'unavailable' })
  s.ensure()
  await vi.waitFor(() => expect(s.status.value).toBe('ready'))
  expect(s.commands.value.map(c => c.name)).toEqual(['compact'])
  pane = { ...pane, agent: 'pi' }
  s.ensure(true)
  await vi.waitFor(() => expect(s.status.value).toBe('failed'))
  expect(s.commands.value).toEqual([])
})

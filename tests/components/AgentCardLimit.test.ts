import { expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AgentCard from '~/components/AgentCard.vue'
import type { Pane } from '#shared/types'

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: 'Example agent', cwd: '~/project', agentSession: null }

it('shows Limit with its reset and whether Claude continues by itself', async () => {
  const resetsAt = Date.now() + 2 * 3_600_000
  const w = await mountSuspended(AgentCard, { props: { pane: { ...pane, usageLimit: { program: 'claude', resetsAt, automatic: true, source: 'screen' } } } })
  const tag = w.find('[data-testid="card-limit"]')
  expect(tag.text()).toBe('Limit')
  const time = new Date(resetsAt).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })
  expect(tag.attributes('title')).toBe(`Usage limit reached · resets ${time} · continues automatically`)
  const plain = await mountSuspended(AgentCard, { props: { pane } })
  expect(plain.find('[data-testid="card-limit"]').exists()).toBe(false)
  // A snooze or resume set for the reset: the time on its pill instead.
  const armed = await mountSuspended(AgentCard, { props: { pane: { ...pane, usageLimit: { program: 'codex', resetsAt, automatic: false, source: 'screen' }, resumeAt: { mode: 'resume', text: 'Go on.', resetsAt, armedAt: 1 } } } })
  expect(armed.find('[data-testid="card-resume"]').text()).toBe(time)
  expect(armed.find('[data-testid="card-limit"]').exists()).toBe(false)
})

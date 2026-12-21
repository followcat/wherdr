// An OpenCode pane's header shows the provider/model its state carries (server/utils/paneModels.ts),
// on a phone and on a computer; other agents' headers keep the plain pill.
import { afterEach, expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import AgentView from '~/components/AgentView.vue'
import { curPane, desk, herdrState } from '~/composables/useHerdr'
import type { Pane } from '#shared/types'

const model = { id: 'anthropic/claude-sonnet-4-5', label: 'anthropic/claude-sonnet-4-5', effort: null, at: null }
const pane = (id: string, agent: string): Pane => ({ id, workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent, name: null, label: null, status: 'idle', title: null, cwd: '~/project', agentSession: null, model })
registerEndpoint('/api/chat', () => ({ available: false, reason: 'unsupported' }))
registerEndpoint('/api/client-plugins', () => ({ plugins: [], enabled: false }))
const pass = { template: '<div><slot /></div>' }

afterEach(() => { desk.value = false; curPane.value = null; herdrState.value = { ok: false, workspaces: [], panes: [] } })

it.each([
  ['opencode', false, 'anthropic/claude-sonnet-4-5'], ['opencode', true, 'anthropic/claude-sonnet-4-5'], ['claude', false, null], ['claude', true, null],
])('the %s header’s model (computer: %s)', async (agent, computer, shown) => {
  desk.value = computer
  const p = pane(`w1:${agent}`, agent)
  herdrState.value = { ok: true, workspaces: [{ id: 'w1', number: 1, label: 'Demo', focused: false }], panes: [p] } as never
  const w = await mountSuspended(AgentView, { props: { paneId: p.id }, route: `/a/${p.id}`, global: { stubs: { UTooltip: pass } } })
  const pill = w.find(computer ? '.agent-meta .pill-model' : '.phone-identity-meta .pill-model')
  expect(pill.exists() ? pill.text() : null).toBe(shown)
  w.unmount()
})

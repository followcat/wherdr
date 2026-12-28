// Group by on Home's agent list: one Agents section, its sub-groups per state, or per project with its states inside.
import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import HomeView from '~/components/HomeView.vue'
import { herdrState, homeGroupBy } from '~/composables/useHerdr'
import type { Pane } from '#shared/types'

registerEndpoint('/api/pm/overview', () => ({ enabled: true, projects: [], templates: [] }))
registerEndpoint('/api/pm/agents', () => Object.fromEntries([['host/t1', 'CO-1'], ['host/t2', 'WA-1'], ['host/t3', 'WA-2']].map(([address, task]) => [address, { task, shown: task, title: 'a task', role: 'dev' }])))
registerEndpoint('/api/pm/coordinators', () => [
  { project: 'WS', name: 'suite', workspace: { working: 0, waiting: [], members: [{ key: 'WA', name: 'web-app', working: 0, waiting: [] }] } },
  { project: 'CO', name: 'co-app' },
])

const pane = (n: number, status: string) => ({ id: `w1:p${n}`, workspace: 'w1', tab: `w1:t${n}`, cwd: '/w', agent: 'claude', status, coreAddress: `host/t${n}` }) as unknown as Pane
let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
afterEach(() => { w?.unmount(); w = null; homeGroupBy.value = 'status'; herdrState.value = { ok: false, workspaces: [], panes: [] } })

it('groups by status, or by project and status, kept on this device', async () => {
  const panes = [pane(1, 'working'), pane(2, 'done'), pane(3, 'working'), pane(4, 'idle')]
  herdrState.value = { ok: true, panes, workspaces: [{ id: 'w1', label: 'w', tabs: panes.map((p, i) => ({ id: p.tab, label: '', number: i + 1 })) }] } as unknown as typeof herdrState.value
  const pass = { template: '<div><slot /></div>' }, none = { template: '<div />' }
  w = await mountSuspended(HomeView, { global: { stubs: {
    UContextMenu: pass, UTooltip: pass, AlfredRow: none, ReviewCard: none, CoordinatorsSection: none,
    AgentCard: { props: ['pane'], template: '<i class="row">{{ pane.id }}</i>' },
  } } })
  const sections = () => w!.findAll('[data-testid="agent-subgroup"]').map(s => [s.find('h3 .group-name').text(), s.find('h3 .count').text(), ...s.findAll('[data-testid="agent-status"], .row').map(x => x.text())])
  const squares = () => w!.findAll('[data-testid="agent-section"] .card-state').map(s => [s.element.parentElement!.tagName, s.classes()[1]])
  const groupBy = () => w!.find('[data-testid="home-group-by"]').text()
  await vi.waitFor(() => expect(sections()).toEqual([['Working', '2', 'w1:p1', 'w1:p3'], ['Ready', '2', 'w1:p2', 'w1:p4']]))
  expect(w.findAll('[data-testid="agent-section"] h2').map(h => h.find('.group-name').text() + h.find('.count').text())).toEqual(['Agents4'])
  expect(groupBy()).toBe('Group by: Status')
  // Ready: the unread (p2) then the read (p4), in one list with no Unread / Read sub-label.
  const ready = w.findAll('[data-testid="agent-subgroup"]')[1]!
  expect(ready.findAll('.card-list')).toHaveLength(1)
  expect(ready.text()).not.toMatch(/\b(Unread|Read)\b/)
  // One square per status heading, in its color; Ready's hollow.
  expect(squares()).toEqual([['H3', 'working'], ['H3', 'idle']])
  const sorts = () => w!.findAll('[data-testid="ready-sort"]').map(b => b.element.closest('h3, h4')!.textContent!.trim())
  expect(sorts()).toEqual(['Ready2'])

  homeGroupBy.value = 'project'
  await nextTick()
  await vi.waitFor(() => expect(sections()).toEqual([
    ['web-app', '2', 'Working1', 'w1:p3', 'Ready1', 'w1:p2'], ['co-app', '1', 'Working1', 'w1:p1'], ['No project', '1', 'Ready1', 'w1:p4'],
  ]))
  expect(groupBy()).toBe('Group by: Project & status')
  expect(squares()).toEqual([['H4', 'working'], ['H4', 'idle'], ['H4', 'working'], ['H4', 'idle']])
  // The Ready sort stays reachable: on each project's Ready heading.
  expect(sorts()).toEqual(['Ready1', 'Ready1'])
  expect(localStorage.getItem('homeGroupBy')).toBe('project')
})

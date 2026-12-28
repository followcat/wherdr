// The home list's header: the Board button (WHR-395, opens at once; where the
// board then leads: tests/boardEntry.test.ts, BoardView.test.ts). With the machine bar off, no machine chips
// (WHR-72): only a machine that is not connected gets a line, with Reconnect.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import HomeView from '~/components/HomeView.vue'
import { connecting, eventsOpen, herdrState } from '~/composables/useHerdr'
import { machineBarOn } from '~/composables/useMachineBar'
import { newAgentMachine, newAgentOpen } from '~/composables/useUi'
import type { MachineInfo, Pane } from '#shared/types'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
mockNuxtImport('navigateTo', () => navigate)
const connect = vi.fn(() => ({ ok: true }))
registerEndpoint('/api/machine/connect', { method: 'POST', handler: connect })
// Never answers: the Board button must not wait for it (the board reads it itself, BoardView.vue).
registerEndpoint('/api/pm/overview', () => new Promise(() => {}))

const machine = (key: string, label: string, status: MachineInfo['status'] = 'online'): MachineInfo =>
  ({ key, label, local: key === '', status, error: null, session: 'default' })
const pane = (id: string, m: string): Pane => ({
  id, workspace: id.split(':')[0]!, tab: `${id.split(':')[0]}:t1`, tabLabel: null, agent: 'claude', name: null, label: null,
  status: 'idle', title: `Agent ${id}`, cwd: '/tmp/demo', agentSession: null, machine: m,
})
const pass = { template: '<div><slot /></div>' }
const mountHome = () => mountSuspended(HomeView, { global: { stubs: { UContextMenu: pass, UTooltip: pass } } })

describe('home list header', () => {
  beforeEach(() => {
    machineBarOn.value = false
    const panes = [pane('dell/w1:p1', 'dell')]
    herdrState.value = { ok: true, panes, machines: [machine('', 'Local'), machine('dell', 'Dell'), machine('vps', 'Vps', 'offline')],
      workspaces: panes.map((p, i) => ({ id: p.workspace, number: i + 1, label: `s${i}`, focused: false, machine: p.machine })) } as never
    eventsOpen.value = true
  })
  afterEach(() => {
    herdrState.value = { ok: false, workspaces: [], panes: [] }
    eventsOpen.value = false
    newAgentOpen.value = false
    newAgentMachine.value = null
    machineBarOn.value = true
    navigate.mockClear()
  })

  it('the Board button opens the board at once, without waiting for the overview', async () => {
    const w = await mountHome()
    // No big title, no silenced line: one row of buttons.
    expect(w.find('.home-top .display').exists()).toBe(false)
    await w.get('[data-testid="home-board"]').trigger('click')
    expect(navigate).toHaveBeenCalledWith('/board')
    w.unmount()
  })

  it('every machine online: no machine chips and no offline line', async () => {
    herdrState.value = { ...herdrState.value, machines: [machine('', 'Local'), machine('dell', 'Dell')] } as never
    const w = await mountHome()
    expect(w.find('.state-machines').exists()).toBe(false)
    expect(w.find('.state-away').exists()).toBe(false)
    w.unmount()
  })

  it('coming back: the header says Connecting… and New waits, until the live state', async () => {
    connecting.value = true
    const w = await mountHome()
    try {
      const news = () => w.findAll('button[aria-label="New"], .fab')
      expect(news().length).toBeGreaterThan(0)
      expect(news().every(b => b.attributes('disabled') !== undefined)).toBe(true)
      await vi.waitFor(() => expect(w.find('.home-title-row .eyebrow').text()).toBe('Connecting…'))
      connecting.value = false
      await vi.waitFor(() => expect(w.find('.home-title-row .eyebrow').text()).toBe('wherdr v3'))
      expect(news().every(b => b.attributes('disabled') === undefined)).toBe(true)
    } finally { connecting.value = false; w.unmount() }
  })

  it('an offline machine gets one line with Reconnect', async () => {
    const w = await mountHome()
    const lines = w.findAll('.state-away-item')
    expect(lines.map(l => l.attributes('data-machine'))).toEqual(['vps'])
    expect(lines[0]!.text()).toMatch(/Vps.*offline/i)
    await lines[0]!.get('.state-away-reconnect').trigger('click')
    await vi.waitFor(() => expect(connect).toHaveBeenCalled())
    w.unmount()
  })
})

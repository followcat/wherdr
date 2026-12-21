import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import NewAgentSheet from '~/components/NewAgentSheet.vue'
import { newAgentOpen } from '~/composables/useUi'
import { herdrState, lastMachine } from '~/composables/useHerdr'
import { newTabSpace } from '~/composables/useSpaces'
import { proxies, proxyLast } from '~/composables/useProxies'
import { machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import { BAR_ALL } from '~/utils/machineBar'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
mockNuxtImport('navigateTo', () => navigate)

let configMachines: Record<string, unknown>[] | undefined
registerEndpoint('/api/config', () => ({ kinds: ['claude', 'codex'], home: '/repos', dirs: ['/repos'], machines: configMachines, push: { enabled: false, key: null, devices: 0 } }))
registerEndpoint('/api/proxies', () => ({ proxies: proxies.value, last: proxyLast.value }))
const created: Record<string, unknown>[] = []
registerEndpoint('/api/agents', async (event) => {
  const { readBody } = await import('h3')
  created.push(await readBody(event as never))
  return { pane_id: 'w1:p9', tab_id: 'w1:t1' }
})

const stubs = { AppSheet: { template: '<section><slot /><slot name="footer" /></section>' } }
afterEach(() => { newAgentOpen.value = false; created.length = 0; navigate.mockClear(); herdrState.value = { ok: false, workspaces: [], panes: [] }; proxies.value = []; proxyLast.value = {} })

it('starts a new tab in its space, in the folder of that space, then opens it', async () => {
  herdrState.value = { ok: true, workspaces: [{ id: 'w1', label: 'api', number: 1, status: null, worktree: false }], panes: [{ id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/repos/api', agentSession: null }] }
  const w = await mountSuspended(NewAgentSheet, { global: { stubs } })
  newTabSpace.value = 'w1'
  newAgentOpen.value = true
  await flushPromises()
  expect(w.text()).toContain('New tab')
  expect(w.find('[data-kind="project"]').exists()).toBe(false)
  await w.get('.launch-btn').trigger('click')
  await vi.waitFor(() => expect(created).toHaveLength(1))
  expect(created[0]).toMatchObject({ kind: 'claude', cwd: '/repos/api', workspace: 'w1' })
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w1%3Ap9'))
  w.unmount()
})

it('offers the saved proxies of the machine, preselects the remembered one and sends it', async () => {
  proxies.value = [
    { id: 'px1', name: 'office', url: 'http://alice:•••@proxy.example:3128' },
    { id: 'px2', name: 'vps only', url: 'http://proxy.example:8080', machines: ['vps'] },
  ]
  proxyLast.value = { '': 'px1' }
  const w = await mountSuspended(NewAgentSheet, { global: { stubs } })
  newAgentOpen.value = true
  // The machine's remembered choice is preselected (the trigger shows it).
  const trigger = w.get('[data-testid="new-proxy"]')
  await vi.waitFor(() => expect(trigger.text()).toContain('office'))
  // Only the entries of this machine: 'vps only' is not offered here.
  await trigger.trigger('click')
  await vi.waitFor(() => expect([...document.querySelectorAll('[role="option"]')].length).toBe(2))
  const options = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent)
  expect(options).toEqual(['None', 'office'])
  // Sent on Launch.
  await w.get('.launch-btn').trigger('click')
  await vi.waitFor(() => expect(created).toHaveLength(1))
  expect(created[0]).toMatchObject({ kind: 'claude', proxy: 'px1' })
  w.unmount()
})

it('shows no Proxy row when nothing is offered on the machine', async () => {
  proxies.value = [{ id: 'px2', name: 'vps only', url: 'http://proxy.example:8080', machines: ['vps'] }]
  const w = await mountSuspended(NewAgentSheet, { global: { stubs } })
  newAgentOpen.value = true
  await flushPromises()
  expect(w.find('[data-testid="new-proxy"]').exists()).toBe(false)
  await w.get('.launch-btn').trigger('click')
  await vi.waitFor(() => expect(created).toHaveLength(1))
  expect(created[0]!.proxy).toBeUndefined()
  w.unmount()
})

it('names the host with its HOST badge and preselects a machine of the current tab', async () => {
  const machine = (key: string, label: string, status: 'online' | 'offline' = 'online') => ({ key, label, local: !key, status, error: null })
  configMachines = [['', 'home-server'], ['build', 'build'], ['work', 'work']].map(([key, label]) => ({ key, label, local: !key, home: '/srv', dirs: [], kinds: ['claude'] }))
  herdrState.value = { ok: true, workspaces: [], panes: [], machines: [machine('', 'home-server'), machine('build', 'build', 'offline'), machine('work', 'work')] }
  machineGroups.value = [{ id: '*group:office', name: 'Office', machines: ['build', 'work'] }]
  const w = await mountSuspended(NewAgentSheet, { global: { stubs } })
  const opens = async (tab: string, machine: string) => {
    machineBarSaved.value = tab
    newAgentOpen.value = true
    await vi.waitFor(() => expect(w.get('.machine-seg .on').attributes('data-machine')).toBe(machine))
  }
  // A tab without the host: its first online machine (build is offline).
  await opens('*group:office', 'work')
  newAgentOpen.value = false
  await flushPromises()
  // The all-machines view: the host, even after a machine was picked by hand.
  await opens(BAR_ALL, 'local')
  await w.get('[data-machine="work"]').trigger('click')
  newAgentOpen.value = false
  await flushPromises()
  await opens(BAR_ALL, 'local')
  // The host, by its name, with the HOST badge.
  const host = w.get('[data-machine="local"]')
  expect(host.text()).toContain('home-server')
  expect(host.get('.machine-local-badge').text()).toBe('HOST')
  w.unmount()
  configMachines = undefined
  machineGroups.value = []
  lastMachine.value = ''
})

it('asks in a new agent: the source pane\'s program, folder and quote; a phone opens the new conversation, a computer the tab', async () => {
  const { splitAgentPane, newAgentQuote } = await import('~/composables/useSpaces')
  const { desk } = await import('~/composables/useHerdr')
  const src = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'codex', name: null, label: null, status: 'idle' as const, title: null, cwd: '/repos/api', agentSession: null }
  herdrState.value = { ok: true, workspaces: [{ id: 'w1', label: 'api', number: 1, status: null, worktree: false }], panes: [src] }
  const text = '↳ Quote point 11:37 ~k3f : Rate limiting is per IP —\n> Rate limiting is per IP\n\n'
  const titled = { AppSheet: { props: ['title'], template: '<section><h2>{{ title }}</h2><slot /><slot name="footer" /></section>' } }
  const w = await mountSuspended(NewAgentSheet, { global: { stubs: titled } })
  for (const computer of [false, true]) {
    desk.value = computer
    newAgentQuote.value = text
    splitAgentPane.value = src
    newAgentOpen.value = true
    await flushPromises()
    expect(w.get('h2').text()).toBe('Ask in a new agent')
    expect(w.get('.agent-kinds .on').attributes('data-kind')).toBe('codex')
    expect((w.get('#newPrompt').element as HTMLTextAreaElement).value).toBe(text)
    await w.get('.launch-btn').trigger('click')
    await vi.waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({ kind: 'codex', cwd: '/repos/api', beside: 'w1:p1', prompt: text })
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(computer ? { path: '/t/w1%3At1', query: { pane: 'w1:p9' } } : '/a/w1%3Ap9'))
    expect(newAgentQuote.value).toBeNull()
    created.length = 0
    navigate.mockClear()
  }
  // Split with agent… afterwards: no quote left in the field.
  splitAgentPane.value = src
  newAgentOpen.value = true
  await flushPromises()
  expect((w.get('#newPrompt').element as HTMLTextAreaElement).value).toBe('')
  desk.value = false
  w.unmount()
})

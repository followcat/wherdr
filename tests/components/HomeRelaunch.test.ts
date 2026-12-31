// WHR-1013: the app reopened after the system closed it. The home state and
// Home's sections kept on this device show together, in one paint, then each
// section is replaced by its fresh read; nothing kept shows once locked.
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import HomeView from '~/components/HomeView.vue'
import { alfred, coordinators, coordinatorsLoaded } from '~/composables/useCoordinators'
import { handleLoaded, handleTasks } from '~/composables/useHandle'
import { connecting, eventsOpen, herdrState, homeQuotas, locked, showLock, start } from '~/composables/useHerdr'
import { homeFirstLoad, homeListReady } from '~/composables/useHomeLoad'
import { homeFromDevice, showSavedSections } from '~/composables/useHomeSaved'
import { taskAgents } from '~/composables/useTaskAgents'
import { setOfflineAccess } from '~/utils/offlineAccess'
import { clearOffline, flushOffline, saveHome, saveHomeSection, type HomeSections } from '~/utils/offlineCache'
import type { HerdrState, Quotas } from '#shared/types'

const sections = {
  alfred: { name: 'Jeeves', terminal: 'host/t0' },
  coordinators: [
    { project: 'CO', name: 'demo app', agent: { program: 'claude' }, terminal: 'host/t1' },
    { project: 'WD', name: 'demo site', agent: { program: 'claude' }, terminal: 'host/t2' },
  ],
  agents: { 'host/t3': { task: 'CO-1', shown: 'CO-1', title: 'Fix the login page', role: 'worker' } },
  handle: [{ id: 'CO-2', shown: 'CO-2', project: 'CO', title: 'Demo task', action: 'Review', label: 'Review' }],
} as unknown as HomeSections
const pane = (n: number) => ({ id: `w1:p${n}`, coreAddress: `host/t${n}`, workspace: 'w1', tab: 'w1:t1', agent: 'claude', status: 'idle', title: `Session ${n}`, cwd: '~/project' })
const state = { ok: true, ready: true, panes: [0, 1, 2, 3].map(pane), workspaces: [{ id: 'w1', number: 1, label: 's', focused: false }] } as unknown as HerdrState

// Every read, the lock's status included, waits until the test answers it.
let answers: (() => void)[] = []
let statusAnswers: (() => void)[] = []
let sent: Record<string, number> = {}
const gated = (name: string, value: () => unknown) => registerEndpoint(name, () => new Promise((done) => { sent[name] = (sent[name] ?? 0) + 1; answers.push(() => done(value())) }))
const eachOnce = { '/api/alfred': 1, '/api/pm/coordinators': 1, '/api/pm/handle': 1, '/api/pm/agents': 1, '/api/quotas': 1 }
const answerStatus = () => { statusAnswers.splice(0).forEach(f => f()) }
const answerAll = () => { answerStatus(); answers.splice(0).forEach(f => f()) }
let status: object
registerEndpoint('/api/auth/status', () => new Promise((done) => { statusAnswers.push(() => done(status)) }))
gated('/api/alfred', () => sections.alfred)
gated('/api/pm/coordinators', () => sections.coordinators)
gated('/api/pm/handle', () => sections.handle)
gated('/api/pm/agents', () => sections.agents)
gated('/api/quotas', () => ({}))

let ws: { readyState: number, onopen?: () => void, onmessage?: (e: { data: string }) => void } | undefined
const pass = { template: '<div><slot /></div>' }
const mount = () => mountSuspended(HomeView, { global: { stubs: { UContextMenu: pass, UTooltip: pass } } })
const forget = () => {
  Object.assign(homeFirstLoad, { alfred: 'pending', coordinators: 'pending', handle: 'pending', agents: 'pending', quotas: 'pending' })
  homeListReady.value = homeFromDevice.value = handleLoaded.value = coordinatorsLoaded.value = false
  alfred.value = homeQuotas.value = null
  coordinators.value = []
  handleTasks.value = []
  taskAgents.value = {}
}

beforeEach(async () => {
  vi.stubGlobal('WebSocket', class { readyState = 0; send() {} close() {} constructor() { ws = this } })
  showLock()
  locked.value = false
  forget()
  answers = []
  statusAnswers = []
  sent = {}
  await clearOffline()
  status = { enabled: true, unlocked: true, now: Date.now(), expiresAt: Date.now() + 3600_000 }
  setOfflineAccess({ enabled: true, expiresAt: Date.now() + 3600_000 })
  saveHome(state, {} as Quotas)
  for (const k of Object.keys(sections) as (keyof HomeSections)[]) saveHomeSection(k, sections[k])
  await flushOffline()
  ws = undefined
})
afterEach(() => { answerAll(); showLock(); locked.value = false; vi.unstubAllGlobals() })

it('paints the whole last-known Home at once, and the same fresh data moves nothing', async () => {
  const w = await mount()
  const shown = () => (w.get('[data-testid="home-sections"]').element as HTMLElement).style.display !== 'none' && w.find('[data-testid="agent-section"]').exists()
  const look = () => w.findAll('[data-testid="coordinator-name"], [data-testid="tasks-to-review"], [data-testid="agent-subgroup"]').map(x => x.text())
  let skeletons = 0
  const paints: string[][] = []
  const seen = new MutationObserver(() => {
    if (w.find('[data-testid="home-skeleton"]').exists()) skeletons++
    if (shown()) paints.push(look())
  })
  seen.observe(w.element.parentNode ?? w.element, { childList: true, subtree: true, attributes: true, characterData: true })

  const started = start({ resume: true })
  await vi.waitFor(() => expect(shown()).toBe(true))
  // Nothing answered yet: all of it comes from this device.
  expect(connecting.value).toBe(true)
  expect(Object.values(homeFirstLoad)).not.toContain('ok')
  expect(w.text()).toContain('Jeeves')
  const first = look()
  expect(first.slice(0, 3)).toEqual([expect.stringContaining('CO-2'), 'demo app', 'demo site'])
  expect(first[3]).toContain('Fix the login page')
  expect(w.text()).not.toMatch(/Session \d/) // no pane under its session's title

  await vi.waitFor(() => { answerAll(); expect(Object.values(homeFirstLoad).every(s => s === 'ok')).toBe(true) })
  await started
  ws!.readyState = 1
  ws!.onopen!()
  ws!.onmessage!({ data: JSON.stringify(state) })
  await vi.waitFor(() => { answerAll(); expect(connecting.value).toBe(false) })
  await new Promise(r => setTimeout(r, 350)) // past the skeletons' delay
  seen.disconnect()
  expect(skeletons).toBe(0)
  expect(paints.length).toBeGreaterThan(0)
  for (const p of paints) expect(p).toEqual(first)
  w.unmount()
})

it('a cold start with nothing kept, then an unlock, send each read once, before the first state frame', async () => {
  await clearOffline()
  const w = await mount()
  const started = start({ resume: true })
  await vi.waitFor(() => expect(sent).toEqual(eachOnce))
  await vi.waitFor(() => { answerStatus(); expect(ws).toBeDefined() })
  await started
  // The socket opens, then the first frame mounts the sections, the reads still on their way.
  ws!.readyState = 1
  ws!.onopen!()
  await new Promise(r => setTimeout(r, 50))
  expect(herdrState.value.ok).toBe(false)
  ws!.onmessage!({ data: JSON.stringify(state) })
  await new Promise(r => setTimeout(r, 50))
  expect(homeListReady.value).toBe(false)
  answerAll()
  await vi.waitFor(() => expect(w.findAll('[data-testid="coordinator-name"]')).toHaveLength(2))
  await new Promise(r => setTimeout(r, 50))
  expect(sent).toEqual(eachOnce)

  // Locked, nothing is read; unlocked, the sections' reads do not wait for the state.
  showLock()
  sent = {}
  ws = undefined
  await new Promise(r => setTimeout(r, 50))
  expect(sent).toEqual({})
  const unlocked = start()
  await vi.waitFor(() => { answerStatus(); expect(ws).toBeDefined() })
  await unlocked
  const sections3 = { '/api/alfred': 1, '/api/pm/coordinators': 1, '/api/pm/handle': 1 }
  await vi.waitFor(() => expect(sent).toEqual(sections3))
  expect(herdrState.value.ok).toBe(false)
  ws!.readyState = 1
  ws!.onopen!()
  ws!.onmessage!({ data: JSON.stringify(state) })
  await vi.waitFor(() => expect(w.findAll('[data-testid="coordinator-name"]')).toHaveLength(2))
  answerAll()
  await new Promise(r => setTimeout(r, 50))
  expect(sent).toEqual(sections3)
  w.unmount()
})

it('one section missing from the device leaves them all to their reads; a kept one never replaces a read', async () => {
  showSavedSections({ ...sections, handle: null }, {} as Quotas)
  expect([alfred.value, coordinators.value, homeFromDevice.value]).toEqual([null, [], false])
  alfred.value = { name: 'Fresh' }
  showSavedSections({ ...sections, alfred: null }, {} as Quotas)
  expect([alfred.value.name, coordinators.value.length, homeFromDevice.value]).toEqual(['Fresh', 2, true])
})

it('paints nothing kept with an expired lease, and takes it off when the server says locked', async () => {
  const w = await mount()
  status = { enabled: true, unlocked: false }
  const bare = () => {
    expect(locked.value).toBe(true)
    expect([herdrState.value.ok, homeListReady.value, alfred.value, coordinators.value, handleTasks.value, taskAgents.value]).toEqual([false, false, null, [], [], {}])
  }
  // The lease still holds: shown, then the server's answer hides it.
  let started = start({ resume: true })
  await vi.waitFor(() => expect(homeListReady.value).toBe(true))
  await vi.waitFor(() => { answerStatus(); expect(locked.value).toBe(true) })
  await started
  bare()

  locked.value = false
  forget()
  setOfflineAccess({ enabled: true, expiresAt: Date.now() + 3600_000 })
  saveHome(state, {} as Quotas)
  for (const k of Object.keys(sections) as (keyof HomeSections)[]) saveHomeSection(k, sections[k])
  await flushOffline()
  setOfflineAccess({ enabled: true, expiresAt: Date.now() - 1 })
  started = start({ resume: true })
  await new Promise(r => setTimeout(r, 100)) // the kept records had time to be read
  expect([herdrState.value.ok, homeListReady.value, alfred.value, coordinators.value]).toEqual([false, false, null, []])
  expect(w.text()).not.toMatch(/Jeeves|demo app|Fix the login page/)
  answerStatus()
  await started
  bare()
  expect(eventsOpen.value).toBe(false)
  w.unmount()
})

// WHR-398/403: the COORDINATORS section under Alfred: the project
// coordinators that run, or whose conversation stopped (WHR-136). One tap
// opens a conversation, or offers to resume the stopped one.
import { afterEach, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody } from 'h3'
import CoordinatorsSection from '~/components/CoordinatorsSection.vue'
import { nextTick } from 'vue'
import { appConfig, coarse, curPane, desk, herdrState } from '~/composables/useHerdr'
import { alfred, coordinatorOrder, coordinators, loadCoordinators, paneCoordinatorName } from '~/composables/useCoordinators'
import { answerConfirm, confirmState, menuState } from '~/composables/useUi'
import { reviewFilter, reviewOpen } from '~/composables/useReview'
import { paneNotificationsMuted } from '~/composables/useNotificationRules'
import { machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import { projectGroups } from '~/composables/useProjectBar'
import { MAIN, type CoordinatorView } from '#shared/pm/coordinator'
import type { Pane } from '#shared/types'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
mockNuxtImport('navigateTo', () => navigate)

const posts: unknown[] = []
let views: CoordinatorView[] = []
registerEndpoint('/api/pm/coordinators', () => views)
registerEndpoint('/api/pm/coordinator-start', { method: 'POST', handler: async (e) => { posts.push(await readBody(e)); return { terminal: 'host/t9' } } })
registerEndpoint('/api/pm/project-update', { method: 'POST', handler: async (e) => { posts.push({ update: await readBody(e) }); return {} } })
let closeHeld: Promise<void> = Promise.resolve()
registerEndpoint('/api/close', { method: 'POST', handler: async (e) => { posts.push({ close: await readBody(e) }); await closeHeld; return {} } })
registerEndpoint('/api/pm/coordinator-agent', { method: 'POST', handler: async (e) => { posts.push({ agent: await readBody(e) }); return {} } })

const pane = (id: string, coreAddress: string) => ({ id, coreAddress, status: 'idle', agent: 'claude', workspace: 'w', tab: 't' }) as Pane
const view = (project: string, more: Partial<CoordinatorView> = {}): CoordinatorView => ({ project, name: `${project.toLowerCase()} app`, agent: { program: 'claude' }, ...more })
// One line (#1174): its agent and state in the row's label, its state square's tone.
type Row = ReturnType<NonNullable<typeof w>['find']>
const label = (r: Row) => r.attributes('aria-label')
const tone = (r: Row) => r.find('[data-testid="coordinator-state"]').classes()
let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
// A coordinators read still in flight would answer the next test's first one
// with this test's views (loadCoordinators shares it): let it end first.
afterEach(async () => { w?.unmount(); w = null; coordinatorOrder.value = []; projectGroups.value = []; posts.length = 0; navigate.mockReset(); document.body.innerHTML = ''; await loadCoordinators(); coordinators.value = [] })

it('lists the running project coordinators (Alfred, the main one, has its own row)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view(MAIN, { main: true, terminal: 'host/t1' }), view('CO', { terminal: 'host/t1' })]
  w = await mountSuspended(CoordinatorsSection)
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const co = w.find('[data-testid="coordinator-row"]')
  // Its key badge, then its project's name.
  expect(co.find('[data-testid="project-badge"]').text()).toBe('CO')
  expect(co.find('[data-testid="coordinator-name"]').text()).toBe('co app')
  // No chevron: the whole card opens it (WHR-755).
  expect(co.find('.coord-go').exists()).toBe(false)
  // Running: one tap opens its conversation, nothing started.
  await co.trigger('click')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap1'))
  expect(posts).toEqual([])
})

it('its chips line acts as the row: a click beside the chips opens the coordinator, a chip its task (WHR-739)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), { ...pane('w:p2', 'host/t2'), task: 'CO-5', status: 'working' }] }
  views = [view('CO', { terminal: 'host/t1', work: { working: 1, waiting: [] } })]
  w = await mountSuspended(CoordinatorsSection)
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-chip"]').map(c => c.text())).toEqual(['CO-5']))
  await w.find('[data-testid="coordinator-chips-line"]').trigger('click')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/a/w%3Ap1'))
  navigate.mockReset()
  await w.find('[data-testid="coordinator-chip"]').trigger('click')
  expect(navigate.mock.calls).toEqual([['/a/w%3Ap2']])
})

it('a right click on its chips line, outside a chip, opens the row menu, dropdown or sheet; on a chip it does not (WHR-746)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), { ...pane('w:p2', 'host/t2'), task: 'CO-5', status: 'working' }] }
  views = [view('CO', { terminal: 'host/t1', work: { working: 1, waiting: [] } })]
  const line = () => w!.find('[data-testid="coordinator-chips-line"]')
  const chip = () => w!.find('[data-testid="coordinator-chip"]')
  try {
    desk.value = true
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(chip().exists()).toBe(true))
    const opened = () => w!.findComponent({ name: 'UContextMenu' }).emitted('update:open')
    await chip().trigger('contextmenu')
    await nextTick()
    expect(opened()).toBeUndefined()
    await line().trigger('contextmenu', { clientX: 5, clientY: 5 })
    await vi.waitFor(() => expect(opened()).toEqual([[true]]))
    w.unmount()
    desk.value = false
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(chip().exists()).toBe(true))
    await chip().trigger('contextmenu')
    expect(menuState.open).toBe(false)
    await line().trigger('contextmenu')
    expect(menuState.open).toBe(true)
    expect(menuState.items.map(i => i.label)).toContain('Restart with…')
  } finally { desk.value = false; menuState.open = false }
})

it('says Offline · its machine with a dim square while its machine is offline, its place kept (WHR-637)', async () => {
  const remote = { ...pane('mac-mini~w:p1', 'mac-mini/t1'), machine: 'mac-mini', status: 'working' as const }
  const online = { key: '', label: 'host', local: true, status: 'online' as const, error: null }
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), remote], machines: [online, { key: 'mac-mini', label: 'mac-mini', local: false, status: 'offline', error: null }] }
  // Its first message not delivered either: offline comes first.
  views = [view('CO', { terminal: 'mac-mini/t1', undelivered: { why: 'unreachable', at: 1 } }), view('UP', { terminal: 'host/t1' })]
  w = await mountSuspended(CoordinatorsSection)
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(2))
  const [co, up] = w.findAll('[data-testid="coordinator-row"]')
  expect(label(co!)).toBe('co app: Offline · mac-mini')
  expect(tone(co!)).toContain('offline')
  expect(co!.find('[data-testid="coordinator-notice"]').exists()).toBe(false)
  expect(label(up!)).toBe('up app: Claude · Ready')
  expect(tone(up!)).toContain('idle')
  // Back online by itself: its state, and what to do under the row.
  herdrState.value = { ...herdrState.value, machines: [online, { key: 'mac-mini', label: 'mac-mini', local: false, status: 'online', error: null }] }
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-notice"]').text()).toBe('First message not delivered: Send again in its menu'))
  expect(tone(w.find('[data-testid="coordinator-row"]'))).toContain('working')
})

it('shows a coordinator that never started with Start, which launches its saved agent (WHR-570)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [] }
  views = [view('NEW', { agent: { program: 'codex' } })]
  w = await mountSuspended(CoordinatorsSection)
  // The test before's list shows until this one's is read.
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-name"]').text()).toBe('new app'))
  const row = w.find('[data-testid="coordinator-row"]')
  expect(label(row)).toBe('new app: Codex · Not started')
  expect(tone(row)).toContain('inactive')
  expect(w.find('[data-testid="coordinator-start"]').exists()).toBe(true)
  await row.trigger('click')
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'NEW', program: 'codex' }]))
})

it('shows a coordinator whose terminal ended as stopped, and resumes its conversation on demand (WHR-136)', async () => {
  // Panes not read yet: not stopped, no row.
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  views = [view('CO', { terminal: 'host/t1', ran: { program: 'codex' } })]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(coordinators.value).toHaveLength(1))
  expect(w.findAll('[data-testid="coordinator-row"]')).toHaveLength(0)
  // Its terminal kept across a herdr-core restart, a bare shell now: stopped too (WHR-689).
  herdrState.value = { ok: true, workspaces: [], panes: [{ ...pane('w:p1', 'host/t1'), lostToRestart: true }] }
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const row = w.find('[data-testid="coordinator-row"]')
  expect(label(row)).toBe('co app: Codex · Stopped')
  await row.trigger('click')
  await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-stopped-new"]')).not.toBeNull())
  ;(document.querySelector('[data-testid="coordinator-stopped-resume"]') as HTMLElement).click()
  await vi.waitFor(() => expect(posts).toEqual([{ project: 'CO', resume: true }]))
})

it('shows the coordinator whose conversation is open as selected on its card box, one at a time, following navigation (WHR-755)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2'), pane('w:p3', 'host/t3'), { ...pane('w:p4', 'host/t4'), task: 'ST-5', status: 'working' }] }
  views = [view('CO', { terminal: 'host/t1' }), view('ST', { terminal: 'host/t2', work: { working: 1, waiting: [] } })]
  curPane.value = 'w:p2'
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-chips-line"]').exists()).toBe(true))
    const cards = () => w!.findAll('[data-testid="coordinator-card"]')
    const current = () => cards().map(c => [c.classes().includes('sel'), c.find('[data-testid="coordinator-row"]').attributes('aria-current')])
    expect(current()).toEqual([[false, undefined], [true, 'page']])
    // One element carries it, the card: not its name line, nor its chips line.
    expect(w.findAll('.sel').map(e => e.attributes('data-testid'))).toEqual(['coordinator-card'])
    // An agent's conversation opened: no coordinator selected.
    curPane.value = 'w:p3'
    await nextTick()
    expect(current()).toEqual([[false, undefined], [false, undefined]])
  } finally { curPane.value = null }
})

it('follows the home tab: a personal tab hides a work project, All shows all (WHR-152)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2')] }
  views = [view('HOME', { terminal: 'host/t1', machines: ['laptop'] }), view('WORK', { terminal: 'host/t2', machines: ['office'] })]
  machineGroups.value = [{ id: '*group:personal', name: 'Personal', machines: ['laptop'] }, { id: '*group:work', name: 'Work', machines: ['office'] }]
  try {
    machineBarSaved.value = '*group:personal'
    w = await mountSuspended(CoordinatorsSection)
    const shown = () => w!.findAll('[data-testid="coordinator-row"]').map(r => r.text())
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(shown()[0]).toContain('home app')
    machineBarSaved.value = '*'
    await vi.waitFor(() => expect(shown()).toHaveLength(2))
  } finally { machineGroups.value = []; machineBarSaved.value = null }
})

it('is hidden while project management is off', async () => {
  views = []
  w = await mountSuspended(CoordinatorsSection)
  await new Promise(r => setTimeout(r, 50))
  expect(w.find('[data-testid="coordinators"]').exists()).toBe(false)
})

it('no ••• button: right click (computer) and long press (touch) open its menu, Restart with… sets the agent and restarts it', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  appConfig.value = { ...appConfig.value, kinds: ['claude', 'codex'] }
  views = [view('CO', { terminal: 'host/t1', agent: { program: 'claude', model: 'm' } })]
  try {
    desk.value = true
    coarse.value = false
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    expect(w.find('button[aria-label*="Options"]').exists()).toBe(false)
    expect(w.findComponent({ name: 'UContextMenu' }).props('items').flat().map((i: { label: string }) => i.label)).toContain('Restart with…')
    w.unmount()
    desk.value = false
    coarse.value = true
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    const row = w.find('[data-testid="coordinator-row"]')
    // No iOS text selection or callout on the long press (WHR-354): the shared no-select class.
    expect(row.element.closest('.press-row')).not.toBeNull()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await row.trigger('pointerdown', { pointerType: 'touch', button: 0, clientX: 0, clientY: 0 })
      vi.advanceTimersByTime(720)
      await row.trigger('pointerup')
      await row.trigger('click')
    } finally { vi.useRealTimers() }
    expect(navigate).not.toHaveBeenCalled()
    menuState.items.find(i => i.label === 'Restart with…')!.run!()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-sheet"]')).not.toBeNull())
    expect(document.querySelector('[data-agent="claude"]')!.getAttribute('aria-checked')).toBe('true')
    ;(document.querySelector('[data-agent="codex"]') as HTMLElement).click()
    await nextTick()
    ;(document.querySelector('[data-testid="coordinator-restart"]') as HTMLElement).click()
    await vi.waitFor(() => expect(posts).toEqual([{ agent: { project: 'CO', program: 'codex' } }, { project: 'CO', program: 'codex' }]))
  } finally { desk.value = false; coarse.value = false; menuState.open = false }
})

it('Restart with… the agent that ran its conversation resumes it, keeping its model', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  appConfig.value = { ...appConfig.value, kinds: ['claude', 'codex'] }
  views = [view('CO', { terminal: 'host/t1', agent: { program: 'claude', model: 'm' }, ran: { program: 'claude', model: 'm' } })]
  desk.value = true
  coarse.value = false
  try {
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    await vi.waitFor(() => expect(coordinators.value[0]?.ran?.program).toBe('claude'))
    ;(w.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, onSelect: () => void }[]).find(i => i.label === 'Restart with…')!.onSelect()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="coordinator-restart"]')).not.toBeNull())
    // Said as it is: the preselected agent resumes; another one starts a new session.
    expect(document.querySelector('[data-testid="coordinator-resumes"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="key-word-session"]')).toBeNull()
    expect(document.querySelector('[data-testid="coordinator-restart"]')!.textContent!.trim()).toBe('Resume')
    ;(document.querySelector('[data-agent="codex"]') as HTMLElement).click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="key-word-session"]')).not.toBeNull())
    expect(document.querySelector('[data-testid="coordinator-restart"]')!.textContent!.trim()).toBe('Restart')
    ;(document.querySelector('[data-agent="claude"]') as HTMLElement).click()
    await nextTick()
    ;(document.querySelector('[data-testid="coordinator-restart"]') as HTMLElement).click()
    await vi.waitFor(() => expect(posts).toEqual([{ agent: { project: 'CO', program: 'claude', model: 'm' } }, { project: 'CO', resume: true }]))
  } finally { desk.value = false; coarse.value = false }
})

it('its menu opens the board, settings and autopilot, renames it inline, mutes it and stops it after a confirm (WHR-325)', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('CO', { terminal: 'host/t1', autopilot: { on: true, goal: '', events: [], perDay: 10, atOnce: 2 } })]
  desk.value = true
  coarse.value = false
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
  const items = () => w!.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, icon: string, description?: string, onSelect: () => void }[]
  const pick = (label: string) => items().find(i => i.label === label)!.onSelect()
  expect(items().map(i => i.label)).toEqual(['Open the board', 'Project settings', 'Autopilot', 'Rename…', 'Mute notifications', 'Add to group…', 'Restart with…', 'Stop the coordinator'])
  await vi.waitFor(() => expect(items()[2]).toMatchObject({ icon: 'i-lucide-check', description: 'On' }))
  pick('Open the board')
  pick('Project settings')
  pick('Autopilot')
  expect(navigate.mock.calls.map(c => c[0])).toEqual(['/board?project=CO', '/settings?section=projects&project=CO&tab=general', '/settings?section=projects&project=CO&tab=autopilot'])
  // Rename…: an inline field, saved on Enter; its project's name means none.
  pick('Rename…')
  await vi.waitFor(() => expect(w!.find('[data-testid="coordinator-rename"]').exists()).toBe(true))
  await w.find('[data-testid="coordinator-rename"] input').setValue('Pilot')
  await w.find('[data-testid="coordinator-rename"]').trigger('submit')
  await vi.waitFor(() => expect(posts).toEqual([{ update: { key: 'CO', coordinatorName: 'Pilot' } }]))
  expect(w.find('[data-testid="coordinator-rename"]').exists()).toBe(false)
  // Mute: the conversation header's levels, on its coordinator.
  pick('Mute notifications')
  menuState.items.find(i => i.label === 'Muted')!.run!()
  expect(paneNotificationsMuted(pane('w:p1', 'host/t1'))).toBe(true)
  await vi.waitFor(() => expect(items().map(i => i.label)).toContain('Unmute notifications'))
  menuState.items.find(i => i.label?.startsWith('Follow the default'))!.run!()
  // Stop: closes its pane once confirmed.
  posts.length = 0
  pick('Stop the coordinator')
  await vi.waitFor(() => expect(confirmState.open).toBe(true))
  answerConfirm(false)
  pick('Stop the coordinator')
  await vi.waitFor(() => expect(confirmState.open).toBe(true))
  answerConfirm(true)
  await vi.waitFor(() => expect(posts).toEqual([{ close: { pane_id: 'w:p1' } }]))
  desk.value = false
  menuState.open = false
})

it('Stop answered after you went elsewhere (Settings opened beside it) leaves you there', async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('CO', { terminal: 'host/t1' })]
  desk.value = true
  coarse.value = false
  let release = () => {}
  closeHeld = new Promise(r => (release = r))
  try {
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    await vi.waitFor(() => expect(w!.findAll('[data-testid="coordinator-row"]')).toHaveLength(1))
    curPane.value = 'w:p1'
    ;(w.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string, onSelect: () => void }[]).find(i => i.label === 'Stop the coordinator')!.onSelect()
    await vi.waitFor(() => expect(confirmState.open).toBe(true))
    answerConfirm(true)
    await vi.waitFor(() => expect(posts).toEqual([{ close: { pane_id: 'w:p1' } }]))
    await useRouter().push({ query: { settings: 'projects' } })
    release()
    await new Promise(r => setTimeout(r, 50))
    expect(navigate).not.toHaveBeenCalled()
  } finally { closeHeld = Promise.resolve(); curPane.value = null; desk.value = false; await useRouter().push({ query: {} }) }
})

it("titles a coordinator's pane by its name, not its session title (WHR-15)", () => {
  coordinators.value = [view(MAIN, { main: true, terminal: 'host/t1' }), view('CO', { terminal: 'host/t2' })]
  const p = (id: string, at: string) => ({ ...pane(id, at), title: 'Template proposal' }) as Pane
  expect(paneCoordinatorName(p('w:p2', 'host/t2'))).toBe('co app')
  coordinators.value[1]!.coordinatorName = 'Pilot'
  expect(paneCoordinatorName(p('w:p2', 'host/t2'))).toBe('Pilot')
  // The main coordinator: Alfred's current name, the default before it loads.
  alfred.value = null
  expect(paneCoordinatorName(p('w:p1', 'host/t1'))).toBe('Alfred')
  alfred.value = { name: 'Jeeves', terminal: 'host/t1' }
  expect(paneCoordinatorName(p('w:p1', 'host/t1'))).toBe('Jeeves')
  expect(paneCoordinatorName(p('w:p3', 'host/t3'))).toBe('')
})

// WHR-331: the user's order (drag, arrow keys).
const names = () => w!.findAll('[data-testid="coordinator-name"]').map(n => n.text())
async function mountThree(panes = [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2'), pane('w:p3', 'host/t3')]) {
  herdrState.value = { ok: true, workspaces: [], panes }
  views = [view('AA', { terminal: 'host/t1' }), view('BB', { terminal: 'host/t2' }), view('CC', { terminal: 'host/t3' })]
  w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
  await vi.waitFor(() => expect(names()).toHaveLength(3))
}

it('a drag by the handle saves the new order (WHR-331)', async () => {
  await mountThree()
  // Each item 48px tall, one under the other.
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const i = [...document.querySelectorAll('[data-order-id]')].indexOf(this.closest('[data-order-id]')!)
    return { top: i * 48, height: 48, bottom: i * 48 + 48, left: 0, right: 300, width: 300, x: 0, y: i * 48, toJSON: () => ({}) } as DOMRect
  })
  try {
    const drag = (from: number, dy: number) => {
      const grip = w!.findAll('[data-grip]')[from]!.element
      grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerId: 1, pointerType: 'mouse', button: 0, clientY: from * 48 + 24 }))
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientY: from * 48 + 24 + dy }))
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))
    }
    drag(0, 60)
    await vi.waitFor(() => expect(names()).toEqual(['bb app', 'aa app', 'cc app']))
    expect(coordinatorOrder.value).toEqual(['BB', 'AA', 'CC'])
  } finally { rect.mockRestore() }
})

it('every coordinator shows, no filters; Add to group… files its project in a group, or a new one (WHR-739)', async () => {
  desk.value = true
  projectGroups.value = [{ id: '*group:work', name: 'Work', projects: ['AA'] }]
  try {
    await mountThree()
    expect(w!.find('[data-testid="coordinators"] .group-title').text()).toBe('Coordinators3')
    const pick = (row: number, label: string) => (w!.findAllComponents({ name: 'UContextMenu' })[row]!.props('items').flat() as { label: string, onSelect: () => void }[]).find(i => i.label === label)!.onSelect()
    const q = (id: string) => document.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`)
    // AA is in Work already: checked, not offered.
    pick(0, 'Add to group…')
    await vi.waitFor(() => expect(q('project-group-pick')[0]?.disabled).toBe(true))
    pick(1, 'Add to group…')
    await vi.waitFor(() => expect(q('project-group-pick')[0]?.disabled).toBe(false))
    q('project-group-pick')[0]!.click()
    expect(projectGroups.value[0]!.projects).toEqual(['AA', 'BB'])
    pick(2, 'Add to group…')
    await vi.waitFor(() => expect(q('project-group-start-new')).toHaveLength(1))
    q('project-group-start-new')[0]!.click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="project-group-new"] input')).not.toBeNull())
    const input = document.querySelector<HTMLInputElement>('[data-testid="project-group-new"] input')!
    input.value = 'Docs'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    document.querySelector<HTMLFormElement>('[data-testid="project-group-new"]')!.dispatchEvent(new Event('submit'))
    expect(projectGroups.value.slice(1)).toMatchObject([{ name: 'Docs', projects: ['CC'] }])
    expect(names()).toEqual(['aa app', 'bb app', 'cc app'])
  } finally { desk.value = false }
})

it("a workspace's row: under its tab group, its members' counts, their badges expanding to the list, its own menu (WHR-384)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1'), pane('w:p2', 'host/t2')] }
  const members = [{ key: 'PA', name: 'payroll-api', color: 'teal' as const, working: 2, waiting: [] }, { key: 'WA', name: 'web-app', working: 0, waiting: ['WA-3'] }]
  views = [view('WS', { terminal: 'host/t1', machines: ['laptop'], workspace: { group: '*group:work', members, working: 2, waiting: ['WA-3'] } }), view('HOME', { terminal: 'host/t2', machines: ['laptop'] })]
  machineGroups.value = [{ id: '*group:personal', name: 'Personal', machines: ['laptop'] }, { id: '*group:work', name: 'Work', machines: ['office'] }]
  desk.value = true
  coarse.value = false
  try {
    // Its machine is in Personal, but it shows under its own group, Work.
    machineBarSaved.value = '*group:personal'
    w = await mountSuspended(CoordinatorsSection, { attachTo: document.body })
    const names = () => w!.findAll('[data-testid="coordinator-name"]').map(r => r.text())
    await vi.waitFor(() => expect(names()).toEqual(['home app']))
    machineBarSaved.value = '*group:work'
    await vi.waitFor(() => expect(names()).toEqual(['ws app']))
    expect(w.find('[data-testid="workspace-counts"]').text()).toBe('2 working · 1 waiting for you')
    // Its members' badges, a square on the one waiting; a tap lists them, each opening its board, with its own counts.
    const strip = w.find('[data-testid="workspace-members"]')
    expect(strip.findAll('[data-testid="project-badge"]').map(b => b.text())).toEqual(['PA', 'WA'])
    expect(strip.findAll('.ws-badge').map(b => b.classes().includes('waits'))).toEqual([false, true])
    expect(w.find('[data-testid="workspace-member-list"]').exists()).toBe(false)
    await strip.trigger('click')
    const list = w.find('[data-testid="workspace-member-list"]')
    expect(list.findAll('a').map(a => [a.text(), a.attributes('href')])).toEqual([['PApayroll-api', '#/board?project=PA'], ['WAweb-app', '#/board?project=WA']])
    expect(list.findAll('[data-testid="workspace-member"]').map(m => m.find('[data-testid="workspace-counts"]').exists() ? m.find('[data-testid="workspace-counts"]').text() : '')).toEqual(['2 working', '1 waiting for you'])
    const items = () => w!.findComponent({ name: 'UContextMenu' }).props('items').flat() as { label: string }[]
    expect(items().map(i => i.label)).toEqual(['Open the board', 'Workspace settings', 'Autopilot', 'Rename…', 'Mute notifications', 'Add to group…', 'Restart with…', 'Stop the coordinator'])
  } finally { machineGroups.value = []; machineBarSaved.value = null }
})

it("'n waiting for you' opens the one waiting task, or several: a member's Tasks to review, the workspace's board (WHR-480)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  // WA waits twice; PA once; the workspace's own feature once (on its row only).
  const members = [{ key: 'PA', name: 'payroll-api', working: 0, waiting: ['PA-1'] }, { key: 'WA', name: 'web-app', working: 0, waiting: ['WA-3', 'WA-4'] }]
  views = [view('WS', { terminal: 'host/t1', workspace: { members, working: 0, waiting: ['WS-1', 'PA-1', 'WA-3', 'WA-4'] } })]
  const router = useRouter()
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(w!.find('[data-testid="workspace-counts"]').text()).toBe('4 waiting for you'))
    await w.find('[data-testid="workspace-waiting"]').trigger('click')
    expect(navigate).toHaveBeenCalledWith('/board?project=WS')
    await w.find('[data-testid="workspace-members"]').trigger('click')
    const waiting = () => w!.findAll('[data-testid="workspace-member"] [data-testid="workspace-waiting"]')
    await waiting()[0]!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.query.task).toBe('PA-1'))
    await waiting()[1]!.trigger('click')
    expect([reviewFilter.value, reviewOpen.value]).toEqual(['p:WA', true])
  } finally { reviewOpen.value = false; reviewFilter.value = null; await router.replace('/') }
})

it("a workspace with no members still shows its own waiting feature, one tap from its sheet (WHR-480)", async () => {
  herdrState.value = { ok: true, workspaces: [], panes: [pane('w:p1', 'host/t1')] }
  views = [view('WS', { terminal: 'host/t1', workspace: { members: [], working: 0, waiting: ['WS-1'] } })]
  const router = useRouter()
  try {
    w = await mountSuspended(CoordinatorsSection)
    await vi.waitFor(() => expect(w!.find('[data-testid="workspace-counts"]').text()).toBe('1 waiting for you'))
    expect(w.find('[data-testid="workspace-members"]').exists()).toBe(false)
    await w.find('[data-testid="workspace-waiting"]').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.query.task).toBe('WS-1'))
  } finally { await router.replace('/') }
})

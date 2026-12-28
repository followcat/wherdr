// WHR-855: the menus of the Home tabs (useHomeTabMenus.ts), right click or long
// press: a project tab, a project group, a machine tab, a machine group, All;
// and Add to group… filing a machine in a machine group (ProjectGroupSheet.vue).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import HomeTabRow from '~/components/HomeTabRow.vue'
import ProjectGroupSheet from '~/components/ProjectGroupSheet.vue'
import { coarse, desk } from '~/composables/useHerdr'
import { coordinators } from '~/composables/useCoordinators'
import { homeTabMenu, tabGrouping } from '~/composables/useHomeTabMenus'
import { machineBarHidden, machineBarOrder, machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import { projectBarHidden, projectGroups } from '~/composables/useProjectBar'
import { answerConfirm, confirmState } from '~/composables/useUi'
import type { MenuItem } from '~/composables/useUi'
import type { CoordinatorView } from '#shared/pm/coordinator'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
mockNuxtImport('navigateTo', () => navigate)

const labels = (items: MenuItem[]) => items.map(i => i.kind === 'separator' ? '—' : i.label)
const run = (items: MenuItem[], label: string) => items.find(i => i.label === label)!.run!()
const tabSettings = (row: string) => ({ path: '/settings', query: { section: 'appearance', target: `appearance.${row}-tabs` } })

afterEach(() => {
  navigate.mockClear()
  coordinators.value = []
  projectGroups.value = []
  projectBarHidden.value = []
  machineGroups.value = []
  machineBarHidden.value = []
  machineBarOrder.value = []
  machineBarSaved.value = null
  tabGrouping.value = null
})

describe('a Home tab\'s menu', () => {
  it('a project tab: its board, its settings, Add to group…, Hide this tab, Tab settings…', () => {
    coordinators.value = [{ project: 'WEB', name: 'web app', agent: { program: 'claude' } } as CoordinatorView]
    const items = homeTabMenu('projects', 'WEB')
    expect(labels(items)).toEqual(['Open the board', 'Project settings', '—', 'Add to group…', 'Hide this tab', 'Tab settings…'])
    run(items, 'Add to group…')
    expect(tabGrouping.value).toEqual({ bar: 'projects', id: 'WEB', name: 'web app' })
    run(items, 'Hide this tab')
    expect(projectBarHidden.value).toEqual(['WEB'])
    run(items, 'Tab settings…')
    expect(navigate).toHaveBeenCalledWith(tabSettings('project'))
  })

  it('a machine tab: its own actions first, then the tab\'s', () => {
    const own = [{ label: 'New agent here', run: () => {} }]
    const items = homeTabMenu('machines', 'laptop', own)
    expect(labels(items)).toEqual(['New agent here', '—', 'Add to group…', 'Hide this tab', 'Tab settings…'])
    run(items, 'Hide this tab')
    expect(machineBarHidden.value).toEqual(['laptop'])
  })

  it('a group tab: Edit group… opens its editor, Delete group asks first', async () => {
    projectGroups.value = [{ id: '*group:a', name: 'Front', projects: ['WEB'] }]
    machineGroups.value = [{ id: '*group:m', name: 'Boxes', machines: ['laptop'] }]
    machineBarOrder.value = ['*', '*group:m', 'laptop']
    machineBarSaved.value = '*group:m'
    expect(labels(homeTabMenu('projects', '*group:a'))).toEqual(['Edit group…', 'Delete group', '—', 'Tab settings…'])
    const items = homeTabMenu('machines', '*group:m')
    run(items, 'Edit group…')
    expect(navigate).toHaveBeenCalledWith({ path: '/settings', query: { section: 'appearance', group: '*group:m' } })
    // Cancelled: kept; confirmed: gone, out of the order and the pick.
    let done = run(items, 'Delete group') as Promise<void>
    answerConfirm(false)
    await done
    expect(machineGroups.value).toHaveLength(1)
    done = run(items, 'Delete group') as Promise<void>
    expect(confirmState.message).toContain('Boxes')
    answerConfirm(true)
    await done
    expect(machineGroups.value).toEqual([])
    expect(machineBarOrder.value).toEqual(['*', 'laptop'])
    expect(machineBarSaved.value).toBe('*')
  })

  it('All: Tab settings… only', () => {
    expect(labels(homeTabMenu('machines', '*'))).toEqual(['Tab settings…'])
    run(homeTabMenu('machines', '*'), 'Tab settings…')
    expect(navigate).toHaveBeenCalledWith(tabSettings('machine'))
  })
})

it('Add to group… from a machine tab files the machine in a machine group', async () => {
  machineGroups.value = [{ id: '*group:m', name: 'Boxes', machines: [] }]
  const w = await mountSuspended(ProjectGroupSheet, { props: { open: true, project: 'laptop', name: 'Laptop', machines: true } })
  const sheet = () => document.querySelector('[data-testid="project-group-sheet"]')!
  await vi.waitFor(() => expect(sheet()).toBeTruthy())
  expect([...sheet().querySelectorAll('[data-testid="project-group-pick"]')].map(b => b.textContent?.trim())).toEqual(['Boxes0'])
  ;(sheet().querySelector('[data-testid="project-group-pick"]') as HTMLButtonElement).click()
  expect(machineGroups.value).toEqual([{ id: '*group:m', name: 'Boxes', machines: ['laptop'] }])
  expect(projectGroups.value).toEqual([])
  w.unmount()
})

it('the picker\'s right click opens the current tab\'s menu, the local machine (id \'\') included', async () => {
  desk.value = true
  coarse.value = false
  const seen: { disabled?: boolean, items?: unknown[] }[] = []
  const UContextMenu = { props: ['disabled', 'items', 'ui'], setup(p: { disabled?: boolean, items?: unknown[] }) { seen.push(p); return {} }, template: '<div><slot /></div>' }
  const entries = [{ id: '*', label: 'All', n: 1, status: null, group: false }, { id: '', label: 'Server', n: 1, status: 'online', group: false }]
  const w = await mountSuspended(HomeTabRow, {
    props: { entries, pick: '', barStyle: 'picker', label: 'Machines', testid: 'machine-bar', menu: (id: string) => homeTabMenu('machines', id) },
    global: { stubs: { UContextMenu, UTooltip: { template: '<slot />' } } },
  })
  expect(seen[0]!.disabled).toBe(false)
  expect(seen[0]!.items!.length).toBeGreaterThan(0)
  w.unmount()
  desk.value = false
})

// WHR-861: a long press on a tab or the picker opens the menu only, as on the rows.
it('the tabs and the picker take no text selection nor iOS callout (.press-row, selectstart prevented)', async () => {
  const entries = [{ id: '*', label: 'All', n: 1, status: null, group: false }, { id: 'WEB', label: 'Web', n: 1, status: null, group: false }]
  const props = { entries, pick: '*', label: 'Projects', testid: 'project-bar', menu: (id: string) => homeTabMenu('projects', id) }
  const selectStart = (el: Element) => {
    const ev = new Event('selectstart', { bubbles: true, cancelable: true })
    el.dispatchEvent(ev)
    return ev.defaultPrevented
  }
  const tabs = await mountSuspended(HomeTabRow, { props: { ...props, barStyle: 'tabs' }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
  expect(tabs.find('[data-testid="project-bar"]').classes()).toContain('press-row')
  expect(selectStart(tabs.find('[data-bar-id="WEB"] .machine-bar-label').element)).toBe(true)
  tabs.unmount()
  const picker = await mountSuspended(HomeTabRow, { props: { ...props, barStyle: 'picker' } })
  const root = picker.find('.machine-bar-picker')
  expect(root.classes()).toContain('press-row')
  expect(selectStart(root.element)).toBe(true)
  picker.unmount()
})

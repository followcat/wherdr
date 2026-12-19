// The project tabs above the coordinators (#1174), set like the machine tabs
// (useMachineBar.ts, utils/machineBar.ts): shown, their style, order and
// groups follow the user across devices; the tab last tapped stays on the device.
// A project taken off the tabs (projectBarHidden) only loses its own tab: it
// still shows under All, in its groups and in the Coordinators section.
import { flag, syncedRef } from './useSyncedSettings'
import { barShownMachines, projectFocusKeys, projectPickGone, projectTabsOnTab, tabHolds } from '~/utils/projectTabs'
import { BAR_ALL, barPick, groupedBarItems, readBarList, readBarPick, readBarStyle, readProjectGroups } from '~/utils/machineBar'
import { orderKeys, readKeys } from '#shared/pm/coordinatorOrder'
import { coordinatorOrder, coordinatorsLoaded, projectCoordinators } from './useCoordinators'
import { machineBarSelection, machineBarShown, machineGroups, projectTabPlaces } from './useMachineBar'
import type { TabBarModel } from './useMachineBar'

const store = {
  get(k: string) { try { return localStorage.getItem(k) } catch { return null } },
  set(k: string, v: string) { try { localStorage.setItem(k, v) } catch { /* storage unavailable */ } },
}
export const projectBarOn = syncedRef('projectBar', flag.read(true), flag.write)
export const projectBarStyle = syncedRef('projectBarStyle', readBarStyle, v => v)
export const projectBarOrder = syncedRef<string[]>('projectBarOrder', readBarList, v => JSON.stringify(v), { deep: true })
// The projects with no tab of their own (shared/settings.ts migrates the old coordinatorsHidden).
export const projectBarHidden = syncedRef<string[]>('projectBarHidden', readKeys, v => (v.length ? JSON.stringify(v) : null), { deep: true })
export const projectGroups = syncedRef('projectGroups', readProjectGroups, v => JSON.stringify(v), { deep: true })
export const projectBarSaved = ref<string | null>(readBarPick(store.get('projectBarPick')))
watch(projectBarSaved, (v) => { store.set('projectBarPick', JSON.stringify(v)) })

// Each project with a coordinator (a workspace stands for its members), in the
// Coordinators section's order.
const projectKeys = computed(() => orderKeys(projectCoordinators.value.map(c => c.project), coordinatorOrder.value))
export const projectBarItems = computed(() => groupedBarItems(projectBarOrder.value, projectKeys.value, projectGroups.value)
  .map(id => ({ id, shown: !projectBarHidden.value.includes(id) })))
export function resetProjectBar() {
  projectBarOrder.value = []
  projectBarHidden.value = []
  projectBarSaved.value = BAR_ALL
}
export const projectBarModel: TabBarModel = {
  on: projectBarOn, style: projectBarStyle, order: projectBarOrder, hidden: projectBarHidden, saved: projectBarSaved,
  groups: projectGroups as TabBarModel['groups'], field: 'projects', members: projectKeys, items: projectBarItems,
  label: id => projectCoordinators.value.find(c => c.project === id)?.name || id,
  reset: resetProjectBar,
}

// ------------------------------------------------------------ the row
// A project has a tab where its coordinator shows (useMachineBar.projectOnBar):
// on All, where one of its tab machines has a machine tab.
const machinesShown = computed(() => barShownMachines(machineBarShown.value, machineGroups.value))
const projectOnRow = (project: string) => tabHolds(projectTabPlaces.value.get(project), machineBarSelection.value ?? machinesShown.value)
// The groups, each with only its projects on the machine tab (for their counts).
export const projectGroupsOnRow = computed(() => projectGroups.value.map(g => ({ ...g, projects: g.projects.filter(projectOnRow) })))
// Its tabs: those shown in Settings that the machine tab shows; the others hide.
export const projectBarShown = computed(() => (projectBarOn.value
  ? projectTabsOnTab(projectBarItems.value.filter(x => x.shown).map(x => x.id), projectGroups.value, projectOnRow)
  : []))
// The row hides when it would show a single project.
export const projectRowShown = computed(() => projectBarShown.value.filter(id => id !== BAR_ALL).length > 1)
export const projectBarPick = computed(() => (projectRowShown.value ? barPick(projectBarSaved.value, projectBarShown.value) : null))
// A pick the machine tab no longer shows falls back to All, kept as the
// device's pick, also when the row hides (once the coordinators and machines
// are known, not while they load).
watch(() => [projectBarShown.value, coordinatorsLoaded.value && herdrState.value.ok] as const, ([shown, loaded]) => {
  if (loaded && projectBarOn.value && projectPickGone(projectBarSaved.value, shown)) projectBarSaved.value = BAR_ALL
})
// The keys the sidebar is focused on (utils/projectTabs.ts), null on All.
export const projectFocus = computed(() => projectFocusKeys(projectBarPick.value, projectGroupsOnRow.value, projectCoordinators.value))
export const projectInFocus = (key?: string) => !projectFocus.value || (!!key && projectFocus.value.has(key))

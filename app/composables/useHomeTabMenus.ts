// The menus of the Home tabs (HomeTabRow.vue's `menu`: right click, or a long
// press on touch). A project tab: its board and settings, Add to group…, Hide
// this tab; a machine tab: its machine's own actions first (HomeView passes
// them); a group tab: Edit group…, Delete group. Every tab ends with Tab
// settings… (Settings › Appearance › Home screen, pointing at that row's
// block, MachineBarSettings.vue); All has only that.
import type { TabBarModel } from './useMachineBar'
import { BAR_ALL, setBarItemShown } from '~/utils/machineBar'

export type TabBar = 'machines' | 'projects'
const model = (bar: TabBar) => (bar === 'projects' ? projectBarModel : machineBarModel)

// Add to group… asked from a tab: the sheet HomeView shows (ProjectGroupSheet.vue).
export const tabGrouping = ref<{ bar: TabBar, id: string, name: string } | null>(null)

// A group gone: out of the order, the hidden list and the pick; projects shown
// in a machine group go back to Automatic.
export function deleteBarGroup(bar: TabBarModel, id: string) {
  bar.groups.value = bar.groups.value.filter(g => g.id !== id)
  bar.order.value = bar.order.value.filter(x => x !== id)
  bar.hidden.value = bar.hidden.value.filter(x => x !== id)
  if (bar.saved.value === id) bar.saved.value = BAR_ALL
  if (bar.field === 'machines' && Object.values(projectTabs.value).includes(id)) projectTabs.value = Object.fromEntries(Object.entries(projectTabs.value).filter(([, v]) => v !== id))
}

const settings = (query: Record<string, string>) => navigateTo({ path: '/settings', query: { section: 'appearance', ...query } })
const tabSettings = (bar: TabBar): MenuItem => ({ label: tl('Tab settings…'), icon: 'i-lucide-settings-2', run: () => settings({ target: `appearance.${bar.slice(0, -1)}-tabs` }) })

export function homeTabMenu(bar: TabBar, id: string, own: MenuItem[] = []): MenuItem[] {
  if (id === BAR_ALL) return [tabSettings(bar)]
  const m = model(bar)
  const group = m.groups.value.find(g => g.id === id)
  if (group) {
    return [
      { label: tl('Edit group…'), icon: 'i-lucide-pencil', run: () => settings({ group: id }) },
      { label: tl('Delete group'), icon: 'i-lucide-trash-2', danger: true, run: async () => {
        if (await askConfirm(tl(`Delete the group ${group.name}? Its members keep their own tabs.`), tl('Delete group'))) deleteBarGroup(m, id)
      } },
      { kind: 'separator' },
      tabSettings(bar),
    ]
  }
  const c = bar === 'projects' ? projectCoordinators.value.find(x => x.project === id) : undefined
  return [
    // A project's board and settings (not its autopilot, a row's own item).
    ...(c ? coordinatorPlaceItems(c).slice(0, 2) : own),
    ...(c || own.length ? [{ kind: 'separator' as const }] : []),
    { label: tl('Add to group…'), icon: 'i-lucide-group', run: () => { tabGrouping.value = { bar, id, name: m.label(id) } } },
    { label: tl('Hide this tab'), icon: 'i-lucide-eye-off', run: () => { m.hidden.value = setBarItemShown(m.hidden.value, id, false) } },
    tabSettings(bar),
  ]
}

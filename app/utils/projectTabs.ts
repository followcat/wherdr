// The project sheet's tabs (shared/pm/places.ts), and the one a URL asks for (`?tab=`): General by default.
import { PROJECT_TABS, type ProjectTab } from '../../shared/pm/places'
import { BAR_ALL, barMachineSelection, type MachineGroup } from './machineBar'
import { groupTaskAgents } from './taskAgentRow'

export { PROJECT_TABS, PROJECT_TAB_LABEL, type ProjectTab } from '../../shared/pm/places'
export const projectTab = (q: unknown): ProjectTab => (PROJECT_TABS as readonly unknown[]).includes(q) ? q as ProjectTab : 'general'

// Which home tab (machine bar) shows a project: its coordinator and its tasks
// to handle. A project has tab machines: those of the group it is pinned to,
// every machine (null) when pinned to all tabs, or by default (no pin, or the
// group was deleted) its allowed machines but those paused for it, unless one
// of its tasks still runs there. A tab shows it when they meet.
// project: its allowed machines, paused ones and paused ones still at work
// (CoordinatorView); override: its entry in the projectTabs setting
// (readProjectTabs), undefined = automatic.
export function projectTabMachines(project: { machines: readonly string[], paused?: readonly string[], busy?: readonly string[] }, override: string | undefined, groups: readonly MachineGroup[]): string[] | null {
  if (override === BAR_ALL) return null
  const group = override ? groups.find(g => g.id === override) : undefined
  return group ? [...group.machines] : project.machines.filter(m => !project.paused?.includes(m) || !!project.busy?.includes(m))
}

// selection: the tab's machines (barMachineSelection), null = the All tab.
export const projectOnTab = (tabMachines: readonly string[] | null, selection: readonly string[] | null) =>
  !selection || !tabMachines || tabMachines.some(m => selection.includes(m))

// What a home tab counts, for its counters and its badge alike: the agent rows
// it lists (by their machine's base key) and the coordinators it shows.
// Like the list, a task's agents on the tab are one row, in the group of the
// most urgent (lowest urgency); an offline machine's row counts only when it is
// a task's agent (it keeps its card). Alfred shows on every tab (tabMachines
// null); a coordinator waiting for the user (a proposal to answer) counts in Your turn.
export type CountGroup = 'blocked' | 'working' | 'ready'
export interface TabCounted { group: CountGroup }
export interface TabRow extends TabCounted { base: string, task?: string, urgency?: number, offline?: boolean }
export function tabCounts(rows: readonly TabRow[], coordinators: readonly (TabCounted & { tabMachines: readonly string[] | null })[], selection: readonly string[] | null) {
  const counts: Record<CountGroup, number> = { blocked: 0, working: 0, ready: 0 }
  const listed = rows.filter(r => (!selection || selection.includes(r.base)) && (!r.offline || r.task !== undefined))
  for (const { lead } of groupTaskAgents(listed, r => r.task, r => r.urgency ?? 0)) counts[lead.group]++
  for (const c of coordinators) if (projectOnTab(c.tabMachines, selection)) counts[c.group]++
  return counts
}
export const countsTotal = (c: Record<CountGroup, number>) => c.blocked + c.working + c.ready

// Whether a home tab holds a project (selection as projectOnTab's): a project
// whose tab machines are not known yet (undefined: not loaded) shows. The rule
// of the sidebar (projectOnBar), the board's Follow machine tab and Settings › Projects.
export const tabHolds = (tabMachines: readonly string[] | null | undefined, selection: readonly string[] | null) =>
  tabMachines === undefined || projectOnTab(tabMachines, selection)
// Settings › Projects' search: by name, key (shown, fixed or former) or path, any case.
export function projectsMatching<P extends { key: string, name: string, path: string, label?: string, aliases?: readonly string[] }>(projects: readonly P[], query: string): P[] {
  const q = query.trim().toLowerCase()
  return q ? projects.filter(p => [p.name, p.key, p.label ?? '', ...(p.aliases ?? []), p.path].some(s => s.toLowerCase().includes(q))) : [...projects]
}

// The project tabs (#1174): the project keys the sidebar is focused on, null
// for All. A project's tab is that project, a group's its projects; a
// workspace covers its members. Each by its fixed and its shown key (task ids
// start with the shown one).
type FocusProject = { project: string, label?: string, workspace?: { members: readonly { key: string, label?: string }[] } }
export function projectFocusKeys(pick: string | null, groups: readonly { id: string, projects: readonly string[] }[], coordinators: readonly FocusProject[]): Set<string> | null {
  if (pick === null || pick === BAR_ALL) return null
  const picked = groups.find(g => g.id === pick)?.projects ?? [pick]
  const keys = new Set(picked)
  for (const c of coordinators.filter(x => picked.includes(x.project))) {
    for (const p of [{ key: c.project, label: c.label }, ...(c.workspace?.members ?? [])]) [p.key, p.label].forEach(k => k && keys.add(k))
  }
  return keys
}
// A list under the home tabs (Tasks to review's Follow tab): the items the tabs
// show (inFocus, null = All: every item), and the others grouped by project, in
// their order otherwise.
export function focusSplit<T>(items: readonly T[], inFocus: ((item: T) => boolean) | null, projectOf: (item: T) => string | undefined) {
  if (!inFocus) return { focused: [...items], others: [] as T[] }
  const rest = items.filter(x => !inFocus(x))
  const order = [...new Set(rest.map(x => projectOf(x) ?? ''))]
  return { focused: items.filter(inFocus), others: order.flatMap(p => rest.filter(x => (projectOf(x) ?? '') === p)) }
}
// A task id's project key (as shown): WEB-7 → WEB.
export const taskProject = (task?: string | null) => task?.replace(/-\d+$/, '') || undefined
// The machines the machine tabs show: each machine tab and those of the group
// tabs (none when every machine is unchecked); null (every machine) when the row is off.
export function barShownMachines(shown: readonly string[], groups: readonly MachineGroup[]): string[] | null {
  return shown.length ? [...new Set(shown.filter(id => id !== BAR_ALL).flatMap(id => barMachineSelection(id, groups) ?? []))] : null
}
// The project tabs a machine tab shows: All, the projects it shows
// (onTab, the coordinators' rule), and the groups holding one of them.
export function projectTabsOnTab(items: readonly string[], groups: readonly { id: string, projects: readonly string[] }[], onTab: (project: string) => boolean): string[] {
  return items.filter((id) => {
    if (id === BAR_ALL) return true
    const group = groups.find(g => g.id === id)
    return group ? group.projects.some(onTab) : onTab(id)
  })
}
// The project picked is not on the row any more (the row hidden included): back to All.
export const projectPickGone = (saved: string | null, shown: readonly string[]) => saved !== null && saved !== BAR_ALL && !shown.includes(saved)

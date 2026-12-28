// The inline chips under an active coordinator row (#1174): one per task of its
// project (a workspace's: its members' too) whose agent works or waits for the
// user, its state square and id only (WHR-739), side by side, wrapping onto more lines.
import type { Pane } from '../../shared/types'
import type { TaskAgent } from '../../shared/pm/taskAgents'
import { paneGroup } from '../../shared/spaces'
import { taskProject } from './projectTabs'
import { coordinatorActive, type ActivityState } from '../../shared/pm/coordinatorActivity'

// key: its task's stored id; pane: the agent's conversation, opened when no task is known for it;
// column, title, where (its machine): its tooltip.
export type ChipColumn = 'Working' | 'Review' | 'Your turn'
export interface WorkChip { key: string, task?: string, shown: string, column: ChipColumn, where: string, waiting: boolean, title: string, pane: string }

export interface ChipSource {
  agentOf: (p: Pane) => TaskAgent | undefined
  base: (p: Pane) => string // its machine's base key, as the machine tabs select
  machineLabel: (p: Pane) => string
  selection: readonly string[] | null // the machine tab's machines, null = All
}

// Waiting for the user first, then in the panes' order. A task's worker and
// reviewer make one chip, waiting if either waits (Your turn), else in Review
// while its reviewer works, else Working.
export function workChips(panes: readonly Pane[], projects: ReadonlySet<string>, src: ChipSource): WorkChip[] {
  const byTask = new Map<string, WorkChip>()
  for (const p of panes) {
    const group = paneGroup(p)
    if (!p.task || (group !== 'working' && group !== 'blocked')) continue
    const project = taskProject(p.task)
    if (!project || !projects.has(project) || (src.selection && !src.selection.includes(src.base(p)))) continue
    const agent = src.agentOf(p), waiting = group === 'blocked'
    const review = agent?.role === 'review' || p.role === 'reviewer'
    const chip: WorkChip = byTask.get(p.task) ?? { key: p.task, task: agent?.task, shown: agent?.shown ?? p.task, column: 'Working', where: src.machineLabel(p), waiting: false, title: agent?.title ?? '', pane: p.id }
    chip.waiting ||= waiting
    chip.column = chip.waiting ? 'Your turn' : review || chip.column === 'Review' ? 'Review' : 'Working'
    byTask.set(p.task, chip)
  }
  const all = [...byTask.values()]
  return [...all.filter(c => c.waiting), ...all.filter(c => !c.waiting)]
}

// A coordinator row's chips: its live tasks' (workChips), shown while it is active (coordinatorActive:
// a live task agent makes it active at once, so a chip shows and leaves with the task's Working card, WHR-860).
export function coordinatorChips(s: Omit<ActivityState, 'chips'>, panes: readonly Pane[], projects: ReadonlySet<string>, src: ChipSource): WorkChip[] {
  const chips = workChips(panes, projects, src)
  return coordinatorActive({ ...s, chips: chips.length }) ? chips : []
}

import type { HerdrState, Pane } from '../../shared/types'
import { BAR_ALL, barMachineSelection, type MachineGroup } from './machineBar'
import { projectOnTab } from './projectTabs'

export type Conversation = { pane: string } | { tab: string }
export type ConversationMemory = Record<string, Conversation>
export function readConversationMemory(raw: string | null): ConversationMemory {
  try {
    const value = JSON.parse(raw || '{}')
    if (!value || Array.isArray(value) || typeof value !== 'object') return {}
    const result: ConversationMemory = {}
    for (const [key, entry] of Object.entries(value)) {
      if (!entry || typeof entry !== 'object') continue
      if ('pane' in entry && typeof entry.pane === 'string') Object.defineProperty(result, key, { value: { pane: entry.pane }, enumerable: true })
      else if ('tab' in entry && typeof entry.tab === 'string') Object.defineProperty(result, key, { value: { tab: entry.tab }, enumerable: true })
    }
    return result
  } catch { return {} }
}
export function conversationMachine(s: HerdrState, view: Conversation): string | undefined {
  const item = 'pane' in view ? s.panes.find(p => p.id === view.pane) : s.tabs?.find(t => t.id === view.tab && s.panes.some(p => p.tab === t.id))
  if (!item) return undefined
  const key = s.workspaces.find(w => w.id === item.workspace)?.machine ?? item.machine ?? ''
  return s.machines?.find(m => m.key === key)?.baseKey ?? key
}
// A project coordinator's conversation belongs to its project's tab machines
// (utils/projectTabs.ts), not to the machine it runs on: one pinned to a group
// stays open on that group's tab.
export interface CoordinatorPlace { terminal: string, tabMachines: readonly string[] | null }
export function conversationIn(s: HerdrState, view: Conversation, pick: string | null, groups: MachineGroup[], coordinators: readonly CoordinatorPlace[] = []): boolean {
  const selection = barMachineSelection(pick, groups)
  const pane = 'pane' in view ? s.panes.find(p => p.id === view.pane) : undefined
  const place = pane?.coreAddress ? coordinators.find(c => c.terminal === pane.coreAddress) : undefined
  if (place) return projectOnTab(place.tabMachines, selection)
  const machine = conversationMachine(s, view)
  return machine !== undefined && (selection === null || selection.includes(machine))
}
// The rule every Home tab row follows (machine tabs, project tabs): a view
// the new tab holds stays, else the tab's last one if it still holds it, else
// the empty state. undefined keeps the current route; null opens the usual empty state.
export function tabConversation(pick: string | null, memory: ConversationMemory, current: Conversation | null, holds: (view: Conversation) => boolean): Conversation | null | undefined {
  if (pick === null || (current && holds(current))) return undefined
  const saved = Object.hasOwn(memory, pick) ? memory[pick] : undefined
  return saved && holds(saved) ? saved : null
}
export function machineConversation(s: HerdrState, pick: string | null, groups: MachineGroup[], memory: ConversationMemory, current: Conversation | null, coordinators: readonly CoordinatorPlace[] = []): Conversation | null | undefined {
  if (pick === BAR_ALL) return undefined
  return tabConversation(pick, memory, current, view => conversationIn(s, view, pick, groups, coordinators))
}
// A project tab holds a conversation of one of its projects (keys:
// projectFocusKeys, null on All). projectOf gives a pane's project: null for
// Alfred, which belongs to every tab; undefined for none. A tab plan belongs
// where one of its panes does.
export function conversationInProject(s: HerdrState, view: Conversation, keys: ReadonlySet<string> | null, projectOf: (pane: Pane) => string | null | undefined): boolean {
  const panes = 'pane' in view ? s.panes.filter(p => p.id === view.pane) : s.panes.filter(p => p.tab === view.tab)
  if (!panes.length) return false
  return !keys || panes.some((p) => {
    const project = projectOf(p)
    return project === null || (!!project && keys.has(project))
  })
}

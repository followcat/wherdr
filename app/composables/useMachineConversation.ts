import type { Pane } from '#shared/types'
import { conversationIn, conversationInProject, machineConversation, readConversationMemory, tabConversation, type Conversation, type ConversationMemory } from '~/utils/machineConversation'
import { projectFocusKeys, taskProject } from '~/utils/projectTabs'

// Machine tabs: each remembers its last conversation; All keeps the current one.
export const useMachineConversation = () => useTabConversation('machineConversations', () => machineBarPick.value,
  (view, pick) => conversationIn(herdrState.value, view, pick, machineGroups.value, coordinatorPlaces.value),
  (memory, current) => machineConversation(herdrState.value, machineBarPick.value, machineGroups.value, memory, current, coordinatorPlaces.value))
// Project tabs (and project group tabs), the same way, All included: a view
// on the machine tab and of the tab's projects (Alfred on every one).
const paneProject = (p: Pane) => (isAlfredPane(p) ? null : projectCoordinators.value.find(c => c.terminal && c.terminal === p.coreAddress)?.project ?? taskProject(taskAgentOf(p)?.task))
export const useProjectConversation = () => useTabConversation('projectConversations', () => projectBarPick.value,
  (view, pick) => conversationIn(herdrState.value, view, machineBarPick.value, machineGroups.value, coordinatorPlaces.value)
    && conversationInProject(herdrState.value, view, projectFocusKeys(pick, projectGroupsOnRow.value, projectCoordinators.value), paneProject))

// holds: whether the tab picked holds a view (kept in the memory under that
// tab); choose: what picking it opens (utils/machineConversation.ts).
type Choose = (memory: ConversationMemory, current: Conversation | null) => Conversation | null | undefined
// Device-local history, deliberately outside synced settings. Drafts stay owned
// by useDraft: switching the route follows the ordinary conversation lifecycle.
function useTabConversation(storage: string, tabPick: () => string | null, holds: (view: Conversation, pick: string) => boolean, chooser?: Choose) {
  const route = useRoute()
  let memory = readConversationMemory(null)
  try { memory = readConversationMemory(localStorage.getItem(storage)) } catch { /* storage unavailable */ }
  const choose = () => {
    if (chooser) return chooser(memory, viewed())
    const pick = tabPick()
    return tabConversation(pick, memory, viewed(), view => pick !== null && holds(view, pick))
  }
  const viewed = (): Conversation | null => route.path.startsWith('/a/') ? { pane: String(route.params.pane) }
    : route.path.startsWith('/t/') ? { tab: String(route.params.tab) } : null
  function remember() {
    const view = viewed()
    const pick = tabPick()
    if (pick === null || !view || !holds(view, pick)) return
    if (Object.hasOwn(memory, pick) && JSON.stringify(memory[pick]) === JSON.stringify(view)) return
    memory = { ...memory, [pick]: view }
    try { localStorage.setItem(storage, JSON.stringify(memory)) } catch { /* storage unavailable */ }
  }
  let reopen = false
  let historyTarget: string | null = null
  const router = useRouter()
  // History pops reopen the previous view. Push/replace navigations express
  // a new choice (search, cards, links) and must keep their chosen destination.
  // New hash links have no router state; back/forward entries do, even
  // when Vue Router reports a zero history delta. Explicit pushes emit no pop.
  function onPop(event: PopStateEvent) {
    historyTarget = event.state != null ? router.resolve(location.hash.slice(1) || '/').fullPath : null
  }
  if (import.meta.client) window.addEventListener('popstate', onPop)
  onBeforeUnmount(() => {
    if (import.meta.client) window.removeEventListener('popstate', onPop)
  })
  function open(destination: Conversation | null | undefined) {
    if (destination === undefined) return
    const path = destination === null ? '/' : 'pane' in destination ? panePath(destination.pane) : tabTarget(destination.tab)
    void navigateTo(path, { replace: true })
  }
  watch(() => route.fullPath, () => {
    const restore = reopen && historyTarget === route.fullPath
    historyTarget = null
    if (viewed()) {
      reopen = false
      if (restore) {
        const destination = choose()
        if (destination !== undefined) { open(destination); return }
      }
    }
    remember()
  })
  watch(herdrState, remember, { immediate: true })
  return () => {
    const destination = choose()
    // Phones keep the list first; restore only when history reopens a view
    // outside the new filter, leaving explicit conversation choices alone.
    // The board stays: it follows the tab itself (BoardView.vue).
    if (desk.value && !route.path.startsWith('/board')) open(destination)
    else { reopen = true; historyTarget = null }
    remember()
  }
}

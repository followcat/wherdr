// Home's sections kept on this device (WHR-1013): on a relaunch they stand in
// for the first reads (useHomeLoad), only as a complete set, each then replaced
// by its fresh read. HomeView applies what useHerdr read (savedHome).
import type { SavedSections } from '~/utils/offlineCache'
import type { Quotas } from '#shared/types'

// The list shows a complete set, some of it from this device.
export const homeFromDevice = ref(false)
// Shown where no read came yet. One missing leaves them all out: a partial list
// would reshuffle as the reads land. coordinatorsLoaded stays false: what waits
// for the server's own list still does.
export function showSavedSections(saved: SavedSections | null, quotas: Quotas | null) {
  if (!saved || homeFromDevice.value || homeSectionsLoaded()) return
  const parts: [read: boolean, kept: boolean, show: () => void][] = [
    [alfred.value !== null, !!saved.alfred, () => { alfred.value = saved.alfred }],
    [coordinatorsLoaded.value, !!saved.coordinators, () => { coordinators.value = saved.coordinators! }],
    [handleLoaded.value, !!saved.handle, () => { handleTasks.value = saved.handle!; handleLoaded.value = true }],
    [homeFirstLoad.agents === 'ok', !!saved.agents, () => { taskAgents.value = saved.agents! }],
    [!showQuotas.value || homeQuotas.value !== null, !!quotas, () => { homeQuotas.value = quotas }],
  ]
  if (parts.some(([read, kept]) => !read && !kept)) return
  for (const [read, , show] of parts) if (!read) show()
  homeFromDevice.value = true
}
// On lock: what came from this device and was not read since leaves the memory.
export function forgetSavedSections() {
  if (!homeFromDevice.value) return
  homeFromDevice.value = false
  if (homeSectionsLoaded()) return
  homeListReady.value = false
  if (homeFirstLoad.alfred !== 'ok') alfred.value = null
  if (homeFirstLoad.coordinators !== 'ok') coordinators.value = []
  if (homeFirstLoad.handle !== 'ok') { handleTasks.value = []; handleLoaded.value = false }
  if (homeFirstLoad.agents !== 'ok') taskAgents.value = {}
  if (homeFirstLoad.quotas !== 'ok') homeQuotas.value = null
}

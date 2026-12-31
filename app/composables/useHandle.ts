// Tasks to handle (GET /api/pm/handle), read once for every card on screen
// that lists them (ReviewCard, NeedsYouCard): one poll, one read per
// taskSheetTick, however many of them are mounted. A read asked while one of
// the same tick is on its way shares it; a later response never replaces a
// newer one's.
import type { ToHandle } from '#shared/pm/board'
import { saveHomeSection } from '~/utils/offlineCache'

export const handleTasks = ref<ToHandle[]>([])
// Read once at least: until then the coordinators' rows keep the server's own counts.
export const handleLoaded = ref(false)
let reading: { tick: number, done: Promise<boolean> } | undefined
let sent = 0

// A failed read keeps the last list. Each caller marks the home load with its
// own epoch (a retry joining a read in flight).
export function readHandle(): Promise<void> {
  return sendHandle().then(homeLoadMark('handle'))
}
// true when it read.
function sendHandle(): Promise<boolean> {
  const tick = taskSheetTick.value
  if (reading?.tick === tick) return reading.done
  const n = ++sent
  const done = api<ToHandle[]>('/api/pm/handle', undefined, homeReadSignal())
    .then((v) => {
      if (n === sent) {
        const next = Array.isArray(v) ? v : []
        handleTasks.value = next
        handleLoaded.value = true
        saveHomeSection('handle', next)
      }
      return true
    }, () => false)
    .finally(() => { if (reading?.done === done) reading = undefined })
  reading = { tick, done }
  return done
}

let users = 0
let timer: ReturnType<typeof setInterval> | undefined
let scope: ReturnType<typeof effectScope> | undefined
// A card that lists them: reads when it mounts, unless Home just did; the first one mounted starts the
// poll (a hidden page waits for the next tick it is shown) and the read on each
// action in a task's sheet or the review sheet, the last one unmounted stops them.
export function useHandle() {
  onMounted(() => {
    if (!homeReadFresh('handle')) readHandle()
    if (users++) return
    timer = setInterval(() => { if (!document.hidden) readHandle() }, 15_000)
    // Detached: owned by no card, so it outlives the one that started it.
    scope = effectScope(true)
    scope.run(() => watch(taskSheetTick, () => { readHandle() }))
  })
  onBeforeUnmount(() => {
    if (--users) return
    clearInterval(timer)
    scope?.stop()
  })
  return handleTasks
}

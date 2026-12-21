// The home list's first load (WHR-329): each section it draws from its own
// read (the quotas, Alfred, the coordinators, the tasks to handle, the task
// agents) marks here how that read first ended. Until all have ended, the list
// shows skeletons (HomeSkeleton) instead of the sections that happen to be in,
// then draws everything at once. Latched: later refreshes keep the last data.
// A failed first read, or one still pending at the deadline, no longer holds
// the others (WHR-783: a slow quota read after a restart hid the whole list):
// the list shows what came, with an error naming what did not and Try again.
type HomeSection = 'quotas' | 'alfred' | 'coordinators' | 'handle' | 'agents'
type LoadState = 'pending' | 'ok' | 'failed'
const pending = (): Record<HomeSection, LoadState> => ({ quotas: 'pending', alfred: 'pending', coordinators: 'pending', handle: 'pending', agents: 'pending' })
export const homeFirstLoad = reactive(pending())
export const homeListReady = ref(false)
export const homeSectionsLoaded = () => Object.values(homeFirstLoad).every(s => s === 'ok')
export const homeLoadEnded = () => Object.values(homeFirstLoad).every(s => s !== 'pending')
// The error under the counters: which part did not load, so a report says it.
const SECTION_NAMES: Record<HomeSection, string> = { quotas: 'Quotas', alfred: 'Alfred', coordinators: 'Coordinators', handle: 'Tasks to review', agents: 'Task agents' }
export function homeLoadErrorText() {
  const names = (Object.keys(homeFirstLoad) as HomeSection[]).filter(k => homeFirstLoad[k] !== 'ok').map(k => SECTION_NAMES[k])
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? 'Part of the list'
  return `${list} did not load.`
}
// A section's read ended; a failure after a success changes nothing.
export function markHomeLoad(section: HomeSection, ok: boolean) {
  if (ok) homeFirstLoad[section] = 'ok'
  else if (homeFirstLoad[section] !== 'ok') homeFirstLoad[section] = 'failed'
}
// Taken when a read starts: its failure counts only if no retry came since
// (a read sent offline that fails after a reconnect sent it again must not
// show the error while the new one is on its way); a success always counts.
let homeLoadEpoch = 0
export function homeLoadMark(section: HomeSection) {
  const epoch = homeLoadEpoch
  return (ok: boolean) => { if (ok || epoch === homeLoadEpoch) markHomeLoad(section, ok) }
}
// Try again: the sections not in yet read again (ReviewCard watches it).
export const homeRetryTick = ref(0)
export function resetHomeLoad() {
  homeLoadEpoch++
  for (const k of Object.keys(homeFirstLoad) as HomeSection[]) if (homeFirstLoad[k] !== 'ok') homeFirstLoad[k] = 'pending'
}
// A read still pending then counts as failed (a lost request).
export const HOME_LOAD_DEADLINE = 10_000
// Each first read gives up after this: a read lost while the phone slept fails
// instead of holding its section until the deadline, and is read again.
export const homeReadSignal = () => AbortSignal.timeout(8000)
// A section's first read: marks how `read` ends (never rejects).
export function homeTrack(section: HomeSection, read: Promise<unknown>) {
  const mark = homeLoadMark(section)
  return read.then(() => mark(true), () => mark(false))
}
// GET `url` with the first-read deadline, hand its answer to `use`, mark the section.
export const homeRead = <T>(section: HomeSection, url: string, use: (v: T) => void) =>
  homeTrack(section, api<T>(url, undefined, homeReadSignal()).then(use))

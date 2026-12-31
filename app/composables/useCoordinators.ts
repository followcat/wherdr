// The coordinators (GET /api/pm/coordinators: Alfred's, then each
// project's), shared by the sidebar, the board and the conversation view,
// which shows its coordinator bar on their panes.
import { MAIN, sameAgent, type CoordinatorAgent, type CoordinatorView } from '#shared/pm/coordinator'
import type { AlfredProgram } from '#shared/pm/alfred'
import { projectCoordinatorName } from '#shared/pm/project'
import type { CoordinatorShow } from '#shared/pm/coordinatorActivity'
import type { Pane } from '#shared/types'
import { readKeys } from '#shared/pm/coordinatorOrder'
import { saveHomeSection } from '~/utils/offlineCache'
import { safeStorage } from '~/utils/safeStorage'
import { flag, syncedRef } from './useSyncedSettings'

export const coordinators = ref<CoordinatorView[]>([])
// The projects' own coordinators: Alfred (the main one) has its own row.
export const projectCoordinators = computed(() => coordinators.value.filter(c => !c.main))
// The Coordinators section's order, on every device.
export const coordinatorOrder = syncedRef<string[]>('coordinatorOrder', readKeys, v => (v.length ? JSON.stringify(v) : null), { deep: true })
// The section's Show choice, on this device.
export function readCoordinatorsShow(): CoordinatorShow {
  const v = safeStorage.get('coordinatorsShow')
  return v === 'active' || v === 'working' ? v : 'all'
}
export const coordinatorsShow = ref<CoordinatorShow>(import.meta.client ? readCoordinatorsShow() : 'all')
watch(coordinatorsShow, (v) => { if (v === 'all') safeStorage.remove('coordinatorsShow'); else safeStorage.set('coordinatorsShow', v) })
// A wake starts a stopped coordinator, which stops again after it (Settings › Projects); a project may choose otherwise (stopsWoken).
export const stopWokenCoordinators = syncedRef('stopWokenCoordinators', flag.read(false), flag.write)
// The removed ACT · IDL · HID toggles kept their state here: forgotten.
if (import.meta.client) { try { localStorage.removeItem('coordinatorGroups') } catch { /* storage unavailable */ } }
let loading: Promise<void> | null = null
// Kept conversations of another agent the user chose to resume: no warning
// any more, also after a reload (this browser only).
const RESUMED_KEY = 'wherdr.coordinatorsResumed'
const readResumed = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(RESUMED_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [] }
  catch { return [] }
}
export const resumedCoordinators = ref<string[]>(import.meta.client ? readResumed() : [])
export function resumeCoordinator(terminal: string) {
  resumedCoordinators.value = [...resumedCoordinators.value.filter(x => x !== terminal), terminal].slice(-20)
  try { localStorage.setItem(RESUMED_KEY, JSON.stringify(resumedCoordinators.value)) } catch {}
}

// Read once at least: until then a coordinator's pane shows its session title.
export const coordinatorsLoaded = ref(false)
let sent = 0
// fresh: the server changed since a read in flight was sent (a task left or joined Tasks to review):
// a new read, and only the newest one sent lands; an older answer arriving late is dropped.
export function loadCoordinators(fresh = false) {
  // A deadline: a read lost while the phone slept would otherwise hold
  // `loading`, and every later call would wait on it forever.
  // Each caller marks the home load with its own epoch (a retry joining a read in flight).
  if (!loading || fresh) {
    const n = ++sent
    const read: Promise<void> = api<CoordinatorView[]>('/api/pm/coordinators', undefined, homeReadSignal())
      .then((v) => {
        if (n !== sent) return
        const next = Array.isArray(v) ? v : []
        coordinators.value = next
        coordinatorsLoaded.value = true
        saveHomeSection('coordinators', next)
      })
      .finally(() => { if (loading === read) loading = null })
    loading = read
  }
  return homeTrack('coordinators', loading!)
}

// Alfred, wherdr's assistant (GET /api/alfred, with projects on or off): its
// name, the program the user chose (none before its first start), the one
// running, its conversation. No model of its own: each harness runs its default,
// read from that agent's settings (models; unset: left out).
export interface AlfredView { name: string, program?: AlfredProgram, ran?: AlfredProgram, terminal?: string, v2?: number, models?: Partial<Record<AlfredProgram, string>> } // v2: wherdr v2 projects not set up yet
export const alfred = ref<AlfredView | null>(null)
export function loadAlfred() {
  return homeRead<AlfredView>('alfred', '/api/alfred', (v) => { alfred.value = v; saveHomeSection('alfred', v) })
}
// The model Alfred runs (or would run) with this agent: the one its conversation
// shows while it runs on it, else that agent's default; none known: undefined.
export function alfredModel(program: string | undefined): string | undefined {
  if (!program) return undefined
  const live = alfredPane.value && alfred.value?.ran === program ? alfredPane.value.model?.label : undefined
  return live || alfred.value?.models?.[program as AlfredProgram]
}
export const alfredPane = computed(() => (alfred.value?.terminal ? herdrState.value?.panes.find(p => p.coreAddress === alfred.value!.terminal && !p.lostToRestart) : undefined))

// The coordinator a pane is, by its herdr-core address.
export const coordinatorOf = (p?: Pane | null) => (p?.coreAddress ? coordinators.value.find(c => c.terminal === p.coreAddress) : undefined)
// A coordinator's name, as the sidebar shows it (after its key badge): Alfred's
// current name for the main one, else the one the user gave it or its project's.
export const coordinatorName = (c: CoordinatorView) => (c.main ? alfred.value?.name || 'Alfred' : projectCoordinatorName(c))
// Alfred's own pane: its header shows its emblem.
export const isAlfredPane = (p?: Pane | null) => Boolean(p?.coreAddress && p.coreAddress === alfred.value?.terminal)
// A pane's project key badge, in its header: a project coordinator's key (its
// title then reads its name), or a task agent's task id (shown key, WD-5).
export function paneBadge(p?: Pane | null): { text: string, color?: string, coordinator?: true } | null {
  const c = coordinatorOf(p)
  if (c) return c.main ? null : { text: c.label ?? c.project, color: c.color, coordinator: true }
  const i = p?.task?.lastIndexOf('-') ?? -1
  if (!p?.task || i < 1) return null
  const pc = projectBadges.value.get(p.task.slice(0, i))
  return { text: `${pc?.label ?? p.task.slice(0, i)}${p.task.slice(i)}`, color: pc?.color }
}
// Each project's shown key and color, by its key: the coordinators', then their
// workspaces' members (no coordinator of their own).
const projectBadges = computed(() => new Map<string, { label?: string, color?: CoordinatorView['color'], member?: true }>(projectCoordinators.value.flatMap(c => [
  [c.project, { label: c.label, color: c.color }] as const,
  ...(c.workspace?.members ?? []).map(m => [m.key, { label: m.label, color: m.color, member: true as const }] as const),
])))
// A project's badge by any key it shows (its stored or shown key), or undefined.
export function projectBadgeOf(key: string) {
  for (const [k, v] of projectBadges.value) if (k === key || v.label === key) return v
  return undefined
}
// Is a badge's text (WD, WD-5) a workspace member's key or task id? Its badge has a dashed border.
export const isMemberBadge = (text?: string) => Boolean(text && projectBadgeOf(text.replace(/-\d+$/, ''))?.member)
// A coordinator's pane (Alfred's included, projects on or off) is titled by its name; '' for any other pane.
export function paneCoordinatorName(p?: Pane | null) {
  if (p?.coreAddress && p.coreAddress === alfred.value?.terminal) return alfred.value.name || 'Alfred'
  const c = coordinatorOf(p)
  return c ? coordinatorName(c) : ''
}
// The coordinator (its project key, MAIN for Alfred) running in this
// herdr-core terminal, if any, and its name as the sidebar shows it.
export function coordinatorAtAddress(address?: string | null): { project: string, name: string } | undefined {
  if (!address) return undefined
  if (address === alfred.value?.terminal) return { project: MAIN, name: alfred.value.name || 'Alfred' }
  const c = coordinators.value.find(x => x.terminal === address)
  return c ? { project: c.project, name: coordinatorName(c) } : undefined
}
// A coordinator's current name by its project key (MAIN: Alfred), '' when unknown.
export function coordinatorNameOf(project: string) {
  if (project === MAIN) return alfred.value?.name || coordinators.value.find(c => c.main)?.name || 'Alfred'
  const c = coordinators.value.find(x => x.project === project)
  return c ? coordinatorName(c) : ''
}
// A project's or workspace's coordinator: its board, its settings sheet (Project or
// Workspace settings) and its Autopilot tab with its On/Off. The sidebar row's menu
// and its conversation header's ⋯ menu both start with these.
export const coordinatorBoardPath = (project: string) => `/board?project=${encodeURIComponent(project)}`
const coordinatorSettingsPath = (project: string, tab: string) => `/settings?section=projects&project=${encodeURIComponent(project)}&tab=${tab}`
export function coordinatorPlaceItems(c: CoordinatorView): MenuItem[] {
  const pilot = !!c.autopilot?.on
  return [
    { label: t('Open the board'), icon: 'i-lucide-kanban', nav: true, run: () => navigateTo(coordinatorBoardPath(c.project)) },
    { label: c.workspace ? t('Workspace settings') : t('Project settings'), icon: 'i-lucide-settings-2', nav: true, run: () => navigateTo(coordinatorSettingsPath(c.project, 'general')) },
    { label: t('Autopilot'), icon: pilot ? 'i-lucide-check' : 'i-lucide-plane', desc: pilot ? t('On') : t('Off'), nav: true, run: () => navigateTo(coordinatorSettingsPath(c.project, 'autopilot')) },
  ]
}
// The same items for a pane that is a project's or workspace's coordinator, then a
// separator; none for Alfred or any other pane.
export function paneCoordinatorItems(p?: Pane | null): MenuItem[] {
  const c = coordinatorOf(p)
  return c && !c.main ? [...coordinatorPlaceItems(c), { kind: 'separator' }] : []
}
// The pane of a coordinator's kept conversation, while it runs: a shell kept
// across a herdr-core restart is none (its program is gone).
export const coordinatorPane = (c: CoordinatorView) => (c.terminal ? herdrState.value?.panes.find(p => p.coreAddress === c.terminal && !p.lostToRestart) : undefined)
// Its conversation stopped (its terminal ended, or herdr-core restarted and kept only a shell):
// it can be resumed. Unknown until herdr-core's panes are read live (ok), and
// while the offline copy shows: a running one would look stopped.
export const coordinatorStopped = (c: CoordinatorView) => !!c.terminal && !!c.ran && herdrState.value.ok && cachedAt.value === null && !coordinatorPane(c)

// Never started (or its record has no conversation to resume): the row offers Start.
export const coordinatorNotStarted = (c: CoordinatorView) => herdrState.value.ok && cachedAt.value === null && !coordinatorPane(c) && !coordinatorStopped(c)
// Why its last start from this browser failed, until the next one.
export const coordinatorStartErrors = ref<Record<string, string>>({})

// Its kept conversation runs with another agent than its default, and the user did not choose to resume it.
export const coordinatorMismatch = (c: CoordinatorView) => !!coordinatorPane(c) && !!c.ran && !sameAgent(c.ran, coordinatorAgent(c)) && !resumedCoordinators.value.includes(c.terminal!)

// A new conversation (its default agent, or the user's first that can run it,
// unless one is given), or its last one resumed, then its pane once herdr-core shows it.
export async function launchCoordinator(project: string, agent?: CoordinatorAgent | 'resume') {
  const c = coordinators.value.find(x => x.project === project)
  const how = agent === 'resume' ? { resume: true } : agent ?? (c ? coordinatorAgent(c) : undefined)
  const { [project]: _before, ...others } = coordinatorStartErrors.value
  coordinatorStartErrors.value = others
  let terminal: string
  try { ({ terminal } = await api<{ terminal: string }>('/api/pm/coordinator-start', { project, ...how })) }
  catch (e) {
    coordinatorStartErrors.value = { ...coordinatorStartErrors.value, [project]: (e as Error).message }
    // A workspace just added: its row must show, with the failure.
    await loadCoordinators().catch(() => {})
    throw e
  }
  await loadCoordinators()
  for (let i = 0; i < 40; i++) {
    const p = herdrState.value?.panes.find(x => x.coreAddress === terminal)
    if (p) return p
    await new Promise(r => setTimeout(r, 250))
  }
  return undefined
}

// Hands a request to Alfred: its conversation (started with its agent, else
// the first offered one), the request sent, then opened. The setup window and
// Home's empty state ask it to set up projects this way.
export const ALFRED_V2_PROMPT = 'Set up my wherdr v2 projects with me.'
export const ALFRED_SETUP_PROMPT = 'Help me set up project management in wherdr, one question at a time: turn it on, add a project and start its coordinator, which then sets up how I work with me.'
export async function askAlfred(text: string) {
  const stay = whileHere()
  await loadAlfred()
  const program = alfred.value?.program ?? offerCoordinators(appConfig.value.kinds)[0]
  const pane = alfredPane.value ?? (program ? await launchCoordinator(MAIN, { program }) : undefined)
  if (!pane) throw new Error('Alfred could not start: check Settings › Agents.')
  await sendMessage(pane, pane.id, text)
  await stay(() => navigateTo(panePath(pane.id)))
}

// The setup window's last step: the project's coordinator, started with the
// agent and model picked (kept as its default), then its conversation. Its
// first start on a project with no workflow proposes one (startCoordinator).
export async function meetCoordinator(project: string, agent?: CoordinatorAgent) {
  const stay = whileHere()
  const c = coordinators.value.find(x => x.project === project)
  let pane = c ? coordinatorPane(c) : undefined
  if (!pane) {
    if (agent) await api('/api/pm/coordinator-agent', { project, ...agent })
    pane = await launchCoordinator(project, agent)
    if (!pane) throw new Error('The coordinator could not start: check Settings › Agents.')
  }
  await stay(() => navigateTo(panePath(pane.id)))
}

// One tap: its conversation while it runs, else a new one with its default agent.
// draft: a first message offered in its field, unless the user already wrote one.
export async function openCoordinator(c: CoordinatorView, draft?: string) {
  const stay = whileHere()
  const p = coordinatorPane(c) ?? await launchCoordinator(c.project, coordinatorAgent(c))
  if (!p) return
  const d = draft ? useDraft(p.id) : null
  if (d && !d.text.trim()) d.text = draft!
  await stay(() => navigateTo(panePath(p.id)))
}

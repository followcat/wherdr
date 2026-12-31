<script setup lang="ts">
// Agent list, grouped by state; sidebar on a computer. Top to bottom: header
// buttons, the machine bar (hidden with a single tab), counters, quotas, the
// coordinators, the tasks to handle, then every agent of the machines shown,
// grouped by state (no section per machine; with several machines each card
// names its machine).
// A machine's actions live in its bar tab's menu (right click, long press);
// without a bar, in the machine chips (several machines) or the header "…"
// (a single machine: only what Settings and New do not already offer).
// One row per agent terminal (individualAgentRows), as in v2.5; rows without
// a status (plain shells) list as Ready.
import type { MachineInfo, Pane } from '#shared/types'
import { type ReadySort, type Row, type RowGroup, createRowReuse, paneGroup, readyLists, rowGroup, sortReady, spaceRows, urgency } from '#shared/spaces'
import { claudeApiShown, machineQuotaRows, quotaBlocks, quotaRows, tabQuotaRows } from '~/utils/quotas'
import { LIST_DEFAULT, LIST_MAX, LIST_MIN, LIST_RAIL, clampListWidth, listWidthCss, readListCollapsed, readListWidth, readStudioCollapsed, saveListCollapsed, saveListWidth, saveStudioCollapsed } from '~/utils/sideWidth'
import { headerFold } from '~/utils/headerFold'
import { sessionSwitcherHeaderWidth, waitingOutsideSession } from '~/utils/sessionTabs'
import { hasHeaderActions, registerHeaderActionsSlot } from '~/utils/headerActions'
import { quietPeriodEnd } from '~/utils/quietPeriodEnd'
import { onceEvery } from '~/utils/onceEvery'
import { listMode } from '~/utils/layoutMode'
import { byProject, stateMachines } from '~/utils/homeGrouping'
import { orderKeys } from '#shared/pm/coordinatorOrder'
import { BAR_ALL, barMachineSelection, machineCodes } from '~/utils/machineBar'
import { type CountGroup, countsTotal, projectFocusKeys, tabCounts, taskProject } from '~/utils/projectTabs'
import type { TabEntry } from '~/components/HomeTabRow.vue'
import { individualAgentRows, individualAgentTitle, isIndividualAgentRow } from '~/utils/homeAgentRows'
import type { LocationQuery } from 'vue-router'
import { createStudioRowReuse, isStudioGroup, studioGroupRows, studioRowGroup, withoutBacklotDaemons, type StudioHomeRow } from '~/utils/studioGroups'
import { BOARD_PATH } from '~/utils/boardEntry'
import { groupTaskAgents } from '~/utils/taskAgentRow'
import { studioQuery } from '#shared/appLinks'
import { panePath } from '~/composables/useWorkspaces'
import { createBacklotHostAdapter } from '~/backlot/adapter'
import { createBacklotReqQueue } from '~/backlot/reqQueue'
import { createBacklotStore } from '~/backlot/state'
import { BACKLOT_RUNTIME_KEY, type BacklotRuntime } from '~/backlot/studioSheetContext'
import BacklotStudioSheet from '~/backlot/BacklotStudioSheet.vue'
import { subscribeDocEvents } from '~/composables/useHerdr'
import { flag, syncedRef } from '~/composables/useSyncedSettings'
import { sessionKeyForName } from '~/utils/sessionTabs'
import { FIRST_LAUNCH_URL, coreNoticeHint } from '~/utils/coreNotice'
const emit = defineEmits<{ search: [] }>()
onMounted(loadUpdate)
const homeRoute = useRoute()
// On the home page there is no agent to show: the list opens there.
const atHome = () => homeRoute.path === '/' || homeRoute.path === ''
// On the phone the list stays mounted (v-show in app.vue) under an agent's
// page: its quota poller waits while it is hidden and reads once when it
// shows again.
const homeShown = computed(() => desk.value || atHome())

const everOpen = ref(false)
watch(eventsOpen, (v) => { if (v) everOpen.value = true })

// Hidden under a conversation on the phone, the list keeps the state it last
// showed instead of re-rendering on every push, and catches up when it shows.
// wherdr's own splits go with it (the cards' mini-maps).
let shownState = { ...herdrState.value, splits: tabSplits.value }
const st = computed(() => (homeShown.value ? (shownState = { ...herdrState.value, splits: tabSplits.value }) : shownState))
const coreHint = computed(() => coreNoticeHint(st.value.errorKind))
const agents = computed(() => withoutBacklotDaemons(st.value.panes))
const homeState = computed(() => ({ ...st.value, panes: agents.value }))
// Home's first reads, sent as soon as the list shows, not once herdr-core's state
// is in: the sections, which render only then, use them (homeReadFresh).
const HOME_READS = { quotas: reloadQuotas, alfred: loadAlfred, coordinators: () => loadCoordinators(), handle: readHandle, agents: loadTaskAgents }
function readHomeSections(sections: (keyof typeof HOME_READS)[]) {
  for (const k of sections) { noteHomeRead(k); void HOME_READS[k]() }
}
// Mounted only while the list is shown: mounting again reads at once (Alfred, the
// coordinators and the tasks to review only until in: their sections then poll).
const HomePollers = defineComponent({
  name: 'HomePollers',
  setup() {
    useQuotaLoader()
    useTaskAgentsLoader()
    const early = ['alfred', 'coordinators', 'handle'] as const
    onMounted(() => { if (!locked.value) readHomeSections(early.filter(k => homeFirstLoad[k] !== 'ok')) })
    // Unlocked: the sections mount again with the next state, so their reads start now,
    // those in before the lock included, with whatever else never loaded.
    watch(locked, (on) => { if (!on) readHomeSections([...new Set([...early, ...resetHomeLoad()])]) })
    return () => null
  },
})
// Ended timed mutes are dropped from the notification exceptions.
useNotificationRekey()
// Counters follow the selected machine or group; unreachable machines stay out.
const baseOfPane = (p: Pane) => { const m = machineInfo(p.machine); return m ? m.baseKey ?? m.key : p.machine || '' }
// First load (WHR-329, useHomeLoad): skeletons until every section's first read
// has ended, then the whole list in one paint; never back to skeletons after. A
// short load shows none (useDelayedFlag); herdr-core down shows its notice. A
// failed read, or one pending past the deadline, opens the list too, with an
// error naming that section and Try again above it (WHR-783).
// The state and sections kept on this device open the gate too, when no section
// is missing (WHR-1013); without them, that state shows alone only while the
// network is down, without opening the gate.
watch(savedHome, v => (v ? showSavedSections(v.sections, v.quotas) : forgetSavedSections()), { immediate: true, flush: 'sync' })
const homeLate = ref(false)
let homeDeadline: ReturnType<typeof setTimeout> | undefined
const armHomeDeadline = () => { clearTimeout(homeDeadline); homeLate.value = false; homeDeadline = setTimeout(() => { homeLate.value = true }, HOME_LOAD_DEADLINE) }
// Counted from when the sections can show: herdr-core in, the list shown (its pollers mounted).
watch([() => st.value.ok, homeShown], ([ok, shown]) => { if (ok && shown && !homeListReady.value) armHomeDeadline() }, { immediate: true })
onBeforeUnmount(() => clearTimeout(homeDeadline))
const listShown = computed(() => homeListReady.value || (offlineView.value && netDown.value))
// Only with the live link up: a read failed while the network was still down
// (a reloaded page, the state kept offline) keeps the skeletons, not the error.
// Shown while a section never loaded; its next successful read (a poll, a wake) clears it.
// Nor while the last known list shows under "Connecting…".
const homeLoadError = computed(() => linkShown.value && st.value.ok && !(homeFromDevice.value && connecting.value) && !homeSectionsLoaded() && (homeLoadEnded() || homeLate.value))
watchEffect(() => { if (!homeListReady.value && st.value.ok && (homeFromDevice.value || (!offlineView.value && (homeSectionsLoaded() || homeLoadError.value)))) homeListReady.value = true })
function retryHomeLoad(failedOnly = false) {
  const again = resetHomeLoad(failedOnly)
  armHomeDeadline()
  readHomeSections(again)
}
// Every section not in yet (failed, or still pending: a read sent offline may
// fail only later) reads again when the live link comes up and on every wake
// (visible, pageshow, online, focus): no Try again and no wait for the next
// poll once the network is back.
// A link up at its first try proves the network was there: reads still on their way are left to end.
// Over the list kept on this device linkShown is already up: the socket itself counts.
watch([linkShown, socketWake, () => homeFromDevice.value && eventsOpen.value], ([up, wake], [, lastWake]) => {
  if (up && homeShown.value && !homeSectionsLoaded()) retryHomeLoad(wake === lastWake && linkFirstTry())
})
const homeSkeleton = useDelayedFlag(computed(() => !listShown.value && !homeLoadError.value && !(linkShown.value && !st.value.ok && !!st.value.error)))
const counts = computed(() => tabCounts(...counted(projectFocus.value), machineBarSelection.value))

// Coming back: the last known state shows while the live one is awaited, with the
// same "Connecting…" as the other views (ConnectingTag), once it lasts.
const connectingShown = useDelayedFlag(connecting, CONNECTING_TAG_MS)
const conn = computed(() => {
  if (offlineView.value) return { ok: false, text: t('offline'), idle: false }
  if (connectingShown.value || (connecting.value && !linkShown.value)) return { ok: false, text: t('Connecting…'), idle: true }
  if (!linkShown.value) return { ok: false, text: everOpen.value ? t('offline — reconnecting…') : t('connecting…'), idle: !everOpen.value }
  if (!st.value.ok) return { ok: false, text: t('herdr-core unavailable'), idle: false }
  return { ok: true, text: 'wherdr v3', idle: false }
})

// "Dashboard"-style counters: always all three, zeros dimmed. Rows without a
// status (plain shells) count and list as Ready, as in v2.5.
const stats = computed(() => ([
  ['blocked', counts.value.blocked, t('your turn')],
  ['working', counts.value.working, t('working')],
  ['done', counts.value.ready, t('ready')],
] as [string, number, string][]).map(([s, n, label]) => ({ s, n, label })))

// Herdr's order stays that of each repository list. The Ready group may
// show unread before read, and be sorted differently (readySort).
const homeRowGroup = (r: StudioHomeRow): RowGroup => isStudioGroup(r) ? studioRowGroup(r) : rowGroup(r)
function groupsOf(list: StudioHomeRow[], rawGroup = homeRowGroup) {
  const group = (r: StudioHomeRow) => { const g = rawGroup(r); return g === 'unknown' ? 'ready' : g }
  return ([
    { key: 'blocked', title: t('Your turn'), list: list.filter(r => group(r) === 'blocked') },
    { key: 'working', title: t('Working'), list: list.filter(r => group(r) === 'working') },
    { key: 'ready', title: tl('Ready', 'Prêts'), list: list.filter(r => group(r) === 'ready') },
  ] as const).filter(g => g.list.length).map(g => ({ ...g, lists: g.key === 'ready' ? readyLists(g.list, autoReorderReady.value).map(l => sortReady(l, readySort.value, rowTitle)) : [g.list] }))
}
const rowTitle = (r: StudioHomeRow) => isStudioGroup(r) ? r.title : isIndividualAgentRow(r) ? paneTaskTitle(r.lead) || individualAgentTitle(r.lead) : r.kind === 'space' && r.tabs.length > 1 ? spaceTitle(r.lead, st.value.workspaces.find(w => w.id === r.lead.workspace)) : homeTitle(r.lead, st.value.workspaces.find(w => w.id === r.lead.workspace))
// Same row object for a card whose row did not change: it does not re-render.
const reuseRows = createRowReuse()
// Coordinators (Alfred and each project's) have their own rows above the list.
const coordinatorAddresses = computed(() => new Set([alfred.value?.terminal, ...coordinators.value.map(c => c.terminal)].filter((a): a is string => !!a)))
const isCoordinatorPane = (p: Pane) => !!p.coreAddress && coordinatorAddresses.value.has(p.coreAddress)
const standaloneRows = (rows: Row[]) => reuseRows(individualAgentRows(rows, coordinatorAddresses.value))
const reuseStudioRows = createStudioRowReuse()
const studioRows = (rows: Row[]) => reuseStudioRows(studioGroupRows(standaloneRows(rows), machines.value))
// Collapse of studio groups is per device; a waiting group is forced open and
// the saved choice is left untouched until it is answered.
const collapsedStudios = ref<Set<string>>(new Set(readStudioCollapsed()))
const studioOpen = (group: Extract<StudioHomeRow, { kind: 'studio' }>) => group.waitingCount > 0 || !collapsedStudios.value.has(group.key)
function toggleStudio(group: Extract<StudioHomeRow, { kind: 'studio' }>) {
  if (group.waitingCount > 0) return
  const next = new Set(collapsedStudios.value)
  if (next.has(group.key)) next.delete(group.key)
  else next.add(group.key)
  collapsedStudios.value = next
  saveStudioCollapsed([...next])
}
const studioMachineLabel = (group: Extract<StudioHomeRow, { kind: 'studio' }>) => machineName(group.machineKey) || (group.machineKey === '' ? hostLabel.value : '') || group.machineLabel

const homeRouter = useRouter()
const injectedBacklot = inject(BACKLOT_RUNTIME_KEY, null)
let fallbackStop: (() => void) | null = null
const backlot: BacklotRuntime = injectedBacklot ?? (() => {
  const enabled = syncedRef('backlotEnabled', flag.read(true), flag.write)
  const adapter = createBacklotHostAdapter({
    getState: () => ({ allSessions: allSessionsState.value, active: herdrState.value }),
    subscribeAgents: cb => watch(() => [allSessionsState.value, herdrState.value], () => {
      cb(adapter.agents(), adapter.machines())
    }),
    openPane: async (agentId: string) => {
      backlot.store.closeStudioSheet()
      await nextTick()
      const failure = await homeRouter.push(panePath(agentId))
      return !failure
    },
    onDoc: subscribeDocEvents,
  })
  const store = createBacklotStore(adapter, { enabled })
  const queue = createBacklotReqQueue(adapter)
  fallbackStop = () => { store.stop() }
  return { adapter, store, queue }
})()
if (!injectedBacklot) {
  provide(BACKLOT_RUNTIME_KEY, backlot)
  onMounted(() => { void backlot.store.start() })
  onBeforeUnmount(() => fallbackStop?.())
}

const STUDIO_QUERY_KEYS = new Set(['studio', 'studioMachine', 'studioSession'])
const queryText = (v: unknown) => typeof v === 'string' ? v : ''
const linkedStudio = computed(() => ({
  studio: queryText(homeRoute.query.studio),
  machine: queryText(homeRoute.query.studioMachine),
  session: queryText(homeRoute.query.studioSession),
}))
const withoutStudioQuery = (): LocationQuery => Object.fromEntries(Object.entries(homeRoute.query).filter(([k]) => !STUDIO_QUERY_KEYS.has(k)))

function openStudioRow(group: Extract<StudioHomeRow, { kind: 'studio' }>) {
  if (group.studioId === 'hollywood') {
    backlot.store.openCallSheet('Cards')
    return
  }
  const sessionState = allSessionsState.value?.sessions?.length ? allSessionsState.value : herdrState.value
  const session = sessionKeyForName(sessionState, group.session)
  backlot.store.openStudioSheet({ machine: group.machineKey, session, studioId: group.studioId })
  const query: LocationQuery = { ...withoutStudioQuery(), ...studioQuery({ studio: group.studioId, machine: group.machineKey, session }) }
  const target = { path: desk.value ? homeRoute.path : '/', query }
  if (homeRouter.resolve(target).fullPath !== homeRoute.fullPath) void homeRouter.push(target)
}

function clearStudioLink() {
  if (homeRoute.query.studio === undefined) return
  const target = { path: homeRoute.path, query: withoutStudioQuery() }
  const before = homeRouter.resolve(target)
  if (history.state?.back === before.fullPath) void homeRouter.back()
  else void homeRouter.replace(target)
}

watch(
  () => [linkedStudio.value.studio, linkedStudio.value.machine, linkedStudio.value.session, homeRoute.path, desk.value] as const,
  ([studio, machine, session, path, isDesk], prev) => {
    if (!studio) {
      if (prev !== undefined && (Boolean(prev[0]) || prev[3] !== path) && backlot.store.studioSheetTarget.value) {
        backlot.store.closeStudioSheet()
      }
      return
    }
    if (path !== '/' && !isDesk) return
    const current = backlot.store.studioSheetTarget.value
    if (current && current.studioId === studio && current.machine === machine && (current.session ?? '') === session) return
    backlot.store.openStudioSheet({ studioId: studio, machine, session })
  },
  { immediate: true },
)
const rowCountInSection = (row: StudioHomeRow) => isStudioGroup(row) ? row.panes.length : 1
// Sort menu of the Ready group; sorted other than in the default order, the
// list can no longer be reordered manually.
const READY_SORT_LABELS: Record<ReadySort, [string, string]> = {
  herdr: ['Default order', 'i-lucide-grip-vertical'], recent: ['Recent activity', 'i-lucide-clock'], name: ['Name', 'i-lucide-arrow-down-a-z'],
}
const readySortItems = computed(() => [[
  { type: 'label' as const, label: t('Sort ready') },
  ...(Object.keys(READY_SORT_LABELS) as ReadySort[]).map(s => ({
    label: t(READY_SORT_LABELS[s][0]), icon: READY_SORT_LABELS[s][1], type: 'checkbox' as const,
    checked: readySort.value === s, onUpdateChecked: () => { readySort.value = s },
  })),
]])
// Rows of a machine: the state groups of its agents and shells, in Herdr's order.
const topQuotas = computed(() => (showQuotas.value ? quotaRows(homeQuotas.value, hiddenAgents.value) : []))
// Claude on API billing (no quota): a label instead of gauges.
const topApi = computed(() => showQuotas.value && claudeApiShown(homeQuotas.value, null, hiddenAgents.value))
const machineApi = (key: string) => showQuotas.value && claudeApiShown(homeQuotas.value, key, hiddenAgents.value)

// ------------------------------------------------------------ machines
const STATE_LABEL: Record<MachineInfo['status'], string> = { online: 'online', connecting: 'reconnecting…', offline: 'offline' }
// The list merges the online machines the bar selects. The bar's selected base
// keys also cover named sessions; iterating them preserves the selected group order.
const stateShown = computed(() => stateMachines(machines.value.length ? machines.value : [soloMachine.value], machineBarSelection.value))
// Each online machine's own quotas (a Claude account specific to it). No chip
// for them: the New sheet picks the machine, Settings › Machines the rest.
// Offline or reconnecting machines keep their state, last known agent count
// and Reconnect on one line at the bottom.
const onlineMachines = computed(() => stateShown.value.online.map(m => ({
  m, name: machineName(m.key) || m.label || t('This machine'),
  quotas: showQuotas.value ? machineQuotaRows(homeQuotas.value, baseKeyOf(m), hiddenAgents.value) : [],
  api: machineApi(baseKeyOf(m)),
})))
const stateAway = computed(() => stateShown.value.away.map(m => ({
  m, name: machineName(m.key) || m.label || t('This machine'), state: t(STATE_LABEL[m.status]),
  known: agents.value.filter(p => (p.machine || '') === m.key && !isCoordinatorPane(p)).length,
})))
// A machine label on each card only when the list mixes several machines.
const mixed = computed(() => stateShown.value.online.length > 1)
// A task's agent on an offline machine keeps its card, marked offline (AgentCard).
const stateCards = computed(() => [...stateShown.value.online, ...stateShown.value.away].flatMap(m =>
  studioRows(spaceRows(homeState.value, m.key)).filter(row => (m.status === 'online' || (isIndividualAgentRow(row) && !!taskAgentOf(row.lead))) && (!projectFocus.value || projectInFocus(rowProject(row))))
    .map(row => ({ row, machine: mixed.value ? machineName(m.key) || m.label : undefined }))))
// Agents of the same task share one row, in the group of the most urgent one.
const stateEntries = computed(() => groupTaskAgents(stateCards.value, c => (isIndividualAgentRow(c.row) ? taskAgentOf(c.row.lead)?.task : undefined), c => urgency(c.row.lead)))
const stateCardByKey = computed(() => new Map(stateEntries.value.map(e => [e.lead.row.key, {
  machine: e.lead.machine,
  agents: e.agents.length > 1 ? e.agents.map(c => ({ pane: c.row.lead, machine: c.machine })) : undefined,
}])))
const stateGroups = computed(() => groupsOf(stateEntries.value.map(e => e.lead.row)))
// Group by (this device): the Agents section's sub-groups, one per state, or one per project (the
// coordinators' order, a workspace's members under it; agents of no task last), its states inside.
const homeProjects = computed(() => {
  const by = new Map(projectCoordinators.value.map(c => [c.project, c]))
  return orderKeys([...by.keys()], coordinatorOrder.value).flatMap(k => [{ ...by.get(k)!, key: k }, ...(by.get(k)!.workspace?.members ?? [])])
    .map(p => ({ key: p.key, name: p.name, label: p.label ?? p.key, color: p.color }))
})
const homeSubgroups = computed(() => homeGroupBy.value === 'status'
  ? stateGroups.value.map(g => ({ key: g.key as string, kind: g.key as string, title: g.title, badge: undefined, count: g.list.length, parts: [g] }))
  : byProject(stateEntries.value.map(e => e.lead.row), rowProject, homeProjects.value.map(p => p.key)).map(({ project, rows }) => {
      const p = homeProjects.value.find(x => x.key === project)
      return {
        key: `project:${project ?? ''}`, kind: 'project', title: p?.name ?? project ?? tl('No project'), badge: p && { text: p.label, color: p.color }, count: rows.length,
        parts: groupsOf(rows),
      }
    }))
// The square of a status heading: Ready is hollow, like a Ready agent's (docs/design.md).
const headingState = (key: string) => (key === 'ready' ? 'idle' : key)
const GROUP_BY: Record<HomeGroupBy, string> = { status: tl('Status'), project: tl('Project & status') }
const groupByItems = computed(() => (Object.keys(GROUP_BY) as HomeGroupBy[]).map(g => ({
  label: GROUP_BY[g], type: 'checkbox' as const, checked: homeGroupBy.value === g, onUpdateChecked: () => { homeGroupBy.value = g },
})))
// Machine bar: "All", then each machine (a named session counts as its machine),
// with its state and the number of agents the list counts.
// A tab counts what it lists (the same helper as the counters): the rows of
// the list, not the terminals, and its running coordinators.
const countGroup = (g: RowGroup): CountGroup => (g === 'unknown' ? 'ready' : g)
// A task agent's row belongs to its task's project (project tabs); any other row to none.
const rowProject = (r: StudioHomeRow) => (isIndividualAgentRow(r) ? taskProject(taskAgentOf(r.lead)?.task) : undefined)
// Every row the list could show; tabCounts keeps an offline machine's task agents and groups a task's agents per tab.
const countedRows = computed(() => standaloneRows(spaceRows(homeState.value)).map(r => ({
  base: baseOfPane(r.lead), group: countGroup(rowGroup(r)), project: rowProject(r),
  task: isIndividualAgentRow(r) ? taskAgentOf(r.lead)?.task : undefined, urgency: urgency(r.lead), offline: paneStale(r.lead),
})))
const countedCoordinators = computed(() => [
  ...(alfredPane.value && !paneStale(alfredPane.value) ? [{ tabMachines: null, group: countGroup(paneGroup(alfredPane.value)), project: undefined }] : []),
  ...projectCoordinators.value.flatMap((c) => {
    const p = coordinatorPane(c)
    return p && !paneStale(p)
      ? [{ tabMachines: projectTabPlaces.value.get(c.project) ?? null, group: c.proposal ? 'blocked' as const : countGroup(paneGroup(p)), project: c.project as string | undefined }]
      : []
  }),
])
// What a tab counts, focused on some projects' keys (null: everything).
const counted = (keys: Set<string> | null) => {
  const only = <T extends { project?: string }>(list: T[]) => (keys ? list.filter(x => !!x.project && keys.has(x.project)) : list)
  return [only(countedRows.value), only(countedCoordinators.value)] as const
}
// A machine's tab shows its initials when its name would be cut; every known machine counts, shown or not,
// so that a code stays the same when a tab is hidden or a machine goes offline.
// Herdr's state may list no machine: then it is the one shown in the session row.
const barCodes = computed(() => machineCodes(machineBaseKeys.value.length
  ? machineBaseKeys.value.map(id => ({ id, name: barItemLabel(id) }))
  : [{ id: soloMachine.value.key, name: soloMachine.value.label }]))
// Machine tabs: with a project picked, they count its work and dim where it has none.
const barEntries = computed<TabEntry[]>(() => machineBarShown.value.map((id) => {
  const n = countsTotal(tabCounts(...counted(projectFocus.value), barMachineSelection(id, machineGroups.value)))
  const none = !!projectFocus.value && id !== BAR_ALL && !n
  if (id === BAR_ALL) return { id, label: t('All'), status: null, title: undefined, n, group: false }
  const group = machineGroups.value.find(g => g.id === id)
  if (group) return { id, label: group.name, status: null, title: group.name, n, group: true, none }
  // A single machine Herdr's state does not list: the one shown in the session row.
  const listed = machines.value.filter(m => baseKeyOf(m) === id)
  const mine = listed.length ? listed : id === soloMachine.value.key ? [soloMachine.value] : []
  const status: MachineInfo['status'] = mine.some(m => m.status === 'online') ? 'online' : mine.some(m => m.status === 'connecting') ? 'connecting' : 'offline'
  const label = (listed.length ? machineName(listed[0]!.key) : mine[0]?.label) || id || t('This machine')
  const state = t(STATE_LABEL[status])
  return { id, label, code: barCodes.value.get(id), status, title: `${label} · ${state}`, aria: `${label}, ${state}, ${n}`, n, group: false, none }
}))
// Project tabs (useProjectBar.ts), above the coordinators: each counts its work on the machine tab.
const projectEntries = computed<TabEntry[]>(() => projectBarShown.value.map((id) => {
  const n = countsTotal(tabCounts(...counted(projectFocusKeys(id, projectGroupsOnRow.value, projectCoordinators.value)), machineBarSelection.value))
  if (id === BAR_ALL) return { id, label: t('All'), status: null, n, group: false }
  const group = projectGroups.value.find(g => g.id === id)
  const c = projectCoordinators.value.find(x => x.project === id)
  const label = group?.name ?? c?.name ?? id
  return { id, label, title: label, status: null, n, group: !!group, color: c?.color, badge: c ? c.label ?? c.project : undefined, workspace: !!c?.workspace, none: !n }
}))
// Each project tab reopens its last conversation, like the machine tabs (useMachineConversation.ts).
const switchProjectConversation = useProjectConversation()
function pickProject(id: string) {
  if (id === projectBarPick.value) homeScroll.value?.scrollTo({ top: 0 })
  haptic()
  projectBarSaved.value = id
  switchProjectConversation()
}
// The project picked has nothing on this machine tab: where it runs instead.
const projectHere = (id: string) => [...projectFocus.value ?? []].some(k => projectTabPlaces.value.has(k) && projectOnBarItem(k, id))
const focusEmpty = computed(() => !!projectFocus.value && machineBarPick.value !== BAR_ALL && !barEntries.value.find(b => b.id === machineBarPick.value)?.n && !projectHere(machineBarPick.value ?? BAR_ALL))
const focusPlaces = computed(() => barEntries.value.filter(b => b.id !== BAR_ALL && !b.group && (b.n || projectHere(b.id))))
const focusMessage = computed(() => {
  const name = projectEntries.value.find(p => p.id === projectBarPick.value)?.label, tab = barEntries.value.find(b => b.id === machineBarPick.value)?.label
  return [tl(`${name} has nothing on ${tab}.`), focusPlaces.value.length ? tl(`It runs on ${focusPlaces.value.map(b => b.label).join(', ')}.`) : ''].filter(Boolean).join(' ')
})
// The machine a bar item stands for (a named session counts as its machine):
// the base machine itself when Herdr lists it, else its first session.
function barMachine(id: string): MachineInfo | null {
  if (id === BAR_ALL || machineGroups.value.some(g => g.id === id)) return null
  const listed = machines.value.filter(m => baseKeyOf(m) === id)
  return listed.find(m => m.key === id) ?? listed[0] ?? (id === soloMachine.value.key ? soloMachine.value : null)
}
// Right click (computer) or long press (phone) on a tab (useHomeTabMenus.ts):
// a machine's own actions (those of its "…" menu) come first.
function barMenuItems(id: string): MenuItem[] {
  const m = barMachine(id)
  return homeTabMenu('machines', id, m ? machineMenuItems(m) : [])
}
const projectMenuItems = (id: string) => homeTabMenu('projects', id)
const tabGroupingOpen = computed({ get: () => !!tabGrouping.value, set: (v) => { if (!v) tabGrouping.value = null } })
// A single tab, or "All" and the only machine (the same list): no bar.
const barShown = computed(() => {
  const tabs = barEntries.value.filter(b => b.id !== BAR_ALL)
  return tabs.length > 1 || (tabs.length === 1 && barEntries.value.length > 1 && (machineBaseKeys.value.length > 1 || !barMachine(tabs[0]!.id)))
})
// One online machine: its own quotas join the shared ones at the top.
const oneMachine = computed(() => (onlineMachines.value.length === 1 ? onlineMachines.value[0]! : null))
const listQuotas = computed(() => (oneMachine.value ? tabQuotaRows(topQuotas.value, oneMachine.value.quotas) : topQuotas.value))
const listApi = computed(() => topApi.value || Boolean(oneMachine.value?.api))
// Several online machines: their quotas grouped by account.
const machineQuotaBlocks = computed(() => quotaBlocks(onlineMachines.value.map(c => ({ key: c.m.key, name: c.name, quotas: c.quotas, api: c.api }))))
const homeRoot = ref<HTMLElement | null>(null)
const homeScroll = ref<HTMLElement | null>(null)
// A swipe switches the tabs row right above where it starts: machines, or projects under their row.
// Each row slides only its region: everything under the machine row, or what is under the project row.
const swipeDirection = useHomeSwipe(homeRoot, [
  { testid: 'machine-bar', region: '.home-content', ids: () => barEntries.value.map(b => b.id), current: () => machineBarPick.value, commit: id => pickBar(id) },
  { testid: 'project-bar', region: '.project-panes', ids: () => projectEntries.value.map(b => b.id), current: () => projectBarPick.value, commit: pickProject },
])
function retireHomeContent(el: Element) {
  ;(el as HTMLElement).inert = true
  el.setAttribute('aria-hidden', 'true')
}
const switchMachineConversation = useMachineConversation()
function pickBar(id: string) {
  if (id === machineBarPick.value) homeScroll.value?.scrollTo({ top: 0 })
  haptic()
  pickMachineBar(id)
  switchMachineConversation()
}
const soloMachine = computed<MachineInfo>(() => machines.value[0] || {
  key: '', label: hostLabel.value || 'herdr', local: true, status: st.value.ok ? 'online' : 'offline',
  error: null, session: st.value.session || 'default',
})
const baseKeyOf = (m: MachineInfo) => m.baseKey ?? m.key
function machineMenuItems(m: MachineInfo): MenuItem[] {
  // Only what herdr-core can do from here; rename and forget live in Settings › Agents.
  const items: MenuItem[] = []
  if (m.status === 'online') {
    items.push({ label: tl('New agent here', 'Nouvel agent ici'), icon: 'i-lucide-plus', run: () => {
      haptic()
      newAgentMachine.value = m.key
      newAgentOpen.value = true
    } })
    items.push({ label: t('Keep awake'), desc: awakeLabel(awakeByMachine.value[baseKeyOf(m)]) || undefined, icon: 'i-lucide-sun', run: () => openAwake({ key: baseKeyOf(m), label: m.label }) })
  }
  else if (!m.local) {
    items.push({ label: t('Reconnect'), icon: 'i-lucide-plug', run: () => reconnect(m) })
  }
  items.push({
    label: tl('Machine settings', 'Réglages des machines'),
    desc: m.local ? undefined : tl('Rename, forget', 'Renommer, oublier'),
    icon: 'i-lucide-settings',
    run: () => navigateTo({ path: '/settings', query: { section: 'agents' } }),
  })
  // Claude quota set-up lives in Settings › Agents only.
  return items
}
async function reconnect(m: MachineInfo) {
  try { await api('/api/machine/connect', { key: baseKeyOf(m) }) }
  catch (err) { toast(t((err as Error).message)) }
}
// Quiet mode active: no line in the list, an entry in the header "…" menu when it
// shows and a mark in the collapsed rail. Both open the notification settings.
const quietLabel = computed(() => tl('Notifications silenced — open settings', 'Notifications en silence — ouvrir les réglages'))
const quietSettings = '/settings?section=notifications'
const quietHint = computed(() => {
  const cur = quietCurrent.value
  if (!cur) return ''
  const end = quietPeriodEnd(cur.quiet, quietNow.value)
  if (end.kind === 'manual') return tl('Notifications silenced', 'Notifications en silence')
  const time = fmtTime(end.at)
  if (end.kind === 'today') return tl(`Notifications silenced until ${time}`, `Notifications en silence jusqu’à ${time}`)
  if (end.kind === 'tomorrow') return tl(`Notifications silenced until tomorrow ${time}`, `Notifications en silence jusqu’à demain ${time}`)
  const day = new Date(end.at).toLocaleDateString(language, { weekday: 'short', day: 'numeric', month: 'short' })
  return tl(`Notifications silenced until ${day} ${time}`, `Notifications en silence jusqu’au ${day} ${time}`)
})
// Read only while the list shows (not under a conversation on the phone), at
// most once a minute when the page comes back or the list shows again.
const quietRead = onceEvery(60000)
const readQuiet = () => { if (homeShown.value && document.visibilityState === 'visible' && quietRead.take()) refreshQuiet() }
const onQuietVisible = () => readQuiet()
watch(homeShown, readQuiet)
onMounted(() => { if (homeShown.value) { quietRead.mark(); refreshQuiet() } document.addEventListener('visibilitychange', onQuietVisible) })
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onQuietVisible))
// Header buttons: when the list is too narrow, Search, then the Board
// move into a "…" menu; Settings always stays a button.
const titleRow = ref<HTMLElement | null>(null)
const titleRowWidth = ref(0)
// The plugin slot of the header: its populated width counts in the fold.
const headerActionsEl = ref<HTMLElement | null>(null)
const headerActionsWidth = ref(0)
let titleRowObserver: ResizeObserver | null = null
let headerActionsObserver: ResizeObserver | null = null
let unregisterHeaderActions: (() => void) | null = null
onMounted(() => {
  titleRowObserver = new ResizeObserver(([e]) => { titleRowWidth.value = e?.contentRect.width ?? 0 })
  if (titleRow.value) titleRowObserver.observe(titleRow.value)
  headerActionsObserver = new ResizeObserver(([e]) => {
    headerActionsWidth.value = hasHeaderActions(headerActionsEl.value) ? (e?.contentRect.width ?? 0) : 0
  })
  if (headerActionsEl.value) {
    headerActionsObserver.observe(headerActionsEl.value)
    unregisterHeaderActions = registerHeaderActionsSlot(headerActionsEl.value)
  }
})
onBeforeUnmount(() => {
  titleRowObserver?.disconnect()
  headerActionsObserver?.disconnect()
  unregisterHeaderActions?.()
})
// First to fold first.
const headerFoldable = ['search', 'board']
const sessionSwitcherWidth = computed(() => {
  if (sessionTabs.value.length <= 1) return 0
  const current = sessionTabs.value.find(tab => tab.key === sessionTabPick.value) ?? sessionTabs.value[0]
  if (!current) return 0
  return sessionSwitcherHeaderWidth(current.name, waitingOutsideSession(sessionTabs.value, current.key))
})
const headerFolded = computed(() => {
  if (!titleRowWidth.value) return new Set<string>()
  const total = headerFoldable.length + 1 + (desk.value ? 1 : 0)
  return new Set(headerFoldable.slice(0, headerFold(titleRowWidth.value, total, headerFoldable.length, headerActionsWidth.value, sessionSwitcherWidth.value)))
})
function headerMenuItems(): MenuItem[] {
  const f = headerFolded.value
  return [
    ...(f.has('search') ? [{ label: tl('Search'), icon: 'i-lucide-search', kbds: desk.value ? shortcutKbds('search-all') : undefined, run: openSearch }] : []),
    ...(quietCurrent.value ? [{ label: quietLabel.value, icon: 'i-lucide-bell-off', run: () => navigateTo(quietSettings) }] : []),
    ...(f.has('board') ? [{ label: tl('Board', 'Tableau'), icon: 'i-lucide-square-kanban', run: openBoard }] : []),
  ]
}
// Board: opens at once; the board itself goes on to Settings › Projects when
// project management is off or has no project (BoardView.vue).
function openBoard() { return navigateTo(BOARD_PATH) }
function newAgent() {
  haptic()
  newAgentOpen.value = true
}
function openSearch() { emit('search') }

// Sidebar width (computer): handle on its right edge
// (drag, keyboard arrows; double-click = default width), clamped,
// kept on the device. It sets --side, which the right-hand views follow.
// Collapsed, the list leaves a narrow column: show it, search, launch
// an agent and the state counters.
const listWidth = ref<number | null>(null)
const listDrag = ref(false)
const listCollapsed = ref(false)
// Tablet in portrait (slim): the list stays a narrow column; opened, it
// slides over the agent (drawer) and closes once a choice is made.
const drawerOpen = listDrawer
const mode = computed(() => listMode({ desk: desk.value, slim: slim.value, collapsed: listCollapsed.value, drawerOpen: drawerOpen.value }))
const rail = computed(() => mode.value === 'rail')
const drawer = computed(() => mode.value === 'drawer')
watch(mode, (m) => { listDocked.value = m === 'docked' }, { immediate: true })
watch(() => homeRoute.fullPath, () => { drawerOpen.value = slim.value && atHome() }, { immediate: true })
watch(slim, (v) => { drawerOpen.value = v && atHome() })
function onDrawerKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && drawer.value) { e.preventDefault(); setListCollapsed(true) }
}
// The agent already open: no route change, close on the tap itself.
function onDrawerPick(e: MouseEvent) {
  if (drawer.value && (e.target as Element | null)?.closest('.card')) drawerOpen.value = false
}
onMounted(() => {
  listWidth.value = readListWidth()
  listCollapsed.value = readListCollapsed()
  window.addEventListener('keydown', onDrawerKey)
})
onUnmounted(() => window.removeEventListener('keydown', onDrawerKey))
watch([listWidth, rail, slim], ([w, r, narrow]) => {
  const root = document.documentElement.style
  if (r || narrow) root.setProperty('--side', `${LIST_RAIL}px`)
  else if (w === null) root.removeProperty('--side')
  else root.setProperty('--side', listWidthCss(w))
}, { immediate: import.meta.client })
// The original button disappears with its column: the focus goes to the opposite one.
function setListCollapsed(collapsed: boolean) {
  if (slim.value) drawerOpen.value = !collapsed
  else {
    listCollapsed.value = collapsed
    saveListCollapsed(collapsed)
  }
  nextTick(() => document.querySelector<HTMLElement>(`#home ${collapsed ? '.home-rail' : '.home-top'} .rail-toggle`)?.focus())
}
function listNow() { return document.getElementById('home')?.getBoundingClientRect().width || LIST_DEFAULT }
function onListGrab(e: PointerEvent) {
  if (e.button !== 0) return
  const handle = e.currentTarget as HTMLElement
  e.preventDefault()
  const x0 = e.clientX
  const w0 = listNow()
  handle.setPointerCapture(e.pointerId)
  listDrag.value = true
  const move = (ev: PointerEvent) => { listWidth.value = clampListWidth(w0 + ev.clientX - x0, window.innerWidth) }
  const up = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', up)
    handle.removeEventListener('pointercancel', up)
    listDrag.value = false
    saveListWidth(listWidth.value)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', up)
  handle.addEventListener('pointercancel', up)
}
function onListKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 64 : 16
  const d = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
  if (e.key === 'Home' || e.key === 'Enter') { e.preventDefault(); return resetListWidth() }
  if (!d) return
  e.preventDefault()
  listWidth.value = clampListWidth(listNow() + d, window.innerWidth)
  saveListWidth(listWidth.value)
}
function resetListWidth() {
  listWidth.value = null
  saveListWidth(null)
}
</script>

<template>
  <section ref="homeRoot" id="home" data-wherdr="home-list" class="view" :class="{ resizing: listDrag, rail, drawer }" @click.capture="onDrawerPick">
    <HomePollers v-if="homeShown" />
    <!-- Collapsed list (computer): narrow column, the rest of the list is hidden. -->
    <nav v-if="rail" class="home-rail" :aria-label="t('Agents')">
      <AppLogo class="home-logo" :class="conn.idle ? '' : conn.ok ? 'ok' : 'bad'" :title="conn.text" />
      <UTooltip :text="t('Show list')" :content="{ side: 'right' }">
        <UButton icon="i-lucide-panel-left-open" color="neutral" variant="ghost" size="lg" class="icon-btn rail-toggle" :aria-label="t('Show list')" aria-expanded="false" aria-controls="home" @click="setListCollapsed(false)" />
      </UTooltip>
      <UTooltip :text="tl('Search conversations, tasks, settings and actions')" :kbds="shortcutKbds('search-all')" :content="{ side: 'right' }">
        <UButton icon="i-lucide-search" color="neutral" variant="ghost" size="lg" class="icon-btn" :aria-label="tl('Search conversations, tasks, settings and actions')" @click="openSearch" />
      </UTooltip>
      <UTooltip :text="t('New')" :kbds="shortcutKbds('new-space')" :content="{ side: 'right' }">
        <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="lg" class="icon-btn" :aria-label="t('New')" :disabled="!liveNow" @click="newAgent" />
      </UTooltip>
      <UTooltip :text="tl('Board', 'Tableau')" :content="{ side: 'right' }">
        <UButton icon="i-lucide-square-kanban" color="neutral" variant="ghost" size="lg" class="icon-btn" :aria-label="tl('Board', 'Tableau')" @click="openBoard" />
      </UTooltip>
      <UTooltip :text="t('Settings')" :kbds="shortcutKbds('settings')" :content="{ side: 'right' }">
        <UButton icon="i-lucide-settings-2" color="neutral" variant="ghost" size="lg" class="icon-btn" :aria-label="t('Settings')" to="/settings" />
      </UTooltip>
      <SessionTabs rail />
      <ul v-if="agents.length" class="rail-stats">
        <li v-for="c in stats" :key="c.s" class="rail-stat" :class="[c.s, { zero: !c.n }]" :title="`${c.n} ${c.label}`">
          <i aria-hidden="true" /><b>{{ c.n }}</b><span class="sr-only">{{ c.label }}</span>
        </li>
      </ul>
      <!-- Quiet mode: a small state mark under the counters, not a button among the
           rail's actions, so the rail keeps its shape. -->
      <UTooltip v-if="quietHint" :text="quietHint" :content="{ side: 'right' }">
        <NuxtLink :to="quietSettings" class="rail-quiet" :aria-label="quietLabel"><UIcon name="i-lucide-bell-off" /></NuxtLink>
      </UTooltip>
    </nav>
    <header class="home-top">
      <div ref="titleRow" class="home-title-row">
        <p class="eyebrow">
          <AppLogo class="home-logo" :class="conn.idle ? '' : conn.ok ? 'ok' : 'bad'" />
          <SessionSwitcher v-if="sessionTabs.length > 1" />
          <NuxtLink v-else-if="conn.ok" to="/settings?section=about" class="home-version" :title="t('About')">{{ conn.text }}</NuxtLink>
          <span v-else>{{ conn.text }}</span>
        </p>
        <h1 class="sr-only">{{ t('Agents') }}</h1>
        <div class="home-actions">
          <span ref="headerActionsEl" data-wherdr="header-actions" class="header-actions" />
          <UTooltip v-if="!headerFolded.has('search')" :text="tl('Search conversations, tasks, settings and actions')" :kbds="shortcutKbds('search-all')" :disabled="!desk">
            <UButton icon="i-lucide-search" color="neutral" variant="ghost" size="lg" class="icon-btn" :aria-label="tl('Search conversations, tasks, settings and actions')" @click="openSearch" />
          </UTooltip>
          <UTooltip v-if="!headerFolded.has('board')" :text="tl('Board', 'Tableau')" :disabled="!desk">
            <UButton icon="i-lucide-square-kanban" color="neutral" variant="ghost" size="lg" class="icon-btn" :aria-label="tl('Board', 'Tableau')" data-testid="home-board" @click="openBoard" />
          </UTooltip>
          <UTooltip :text="t('Settings')" :kbds="shortcutKbds('settings')" :disabled="!desk">
            <UButton
              icon="i-lucide-settings-2" color="neutral" variant="ghost" size="lg" class="icon-btn"
              :aria-label="t('Settings')" to="/settings"
            />
          </UTooltip>
          <SpaceMenu v-if="headerFolded.size" :items="headerMenuItems" size="lg" :label="t('Options')" />
          <UTooltip v-if="desk" :text="t('Collapse list')">
            <UButton icon="i-lucide-panel-left-close" color="neutral" variant="ghost" size="lg" class="icon-btn rail-toggle" :aria-label="t('Collapse list')" aria-expanded="true" aria-controls="home" @click="setListCollapsed(true)" />
          </UTooltip>
        </div>
      </div>
    </header>

    <AwakePending />
    <HomeTabRow v-if="barShown" :entries="barEntries" :pick="machineBarPick" :bar-style="machineBarStyle" :label="tl('Machines shown', 'Machines affichées')" testid="machine-bar" :menu="barMenuItems" @pick="pickBar" />
    <div class="home-content">
    <!-- A new machine tab slides a new panel in; a project tab, only what is under its row (.project-panes). -->
    <Transition :name="swipeDirection < 0 ? 'home-next' : 'home-prev'" @before-leave="retireHomeContent">
    <div :key="machineBarPick ?? BAR_ALL" ref="homeScroll" class="scroll home-pane">
      <OfflineNote v-if="(offlineView && cachedAt) || netDown" class="home-offline" :label="offlineView && cachedAt ? t('Last known state') : undefined" :at="cachedAt" date-style="medium" />
      <div v-if="linkShown && !st.ok" class="notice">
        {{ t('herdr-core is not responding') }}{{ st.error ? tl(`: ${t(st.error)}`, ` : ${t(st.error)}`) : '' }}.<br>
        {{ t(coreHint.text) }}<template v-if="coreHint.link"> <a :href="FIRST_LAUNCH_URL" target="_blank" rel="noopener">{{ t(coreHint.link) }}</a>.</template>
      </div>
      <div v-if="showCounters && agents.length" class="stats">
        <div v-for="c in stats" :key="c.s" class="stat" :class="[c.s, { zero: !c.n }]">
          <b v-if="listShown"><StatNumber :id="c.s" :value="c.n" /></b><USkeleton v-else as="b" class="stat-skel" aria-hidden="true" />
          <span><i />{{ c.label }}</span>
        </div>
      </div>
      <template v-if="listShown">
      <QuotaStrip :rows="listQuotas" :api="listApi" :class="{ 'after-stats': showCounters && agents.length }" />
      <MachineQuotaBlocks v-if="!oneMachine" :blocks="machineQuotaBlocks" />
      </template>

      <SettingsSkeleton v-if="homeLoadError" :error="homeLoadErrorText()" @retry="retryHomeLoad()" />
      <HomeSkeleton v-else-if="homeSkeleton" />
      <!-- Mounted while hidden: each section reads its data, shown once all have. -->
      <div v-show="listShown && !homeSkeleton" data-testid="home-sections">
      <!-- Reviews first: right under Alfred, above a long Coordinators section. -->
      <AlfredRow v-if="st.ok" />
      <!-- Project tabs: a tap focuses everything under them on that project. -->
      <HomeTabRow v-if="st.ok && projectRowShown" :entries="projectEntries" :pick="projectBarPick" :bar-style="projectBarStyle" :label="tl('Projects shown')" testid="project-bar" :menu="projectMenuItems" @pick="pickProject" />
      <div class="project-panes">
      <Transition :name="swipeDirection < 0 ? 'home-next' : 'home-prev'" @before-leave="retireHomeContent">
      <div :key="projectBarPick ?? BAR_ALL" class="home-pane">
      <div v-if="focusEmpty" class="focus-empty" data-testid="project-focus-empty">
        <p>{{ focusMessage }}</p>
        <div class="focus-empty-acts">
          <UButton v-for="b in [{ id: BAR_ALL, label: tl('All machines') }, ...focusPlaces]" :key="b.id" color="neutral" variant="outline" size="lg" @click="pickBar(b.id)">{{ b.label }}</UButton>
        </div>
      </div>
      <NeedsYouCard v-if="st.ok" />
      <ReviewCard v-if="st.ok" />
      <CoordinatorsSection v-if="st.ok" />

      <LoginIncidentBanner v-if="st.ok" />
      <OpenNetworkBanner />
      <UpdateBanner v-if="updateBanner" :info="updateBanner" dismissible />

      <p v-if="machineBarSelection?.length === 0" class="machine-empty">{{ tl('No machines in this group.', 'Aucune machine dans ce groupe.') }}</p>
      <section v-if="stateGroups.length" class="agent-group" data-testid="agent-section">
        <h2 class="group-title"><span class="group-name">{{ t('Agents') }}</span><span class="count">{{ stateEntries.length }}</span>
          <UDropdownMenu :items="groupByItems" :content="{ align: 'end' }" :ui="{ content: 'hw-dropdown fit' }">
            <UButton :label="`${tl('Group by')}: ${GROUP_BY[homeGroupBy]}`" trailing-icon="i-lucide-chevron-down" color="neutral" variant="ghost" size="xs" class="group-pick" data-testid="home-group-by" />
          </UDropdownMenu>
        </h2>
        <div v-for="g in homeSubgroups" :key="g.key" class="state-group" :class="g.kind" data-testid="agent-subgroup">
          <h3 class="subgroup-title"><span v-if="g.kind !== 'project'" class="card-state" :class="headingState(g.kind)" aria-hidden="true"><i /></span><ProjectBadge v-if="g.badge" :text="g.badge.text" :color="g.badge.color" /><span class="group-name">{{ g.title }}</span><span class="count">{{ g.count }}</span>
            <UDropdownMenu v-if="g.key === 'ready'" :items="readySortItems" :content="{ align: 'end' }" :ui="{ content: 'hw-dropdown' }">
              <UButton :icon="READY_SORT_LABELS[readySort][1]" color="neutral" variant="ghost" size="xs" class="group-sort" data-testid="ready-sort" :aria-label="`${t('Sort ready')} : ${t(READY_SORT_LABELS[readySort][0])}`" />
            </UDropdownMenu>
          </h3>
          <div v-for="s in g.parts" :key="s.key" class="status-group" :class="s.key">
            <h4 v-if="g.kind === 'project'" class="group-title" data-testid="agent-status"><span class="card-state" :class="headingState(s.key)" aria-hidden="true"><i /></span><span>{{ s.title }}</span><span class="count">{{ s.list.length }}</span>
              <UDropdownMenu v-if="s.key === 'ready'" :items="readySortItems" :content="{ align: 'end' }" :ui="{ content: 'hw-dropdown' }">
                <UButton :icon="READY_SORT_LABELS[readySort][1]" color="neutral" variant="ghost" size="xs" class="group-sort" data-testid="ready-sort" :aria-label="`${t('Sort ready')} : ${t(READY_SORT_LABELS[readySort][0])}`" />
              </UDropdownMenu>
            </h4>
            <!-- Ready: unread first, then read, in one list; their squares and bold titles tell them apart. -->
            <div class="card-list">
              <template v-for="r in s.lists.flat()" :key="r.key">
                <StudioGroupCard v-if="isStudioGroup(r)" :group="r" :open="studioOpen(r)" :machine-label="studioMachineLabel(r)" @toggle="toggleStudio(r)" @open-studio="openStudioRow(r)" />
                <AgentCard v-else :pane="r.lead" :row="r" :machine-badge="stateCardByKey.get(r.key)?.machine" :agents="stateCardByKey.get(r.key)?.agents" />
              </template>
            </div>
          </div>
        </div>
      </section>
      <div v-if="st.ok && !agents.length" class="empty hw-grid">
        <div class="empty-box">
          <div class="empty-art">&gt;_</div>
          <p>{{ t('No agents yet.') }}</p>
          <p class="muted">{{ tl('Start one here, or with', 'Lance-en un ici, ou avec') }} <code>hc</code> {{ t('in a terminal.') }}</p>
        </div>
      </div>
      <p v-else-if="onlineMachines.length && !stateGroups.length && !focusEmpty" class="machine-empty state-empty">{{ t('No agents yet.') }}</p>
      <!-- No agent row (Alfred and coordinators have their own): the first project's setup, while there is none. -->
      <HomeSetupHint v-if="st.ok && !stateGroups.length" />
      </div>
      </Transition>
      </div>
      </div>
      <div v-if="stateAway.length" class="state-away" role="group" :aria-label="tl('Machines not connected', 'Machines non connectées')">
        <div v-for="a in stateAway" :key="a.m.key" class="state-away-item" :class="a.m.status" :data-machine="a.m.key || 'local'"
          :title="[`${a.name} · ${a.state}`, a.known ? tl(`${a.known} known agents`, `${a.known} agents connus`) : '', a.m.error ? t(a.m.error) : ''].filter(Boolean).join(' — ')"
        >
          <i class="state-machine-dot" aria-hidden="true" />
          <span class="state-machine-name">{{ a.name }}</span>
          <span class="state-away-state">{{ a.state }}</span>
          <b v-if="a.known" class="state-away-known">{{ a.known }}</b>
          <button v-if="!a.m.local" type="button" class="state-away-reconnect" :aria-label="`${t('Reconnect')} : ${a.name}`" @click="reconnect(a.m)">{{ t('Reconnect') }}</button>
        </div>
      </div>
    </div>
    </Transition>
    </div>

    <div class="fab-wrap">
      <UButton class="fab hw-cta" icon="i-lucide-plus" color="primary" variant="solid" size="xl" :disabled="!liveNow" @click="newAgent">
        {{ t('New') }}
      </UButton>
    </div>
    <Teleport to="body">
      <div
        v-if="desk && !rail && !slim" class="list-handle" :class="{ dragging: listDrag }" role="separator" aria-orientation="vertical" tabindex="0"
        :aria-label="t('List width')" :aria-valuenow="listWidth ?? LIST_DEFAULT" :aria-valuemin="LIST_MIN" :aria-valuemax="LIST_MAX"
        :title="t('Drag to resize · double-click: default width')"
        @pointerdown="onListGrab" @dblclick="resetListWidth" @keydown="onListKey"
      />
    </Teleport>
    <BacklotStudioSheet :adapter="backlot.adapter" :store="backlot.store" :queue="backlot.queue" @closed="clearStudioLink" />
    <ProjectGroupSheet v-model:open="tabGroupingOpen" :project="tabGrouping?.id ?? ''" :name="tabGrouping?.name ?? ''" :machines="tabGrouping?.bar === 'machines'" />
  </section>
</template>

// Client runtime bridging host composables/adapter with the Backlot doc store,
// req queue, Settings > Backlot state, header LOT mount lifecycle, and sheets.
import { computed, getCurrentInstance, inject, nextTick, ref, shallowRef, watch, type InjectionKey } from 'vue'
import { NavigationFailureType, isNavigationFailure, useRouter } from 'vue-router'
import { parseBacklotCatDoc } from '../../shared/backlot'
import { projectAgents, projectMachines, type PublicAgent, type PublicMachine } from '../../shared/clientPlugins'
import type { HerdrState } from '../../shared/types'
import { allSessionsState, herdrState, sessionTabs, socketWake, subscribeDocEvents } from '../composables/useHerdr'
import { flag, syncedRef } from '../composables/useSyncedSettings'
import { panePath } from '../composables/useWorkspaces'
import { createHeaderActionsMount } from '../utils/headerActions'
import { pluginSheets } from '../utils/pluginSheets'
import type { SessionTab } from '../utils/sessionTabs'
import {
  createBacklotHostAdapter,
  subscribeBacklotDocEvents,
  type BacklotDocEvent,
  type BacklotHostDeps,
} from './adapter'
import { createBacklotActions } from './actions'
import { createBacklotReqQueue } from './reqQueue'
import {
  AUTO_SESSION_CHOICE,
  buildWaitingItems,
  computeExchangeView,
  computeLotBuckets,
  detectStoppedServer,
  effectiveSessionFromPref,
  hollywoodVisualState,
  isHollywoodUnconfigured,
  lotPillVisualState,
  sessionChoiceFromPref,
  sessionPrefFromChoice,
  type LotBucketKey,
} from './selectors'
import { createBacklotStore } from './state'
import type { BacklotRuntime, BacklotRuntimeDeps, BacklotSessionOption } from './types'

export type { BacklotRuntime, BacklotRuntimeDeps, BacklotSessionOption } from './types'

export const BACKLOT_RUNTIME_KEY: InjectionKey<BacklotRuntime> = Symbol.for('wherdr.backlot.runtime')

function normalizeHerdrState(s: HerdrState | null | undefined): HerdrState | null {
  if (!s) return null
  if (Array.isArray(s.panes) && Array.isArray(s.machines)) return s
  return { ...s, panes: s.panes ?? [], machines: s.machines ?? [] }
}

function emptyHostState(): { allSessions: HerdrState | null, active: HerdrState | null } {
  return {
    allSessions: normalizeHerdrState(allSessionsState.value),
    active: normalizeHerdrState(herdrState.value),
  }
}

export function createBacklotRuntime(deps: BacklotRuntimeDeps = {}): BacklotRuntime {
  const enabled = deps.enabled ?? syncedRef('backlotEnabled', flag.read(true), flag.write)
  const sessionPref = deps.sessionPref ?? syncedRef('backlotSession', raw => raw || '', v => v)
  const machine = deps.machine ?? ref('')
  const tabsSource = deps.sessionTabs ?? sessionTabs

  const detectedSession = ref<string | undefined>(undefined)
  const effectiveSession = computed<string | undefined>(() => effectiveSessionFromPref(sessionPref.value, detectedSession.value))

  // Lazily resolved so unit/component calls without active router setup remain safe.
  let openPaneImpl = deps.openPane
  let callSheetRef: { closeCallSheet: () => void } | null = null

  const defaultOpenPane = async (agentId: string): Promise<boolean> => {
    if (openPaneImpl) return openPaneImpl(agentId)
    callSheetRef?.closeCallSheet()
    pluginSheets.closeActive()
    await nextTick()
    try {
      const router = useRouter()
      const failure = await router.push(panePath(agentId))
      return !failure || isNavigationFailure(failure, NavigationFailureType.duplicated)
    }
    catch {
      return false
    }
  }

  let subscribeAgentsImpl = deps.hostDeps?.subscribeAgents
  if (!subscribeAgentsImpl && !deps.adapter) {
    subscribeAgentsImpl = (cb: (nextAgents: PublicAgent[], nextMachines: PublicMachine[]) => void) => {
      let lastKey = ''
      const stopWatch = watch([allSessionsState, herdrState], () => {
        const refState = allSessionsState.value?.sessions?.length ? allSessionsState.value : herdrState.value
        const nextAgents = projectAgents(refState?.panes ?? [])
        const nextMachines = projectMachines(refState?.machines ?? [])
        const key = `${JSON.stringify(nextAgents)}|${JSON.stringify(nextMachines)}`
        if (key === lastKey) return
        lastKey = key
        cb(nextAgents, nextMachines)
      })
      return stopWatch
    }
  }

  const adapter = deps.adapter ?? createBacklotHostAdapter({
    getState: deps.hostDeps?.getState ?? emptyHostState,
    subscribeAgents: subscribeAgentsImpl,
    openPane: defaultOpenPane,
    onDoc: deps.hostDeps?.onDoc ?? ((cb: (ev: BacklotDocEvent) => void) => {
      const unsubHerdr = subscribeDocEvents(ev => cb(ev))
      const unsubBus = subscribeBacklotDocEvents(cb)
      return () => { unsubHerdr(); unsubBus() }
    }),
    ...deps.hostDeps,
  })

  const store = createBacklotStore(adapter, {
    enabled,
    session: effectiveSession,
    machine,
    includeCatalog: true,
  })
  callSheetRef = store

  const reqQueue = createBacklotReqQueue(adapter)

  const agents = shallowRef<PublicAgent[]>(adapter.agents())
  let unsubAgents: (() => void) | null = null
  const refreshAgents = () => { agents.value = adapter.agents() }

  const summary = computed(() => store.summary.value)
  const catalog = computed(() => store.catalog.value)
  const loading = computed(() => store.loading.value)
  const lastError = computed(() => store.lastError.value)
  const hasData = computed(() => Boolean(summary.value || catalog.value))

  const activeSessionName = computed(() => {
    const targetSession = effectiveSession.value
    const list = tabsSource.value
    if (targetSession === undefined || targetSession === '') {
      return list.find(t => t.primary)?.name ?? list[0]?.name ?? 'default'
    }
    return list.find(t => t.key === targetSession)?.name ?? targetSession
  })

  const validSessionKeys = computed(() => new Set(tabsSource.value.map(t => t.key)))

  const sessionOptions = computed<BacklotSessionOption[]>(() => {
    const autoTargetName = detectedSession.value
      ? (tabsSource.value.find(t => t.key === detectedSession.value)?.name ?? detectedSession.value)
      : (tabsSource.value.find(t => t.primary)?.name ?? 'primary')
    const opts: BacklotSessionOption[] = [{
      label: 'Auto',
      value: AUTO_SESSION_CHOICE,
      icon: 'i-lucide-radio',
      description: tabsSource.value.length > 1
        ? `Follows the session publishing backlot-cat (${autoTargetName}).`
        : 'Uses the connected Backlot session automatically.',
    }]
    for (const tab of tabsSource.value) {
      opts.push({
        label: tab.name,
        value: `session:${tab.key}`,
        description: tab.primary ? 'Primary session socket.' : `Session ${tab.name}.`,
      })
    }
    return opts
  })

  const sessionChoice = computed({
    get: () => sessionChoiceFromPref(sessionPref.value, validSessionKeys.value),
    set: (value: string) => {
      if (!value) return
      const next = sessionPrefFromChoice(value)
      if (next !== sessionPref.value) sessionPref.value = next
    },
  })

  const stoppedServer = computed(() => (
    enabled.value ? detectStoppedServer(agents.value, catalog.value, activeSessionName.value) : null
  ))
  const hollywoodUnconfigured = computed(() => isHollywoodUnconfigured(summary.value, catalog.value))
  const hollywoodState = computed(() => hollywoodVisualState(summary.value?.hollywood, hollywoodUnconfigured.value))
  const buckets = computed(() => computeLotBuckets(summary.value, Boolean(stoppedServer.value)))
  const pillState = computed(() => lotPillVisualState(buckets.value, summary.value))
  const waitingItems = computed(() => buildWaitingItems(summary.value))

  const actions = createBacklotActions({ adapter, store, reqQueue, machine, effectiveSession })
  const exchange = computed(() => computeExchangeView(summary.value?.hollywood, actions.tellSending.value))

  const callSheetOpen = computed(() => store.callSheetOpen.value)
  const callSheetBucket = computed(() => (store.callSheetBucket.value as LotBucketKey | null))
  const studioSheetTarget = computed(() => store.studioSheetTarget.value)

  // Auto-select session publishing `backlot-cat` when user has not pinned a session.
  const probedKeys = new Set<string>()
  let probing = false
  async function probeCatalogSessions(): Promise<void> {
    if (!started.value || !enabled.value || sessionPref.value !== '' || probing) return
    if (summary.value || catalog.value) return
    const candidates = tabsSource.value.filter(t => t.key && !probedKeys.has(t.key))
    if (!candidates.length) return
    probing = true
    try {
      for (const tab of candidates) {
        if (!started.value || !enabled.value || sessionPref.value !== '') return
        probedKeys.add(tab.key)
        try {
          const res = await adapter.readDoc('backlot-cat', {
            ...(machine.value ? { machine: machine.value } : {}),
            session: tab.key,
          })
          if (!started.value || !enabled.value || sessionPref.value !== '') return
          if (res.status === 200 && parseBacklotCatDoc(res.value)) {
            detectedSession.value = tab.key
            return
          }
        }
        catch {
          // Probe continues to next candidate session.
        }
      }
    }
    finally {
      probing = false
    }
  }

  // Header action slot lifecycle: unmount clean whenever disabled or absent.
  const mountHeaderAction = deps.mountHeaderAction ?? createHeaderActionsMount()
  const mountPillRef = shallowRef(deps.mountPill)
  const started = ref(false)
  let disposeHeaderMount: (() => void) | null = null
  const showHeaderPill = computed(() => (
    started.value && enabled.value && Boolean(mountPillRef.value) && (summary.value !== null || catalog.value !== null)
  ))

  function syncHeaderMount(): void {
    if (showHeaderPill.value && mountPillRef.value) {
      if (!disposeHeaderMount) {
        disposeHeaderMount = mountHeaderAction(el => mountPillRef.value?.(el))
      }
    }
    else if (disposeHeaderMount) {
      disposeHeaderMount()
      disposeHeaderMount = null
    }
  }

  const watchStops: Array<() => void> = []
  let unsubDocProbe: (() => void) | null = null

  function attachRuntimeListeners(): void {
    refreshAgents()
    if (!unsubAgents) {
      unsubAgents = adapter.onAgents((next) => { agents.value = next ?? adapter.agents() })
    }
    if (!unsubDocProbe) {
      unsubDocProbe = adapter.onDoc((ev) => {
        if (!started.value || !enabled.value || sessionPref.value !== '') return
        if (ev.name !== 'backlot-cat' && ev.name !== 'backlot') return
        if (summary.value || catalog.value) return
        if (ev.session && ev.session !== detectedSession.value) {
          detectedSession.value = ev.session
        }
      })
    }
  }

  function detachRuntimeListeners(): void {
    unsubDocProbe?.()
    unsubDocProbe = null
    unsubAgents?.()
    unsubAgents = null
  }

  function ensureSubscriptions(): void {
    if (watchStops.length) return
    watchStops.push(watch(showHeaderPill, () => syncHeaderMount(), { immediate: true }))
    watchStops.push(watch(socketWake, () => {
      if (started.value && enabled.value) void store.wake()
    }))
    if (typeof document !== 'undefined') {
      const onVisibilityChange = () => {
        if (!document.hidden && started.value && enabled.value) {
          void store.wake()
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      watchStops.push(() => document.removeEventListener('visibilitychange', onVisibilityChange))
    }
    watchStops.push(watch([tabsSource, enabled, sessionPref], () => {
      if (!enabled.value) {
        detachRuntimeListeners()
        detectedSession.value = undefined
        probedKeys.clear()
        return
      }
      if (started.value) {
        attachRuntimeListeners()
        if (sessionPref.value === '' && !summary.value && !catalog.value) {
          void probeCatalogSessions()
        }
      }
    }))
  }

  async function start(): Promise<void> {
    if (started.value) return
    started.value = true
    ensureSubscriptions()
    if (enabled.value) attachRuntimeListeners()
    syncHeaderMount()
    await store.start()
    if (started.value && enabled.value && sessionPref.value === '' && !summary.value && !catalog.value) {
      await probeCatalogSessions()
    }
    syncHeaderMount()
  }

  function stop(): void {
    started.value = false
    store.stop()
    while (watchStops.length) watchStops.pop()?.()
    detachRuntimeListeners()
    disposeHeaderMount?.()
    disposeHeaderMount = null
    probedKeys.clear()
    detectedSession.value = undefined
  }

  function setMountPill(fn: (el: HTMLElement) => (() => void) | void): void {
    mountPillRef.value = fn
    if (disposeHeaderMount) {
      disposeHeaderMount()
      disposeHeaderMount = null
    }
    syncHeaderMount()
  }

  return {
    enabled,
    sessionPref,
    sessionChoice,
    sessionOptions,
    resolvedSession: effectiveSession,
    detectedSession,
    activeSessionName,
    adapter,
    store,
    queue: reqQueue,
    reqQueue,
    agents,
    summary,
    catalog,
    loading,
    lastError,
    hasData,
    stoppedServer,
    hollywoodUnconfigured,
    hollywoodState,
    buckets,
    pillState,
    waitingItems,
    exchange,
    ...actions,
    callSheetOpen,
    callSheetBucket,
    studioSheetTarget,
    start,
    stop,
    setMountPill,
  }
}

let activeRuntime: BacklotRuntime | null = null

export function useBacklotRuntime(): BacklotRuntime {
  if (activeRuntime) return activeRuntime
  if (getCurrentInstance()) {
    const provided = inject(BACKLOT_RUNTIME_KEY, null)
    if (provided) return provided
  }
  activeRuntime = createBacklotRuntime()
  return activeRuntime
}

export function setBacklotRuntime(runtime: BacklotRuntime | null): void {
  activeRuntime = runtime
}

export function initAppBacklotRuntime(opts: { mountPill: (el: HTMLElement) => (() => void) | void }): BacklotRuntime {
  const rt = useBacklotRuntime()
  rt.setMountPill(opts.mountPill)
  void rt.start()
  return rt
}

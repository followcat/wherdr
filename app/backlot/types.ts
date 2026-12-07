// Type contracts for the Backlot client runtime and session picker options.
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import type {
  BacklotCardRef,
  BacklotCatalog,
  BacklotRole,
  BacklotSummary,
  BacklotVisualState,
} from '../../shared/backlot'
import type { PublicAgent } from '../../shared/clientPlugins'
import type { createHeaderActionsMount } from '../utils/headerActions'
import type { SessionTab } from '../utils/sessionTabs'
import type { BacklotHostAdapter, BacklotHostDeps } from './adapter'
import type { createBacklotReqQueue } from './reqQueue'
import type {
  BacklotExchangeView,
  BacklotWaitingItem,
  LotBucketKey,
  LotBuckets,
  StoppedServerInfo,
} from './selectors'
import type { BacklotStudioSheetTarget, createBacklotStore } from './state'

export interface BacklotSessionOption {
  label: string
  value: string
  icon?: string
  description?: string
}

export interface BacklotRouter {
  push: (to: string) => Promise<unknown>
}

export interface BacklotRuntimeDeps {
  enabled?: Ref<boolean>
  sessionPref?: Ref<string | undefined>
  machine?: Ref<string>
  sessionTabs?: ComputedRef<readonly SessionTab[]> | Ref<readonly SessionTab[]>
  adapter?: BacklotHostAdapter
  hostDeps?: Partial<BacklotHostDeps>
  mountHeaderAction?: ReturnType<typeof createHeaderActionsMount>
  mountPill?: (el: HTMLElement) => (() => void) | void
  router?: BacklotRouter
  openPane?: (agentId: string) => Promise<boolean>
}

export interface BacklotRuntime {
  enabled: Ref<boolean>
  sessionPref: Ref<string | undefined>
  sessionChoice: Ref<string>
  sessionOptions: ComputedRef<BacklotSessionOption[]>
  resolvedSession: ComputedRef<string | undefined>
  detectedSession: Ref<string | undefined>
  activeSessionName: ComputedRef<string>
  adapter: BacklotHostAdapter
  store: ReturnType<typeof createBacklotStore>
  queue: ReturnType<typeof createBacklotReqQueue>
  reqQueue: ReturnType<typeof createBacklotReqQueue>
  agents: ShallowRef<PublicAgent[]>
  summary: ComputedRef<BacklotSummary | null>
  catalog: ComputedRef<BacklotCatalog | null>
  loading: ComputedRef<boolean>
  lastError: ComputedRef<string | null>
  hasData: ComputedRef<boolean>
  stoppedServer: ComputedRef<StoppedServerInfo | null>
  hollywoodUnconfigured: ComputedRef<boolean>
  hollywoodState: ComputedRef<BacklotVisualState>
  buckets: ComputedRef<LotBuckets>
  pillState: ComputedRef<BacklotVisualState>
  waitingItems: ComputedRef<BacklotWaitingItem[]>
  exchange: ComputedRef<BacklotExchangeView>
  tellSending: Ref<boolean>
  tellError: Ref<string>
  actionError: Ref<string>
  busyCards: Ref<Record<string, boolean>>
  cardErrors: Ref<Record<string, string>>
  setupBusy: Ref<boolean>
  setupError: Ref<string>
  hollywoodOpsBusy: Ref<boolean>
  hollywoodOpsError: Ref<string>
  hollywoodSwitchStatus: Ref<Record<string, unknown> | null>
  callSheetOpen: ComputedRef<boolean>
  callSheetBucket: ComputedRef<LotBucketKey | null>
  studioSheetTarget: ComputedRef<BacklotStudioSheetTarget | null>
  openCallSheet: (bucket?: LotBucketKey | string | null) => void
  closeCallSheet: () => void
  openStudioSheet: (studioId: string, design?: boolean) => void
  closeStudioSheet: () => void
  openRole: (studioId: string, role: BacklotRole | string) => Promise<boolean>
  openHollywood: () => Promise<boolean>
  tellHollywood: (text: string) => Promise<boolean>
  applyCard: (id: BacklotCardRef) => Promise<boolean>
  cancelCard: (id: BacklotCardRef, reason?: string) => Promise<boolean>
  setupHollywood: (input: { runner: string, model: string, effort?: string }) => Promise<boolean>
  switchHollywood: (input: { runner: string, model: string, effort?: string, force?: boolean }) => Promise<boolean>
  cancelHollywoodSwitch: () => Promise<boolean>
  checkHollywoodSwitchStatus: () => Promise<boolean>
  restartHollywood: (input: { fresh: boolean, reason?: string }) => Promise<boolean>
  start: () => Promise<void>
  stop: () => void
  setMountPill: (mountPill: (el: HTMLElement) => (() => void) | void) => void
  setRouter: (router: BacklotRouter) => void
}

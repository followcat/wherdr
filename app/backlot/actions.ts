// Action handlers for Backlot Call Sheet: role/Hollywood pane opens, studio navigation,
// Tell Hollywood over plugin.backlot.req queue, card Apply/Cancel, and Hollywood setup.
import { ref, type ComputedRef, type Ref } from 'vue'
import type { BacklotCardRef, BacklotReqAction, BacklotRole } from '../../shared/backlot'
import type { BacklotHostAdapter } from './adapter'
import type { createBacklotReqQueue } from './reqQueue'
import { normalizeLotBucket, type LotBucketKey } from './selectors'
import type { createBacklotStore } from './state'

export type BacklotStore = ReturnType<typeof createBacklotStore>

export interface BacklotActionDeps {
  adapter: BacklotHostAdapter
  store: BacklotStore
  reqQueue: ReturnType<typeof createBacklotReqQueue>
  machine: Ref<string>
  effectiveSession: ComputedRef<string | undefined>
}

export function createBacklotActions(deps: BacklotActionDeps) {
  const { adapter, store, reqQueue, machine, effectiveSession } = deps

  const tellSending = ref(false)
  const tellError = ref('')
  const actionError = ref('')
  const busyCards = ref<Record<string, boolean>>({})
  const cardErrors = ref<Record<string, string>>({})
  const setupBusy = ref(false)
  const setupError = ref('')
  const hollywoodOpsBusy = ref(false)
  const hollywoodOpsError = ref('')
  const hollywoodSwitchStatus = ref<Record<string, unknown> | null>(null)

  const targetArgs = () => ({
    ...(effectiveSession.value !== undefined ? { session: effectiveSession.value } : {}),
    ...(machine.value ? { machine: machine.value } : {}),
  })

  const openCallSheet = (bucket: LotBucketKey | string | null = null) => {
    store.openCallSheet(normalizeLotBucket(bucket))
  }

  const closeCallSheet = () => {
    store.closeCallSheet()
  }

  const openStudioSheet = (studioId: string, design = false) => {
    store.openStudioSheet({
      machine: machine.value,
      ...(effectiveSession.value !== undefined ? { session: effectiveSession.value } : {}),
      studioId,
      ...(design ? { design: true } : {}),
    })
    store.closeCallSheet()
  }

  const closeStudioSheet = () => {
    store.closeStudioSheet()
  }

  const openRole = async (studioId: string, role: BacklotRole | string): Promise<boolean> => {
    const roleArg = typeof role === 'string' ? { role, terminal: null } : role
    const agent = adapter.resolveRoleAgent(studioId, roleArg, effectiveSession.value)
    if (!agent) {
      openStudioSheet(studioId)
      return false
    }
    const ok = await adapter.open(agent.id)
    if (ok) store.closeCallSheet()
    return ok
  }

  const openHollywood = async (): Promise<boolean> => {
    const agent = adapter.resolveRoleAgent('', { role: 'hollywood', terminal: null }, effectiveSession.value)
    if (!agent) return false
    const ok = await adapter.open(agent.id)
    if (ok) store.closeCallSheet()
    return ok
  }

  const tellHollywood = async (rawText: string): Promise<boolean> => {
    const text = rawText.trim()
    if (!text || tellSending.value) return false
    tellError.value = ''
    actionError.value = ''
    tellSending.value = true
    try {
      const res = await reqQueue.enqueue({ kind: 'tell-hollywood', text }, targetArgs())
      if (!res.ok) {
        tellError.value = res.error
        return false
      }
      void store.refresh()
      return true
    }
    finally {
      tellSending.value = false
    }
  }

  async function runCardAction(kind: 'card-apply' | 'card-cancel', id: BacklotCardRef, reason?: string): Promise<boolean> {
    const key = String(id)
    if (busyCards.value[key]) return false
    actionError.value = ''
    cardErrors.value = { ...cardErrors.value, [key]: '' }
    busyCards.value = { ...busyCards.value, [key]: true }
    try {
      const action = kind === 'card-apply'
        ? ({ kind: 'card-apply', id } as const)
        : ({ kind: 'card-cancel', id, ...(reason ? { reason } : {}) } as const)
      const res = await reqQueue.enqueue(action, targetArgs())
      if (!res.ok) {
        cardErrors.value = { ...cardErrors.value, [key]: res.error }
        actionError.value = res.error
        return false
      }
      void store.refresh()
      return true
    }
    finally {
      const next = { ...busyCards.value }
      delete next[key]
      busyCards.value = next
    }
  }

  const applyCard = (id: BacklotCardRef) => runCardAction('card-apply', id)
  const cancelCard = (id: BacklotCardRef, reason?: string) => runCardAction('card-cancel', id, reason)

  const setupHollywood = async (input: { runner: string, model: string, effort?: string }): Promise<boolean> => {
    const runner = input.runner.trim()
    const model = input.model.trim()
    const effort = input.effort?.trim()
    if (!runner || !model || setupBusy.value) return false
    setupError.value = ''
    setupBusy.value = true
    try {
      const res = await reqQueue.enqueue({
        kind: 'hollywood-setup',
        runner,
        model,
        ...(effort ? { effort } : {}),
      }, targetArgs())
      if (!res.ok) {
        setupError.value = res.error
        return false
      }
      void store.refresh()
      return true
    }
    finally {
      setupBusy.value = false
    }
  }

  async function runHollywoodOp(action: BacklotReqAction, onOk?: (result: unknown) => void): Promise<boolean> {
    if (hollywoodOpsBusy.value) return false
    hollywoodOpsError.value = ''
    hollywoodOpsBusy.value = true
    try {
      const res = await reqQueue.enqueue(action, targetArgs())
      if (!res.ok) {
        hollywoodOpsError.value = res.error
        return false
      }
      onOk?.(res.result)
      void store.refresh()
      return true
    }
    finally {
      hollywoodOpsBusy.value = false
    }
  }

  const switchHollywood = (input: { runner: string, model: string, effort?: string, force?: boolean }): Promise<boolean> => {
    const runner = input.runner.trim()
    const model = input.model.trim()
    const effort = input.effort?.trim()
    if (!runner || !model) return Promise.resolve(false)
    return runHollywoodOp({
      kind: 'hollywood-switch',
      runner,
      model,
      ...(effort ? { effort } : {}),
      ...(input.force ? { force: true } : {}),
    }, (result) => {
      if (result && typeof result === 'object') {
        hollywoodSwitchStatus.value = result as Record<string, unknown>
      }
    })
  }

  const cancelHollywoodSwitch = (): Promise<boolean> =>
    runHollywoodOp({ kind: 'hollywood-switch-cancel' }, (result) => {
      hollywoodSwitchStatus.value = result && typeof result === 'object'
        ? (result as Record<string, unknown>)
        : null
    })

  const checkHollywoodSwitchStatus = async (): Promise<boolean> => {
    const res = await reqQueue.enqueue({ kind: 'hollywood-switch-status' }, targetArgs())
    if (!res.ok) {
      hollywoodOpsError.value = res.error
      return false
    }
    hollywoodSwitchStatus.value = res.result && typeof res.result === 'object'
      ? (res.result as Record<string, unknown>)
      : {}
    return true
  }

  const restartHollywood = (input: { fresh: boolean, reason?: string }): Promise<boolean> => {
    const reason = input.reason?.replace(/\r?\n/g, ' ').trim()
    return runHollywoodOp({
      kind: 'restart',
      person: 'hollywood',
      fresh: input.fresh,
      ...(reason ? { reason } : {}),
    })
  }

  return {
    tellSending,
    tellError,
    actionError,
    busyCards,
    cardErrors,
    setupBusy,
    setupError,
    hollywoodOpsBusy,
    hollywoodOpsError,
    hollywoodSwitchStatus,
    openCallSheet,
    closeCallSheet,
    openStudioSheet,
    closeStudioSheet,
    openRole,
    openHollywood,
    tellHollywood,
    applyCard,
    cancelCard,
    setupHollywood,
    switchHollywood,
    cancelHollywoodSwitch,
    checkHollywoodSwitchStatus,
    restartHollywood,
  }
}

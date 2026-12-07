// Shared runtime contract (BACKLOT_RUNTIME_KEY) and pure lookup helpers for
// BacklotStudioSheet and BacklotDesign* without touching t7-owned files.
import { getCurrentInstance, inject, type InjectionKey } from 'vue'
import type { BacklotCatalog, BacklotStudio, BacklotSummary } from '../../shared/backlot'
import type { PublicMachine } from '../../shared/clientPlugins'
import { createBacklotHostAdapter, type BacklotHostAdapter } from './adapter'
import { createBacklotReqQueue, type BacklotReqOutcome } from './reqQueue'
import { createBacklotStore, type BacklotTargetDocEntry } from './state'

export interface BacklotRuntime {
  adapter: BacklotHostAdapter
  store: ReturnType<typeof createBacklotStore>
  queue: ReturnType<typeof createBacklotReqQueue>
}

export const BACKLOT_RUNTIME_KEY: InjectionKey<BacklotRuntime> = Symbol.for('wherdr.backlot.runtime')

export interface BacklotStudioHit {
  machine: string
  session?: string
  machineLabel: string
  entry: BacklotTargetDocEntry
  summary: BacklotSummary
  catalog: BacklotCatalog | null
  studio: BacklotStudio
}

export function docTargetKey(target?: { machine?: string, session?: string }): string {
  const m = target?.machine ?? ''
  const s = target?.session
  return `${m}\0${s === undefined ? '__default__' : s}`
}

export function resolveMachineLabel(machines: readonly PublicMachine[], machine: string): string {
  const found = machines.find(m => m.id === machine)
  if (found?.label) return found.label
  return machine || 'local'
}

export function resolveStudioHit(
  docsByTarget: Record<string, BacklotTargetDocEntry>,
  machines: readonly PublicMachine[],
  query: {
    studioId: string
    machine?: string
    session?: string
    strictSession?: boolean
  },
): BacklotStudioHit | null {
  const machine = query.machine ?? ''
  const pick = (entry: BacklotTargetDocEntry | undefined): BacklotStudioHit | null => {
    const summary = entry?.summary
    if (!summary) return null
    const studio = summary.studios.find(s => s.id === query.studioId)
    if (!studio) return null
    return {
      machine: entry.machine,
      ...(entry.session !== undefined ? { session: entry.session } : {}),
      machineLabel: resolveMachineLabel(machines, entry.machine),
      entry,
      summary,
      catalog: entry.catalog,
      studio,
    }
  }

  if (query.session !== undefined) {
    const exact = pick(docsByTarget[docTargetKey({ machine, session: query.session })])
    if (exact) return exact
    if (query.strictSession) return null
  }
  const primary = pick(docsByTarget[docTargetKey({ machine })])
  if (primary) return primary

  for (const entry of Object.values(docsByTarget)) {
    if (entry.machine !== machine) continue
    const hit = pick(entry)
    if (hit) return hit
  }
  return null
}

export function formatReqOutcome(
  outcome: BacklotReqOutcome,
  okFallback: string,
  failFallback: string,
): { ok: boolean, text: string } {
  if (!outcome.ok) return { ok: false, text: outcome.error || failFallback }
  const r = outcome.result
  if (r && typeof r === 'object' && 'output' in r) {
    const out = (r as { output?: unknown }).output
    if (typeof out === 'string' && out) return { ok: true, text: out }
  }
  return { ok: true, text: okFallback }
}

let lazyDefault: BacklotRuntime | null = null

export function useInjectedBacklot(): BacklotRuntime | null {
  if (!getCurrentInstance()) return null
  return inject<BacklotRuntime | null>(BACKLOT_RUNTIME_KEY, null)
}

export function fallbackBacklotRuntime(): BacklotRuntime {
  if (!lazyDefault) {
    const adapter = createBacklotHostAdapter()
    const store = createBacklotStore(adapter)
    const queue = createBacklotReqQueue(adapter)
    lazyDefault = { adapter, store, queue }
  }
  return lazyDefault
}

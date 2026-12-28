import { coreCall } from './core'
import { clearCoreDocs, readCoreDocs } from './readCoreDocs'
import { clearBacklotDocs } from './backlotDocs'
import type { CoreSession } from './coreSession'
import { coreState, type CoreMachine } from '../../shared/coreState'
import type { CoreInventory, CoreTerminal } from '../../shared/coreInventory'
import { liveTerminals } from '../../shared/coreEvents'
import type { HerdrState } from '../../shared/types'
import { localMachineLabel } from './machines'
import { noteReach, notBack, sleptRecently } from './pmIncidents'

// Terminals come from the events session once it holds a snapshot (else one terminal.list).
// Core does not push machine or document changes except `doc`: those are read again
// every MACHINES_MS, and at once after a `doc` event or a new snapshot.
const MACHINES_MS = 4000
let session: CoreSession | null = null
let cache: { at: number; machines: CoreMachine[]; docs: Awaited<ReturnType<typeof readCoreDocs>> } | null = null
export const useCoreSession = (s: CoreSession | null) => { session = s; cache = null }
// A read already in flight when this runs must not refill the cache with what it saw before.
let generation = 0
// The documents' own cache goes too, or a `doc` event would show only after its 5 s TTL.
export const staleCoreDocs = () => { generation++; cache = null; clearCoreDocs(); clearBacklotDocs() }

// The live terminals of every machine, from the events session when it holds a
// snapshot, else one terminal.list. Read-only (the Studio view).
export async function coreTerminals(endpoint: string): Promise<CoreTerminal[]> {
  return session?.snapshot() ?? (await coreCall<CoreInventory>(endpoint, 'terminal.list')).terminals
}

export async function readCoreState(previous: HerdrState): Promise<HerdrState> {
  try {
    const endpoint = process.env.HC_SOCKET
    if (!endpoint) return { ...previous, ok: false, ready: true, error: 'HC_SOCKET is not set', errorKind: 'configuration' }
    const held = session?.snapshot() ?? null
    const terminals = held ?? [...liveTerminals((await coreCall<CoreInventory>(endpoint, 'terminal.list')).terminals).values()]
    const gen = generation
    if (!cache || Date.now() - cache.at > MACHINES_MS || !held) {
      const machines = (await coreCall<{ machines: CoreMachine[] }>(endpoint, 'machine.list')).machines
      const docs = await readCoreDocs((method, params) => coreCall(endpoint, method, params), machines)
      if (gen !== generation) return readCoreState(previous)
      cache = { at: Date.now(), machines, docs }
      noteReach({ machines }, cache.at)
    }
    const state = coreState(terminals, cache.machines, cache.docs, localMachineLabel())
    // Back from a time away only after a minute in a row (a DarkWake never): connecting till then, so
    // nothing starts or resumes there (WHR-863). Slept while agents worked: the machine sheet's hint.
    return { ...state, machines: state.machines?.map((m) => {
      if (m.local) return m
      const slept = sleptRecently(m.label), wait = m.status === 'online' && notBack(m.label)
      return { ...m, ...(wait ? { status: 'connecting' as const, error: 'Answering again: counted back after a minute in a row' } : {}), ...(slept ? { slept } : {}) }
    }) }
  } catch {
    return { ...previous, ok: false, ready: true, error: 'Cannot read herdr-core inventory', errorKind: undefined,
      machines: previous.machines?.map(m => ({ ...m, status: 'offline' })) }
  }
}

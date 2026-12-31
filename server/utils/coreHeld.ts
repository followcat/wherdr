// Messages that wait on the server while Codex installs or updates itself
// (Pane.installing) or while Pi works on a turn (follow-up queueing), the first
// message of a new agent included: typed once the agent is ready, one at a time.
// A message stays listed until it was typed: a failed send keeps it for the next
// try. A timed-out send may have reached the agent, so it is never typed again:
// it stays listed as failed ('unseen') and the device that sent it puts it back
// into the message field for the user to check. A first message behind a startup
// dialog is held but typed by coreCreate.ts (`manual`) until it hands it over.
// When the agent is gone instead (exited, stopped by its update, lost to restart,
// or replaced at the same address) they are dropped here, and the device that
// sent them puts them back into the message field (app/composables/useOutbox.ts).
// Never typed into a shell.
// The queue is kept on disk (`store`, DATA_DIR/held.json in state.ts) so that a
// restart of wherdr resumes it: a message whose send the restart cut is 'unseen'
// (it may have been typed), and so is one its holder had not handed over yet (the
// holder may have typed it, and is gone): its device puts it back for the user to check.
// An 'unseen' one stays listed while that agent runs, never typed: a device that
// showed it held, even offline meanwhile, puts it back when it next sees it.
// Pi's follow-ups never wait for a device to guess: one that will not be typed (Stop,
// Pi gone or not confirmed to be the same one, a send that may have reached it) becomes
// a `returned` record, on disk, never typed by itself. The state lists it, one device
// takes its text (`take`), then its id alone stays, so a late retry of it is refused.
import fs from 'node:fs'
import type { Pane, QueuedMessage, ReturnedMessage } from '../../shared/types'
import { writeJsonAtomicSync } from './atomicWrite'
import { CLIENT_ID } from './delivered'

const HELD_AGENTS = new Set(['codex', 'pi'])
const heldAgent = (p: Pane) => Boolean(p.agent && HELD_AGENTS.has(p.agent))
// Bounded grace for consecutive Pi follow-ups when a dispatched message never flips Pi to working
// (e.g., an instant slash command or a turn too fast to sample between polls).
export const PI_TURN_GRACE_MS = 5_000
export const RETURNED_TTL_MS = 3 * 24 * 3600_000
// Ids kept once their text was taken (a text nobody took yet is never cut).
export const RETURNED_MAX = 100
// How long a returned text waits for the device that pressed Stop, before any may take it.
export const RETURNED_LEASE_MS = 30_000

export const readyForHeld = (p: Pane) => {
  if (!heldAgent(p) || p.installing || p.stopped || p.lostToRestart) return false
  if (p.agent === 'pi') {
    return (p.status === 'idle' || p.status === 'done')
      && !p.prompt && !p.screen && !p.menu && !p.menuLeftOpen && !p.sending
  }
  return p.status !== 'working' && p.status !== 'blocked'
}

// Timed out, or the connection lost during the send (failure() in coreInput.ts): it may have been typed.
// Core's own error, or as failure() words it.
export const mayHaveReached = (e: unknown) => {
  const { code, kind, unconfirmed } = (e ?? {}) as { code?: string, kind?: string, unconfirmed?: boolean }
  return code === 'timeout' || unconfirmed === true || kind === 'timeout' || kind === 'disconnected'
}
export class HeldCancelledError extends Error {
  readonly code = 'held_cancelled'
  constructor() { super('Held message was cancelled before typing') }
}
export const isHeldCancelled = (e: unknown) => e instanceof HeldCancelledError || (e as { code?: string })?.code === 'held_cancelled'

// `pid`: the Pi that was running there (Pane.agentPid); `pane`: the interface's id of its conversation.
export interface HeldOwner { agent: string, pid?: number, pane?: string }
export interface HeldSendHooks { beforeType: () => Promise<void>, onPaste: () => void }
interface PiTurnGate { sentAt: number, stateSeq?: number, sawBusy: boolean }
export interface ReturnedRecord extends ReturnedMessage { terminal: string, at: number, by?: string, until?: number }

// On disk: the lists by core address, the ids being typed, whose they are, and what was given back.
export interface HeldSaved {
  held: Record<string, QueuedMessage[]>
  typing: string[]
  owners?: Record<string, HeldOwner>
  returned?: ReturnedRecord[]
}
export interface HeldStore { load: () => HeldSaved | null, save: (s: HeldSaved) => void }

// A file read by the server's user only. Unreadable (not missing): left as it is,
// the queue starts empty and is not written over it.
export function heldFile(file: string): HeldStore {
  let broken = false
  return {
    load() {
      try {
        const s = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!s || typeof s.held !== 'object' || !Array.isArray(s.typing)) throw new Error('bad held file')
        return s as HeldSaved
      } catch (e) {
        broken = (e as NodeJS.ErrnoException).code !== 'ENOENT'
        if (broken) console.error(`[held] ${file} is unreadable: held messages not restored, the file is left as it is`)
        return null
      }
    },
    save(s) {
      if (broken) return
      try { writeJsonAtomicSync(file, s) } catch { /* only a restart's resume is lost */ }
    },
  }
}

// `identify`: the pid of the agent running there now, read again just before typing.
export function createHeld(send: (p: Pane, q: QueuedMessage, hooks?: HeldSendHooks) => Promise<unknown>, now = Date.now, store?: HeldStore, identify: (p: Pane) => Promise<number | undefined> = async p => p.agentPid) {
  const held = new Map<string, QueuedMessage[]>() // by core address
  const owners = new Map<string, HeldOwner>() // address → originating agent/pane identity
  const sending = new Map<string, string>() // address → id currently scheduled/typing
  const typingStarted = new Set<string>() // ids whose paste actually started
  const manual = new Set<string>() // ids typed by their holder, not here
  const piTurnGate = new Map<string, PiTurnGate>() // prevents back-to-back Pi follow-ups before F1 starts its turn
  const stopping = new Map<string, number>() // address → Stops running there
  const stopped = new Set<string>() // ids being pasted when a Stop ran or Pi went: not tried again
  const seqs = new Map<string, number | undefined>() // address → last stateSeq seen
  let returned: ReturnedRecord[] = []
  let seq = 0

  const save = () => store?.save({
    held: Object.fromEntries(held),
    typing: [...sending.values(), ...manual],
    owners: Object.fromEntries(owners),
    ...(returned.length ? { returned } : {}),
  })
  const unsure = (address: string, id: string) => {
    const list = held.get(address)
    if (list) held.set(address, list.map(q => (q.id === id ? { ...q, state: 'failed' as const, reason: 'unseen' as const } : q)))
  }
  const remove = (address: string, id: string) => {
    const left = (held.get(address) || []).filter(q => q.id !== id)
    if (left.length) held.set(address, left)
    else {
      held.delete(address)
      owners.delete(address)
    }
  }
  const pruneReturned = () => {
    const fresh = returned.filter(r => now() - r.at < RETURNED_TTL_MS)
    const spare = fresh.filter(r => r.text === undefined).slice(0, -RETURNED_MAX)
    returned = fresh.filter(r => !spare.includes(r))
  }
  // Out of the queue for good. `by`: the device whose Stop did it, first to take them.
  const giveBack = (address: string, items: QueuedMessage[], why: ReturnedMessage['why'], by?: string) => {
    const pane = owners.get(address)?.pane ?? address
    for (const q of items) {
      if (!returned.some(r => r.id === q.id)) {
        returned.push({ id: q.id, pane, terminal: address, why, text: q.text, ...(q.pasted?.length ? { pasted: q.pasted } : {}), at: now(), ...(by ? { by, until: now() + RETURNED_LEASE_MS } : {}) })
      }
      remove(address, q.id)
    }
    pruneReturned()
  }
  // Not those whose paste started: their send's own outcome decides.
  const untyped = (address: string) => (held.get(address) || []).filter(q => !typingStarted.has(q.id))
  const noRetry = (address: string) => { for (const q of held.get(address) || []) if (typingStarted.has(q.id)) stopped.add(q.id) }
  // The agent they waited for is gone. Returns whether anything changed.
  const dropAddress = (address: string): boolean => {
    if (owners.get(address)?.agent === 'pi') {
      const back = untyped(address)
      noRetry(address)
      giveBack(address, back, 'gone')
      return back.length > 0
    }
    for (const q of held.get(address) || []) manual.delete(q.id)
    held.delete(address)
    owners.delete(address)
    return true
  }
  const matchesOwner = (address: string, p: Pane | undefined): p is Pane => {
    if (!p || !heldAgent(p) || p.stopped || p.lostToRestart) return false
    const owner = owners.get(address)
    if (p.agent !== (owner?.agent ?? 'codex')) return false
    return owner?.pid === undefined || p.agentPid === undefined || p.agentPid === owner.pid
  }
  const restored = store?.load()
  if (Array.isArray(restored?.returned)) returned = restored.returned.filter(r => typeof r?.id === 'string' && typeof r.pane === 'string' && typeof r.at === 'number')
  for (const [address, list] of Object.entries(restored?.held || {})) {
    if (!Array.isArray(list) || !list.length) continue
    held.set(address, list)
    const owner = restored?.owners?.[address]
    owners.set(address, owner?.agent ? owner : { agent: 'codex' })
    for (const id of restored!.typing) {
      const cut = list.find(q => q.id === id)
      if (cut && owner?.agent === 'pi') {
        // It may have been typed, its turn not started yet.
        giveBack(address, [cut], 'unsure')
        piTurnGate.set(address, { sentAt: now(), sawBusy: false })
      } else unsure(address, id)
    }
  }

  const publish = (panes: Pane[]) => {
    let changed = false
    for (const p of panes) if (p.coreAddress) seqs.set(p.coreAddress, p.stateSeq)
    for (const [address] of [...held]) {
      const p = panes.find(x => x.coreAddress === address)
      if (!matchesOwner(address, p)) { changed = dropAddress(address) || changed; continue }
      p.queued = held.get(address)
    }
    if (changed) save()
  }

  const drain = (panes: Pane[]) => {
    for (const [address, list] of [...held]) {
      const p = panes.find(x => x.coreAddress === address)
      if (!matchesOwner(address, p)) continue // given back or dropped by the next publish
      const pi = p.agent === 'pi'
      const g = piTurnGate.get(address)
      if (g && (p.status === 'working' || p.status === 'blocked')) g.sawBusy = true
      else if (g && readyForHeld(p)) {
        const seqMoved = p.stateSeq !== undefined && g.stateSeq !== undefined && p.stateSeq !== g.stateSeq
        if (g.sentAt !== Infinity && (g.sawBusy || seqMoved || now() - g.sentAt >= PI_TURN_GRACE_MS)) piTurnGate.delete(address)
      }
      const next = list.find(q => q.state === 'held' && !manual.has(q.id))
      if (next && readyForHeld(p) && !piTurnGate.has(address) && !sending.has(address)) {
        const listed = () => held.get(address)?.some(q => q.id === next.id)
        sending.set(address, next.id)
        save()
        const hooks: HeldSendHooks = {
          beforeType: async () => {
            if (pi && listed()) {
              const pid = await identify(p).catch(() => undefined)
              if (listed() && (pid === undefined || pid !== owners.get(address)?.pid)) giveBack(address, [next], 'gone')
            }
            if (!listed()) throw new HeldCancelledError()
          },
          onPaste: () => {
            typingStarted.add(next.id)
            // Its grace starts once it is typed, not while it waits behind another writer.
            if (pi) piTurnGate.set(address, { sentAt: Infinity, stateSeq: seqs.get(address), sawBusy: false })
          },
        }
        const typed = () => { const gate = piTurnGate.get(address); if (gate) gate.sentAt = now() }
        void send(p, next, hooks)
          .then(
            () => { remove(address, next.id); typed() },
            (e) => {
              if (isHeldCancelled(e)) return
              if (mayHaveReached(e)) {
                if (pi) giveBack(address, [next], 'unsure')
                else unsure(address, next.id)
                return typed()
              }
              piTurnGate.delete(address)
              if (stopped.has(next.id)) giveBack(address, [next], 'stop')
            },
          )
          .finally(() => {
            typingStarted.delete(next.id)
            stopped.delete(next.id)
            if (sending.get(address) === next.id) sending.delete(address)
            save()
          })
      }
      p.queued = held.get(address)
    }
  }

  return {
    list(address: string): QueuedMessage[] {
      return held.get(address) || []
    },
    // Given back (its text taken or not): this id is never typed.
    wasReturned(id: string): boolean {
      return returned.some(r => r.id === id)
    },
    // For the state: `text` until a device has it. A live terminal's conversation goes by its current id.
    returned(panes: Pane[]): ReturnedMessage[] {
      pruneReturned()
      return returned.map(({ id, pane, terminal, why, text, pasted, by, until }) => ({ id, pane: panes.find(p => p.coreAddress === terminal)?.id ?? pane, why, ...(text === undefined ? {} : { text }), ...(pasted ? { pasted } : {}), ...(by && until === undefined ? { by } : {}) }))
    },
    // A Stop is running there: a follow-up goes back, even if Pi is idle already.
    stopping: (address: string) => stopping.has(address),
    // A device takes a returned text: its own for good, as it may be in its field from then on
    // (asked again if this answer is lost). It then says it has it (`done`): only the id stays.
    take(id: string, by: string, done = false): boolean {
      const r = returned.find(x => x.id === id)
      if (!r || r.text === undefined || (r.by && r.by !== by && now() < (r.until ?? Infinity))) return false
      if (done) { delete r.text; delete r.pasted; delete r.by; delete r.until } else { r.by = by; delete r.until }
      save()
      return true
    },
    find(id: string, address?: string) {
      if (address !== undefined) {
        const queued = held.get(address)?.find(q => q.id === id)
        return queued ? { terminal: address, queued } : undefined
      }
      for (const [terminal, list] of held) {
        const queued = list.find(q => q.id === id)
        if (queued) return { terminal, queued }
      }
    },
    // `clientId`: the app's id for the bubble it already shows (app/utils/outbox.ts).
    // Sent again (its answer lost): the message already held is returned, not held twice.
    hold(p: Pane, text: string, clientId?: unknown, byHolder = false, pasted?: string[]): QueuedMessage {
      const address = p.coreAddress!
      const list = held.get(address) || []
      const own = typeof clientId === 'string' && CLIENT_ID.test(clientId) ? clientId : null
      const known = own && list.find(q => q.id === own)
      if (known) return known
      const q: QueuedMessage = {
        id: own || `held-${now().toString(36)}-${++seq}`,
        text,
        at: now(),
        state: 'held',
        ...(pasted?.length ? { pasted } : {}),
        ...(p.agent === 'pi' ? { followUp: true } : {}),
      }
      // Another Pi than the one the waiting ones are for: those go back, never to it.
      if (list.length && !matchesOwner(address, p)) dropAddress(address)
      held.set(address, [...(held.get(address) || []), q])
      if (p.agent) owners.set(address, { agent: p.agent, ...(p.agent === 'pi' ? { pid: p.agentPid ?? owners.get(address)?.pid, pane: p.id } : {}) })
      if (byHolder) manual.add(q.id)
      // Sent while a Stop runs: meant for the turn being stopped.
      if (stopping.has(address)) giveBack(address, [q], 'stop')
      save()
      return q
    },
    // The holder of a `manual` message is done with it: typed (gone), left to this
    // queue (false), or maybe typed ('unseen': never typed again).
    handOver(address: string, id: string, typed: boolean | 'unseen') {
      manual.delete(id)
      if (typed === 'unseen') unsure(address, id)
      else if (typed) remove(address, id)
      save()
    },
    // A Stop starts: what waits (or waits its turn to be typed) goes back, for the
    // device `by` first, and so does what arrives until the returned function is called.
    stop(address: string, by?: string): () => void {
      stopping.set(address, (stopping.get(address) ?? 0) + 1)
      const back = owners.get(address)?.agent === 'pi' ? untyped(address) : []
      noRetry(address)
      giveBack(address, back, 'stop', by)
      if (back.length) save()
      return () => {
        const left = (stopping.get(address) ?? 1) - 1
        if (left > 0) stopping.set(address, left)
        else stopping.delete(address)
      }
    },
    publish,
    drain,
    // With each new state: publishes the held messages, drops gone/replaced panes, and
    // types the oldest waiting message once ready.
    apply(panes: Pane[]) {
      publish(panes)
      drain(panes)
    },
  }
}

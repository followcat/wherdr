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
import fs from 'node:fs'
import type { Pane, QueuedMessage } from '../../shared/types'
import { writeJsonAtomicSync } from './atomicWrite'
import { CLIENT_ID } from './delivered'

const HELD_AGENTS = new Set(['codex', 'pi'])
const heldAgent = (p: Pane) => Boolean(p.agent && HELD_AGENTS.has(p.agent))
// Bounded grace for consecutive Pi follow-ups when a dispatched message never flips Pi to working
// (e.g., an instant slash command or a turn too fast to sample between polls).
export const PI_TURN_GRACE_MS = 5_000
const CANCELLED_TTL_MS = 10 * 60_000
const MAX_CANCELLED = 50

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

export interface HeldOwner { agent: string, bornAt?: number }
export interface HeldSendHooks { beforeType: () => void, onPaste: () => void }
interface PiTurnGate { sentAt: number, stateSeq?: number, since?: number, sawBusy: boolean }
interface CancelledRecord { id: string, at: number }

// On disk: the lists by core address, the ids being typed, and the owning agent/pane identity.
export interface HeldSaved {
  held: Record<string, QueuedMessage[]>
  typing: string[]
  owners?: Record<string, HeldOwner>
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

export function createHeld(send: (p: Pane, q: QueuedMessage, hooks?: HeldSendHooks) => Promise<unknown>, now = Date.now, store?: HeldStore) {
  const held = new Map<string, QueuedMessage[]>() // by core address
  const owners = new Map<string, HeldOwner>() // address → originating agent/pane identity
  const sending = new Map<string, string>() // address → id currently scheduled/typing
  const typingStarted = new Set<string>() // ids whose paste actually started
  const manual = new Set<string>() // ids typed by their holder, not here
  const gen = new Map<string, number>() // per-address cancellation generation
  const piTurnGate = new Map<string, PiTurnGate>() // prevents back-to-back Pi follow-ups before F1 starts its turn
  const cancelled = new Map<string, CancelledRecord[]>() // recently Stop-cleared ids, for cross-device sync
  let seq = 0

  const save = () => store?.save({
    held: Object.fromEntries(held),
    typing: [...sending.values(), ...manual],
    owners: Object.fromEntries(owners),
  })
  const unsure = (address: string, id: string) => {
    const list = held.get(address)
    if (list) held.set(address, list.map(q => (q.id === id ? { ...q, state: 'failed' as const, reason: 'unseen' as const } : q)))
  }
  const pruneCancelled = (address: string): CancelledRecord[] => {
    const list = cancelled.get(address)
    if (!list?.length) return []
    const cutoff = now() - CANCELLED_TTL_MS
    const fresh = list.filter(c => c.at > cutoff).slice(-MAX_CANCELLED)
    if (fresh.length) cancelled.set(address, fresh)
    else cancelled.delete(address)
    return fresh
  }
  const noteCancelled = (address: string, ids: string[]) => {
    if (!ids.length) return
    const cur = pruneCancelled(address)
    const known = new Set(cur.map(c => c.id))
    const at = now()
    for (const id of ids) if (!known.has(id)) cur.push({ id, at })
    cancelled.set(address, cur.slice(-MAX_CANCELLED))
  }
  const forgetCancelled = (address: string, ids: string[]) => {
    const cur = cancelled.get(address)
    if (!cur?.length || !ids.length) return
    const drop = new Set(ids)
    const left = cur.filter(c => !drop.has(c.id))
    if (left.length) cancelled.set(address, left)
    else cancelled.delete(address)
  }
  const dropAddress = (address: string) => {
    const list = held.get(address)
    if (list) for (const q of list) manual.delete(q.id)
    held.delete(address)
    owners.delete(address)
    piTurnGate.delete(address)
    gen.set(address, (gen.get(address) ?? 0) + 1)
  }
  const matchesOwner = (address: string, p: Pane | undefined): p is Pane => {
    if (!p || !heldAgent(p) || p.stopped || p.lostToRestart) return false
    const owner = owners.get(address)
    const expectedAgent = owner?.agent ?? 'codex'
    if (p.agent !== expectedAgent) return false
    if (owner?.bornAt !== undefined && p.bornAt !== undefined && p.bornAt !== owner.bornAt) return false
    return true
  }
  const restored = store?.load()
  for (const [address, list] of Object.entries(restored?.held || {})) {
    if (!Array.isArray(list) || !list.length) continue
    held.set(address, list)
    const owner = restored?.owners?.[address]
    owners.set(address, owner?.agent ? owner : { agent: 'codex' })
    let sawRestoredTyping = false
    for (const id of restored!.typing) {
      if (list.some(q => q.id === id)) sawRestoredTyping = true
      unsure(address, id)
    }
    // Conservative Pi turn gate after restart when an in-flight message became unseen.
    if (sawRestoredTyping && owners.get(address)?.agent === 'pi') {
      piTurnGate.set(address, { sentAt: now(), sawBusy: false })
    }
  }
  const remove = (address: string, id: string) => {
    const left = (held.get(address) || []).filter(q => q.id !== id)
    if (left.length) held.set(address, left)
    else {
      held.delete(address)
      owners.delete(address)
    }
  }

  const publish = (panes: Pane[]) => {
    const before = held.size
    for (const [address] of [...held]) {
      const p = panes.find(x => x.coreAddress === address)
      if (!matchesOwner(address, p)) { dropAddress(address); continue }
      p.queued = held.get(address)
    }
    for (const p of panes) {
      if (!p.coreAddress) continue
      const c = pruneCancelled(p.coreAddress)
      if (c.length) p.cancelledHeld = c.map(x => x.id)
    }
    if (held.size !== before) save()
  }

  const drain = (panes: Pane[]) => {
    const before = held.size
    for (const [address] of [...held]) {
      const p = panes.find(x => x.coreAddress === address)
      if (!matchesOwner(address, p)) { dropAddress(address); continue }
      const list = held.get(address)
      if (!list?.length) continue
      if (p.agent === 'pi' && piTurnGate.has(address)) {
        const g = piTurnGate.get(address)!
        if (p.status === 'working' || p.status === 'blocked') {
          g.sawBusy = true
        } else if (readyForHeld(p)) {
          const seqMoved = p.stateSeq !== undefined && g.stateSeq !== undefined && p.stateSeq !== g.stateSeq
          const sinceMoved = p.since !== undefined && g.since !== undefined && p.since !== g.since
          if (g.sawBusy || seqMoved || sinceMoved || now() - g.sentAt >= PI_TURN_GRACE_MS) {
            piTurnGate.delete(address)
          }
        }
      }
      const next = list.find(q => q.state === 'held' && !manual.has(q.id))
      const gated = p.agent === 'pi' && piTurnGate.has(address)
      if (next && readyForHeld(p) && !gated && !sending.has(address)) {
        const startGen = gen.get(address) ?? 0
        const snapAgent = p.agent
        sending.set(address, next.id)
        if (snapAgent === 'pi') {
          piTurnGate.set(address, { sentAt: now(), stateSeq: p.stateSeq, since: p.since, sawBusy: false })
        }
        save()
        const hooks: HeldSendHooks = {
          beforeType: () => {
            if ((gen.get(address) ?? 0) !== startGen || !held.get(address)?.some(q => q.id === next.id)) {
              throw new HeldCancelledError()
            }
          },
          onPaste: () => { typingStarted.add(next.id) },
        }
        void send(p, next, hooks)
          .then(
            () => {
              remove(address, next.id)
              if (snapAgent === 'pi' && piTurnGate.has(address)) {
                const g = piTurnGate.get(address)!
                if (!g.sawBusy) g.sentAt = now()
              }
            },
            (e) => {
              if (isHeldCancelled(e)) {
                if (snapAgent === 'pi') piTurnGate.delete(address)
                return
              }
              if (mayHaveReached(e)) unsure(address, next.id)
              else if (snapAgent === 'pi' && !typingStarted.has(next.id)) piTurnGate.delete(address)
            },
          )
          .finally(() => {
            typingStarted.delete(next.id)
            if (sending.get(address) === next.id) sending.delete(address)
            save()
          })
      }
      p.queued = held.get(address)
    }
    if (held.size !== before) save()
  }

  return {
    list(address: string): QueuedMessage[] {
      return held.get(address) || []
    },
    cancelledIds(address: string): string[] {
      return pruneCancelled(address).map(c => c.id)
    },
    wasCancelled(address: string, id: string): boolean {
      return pruneCancelled(address).some(c => c.id === id)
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
      }
      held.set(address, [...list, q])
      if (p.agent) owners.set(address, { agent: p.agent, ...(p.bornAt !== undefined ? { bornAt: p.bornAt } : {}) })
      if (byHolder) manual.add(q.id)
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
    // Clear waiting (not yet pasted, non-manual) held messages for an address and return them
    // in queue order. Bumps the per-address generation so any worker still waiting in inTurn()
    // aborts before typing.
    takeHeld(address: string): QueuedMessage[] {
      gen.set(address, (gen.get(address) ?? 0) + 1)
      piTurnGate.delete(address)
      const list = held.get(address)
      if (!list?.length) return []
      const taken: QueuedMessage[] = []
      const kept: QueuedMessage[] = []
      for (const q of list) {
        if (q.state === 'held' && !manual.has(q.id) && !typingStarted.has(q.id)) taken.push(q)
        else kept.push(q)
      }
      if (!taken.length) return []
      if (kept.length) held.set(address, kept)
      else {
        held.delete(address)
        owners.delete(address)
      }
      noteCancelled(address, taken.map(q => q.id))
      save()
      return taken
    },
    // Restore messages taken by `takeHeld` when the interrupt call failed before reaching core.
    putBack(address: string, items: QueuedMessage[], owner?: HeldOwner) {
      if (!items.length) return
      const cur = held.get(address) || []
      const known = new Set(cur.map(q => q.id))
      const add = items.filter(q => !known.has(q.id))
      if (!add.length) return
      held.set(address, [...add, ...cur])
      if (owner && !owners.has(address)) owners.set(address, owner)
      forgetCancelled(address, add.map(q => q.id))
      save()
    },
    publish,
    drain,
    // With each new state: publishes held/cancelled records, drops gone/replaced panes, and
    // types the oldest waiting message once ready.
    apply(panes: Pane[]) {
      publish(panes)
      drain(panes)
    },
  }
}

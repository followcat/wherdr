// Messages of each conversation shown before the server confirms them (see
// utils/outbox.ts). Sends of a conversation go out one after the other, in
// the order they were typed, whatever each one takes on the server.
import { nextTick, reactive, watch } from 'vue'
import type { ChatItem, Pane, QueuedMessage, ReturnedMessage } from '#shared/types'
import { type OutboxItem, type RecentSend, SendTimeout, TAB_BEAT_MS, addSending, adoptHeld, askReceipt, beat, chainSend, dropLanded, failLocal, fromSaved, isRepeat, mergeSaved, newOutboxId, prune, recentSends, removedElsewhere, resend, returnHeld, settle, tabOwns, toSave } from '~/utils/outbox'
import { tl } from '~/utils/i18n'
import { sendMessage } from './useActions'
import { ApiError, api, herdrState, toast } from './useHerdr'
import { useDraft } from './useDraft'
import { restoreDraft } from '~/utils/queuedCancel'
import { landedIn } from '~/utils/pendingQueue'

// Plain module state: it outlives the views (switching conversations while sending).
const boxes = reactive(new Map<string, OutboxItem[]>())
// What still needs the user also outlives a reload (utils/outbox.ts toSave):
// stored per conversation, gone once confirmed. Other tabs share that storage:
// each one writes only its own records (mergeSaved).
const KEY = 'outbox:'
// Sending when the page went away: back into its field at the first read of
// its conversation, unless it is there (outboxLanded).
const unsure = new Map<string, OutboxItem[]>()
// The ids of each conversation this tab made or loaded.
const owned = new Map<string, Set<string>>()
const own = (paneId: string, list: OutboxItem[]) => {
  const ids = owned.get(paneId) || new Set<string>()
  for (const q of list) ids.add(q.id)
  owned.set(paneId, ids)
}
// The ids of each conversation this tab last found or wrote in storage: one
// missing there now was removed by another tab (removedElsewhere).
const seen = new Map<string, Set<string>>()
const stored = (paneId: string): unknown => {
  try { return JSON.parse(localStorage.getItem(KEY + paneId) || 'null') } catch { return null }
}
// This tab's id, kept across its reloads (sessionStorage), and when each open
// tab was last alive. A page going away releases its id (pagehide): one still
// alive at load belongs to another live page (sessionStorage copied by
// window.open or a duplicated tab), so this page takes a new one.
const TABS = 'outbox-tabs'
let tab = ''
const tabs = (): unknown => {
  try { return JSON.parse(localStorage.getItem(TABS) || 'null') } catch { return null }
}
if (import.meta.client) {
  const before = beat(tabs(), '', Date.now())
  try {
    tab = sessionStorage.getItem('outbox-tab') || ''
    if (!tab || tab in before) tab = newOutboxId()
    sessionStorage.setItem('outbox-tab', tab)
  } catch { tab = newOutboxId() }
  const live = beat(before, tab, Date.now())
  const alive = () => { try { localStorage.setItem(TABS, JSON.stringify(beat(tabs(), tab, Date.now()))) } catch { /* not shared */ } }
  addEventListener('pagehide', () => {
    try {
      const rest = beat(tabs(), tab, Date.now())
      delete rest[tab]
      localStorage.setItem(TABS, JSON.stringify(rest))
    } catch { /* not shared */ }
  })
  const raw: Record<string, unknown> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(KEY)) raw[k.slice(KEY.length)] = stored(k.slice(KEY.length))
    }
  } catch { /* nothing restored */ }
  // Read before this tab notes itself alive again: its own records stay its own.
  const saved = fromSaved(raw, tabOwns(tab, live, Date.now()))
  alive()
  setInterval(alive, TAB_BEAT_MS)
  for (const [id, list] of Object.entries(saved.boxes)) { boxes.set(id, list); own(id, list) }
  for (const [id, list] of Object.entries(saved.back)) { unsure.set(id, list); own(id, list) }
  for (const id of new Set([...boxes.keys(), ...unsure.keys()])) seen.set(id, new Set([...outboxFor(id), ...(unsure.get(id) || [])].map(q => q.id)))
}
const setList = (map: Map<string, OutboxItem[]>, paneId: string, list: OutboxItem[]) => {
  if (list.length) map.set(paneId, list)
  else map.delete(paneId)
}
function save(paneId: string) {
  if (!import.meta.client) return
  const now = stored(paneId)
  let mine = [...toSave(boxes.get(paneId) || [], tab), ...(unsure.get(paneId) || []).map(q => ({ ...q, tab }))]
  const gone = removedElsewhere(now, seen.get(paneId) || new Set(), mine)
  if (gone.size) {
    setList(boxes, paneId, outboxFor(paneId).filter(q => !gone.has(q.id)))
    setList(unsure, paneId, (unsure.get(paneId) || []).filter(q => !gone.has(q.id)))
    mine = mine.filter(q => !gone.has(q.id))
  }
  own(paneId, [...(boxes.get(paneId) || []), ...mine])
  const keep = mergeSaved(now, owned.get(paneId)!, mine)
  try {
    if (keep.length) localStorage.setItem(KEY + paneId, JSON.stringify(keep))
    else localStorage.removeItem(KEY + paneId)
    seen.set(paneId, new Set(mine.map(q => q.id)))
  } catch { /* storage full or blocked: kept for this page only */ }
}
const chains = new Map<string, Promise<unknown>>()
// The last send of a conversation: a message sent once it has ended does not wait.
export const outboxLast = (paneId: string) => chains.get(paneId)
const recent = new Map<string, RecentSend[]>()
// When the last successful read of each conversation started (see utils/outbox.ts prune).
const reads = new Map<string, number>()

// ChatView: a read of this conversation's transcript, started at `at`, answered.
export function outboxRead(paneId: string, at: number) {
  if (at > (reads.get(paneId) ?? 0)) reads.set(paneId, at)
}

// The composer's submit, before it sends: false when the same text went to
// this conversation a moment ago (utils/outbox.ts isRepeat), true otherwise,
// and the send is remembered for the next one.
export function claimSend(paneId: string, text: string, now = Date.now()): boolean {
  const list = recent.get(paneId) || []
  if (isRepeat(list, text, now)) return false
  recent.set(paneId, [...recentSends(list, now), { text, at: now }])
  return true
}

// A send that did not go (refused, failed): the same text may go again at once.
export function releaseSend(paneId: string, text: string) {
  const list = (recent.get(paneId) || []).filter(s => s.text !== text)
  if (list.length) recent.set(paneId, list)
  else recent.delete(paneId)
}

const update = (paneId: string, f: (l: OutboxItem[]) => OutboxItem[]) => {
  setList(boxes, paneId, f(boxes.get(paneId) || []))
  save(paneId)
}

export function outboxFor(paneId: string): OutboxItem[] { return boxes.get(paneId) || [] }

// ChatView, after a read of the conversation (`items`: its loaded pages): a
// "Not sent" or "Sending…" record whose message is there was delivered, so it
// goes, here and in storage (utils/outbox.ts dropLanded). A message that was
// still sending when the page reloaded comes back into the field only if it
// is not there.
// A photo Claude turned into an image counts only for a send the server
// confirmed it typed (Pane.delivered), or pasted with its outcome unknown
// (Pane.unconfirmed), see pendingQueue.ts landedIn.
export function outboxLanded(paneId: string, items: ChatItem[]) {
  const p = herdrState.value.panes.find(x => x.id === paneId)
  const receipts = new Set(p?.delivered || [])
  const pasted = new Map((p?.unconfirmed || []).map(s => [s.id, s]))
  const landed = (q: OutboxItem) => landedIn(q, items, receipts.has(q.id) || (pasted.get(q.id) ?? false))
  const lost = unsure.get(paneId)
  if (lost) {
    unsure.delete(paneId)
    // Another tab may have found it already (and removed it from storage).
    const elsewhere = removedElsewhere(stored(paneId), seen.get(paneId) || new Set(), lost)
    const back = lost.filter(q => !elsewhere.has(q.id) && !landed(q))
    for (const q of back) restoreDraft(useDraft(paneId), q.text, [], true)
    if (back.length) toast(tl('A message was still sending when the page reloaded: it is back in the field, check the conversation before sending it again'))
  }
  const list = outboxFor(paneId)
  const next = dropLanded(list, landed)
  if (next.length !== list.length) update(paneId, () => next)
  else if (lost) save(paneId)
}

// Send after the earlier sends of this conversation (utils/outbox.ts
// chainSend); the bubble moves to the server's record, or to "Not sent" if the
// request fails, "Not confirmed" if its answer was lost (the network, no
// answer in time), "Already sent at HH:MM" if the server refused it as a
// repeat (error rethrown).
function deliver(p: Pane | undefined, paneId: string, id: string, text: string, force = false, followUp = false): Promise<QueuedMessage | null> {
  const run = chainSend(chains.get(paneId), signal => sendMessage(p, paneId, text, id, signal, force, followUp))
  chains.set(paneId, run)
  return run.then(
    (q) => { update(paneId, l => settle(l, id, q, Date.now())); return q },
    (err) => {
      // Given back by the server (a Stop): its text comes by outboxReturned, never "Not sent".
      if (err instanceof ApiError && err.code === 'cancelled') {
        update(paneId, l => l.filter(x => x.id !== id))
        return null
      }
      // Typed, its Enter lost (or no answer from core): never "Not sent" with a
      // Retry that would type it again; it stays as sent, the toast says to check.
      if (err instanceof ApiError && (err.unconfirmed || err.code === 'timeout')) update(paneId, l => settle(l, id, null, Date.now()))
      else if (err instanceof ApiError && err.code === 'already_sent' && err.at) update(paneId, l => failLocal(l, id, { repeatAt: err.at }))
      // No answer from wherdr itself (network, deadline, a proxy's 502, a body
      // that is not JSON): maybe sent. The server's record of the id first
      // (askReceipt): typed, it is a sent message; held, it stays held;
      // otherwise "Not confirmed", its Retry never types it twice.
      else if (!(err instanceof ApiError) || err.unanswered) {
        const ask = (signal: AbortSignal) => api<{ delivery?: string }>(`/api/delivery?pane_id=${encodeURIComponent(paneId)}&client_id=${encodeURIComponent(id)}`, undefined, signal)
        return askReceipt(ask, ms => new Promise(res => setTimeout(res, ms))).then((seen) => {
          if (seen === 'sent') { update(paneId, l => settle(l, id, null, Date.now())); return null }
          if (seen === 'queued') {
            const held: QueuedMessage = { id, text, at: Date.now(), state: 'held', ...(followUp ? { followUp: true } : {}) }
            update(paneId, l => settle(l, id, held, Date.now()))
            return held
          }
          update(paneId, l => failLocal(l, id, { lost: true }))
          throw shown(err)
        })
      }
      else update(paneId, l => failLocal(l, id))
      throw shown(err)
    },
  )
}

const shown = (err: unknown) => err instanceof SendTimeout
  ? new Error(tl('No answer from the server: check the conversation before sending it again.', 'Pas de réponse du serveur : vérifie la conversation avant de le renvoyer.'))
  : err

// A message: its bubble at once ("Sending…"), then the send.
export function outboxSend(p: Pane | undefined, paneId: string, text: string, followUp = false): Promise<QueuedMessage | null> {
  const id = newOutboxId()
  update(paneId, l => addSending(l, id, text, Date.now(), followUp))
  return deliver(p, paneId, id, text, false, followUp)
}

// Retry of a message the server never got (or may have: the server never
// types an id twice). `force`: Send anyway, past "Already sent".
export function outboxRetry(p: Pane | undefined, paneId: string, id: string, force = false): Promise<QueuedMessage | null> {
  const q = outboxFor(paneId).find(x => x.id === id)
  if (!q) return Promise.resolve(null)
  update(paneId, l => resend(l, id))
  return deliver(p, paneId, id, q.text, force, Boolean(q.followUp))
}

// Cancel of a message the server never got: its text (photo paths included).
export function outboxDrop(paneId: string, id: string): string {
  const q = outboxFor(paneId).find(x => x.id === id)
  update(paneId, l => l.filter(x => x.id !== id))
  return q ? q.text : ''
}

// A record the server returned for a send made outside the outbox (the
// conversation's run buttons, a file dropped on the terminal…).
export function outboxAdd(paneId: string, q: QueuedMessage) {
  update(paneId, l => [...l.filter(x => x.id !== q.id), { ...q, settledAt: Date.now() }])
}

// A Stop took this message back into the field (Composer.interrupt): its
// sent bubble goes, never shown twice nor "Sending…" for good.
export function outboxTakenBack(paneId: string, text: string) {
  const gone = (q: OutboxItem) => q.settledAt !== undefined && !q.local && q.state !== 'held' && q.text.trim() === text.trim()
  if (outboxFor(paneId).some(gone)) update(paneId, l => l.filter(q => !gone(q)))
}

export function outboxPrune(paneId: string, server: QueuedMessage[], delivered?: string[], returned?: string[]) {
  if (boxes.has(paneId)) update(paneId, l => prune(l, server, Date.now(), reads.get(paneId) ?? 0, delivered, returned))
}

// With each state, for every conversation with messages here or held for it on
// the server (open or not): the messages the server holds for its Codex show
// here too, from any device and after a reload (adoptHeld). Codex gone (exited,
// or stopped by its update) while messages waited for it on the server: they
// come back into that conversation's message field, after what is typed there,
// on each device that showed them, in one of its tabs (one that gave it back
// removed it from storage). A held message whose sending timed out ('unseen':
// it may have reached Codex) comes back too, for the user to check. Then the
// server's records prune the rest. A failed or partial state (stateOk false)
// changes nothing.
export function outboxSync(paneId: string, p: Pane | undefined, stateOk: boolean) {
  if (!stateOk) return
  const server = p?.queued || []
  const gone = !p || Boolean(p.stopped)
  const shown = outboxFor(paneId)
  const adopted = adoptHeld(shown, server)
  if (adopted !== shown) update(paneId, () => adopted)
  const list = outboxFor(paneId)
  const elsewhere = removedElsewhere(stored(paneId), seen.get(paneId) || new Set(), list.filter(q => q.state === 'held' && !q.local))
  const { kept, back } = returnHeld(list.filter(q => !elsewhere.has(q.id)), server, gone)
  if (back.length || elsewhere.size) update(paneId, () => kept)
  if (back.length) {
    for (const text of back) restoreDraft(useDraft(paneId), text, [], true)
    toast(gone
      ? tl('Codex stopped before your message reached it: it is back in the field')
      : tl('Codex may not have received your message: it is back in the field, check before sending it again'))
  }
  outboxPrune(paneId, server, p?.delivered, herdrState.value.returned?.map(r => r.id))
}

// Pi's follow-ups the server gave back (HerdrState.returned): the first device in use to
// take one gets its text into that conversation's field, then says so. An answer lost on
// the way is asked again: the server keeps the text until then, and the ids this browser
// put in a field are remembered, so none comes twice.
const TAKEN = 'outbox-returned'
const RETURNED_RETRY_MS = 5000
const settledBack = new Set<string>()
// This browser's id, kept across its tabs and reloads: a text it took is no other's to take,
// so a lost answer or a closed tab leaves it to be found here again.
const DEVICE = 'outbox-device'
let device = ''
export function outboxDevice(): string {
  if (device) return device
  try {
    device = localStorage.getItem(DEVICE) || newOutboxId()
    localStorage.setItem(DEVICE, device)
  } catch { device ||= tab }
  return device
}
let taking = false
let takeAgain: ReturnType<typeof setTimeout> | undefined
const takenBefore = (): string[] => {
  try { const l = JSON.parse(localStorage.getItem(TAKEN) || '[]'); return Array.isArray(l) ? l : [] } catch { return [] }
}
export async function outboxReturned() {
  if (taking || document.hidden) return
  const next = () => herdrState.value.returned?.find(r => r.text !== undefined && (!r.by || r.by === outboxDevice()) && !settledBack.has(r.id) && !skipped.has(r.id))
  const skipped = new Set<string>() // another device's for now, or no answer
  const back: ReturnedMessage[] = []
  taking = true
  for (let r = next(); r; r = next()) {
    const say = (done: boolean) => api<{ yours: boolean }>('/api/returned', { id: r!.id, by: outboxDevice(), done }, AbortSignal.timeout(10_000))
    try {
      if (!takenBefore().includes(r.id)) {
        if (!(await say(false)).yours) { skipped.add(r.id); continue }
        if (takenBefore().includes(r.id)) { settledBack.add(r.id); continue } // another tab was first
        releaseSend(r.pane, r.text!)
        restoreDraft(useDraft(r.pane), r.text!, r.pasted ?? [], true)
        back.push(r)
        try { localStorage.setItem(TAKEN, JSON.stringify([...takenBefore(), r.id].slice(-100))) } catch { /* this page only */ }
        await nextTick() // the draft is stored
      }
      await say(true)
      settledBack.add(r.id)
    } catch { skipped.add(r.id) }
  }
  taking = false
  clearTimeout(takeAgain)
  if (skipped.size) takeAgain = setTimeout(outboxReturned, RETURNED_RETRY_MS)
  if (!back.length) return
  const n = back.length, why = back[0]!.why
  toast(why === 'unsure' ? tl('Pi may not have received your message: it is back in the field, check before sending it again')
    : why === 'gone' ? tl('Pi stopped before your message reached it: it is back in the field')
      : n === 1 ? tl('Your queued follow-up is back in the field') : tl(`${n} queued follow-ups are back in the field`))
}
if (import.meta.client) document.addEventListener('visibilitychange', () => void outboxReturned())

watch(herdrState, (s) => {
  if (s.ok) void outboxReturned()
  const held = s.ok ? s.panes.filter(p => p.queued?.some(q => q.state === 'held')).map(p => p.id) : []
  for (const id of new Set([...boxes.keys(), ...unsure.keys(), ...held])) outboxSync(id, s.panes.find(x => x.id === id), s.ok)
})

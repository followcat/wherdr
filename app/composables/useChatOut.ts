// The whole text of the outputs a list reply cut (server/utils/chatTrim.ts).
//
// An item with `outFull` shows only a head and a tail; this module asks
// GET /api/chat/out for the rest once, and keeps it for the app session, per
// pane and identity — so a tab switch or a re-read does not fetch it again.
// The state is module-level (utils/outStore.ts, like the chat state kept across
// tab switches, utils/chatKeep.ts): the view that mounts again reads it back.
//
// The server only keeps a full text it sent in a list reply, so after a restart,
// a deploy or 30 idle minutes it answers 404. A miss then reloads the
// conversation once with an empty token (ChatView registers that reload): the
// full list puts the texts back, and the fetch is retried once. Only a stale
// identity or a second miss is a refusal. A refusal is shown, never silent, and
// the view clears it when the list next reloads (clearRefused).
import { reactive } from 'vue'
import type { ChatItem } from '#shared/types'
import { chatOutPath, outRefOf, type OutRef } from '~/utils/chatOut'
import { busyOuts, clearOutStore, fullTexts, outKey, refusedOuts } from '~/utils/outStore'
import { api } from './useHerdr'
import { copyCode } from './useCodeRun'

// Reactive views of the plain store, so a fetched text repaints the view.
const full = reactive(fullTexts)
const busy = reactive(busyOuts)
const refused = reactive(refusedOuts)

// Per pane, the view's reload of that conversation with an empty token (ChatView).
const reloads = new Map<string, () => Promise<void>>()

// Whether the whole text of this identity is already fetched.
export const hasFullOut = (pane: string, ref: OutRef) => full.has(outKey(pane, ref))

// The whole text fetched for this item, or null (not asked for, or refused).
export function fullOut(pane: string, it: Pick<ChatItem, 'toolId' | 'toolAt' | 'ref' | 'job' | 'outKey'>): string | null {
  const ref = outRefOf(it)
  return ref ? full.get(outKey(pane, ref)) ?? null : null
}
export const outLoading = (pane: string, it: Pick<ChatItem, 'toolId' | 'toolAt' | 'ref' | 'job'>) => {
  const ref = outRefOf(it)
  return ref ? busy.has(outKey(pane, ref)) : false
}
export const outRefused = (pane: string, it: Pick<ChatItem, 'toolId' | 'toolAt' | 'ref' | 'job'>) => {
  const ref = outRefOf(it)
  return ref ? refused.has(outKey(pane, ref)) : false
}

// A view registers how to reload its conversation (with an empty token) so a
// missing full text can be restored; one view per pane.
export function registerOutReload(pane: string, reload: () => Promise<void>): void {
  reloads.set(pane, reload)
}
export function unregisterOutReload(pane: string, reload: () => Promise<void>): void {
  if (reloads.get(pane) === reload) reloads.delete(pane)
}

// The list reloaded: its texts are back (or the item is gone), so a refusal is
// over. Only the entries of this pane, and only a refusal.
export function clearRefused(pane: string): void {
  const prefix = `${pane}|`
  for (const k of [...refused.keys()]) if (k.startsWith(prefix)) refused.delete(k)
}

// Fetches the whole text for this item (once), or returns the one kept.
// null: refused (the caller shows it) or failed.
export async function fetchFullOut(pane: string, file: string | null, it: ChatItem): Promise<string | null> {
  const ref = outRefOf(it)
  return ref ? fetchByRef(pane, file, ref) : null
}

// A 404 from /api/chat/out: the server forgot (or never kept) this text. A
// stale identity (409) is not a miss to reload for.
function isNotFound(e: unknown): boolean {
  const err = e as { code?: string, status?: number } | null
  return Boolean(err) && (err!.code === 'not_found' || err!.status === 404)
}

// Same, for an identity the view echoed back (a trimmed output's data attribute).
export async function fetchByRef(pane: string, file: string | null, ref: OutRef, retried = false): Promise<string | null> {
  const key = outKey(pane, ref)
  const kept = full.get(key)
  if (kept !== undefined) return kept
  if (busy.has(key)) return null
  busy.add(key)
  try {
    const r = await api<{ text: string }>(chatOutPath(pane, file, ref), undefined, AbortSignal.timeout(15_000))
    if (typeof r?.text !== 'string') { refused.add(key); return null }
    refused.delete(key)
    full.set(key, r.text)
    return r.text
  } catch (e) {
    const reload = reloads.get(pane)
    if (!retried && reload && isNotFound(e)) {
      // The server forgot the list's texts: reload it once (the full reply puts
      // them back), then retry. The reload clears past refusals itself.
      busy.delete(key)
      try { await reload() } finally { /* the retry decides */ }
      return fetchByRef(pane, file, ref, true)
    }
    refused.add(key)
    return null
  } finally {
    busy.delete(key)
  }
}

// Copy of an output: the whole text when it was cut, the text held otherwise.
// A cut output whose whole text is refused is never copied as the trimmed form:
// the toast says so and nothing (or the caller's fallback) is written.
// Returns whether the whole text was copied where it mattered.
export async function copyOut(pane: string, file: string | null, it: ChatItem, held: string): Promise<void> {
  if (!it.outFull) { await copyCode(held); return }
  const whole = await fetchFullOut(pane, file, it)
  if (whole !== null) { await copyCode(whole); return }
  toast(t('The whole output isn’t available'), true)
}

// The pane's outputs leave with it (a closed pane), and a lock clears the app.
export function forgetOut(pane: string): void {
  const prefix = `${pane}|`
  reloads.delete(pane)
  for (const m of [full, refused]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k)
  for (const k of [...busy]) if (k.startsWith(prefix)) busy.delete(k)
}

// Every pane with an entry of any kind (a closed pane's outputs leave by it).
export function outPanes(): string[] {
  const panes = new Set<string>()
  for (const m of [full, refused, busy]) for (const k of m.keys()) panes.add(k.slice(0, k.indexOf('|')))
  for (const p of reloads.keys()) panes.add(p)
  return [...panes]
}

// A closed pane's outputs are dropped (its id is not in `alive`).
export function forgetGoneOuts(alive: ReadonlySet<string>): void {
  for (const pane of outPanes()) if (!alive.has(pane)) forgetOut(pane)
}
export function clearOuts(): void {
  reloads.clear()
  clearOutStore()
}

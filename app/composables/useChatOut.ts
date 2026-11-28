// The whole text of the outputs a list reply cut (server/utils/chatTrim.ts).
//
// An item with `outFull` shows only a head and a tail; this module asks
// GET /api/chat/out for the rest once, and keeps it for the app session, per
// pane and identity — so a tab switch or a re-read does not fetch it again.
// The state is module-level (utils/outStore.ts, like the chat state kept across
// tab switches, utils/chatKeep.ts): the view that mounts again reads it back.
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

// Fetches the whole text for this item (once), or returns the one kept.
// null: refused (the caller may reload its list) or failed.
export async function fetchFullOut(pane: string, file: string | null, it: ChatItem): Promise<string | null> {
  const ref = outRefOf(it)
  return ref ? fetchByRef(pane, file, ref) : null
}

// Same, for an identity the view echoed back (a trimmed output's data attribute).
export async function fetchByRef(pane: string, file: string | null, ref: OutRef): Promise<string | null> {
  const key = outKey(pane, ref)
  const kept = full.get(key)
  if (kept !== undefined) return kept
  if (refused.has(key) || busy.has(key)) return null
  busy.add(key)
  try {
    const r = await api<{ text: string }>(chatOutPath(pane, file, ref), undefined, AbortSignal.timeout(15_000))
    if (typeof r?.text !== 'string') { refused.add(key); return null }
    full.set(key, r.text)
    return r.text
  } catch {
    refused.add(key)
    return null
  } finally {
    busy.delete(key)
  }
}

// Copy of an output: the whole text when it was cut, the text held otherwise.
export async function copyOut(pane: string, file: string | null, it: ChatItem, held: string): Promise<void> {
  const text = it.outFull ? (await fetchFullOut(pane, file, it)) ?? held : held
  await copyCode(text)
}

// The pane's outputs leave with it (a closed pane), and a lock clears the app.
export function forgetOut(pane: string): void {
  const prefix = `${pane}|`
  for (const m of [full, refused]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k)
  for (const k of [...busy]) if (k.startsWith(prefix)) busy.delete(k)
}
export const clearOuts = clearOutStore

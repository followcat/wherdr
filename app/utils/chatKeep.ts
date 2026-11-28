// A conversation's chat state, kept across tab switches.
//
// A tab switch unmounts ChatView (the router replaces the page), so its `chat`
// state — the token, the item count (`n`), the items and the scroll anchor —
// went with it: back in the pane, ChatView asked again with an empty token and
// the server sent the whole list (a large conversation costs 40–55 KB gzipped
// on every switch). This module keeps that state per pane identity, so the
// view that mounts again shows the list at once and polls with its token and
// count: the reply is then a delta or "unchanged", never the full list.
//
// The token stays valid because the server remembers the list it sent (chatDelta
// on the server). A trimmed output (server/utils/chatTrim.ts) is what the token
// signs, so a state kept here matches what the server remembers.
//
// Bounded: a few panes, least recently used first out, and a pane's entry
// leaves as soon as its pane is gone (see forgetPanes).
import type { ChatItem, ClaudeQueueEntry } from '#shared/types'

export interface KeptChat {
  file: string | null
  token: string
  tailStart: number | null
  older: ChatItem[]
  olderCursor: number
  tail: ChatItem[]
  queue: ClaudeQueueEntry[]
}

// The pane's process identity, as ChatView compares it (identityOf): the same
// pane id showing another agent, session, process start or machine is another
// conversation, and must not get the kept state of the old one.
export interface ChatIdentity {
  pane: string
  session?: string | null
  agent?: string | null
  coreAddress?: string | null
  agentSession?: string | null
  machine?: string | null
  bornAt?: number | null
}

const MAX_PANES = 6
const MAX_ITEMS = 2000

const kept = new Map<string, KeptChat>()

export function chatIdentityKey(id: ChatIdentity): string {
  return JSON.stringify([
    id.session ?? null, id.pane, id.agent ?? null, id.coreAddress ?? null,
    id.agentSession ?? null, id.machine ?? null, id.bornAt ?? null,
  ])
}

// The state kept for this identity, if any (touched: it is the most recent).
export function takeKeptChat(key: string): KeptChat | null {
  const c = kept.get(key)
  if (!c) return null
  kept.delete(key)
  kept.set(key, c)
  return c
}

// The state kept for this identity without taking it (a speculative preload
// reads its token and count; ChatView still restores it on mounting).
export function peekKeptChat(key: string): KeptChat | null {
  return kept.get(key) ?? null
}

// Keeps a pane's state, as the least recently used one leaves. An item list
// longer than the bound keeps its end (the bottom is what the view re-reads;
// a kept tail past MAX_ITEMS would only make the next delta bigger).
export function keepChat(key: string, c: KeptChat): void {
  const cap = MAX_ITEMS - c.older.length
  const tail = cap > 0 && c.tail.length > cap ? c.tail.slice(c.tail.length - cap) : c.tail
  kept.delete(key)
  // A kept list bigger than the bound is not worth its memory: the full list
  // comes back once, then the pane keeps a smaller one.
  if (c.older.length + tail.length > MAX_ITEMS) return
  kept.set(key, tail === c.tail ? c : { ...c, tail })
  while (kept.size > MAX_PANES) kept.delete(kept.keys().next().value!)
}

export function forgetChat(key: string): void {
  kept.delete(key)
}

// The panes still open (herdrState): a key naming a pane that is gone leaves.
export function forgetGonePanes(alive: ReadonlySet<string>): void {
  for (const key of [...kept.keys()]) {
    const pane = JSON.parse(key)[1] as string
    if (!alive.has(pane)) kept.delete(key)
  }
}

// Tests and a lock (offline, another session): nothing kept survives.
export function clearKeptChats(): void { kept.clear() }

export function keptChats(): { keys: string[], items: number } {
  let items = 0
  for (const c of kept.values()) items += c.older.length + c.tail.length
  return { keys: [...kept.keys()], items }
}

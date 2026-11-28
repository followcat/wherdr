// The whole text of the outputs a list reply cut (server/utils/chatTrim.ts),
// served by GET /api/chat/out. Bounded twice — per pane and in total, by the
// bytes kept and the number of entries — the least recently served leaving
// first; a closed pane's entries go with it (server/utils/state.ts).
//
// Keys are the identity the view already has for an item: a job's id, a tool
// call's id with the revision of its outcome, or its `ref` in the transcript.
// A key found under another revision is stale (the call's outcome changed):
// refused, never served as the newer text.
import type { OutRef } from './chatTrim'

interface Entry { text: string, bytes: number, at: number }
export interface ChatOutStore {
  put(pane: string, key: string, rev: string, text: string): void
  get(pane: string, key: string, rev: string): { text: string } | 'stale' | null
  forget(pane: string): void
  panes(): string[]
  stats(): { panes: number, bytes: number, entries: number }
}

const MAX_BYTES = 48 * 1024 * 1024 // all panes together
const MAX_PANE_BYTES = 8 * 1024 * 1024
const MAX_ENTRIES = 4096
const TTL_MS = 30 * 60 * 1000 // since last stored or served

export function createChatOut({ now = Date.now, maxBytes = MAX_BYTES, maxPaneBytes = MAX_PANE_BYTES, maxEntries = MAX_ENTRIES, ttl = TTL_MS } = {}): ChatOutStore {
  // pane -> identity -> entry; the store's own clock orders the LRU.
  const panes = new Map<string, Map<string, Entry>>()
  const paneBytes = new Map<string, number>()
  let total = 0
  let entries = 0

  const drop = (pane: string, key: string) => {
    const m = panes.get(pane)
    const e = m?.get(key)
    if (!m || !e) return
    m.delete(key)
    total -= e.bytes
    entries--
    paneBytes.set(pane, (paneBytes.get(pane) || 0) - e.bytes)
    if (!m.size) { panes.delete(pane); paneBytes.delete(pane) }
  }
  // Expired, then the least recently used past the budget. Per-pane eviction
  // runs anyway; the global one only when a pane overflows many small ones.
  const prune = () => {
    const t = now()
    const all: { pane: string, key: string, at: number }[] = []
    for (const [pane, m] of panes) {
      for (const [key, e] of m) {
        if (t - e.at > ttl) drop(pane, key)
        else all.push({ pane, key, at: e.at })
      }
    }
    if (total <= maxBytes && entries <= maxEntries) return
    all.sort((a, b) => a.at - b.at)
    for (const x of all) {
      if (total <= maxBytes && entries <= maxEntries) break
      drop(x.pane, x.key)
    }
  }
  function evictPane(pane: string, m: Map<string, Entry>) {
    while (m.size && (paneBytes.get(pane) || 0) > maxPaneBytes) drop(pane, m.keys().next().value!)
  }

  // Move an entry to the end of its pane's Map: a Map keeps insertion order, so
  // the first key is the least recently used. A `get` or a repeated `put`
  // touches the entry, so eviction drops the genuinely oldest (see evictPane).
  const touch = (m: Map<string, Entry>, k: string, e: Entry) => {
    m.delete(k)
    m.set(k, e)
  }

  return {
    put(pane, key, rev, text) {
      const k = `${rev}\0${key}`
      let m = panes.get(pane)
      if (!m) panes.set(pane, m = new Map())
      const was = m.get(k)
      if (was) { was.at = now(); touch(m, k, was); return }
      const bytes = Buffer.byteLength(text, 'utf8')
      // A text bigger than the whole per-pane budget: keeping it would empty
      // the pane's other outputs for one. Never kept (the route refuses it).
      if (bytes > maxPaneBytes) return
      m.set(k, { text, bytes, at: now() })
      total += bytes
      entries++
      paneBytes.set(pane, (paneBytes.get(pane) || 0) + bytes)
      evictPane(pane, m)
      prune()
    },
    get(pane, key, rev) {
      const m = panes.get(pane)
      if (!m) return null
      const k = `${rev}\0${key}`
      const e = m.get(k)
      if (e) {
        if (now() - e.at > ttl) { drop(pane, k); return null }
        e.at = now()
        touch(m, k, e)
        return { text: e.text }
      }
      // Another revision of this identity: its outcome changed since the list
      // was sent. The client must ask again (its list reloads), not get old text.
      const suffix = `\0${key}`
      for (const other of m.keys()) if (other.endsWith(suffix)) return 'stale'
      return null
    },
    forget(pane) {
      const m = panes.get(pane)
      if (!m) return
      for (const key of [...m.keys()]) drop(pane, key)
    },
    panes: () => [...panes.keys()],
    stats: () => ({ panes: panes.size, bytes: total, entries }),
  }
}

export const chatOut = createChatOut()

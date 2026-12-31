// Data readable offline, and shown at once when a view opens while the network
// catches up. The service worker never stores the APIs.
// IndexedDB, one record each: the home state, the quotas, the board's last summary, Home's
// other sections (Alfred, the coordinators, the task agents, the tasks to review), and every
// conversation kept (`chats`, keyed by pane), with a small index of the
// conversations (`index`: when each was used, its size) to bound the whole.
// Opening a conversation reads its record only. Writes are grouped: what changes
// waits in memory and goes in one transaction at most every WRITE_MS (and at
// once when the page is hidden); reads see what waits.
import type { ChatItem, ClaudeQueueEntry, HerdrState, Quotas } from '#shared/types'
import type { BoardSummary, SummaryCard } from '#shared/pm/boardSummary'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { TaskAgent } from '#shared/pm/taskAgents'
import type { ToHandle } from '#shared/pm/board'
import type { AlfredView } from '../composables/useCoordinators'
import { splitId, LOCAL } from '../../shared/ids'
import { mayReadOffline, readOfflineAccess } from './offlineAccess'

export const MAX_MESSAGES = 160
export const MAX_CHATS = 12
export const MAX_BYTES = 4 * 1024 * 1024
export const CHAT_BYTES = 220 * 1024
export const WRITE_MS = 2000

// `file`: the transcript the items come from (a re-read from another one starts again).
// `queue`: messages the agent holds and has not taken yet, so not in `items`.
export interface SavedChat { id: string, items: ChatItem[], at: number, file?: string | null, queue?: ClaudeQueueEntry[] }
export interface SavedHome { state: HerdrState, quotas: Quotas | null, at: number }
export interface SavedBoard { active: BoardSummary, done: SummaryCard[] }
export interface HomeSections { alfred: AlfredView, coordinators: CoordinatorView[], agents: Record<string, TaskAgent>, handle: ToHandle[] }
// Each section as last saved, null when none is kept.
export type SavedSections = { [K in keyof HomeSections]: HomeSections[K] | null }
// One kept conversation: when it was last opened (`used`) and its size in bytes.
export interface ChatEntry { id: string, used: number, bytes: number }

const bytesOf = (v: unknown) => JSON.stringify(v).length * 2

// The end of a conversation, bounded in messages and in bytes.
export function trimChat(items: ChatItem[]): { items: ChatItem[], bytes: number } {
  const out = items.slice(-MAX_MESSAGES)
  const sizes = out.map(bytesOf)
  let total = sizes.reduce((a, b) => a + b, 0)
  let from = 0
  while (from < out.length && total > CHAT_BYTES) total -= sizes[from++]!
  return { items: from ? out.slice(from) : out, bytes: total }
}

// Which conversations to keep: those of panes still open (a pane of a machine
// that does not answer now is kept: it may still be there), the most recently
// used first, at most MAX_CHATS and MAX_BYTES with the other records.
export function pruneIndex(index: ChatEntry[], state: HerdrState | null | undefined, otherBytes: number): { keep: ChatEntry[], drop: string[] } {
  let keep = index.slice()
  if (state?.ok) {
    const alive = new Set(state.panes.map(p => p.id))
    const online = new Set([LOCAL, ...(state.machines || []).filter(m => m.status === 'online').map(m => m.key)])
    keep = keep.filter(c => alive.has(c.id) || !online.has(splitId(c.id).machine))
  }
  keep = keep.sort((a, b) => b.used - a.used).slice(0, MAX_CHATS)
  let total = otherBytes + keep.reduce((a, c) => a + c.bytes, 0)
  while (keep.length && total > MAX_BYTES) total -= keep.pop()!.bytes
  const kept = new Set(keep.map(c => c.id))
  return { keep, drop: index.filter(c => !kept.has(c.id)).map(c => c.id) }
}

// ------------------------------------------------------------ IndexedDB
const DB = 'wherdr-offline'
let dbPromise: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2)
    const timeout = setTimeout(() => reject(new Error('IndexedDB unavailable')), 3000)
    r.onupgradeneeded = (e) => {
      const d = r.result
      d.createObjectStore('kv')
      d.createObjectStore('chats')
      // Version 1 kept everything in one record: its home state and conversations move over.
      if (e.oldVersion === 1 && d.objectStoreNames.contains('snapshot')) {
        const tx = r.transaction!
        const get = tx.objectStore('snapshot').get('current')
        get.onsuccess = () => {
          const old = get.result
          const kv = tx.objectStore('kv')
          if (old?.home?.state) {
            kv.put({ state: old.home.state, at: old.home.at }, 'home')
            if (old.home.quotas) kv.put(old.home.quotas, 'quotas')
          }
          const index: ChatEntry[] = []
          for (const c of Array.isArray(old?.chats) ? old.chats : []) {
            if (typeof c?.id !== 'string' || !Array.isArray(c.items)) continue
            tx.objectStore('chats').put({ id: c.id, items: c.items, at: c.at }, c.id)
            index.push({ id: c.id, used: c.used || c.at || 0, bytes: bytesOf(c.items) })
          }
          kv.put(index, 'index')
          d.deleteObjectStore('snapshot')
        }
      }
    }
    r.onsuccess = () => { clearTimeout(timeout); resolve(r.result) }
    r.onerror = () => { clearTimeout(timeout); reject(r.error) }
    r.onblocked = () => { clearTimeout(timeout); reject(new Error('IndexedDB blocked')) }
  })
  return dbPromise.catch((e) => { dbPromise = null; throw e })
}
function get<T>(store: 'kv' | 'chats', key: string): Promise<T | undefined> {
  return db().then(d => new Promise<T | undefined>((resolve, reject) => {
    const r = d.transaction(store).objectStore(store).get(key)
    r.onsuccess = () => resolve(r.result as T | undefined)
    r.onerror = () => reject(r.error)
  })).catch(() => undefined)
}

// The index as another tab may have left it, with this tab's waiting
// conversations put first (`used`: when each was last opened here).
export function mergeIndex(stored: ChatEntry[], chats: Map<string, number>, used: Map<string, number>, now = Date.now()): ChatEntry[] {
  let next = stored.filter(e => typeof e?.id === 'string' && !chats.has(e.id))
  next = next.map(e => (used.has(e.id) ? { ...e, used: used.get(e.id)! } : e))
  return [...[...chats].map(([id, bytes]) => ({ id, used: used.get(id) || now, bytes })), ...next]
}

// ------------------------------------------------------------ waiting writes
interface Pending {
  home?: { state: HerdrState, at: number }
  quotas?: Quotas
  board?: SavedBoard
  // Each as JSON, by its record's key.
  sections: Map<string, string>
  // Trimmed when written (trimChat): a streaming conversation is saved at every read.
  chats: Map<string, SavedChat>
  used: Map<string, number>
  prune?: HerdrState
}
const none = (): Pending => ({ sections: new Map(), chats: new Map(), used: new Map() })
let pending = none()
let timer: ReturnType<typeof setTimeout> | null = null
let writing: Promise<void> = Promise.resolve()
const sectionKey = (name: keyof HomeSections) => `section:${name}`
const SECTION_KEYS = (['alfred', 'coordinators', 'agents', 'handle'] as const).map(sectionKey)
// The size of a stored record (a section is stored as its JSON), 0 when there is none.
const recordBytes = (v: unknown) => (typeof v === 'string' ? v.length * 2 : v ? bytesOf(v) : 0)
// The sections' JSON as last saved by this tab: an unchanged one is not written again.
const lastSections = new Map<string, string>()

function schedule() {
  if (timer) return
  timer = setTimeout(flushOffline, WRITE_MS)
}
// Writes what waits, in one transaction. Also called when the page is hidden.
export function flushOffline(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null }
  const p = pending
  pending = none()
  if (!p.home && !p.quotas && !p.board && !p.sections.size && !p.chats.size && !p.used.size && !p.prune) return writing
  writing = writing.then(() => write(p)).catch(() => {})
  return writing
}
async function write(p: Pending) {
  try {
    const d = await db()
    const records = new Map<string, unknown>(p.sections)
    if (p.home) records.set('home', p.home)
    if (p.quotas) records.set('quotas', p.quotas)
    if (p.board) records.set('boardSummary', p.board)
    const written = new Map([...records].map(([key, v]) => [key, recordBytes(v)]))
    const chatsIn = new Map([...p.chats].map(([id, c]) => {
      const t = trimChat(c.items)
      // Bounded with the items: a queue that does not fit is left to the next read.
      const queueBytes = bytesOf(c.queue ?? [])
      const queue = t.bytes + queueBytes <= CHAT_BYTES ? c.queue ?? [] : []
      return [id, { chat: { ...c, items: t.items, queue }, bytes: t.bytes + (queue.length ? queueBytes : 0) }] as const
    }))
    await new Promise<void>((resolve, reject) => {
      const tx = d.transaction(['kv', 'chats'], 'readwrite')
      const kv = tx.objectStore('kv')
      const chats = tx.objectStore('chats')
      for (const [key, v] of records) kv.put(v, key)
      // The removed Board's record, left by an older version.
      kv.delete('board')
      // The index and the kept conversations read in this transaction, not
      // remembered: another tab (the installed app and a browser tab) writes
      // them too, and a record left out of the index would never be removed.
      const storedIndex = kv.get('index')
      // The records not written now count toward MAX_BYTES too, at the size any tab left them.
      const stored = new Map(['home', 'quotas', 'boardSummary', ...SECTION_KEYS].filter(key => !written.has(key)).map(key => [key, kv.get(key)]))
      const storedKeys = chats.getAllKeys()
      storedKeys.onsuccess = () => {
        const keys = new Set(storedKeys.result.map(String))
        // Entries whose record is gone (cleared elsewhere) leave the index too.
        const entries = (Array.isArray(storedIndex.result) ? storedIndex.result as ChatEntry[] : []).filter(e => keys.has(e?.id))
        const next = mergeIndex(entries, new Map([...chatsIn].map(([id, c]) => [id, c.bytes])), p.used)
        const sizeOf = (key: string) => written.get(key) ?? recordBytes(stored.get(key)?.result)
        let others = sizeOf('home') + sizeOf('quotas') + sizeOf('boardSummary')
        // A section that does not fit is not kept: Home reads it again.
        for (const key of SECTION_KEYS) {
          const bytes = sizeOf(key)
          if (others + bytes > MAX_BYTES) kv.delete(key)
          else others += bytes
        }
        const { keep } = pruneIndex(next, p.prune, others)
        const kept = new Set(keep.map(c => c.id))
        for (const [id, c] of chatsIn) if (kept.has(id)) chats.put(c.chat, id)
        for (const k of storedKeys.result) if (!kept.has(String(k))) chats.delete(k)
        kv.put(keep, 'index')
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } catch {
    // Quota, private browsing, eviction: live reading kept. The next read tries its sections again.
    for (const [key, json] of p.sections) if (lastSections.get(key) === json) lastSections.delete(key)
  }
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushOffline() })
  window.addEventListener('pagehide', () => { flushOffline() })
}

// ------------------------------------------------------------ API
export async function readHome(): Promise<SavedHome | null> {
  const [home, quotas] = await Promise.all([
    pending.home ? Promise.resolve(pending.home) : get<{ state: HerdrState, at: number }>('kv', 'home'),
    pending.quotas ? Promise.resolve(pending.quotas) : get<Quotas>('kv', 'quotas'),
  ])
  if (!home?.state || !Array.isArray(home.state.panes) || !Array.isArray(home.state.workspaces)) return null
  return { state: home.state, quotas: quotas || null, at: home.at }
}
export async function readQuotas(): Promise<Quotas | null> {
  return pending.quotas || (await get<Quotas>('kv', 'quotas')) || null
}
export async function readBoardSummary(): Promise<SavedBoard | null> {
  const b = pending.board || await get<SavedBoard>('kv', 'boardSummary')
  return b && Array.isArray(b.active?.cards) && Array.isArray(b.active.projects) && Array.isArray(b.done) ? b : null
}
// Checks the lease itself, and again once read: it may have ended meanwhile.
export async function readHomeSections(): Promise<SavedSections | null> {
  if (!mayReadOffline(readOfflineAccess())) return null
  const read = async (name: keyof HomeSections): Promise<unknown> => {
    const json = pending.sections.get(sectionKey(name)) ?? await get<string>('kv', sectionKey(name))
    try { return json ? JSON.parse(json) : null } catch { return null }
  }
  const [alfred, coordinators, agents, handle] = await Promise.all([read('alfred'), read('coordinators'), read('agents'), read('handle')])
  if (!mayReadOffline(readOfflineAccess())) return null
  const list = <T>(v: unknown) => (Array.isArray(v) ? v as T[] : null)
  const object = <T>(v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as T : null)
  return { alfred: object<AlfredView>(alfred), coordinators: list<CoordinatorView>(coordinators), agents: object<Record<string, TaskAgent>>(agents), handle: list<ToHandle>(handle) }
}
export async function readChat(id: string): Promise<SavedChat | null> {
  const c = pending.chats.get(id) || await get<SavedChat>('chats', id)
  return c && Array.isArray(c.items) && Number.isFinite(c.at) ? c : null
}
export function saveHome(state: HerdrState, quotas?: Quotas | null) {
  pending.home = { state, at: Date.now() }
  if (quotas) pending.quotas = quotas
  // Closed panes leave the conversations kept.
  pending.prune = state
  schedule()
}
export function saveQuotas(quotas: Quotas) {
  pending.quotas = quotas
  schedule()
}
export function saveBoardSummary(board: SavedBoard) {
  pending.board = board
  schedule()
}
// A section Home just read: kept only while this device may read offline, and when it changed.
export function saveHomeSection<K extends keyof HomeSections>(name: K, value: HomeSections[K]) {
  if (!mayReadOffline(readOfflineAccess())) return
  const key = sectionKey(name)
  const json = JSON.stringify(value)
  if (!json || lastSections.get(key) === json) return
  lastSections.set(key, json)
  pending.sections.set(key, json)
  schedule()
}
export function saveChat(id: string, items: ChatItem[], file: string | null = null, queue: ClaudeQueueEntry[] = []) {
  pending.chats.set(id, { id, items, at: Date.now(), file, queue })
  pending.used.set(id, Date.now())
  schedule()
}
export function touchChat(id: string) {
  pending.used.set(id, Date.now())
  schedule()
}
export async function clearOffline() {
  if (timer) { clearTimeout(timer); timer = null }
  pending = none()
  lastSections.clear()
  writing = writing.then(async () => {
    try {
      const d = await db()
      await new Promise<void>((resolve, reject) => {
        const tx = d.transaction(['kv', 'chats'], 'readwrite')
        tx.objectStore('kv').clear()
        tx.objectStore('chats').clear()
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
    } catch { /* nothing kept to clear */ }
  })
  return writing
}

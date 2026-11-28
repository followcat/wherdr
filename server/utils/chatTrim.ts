// Large outputs in list replies: cut in the middle, the whole text on demand.
//
// A conversation's bytes are mostly tool output: `out` fields of tens of KB,
// re-sent on every /api/chat reply (incremental ones included, once the output
// is inside the changed suffix). A list reply now carries a short head and tail
// of each such output, marked `outFull` (the whole text's size in bytes), and
// GET /api/chat/out serves the whole text for the item the view names.
//
// The identity is the one the view already holds: a job's id, a tool call's id
// with the revision of its outcome (`toolAt`), or the item's `ref` in its
// transcript. An item with none of them (a Claude "!" output, an omp call) gets
// `outKey`, a stable digest of the item as trimmed — the view echoes it back.
// Every identity is bound to the exact item it was cut from, so a call whose
// outcome moved on is another identity (an unknown one): the client reloads its
// list rather than show text that no longer is the item's.
//
// chatDelta signs the items a reply carries, so the trimmed form is what it
// remembers and compares: a trimmed list still gives a delta, and the client's
// "Show all" never changes the conversation's token (it fetches beside it).
import { createHash } from 'node:crypto'
import type { ChatItem, ToolUpdate } from '../../shared/types'
import { TRIM_CUT, TRIM_HEAD, TRIM_LIMIT, TRIM_TAIL } from '../../shared/chatTrim'
import { chatOut, type ChatOutStore } from './chatOut'

export { TRIM_CUT, TRIM_HEAD, TRIM_LIMIT, TRIM_TAIL }

const bytesOf = (s: string) => Buffer.byteLength(s, 'utf8')

// The longest prefix of `text` that fits in `maxBytes`, without splitting a
// character (a lone surrogate would encode as a replacement character).
function headEnd(text: string, maxBytes: number): number {
  let lo = 0
  let hi = Math.min(text.length, maxBytes)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (bytesOf(text.slice(0, mid)) <= maxBytes) lo = mid
    else hi = mid - 1
  }
  // A high surrogate at the cut belongs with its low half: move back.
  const c = text.charCodeAt(lo - 1)
  if (lo > 0 && c >= 0xd800 && c <= 0xdbff) lo--
  return lo
}

// The shortest suffix of `text` that fits in `maxBytes`, on a character boundary.
function tailStart(text: string, maxBytes: number): number {
  const min = Math.max(0, text.length - maxBytes)
  let lo = min
  let hi = text.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (bytesOf(text.slice(mid)) <= maxBytes) hi = mid
    else lo = mid + 1
  }
  const c = text.charCodeAt(lo)
  if (c >= 0xdc00 && c <= 0xdfff) lo++
  return lo
}

// The cut form of a text over the threshold, with its whole size in bytes
// (null for a text that stays whole). Head and tail end on a line break.
export function trimText(text: string, limit = TRIM_LIMIT, head = TRIM_HEAD, tail = TRIM_TAIL): { text: string, bytes: number } | null {
  // A UTF-8 character is at most 4 bytes: below a quarter of the limit, the
  // byte count cannot reach it.
  if (text.length * 4 <= limit) return null
  const bytes = bytesOf(text)
  if (bytes <= limit) return null
  let end = headEnd(text, head)
  // Keep whole lines: back up to the last line break in the head, unless that
  // would drop most of it.
  const nl = end > 0 ? text.lastIndexOf('\n', end - 1) : -1
  if (nl >= 0 && nl + 1 >= end / 2) end = nl + 1
  let start = tailStart(text, tail)
  // The tail starts on a line of its own.
  const next = text.indexOf('\n', start)
  if (next >= 0 && next + 1 < text.length) start = next + 1
  return { text: text.slice(0, end) + TRIM_CUT + text.slice(start), bytes }
}

// How the view names an item to ask for its whole output: a job's id, a tool
// call's id with its outcome's revision, the item's `ref`, or (for an item
// with none of them) the `outKey` this module put on it. app/utils/chatOut.ts
// mirrors outRefOf.
export interface OutRef { key: string, rev: string }
export function outIdentity(it: Pick<ChatItem, 'toolId' | 'toolAt' | 'ref' | 'job' | 'outKey'>): OutRef | null {
  if (it.job?.id) return { key: `j:${it.job.id}`, rev: '' }
  if (it.toolId) return { key: `t:${it.toolId}`, rev: it.toolAt === undefined ? '' : String(it.toolAt) }
  if (it.ref) return { key: `r:${it.ref}`, rev: '' }
  if (it.outKey) return { key: `k:${it.outKey}`, rev: '' }
  return null
}

// A stable digest of the item an output was cut from: what it shows, its
// place, and the whole text's own digest (two look-alike outputs stay apart).
export function outKeyOf(it: ChatItem, full: string): string {
  const h = createHash('sha1')
  h.update(JSON.stringify([it.role, it.ts, it.text, it.toolId ?? null, it.ref ?? null, it.toolAt ?? null, it.job?.id ?? null]))
  h.update('\0')
  h.update(createHash('sha1').update(full).digest())
  return h.digest('hex').slice(0, 16)
}

// The out-like text an item carries (shared/types.ts): a job's output, omp's
// tool view, or the item's own `out` (bash, cmd, the readers' tool results).
type OutField = 'job' | 'omp' | 'out'
function outField(it: ChatItem): OutField | null {
  if (it.job && typeof it.job.out === 'string') return 'job'
  if (it.omp && typeof it.omp.out === 'string') return 'omp'
  if (typeof it.out === 'string') return 'out'
  return null
}

// The item with its output cut, or the item itself (same object) when it stays
// whole. The input is never changed: transcripts hand out cached copies.
export function trimItem(pane: string, it: ChatItem, store: ChatOutStore = chatOut): ChatItem {
  const field = outField(it)
  if (!field) return it
  const full = field === 'job' ? it.job!.out : field === 'omp' ? it.omp!.out : it.out
  if (typeof full !== 'string') return it
  // A whole output below a quarter of the limit cannot reach it (see trimText).
  if (full.length * 4 <= TRIM_LIMIT) return it
  const cut = trimText(full)
  if (!cut) return it
  // An item with no identity of its own gets one that lives with the cut only.
  const outKey = it.toolId || it.ref || it.job?.id || it.outKey ? it.outKey : outKeyOf(it, full)
  let next: ChatItem
  if (field === 'job') next = { ...it, outFull: cut.bytes, job: { ...it.job!, out: cut.text } }
  else if (field === 'omp') next = { ...it, outFull: cut.bytes, omp: { ...it.omp!, out: cut.text } }
  else next = { ...it, outFull: cut.bytes, out: cut.text }
  if (outKey) next.outKey = outKey
  const why = outIdentity(next)
  if (!why) return it // no way to ask for it back: keep it whole
  store.put(pane, why.key, why.rev, full)
  return next
}

export function trimChatItems(pane: string, items: ChatItem[], store: ChatOutStore = chatOut): ChatItem[] {
  let out: ChatItem[] | null = null
  for (const [i, it] of items.entries()) {
    const t = trimItem(pane, it, store)
    if (t === it) continue
    ;(out ??= items.slice())[i] = t
  }
  return out ?? items
}

// A late outcome replaces a call's whole outcome (shared/types.ts ToolUpdate):
// the same cut, remembered under the call's id and revision.
export function trimToolUpdates(pane: string, updates: ToolUpdate[], store: ChatOutStore = chatOut): ToolUpdate[] {
  return updates.map((u) => {
    if (!u.out || u.out.length * 4 <= TRIM_LIMIT) return u
    const cut = trimText(u.out)
    if (!cut) return u
    store.put(pane, `t:${u.id}`, u.at === undefined ? '' : String(u.at), u.out)
    return { ...u, out: cut.text, outFull: cut.bytes }
  })
}

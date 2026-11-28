// Large outputs cut for list replies (server/utils/chatTrim.ts) and the store
// behind GET /api/chat/out (server/utils/chatOut.ts).
import { describe, expect, it } from 'vitest'
import { createChatOut } from '../server/utils/chatOut'
import { TRIM_CUT, TRIM_HEAD, TRIM_LIMIT, TRIM_TAIL, outIdentity, outKeyOf, trimChatItems, trimItem, trimText, trimToolUpdates } from '../server/utils/chatTrim'
import { nextTail } from '../app/utils/chatTail'
import type { ChatItem } from '../shared/types'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
// A bash command and its output, long enough to be cut.
const lines = (n: number, p = 'line') => Array.from({ length: n }, (_, i) => `${p} ${i}: ${'x'.repeat(40)}`).join('\n')
const big = lines(400)
const bash = (out = big): ChatItem => ({ role: 'bash', text: 'pnpm build', out, ts: '2026-01-01T00:00:00.000Z' })

describe('trimText', () => {
  it('leaves a text at or below the threshold whole', () => {
    expect(trimText('a'.repeat(TRIM_LIMIT))).toBeNull()
    expect(trimText('a'.repeat(TRIM_LIMIT * 4))).not.toBeNull()
  })
  it('keeps a head and a tail, on line breaks, with the whole size', () => {
    const t = trimText(big)!
    expect(t.text).toContain(TRIM_CUT)
    expect(t.bytes).toBe(bytes(big))
    const [head, tail] = t.text.split(TRIM_CUT)
    expect(bytes(head!)).toBeLessThanOrEqual(TRIM_HEAD)
    expect(bytes(tail!)).toBeLessThanOrEqual(TRIM_TAIL)
    // Whole lines, from the two ends of the text.
    expect(big.startsWith(head!)).toBe(true)
    expect(big.endsWith(tail!)).toBe(true)
    expect(head!.endsWith('\n')).toBe(true)
  })
  it('cuts multibyte text without splitting a character', () => {
    const text = ('é'.repeat(60) + '日本語テキスト\n').repeat(200)
    const t = trimText(text)!
    const [head, tail] = t.text.split(TRIM_CUT)
    // The cut falls on a line break, so both halves decode to whole text.
    expect(head).toMatch(/\n$/)
    expect(text.startsWith(head!)).toBe(true)
    expect(text.endsWith(tail!)).toBe(true)
    // No replacement character on either side of the cut.
    expect(t.text.includes('\uFFFD')).toBe(false)
    expect(bytes(t.text)).toBeLessThanOrEqual(TRIM_HEAD + TRIM_TAIL + bytes(TRIM_CUT))
  })
  it('cuts inside a single very long line without a replacement character', () => {
    const text = 'é'.repeat(5000)
    const t = trimText(text)!
    const [head, tail] = t.text.split(TRIM_CUT)
    expect(bytes(head!)).toBeLessThanOrEqual(TRIM_HEAD)
    expect(head).toMatch(/^é+$/)
    expect(tail).toMatch(/^é+$/)
  })
})

describe('trimItem', () => {
  it('cuts a long output and keeps the whole text in the store', () => {
    const store = createChatOut()
    const out = trimItem('p', bash(), store)
    expect(out.outFull).toBe(bytes(big))
    expect(out.out).toContain(TRIM_CUT)
    // The identity of a bash item with no toolId/ref is a content key.
    const why = outIdentity(out)!
    expect(why.key).toMatch(/^k:[0-9a-f]{16}$/)
    expect(store.get('p', why.key, '')).toEqual({ text: big })
  })
  it('leaves a short output whole (same object)', () => {
    const it = bash('ok')
    expect(trimItem('p', it, createChatOut())).toBe(it)
  })
  it('gives a tool call its toolId and revision as identity', () => {
    const store = createChatOut()
    const it: ChatItem = { role: 'tool', name: 'Bash', text: 'run', toolId: 'c1', toolAt: 412, out: big, ts: null }
    const out = trimItem('p', it, store)
    expect(out.toolId).toBe('c1')
    expect(store.get('p', 't:c1', '412')).toEqual({ text: big })
    // A newer revision of the same call is another identity: the old one is stale.
    expect(store.get('p', 't:c1', '900')).toBe('stale')
  })
  it('cuts a job output and an omp tool output, each under its own identity', () => {
    const store = createChatOut()
    const job: ChatItem = { role: 'job', text: '', ts: null, job: { id: 'bg_1', tool: 'task', out: big } }
    const out = trimItem('p', job, store)
    expect(out.job!.out).toContain(TRIM_CUT)
    expect(store.get('p', 'j:bg_1', '')).toEqual({ text: big })
    const omp: ChatItem = { role: 'tool', name: 'Bash', text: 'npm', ts: null, omp: { title: 'Bash', target: 'npm', out: big } }
    const tr = trimItem('p', omp, store)
    expect(tr.omp!.out).toContain(TRIM_CUT)
    // No toolId/ref: a content key, distinct from the bash item's above.
    expect(outIdentity(tr)!.key).toMatch(/^k:/)
  })
  it('does not change the item it was given', () => {
    const it = bash()
    const before = JSON.stringify(it)
    trimItem('p', it, createChatOut())
    expect(JSON.stringify(it)).toBe(before)
  })
})

describe('outKeyOf', () => {
  it('tells apart two outputs that look alike', () => {
    const a = outKeyOf(bash(), big)
    const b = outKeyOf(bash(), `${big}\nmore`)
    expect(a).not.toBe(b)
    expect(outKeyOf(bash(), big)).toBe(a) // stable
  })
})

describe('trimChatItems and trimToolUpdates', () => {
  it('cuts only the items that need it, keeping the array otherwise', () => {
    const items = [bash('short'), bash(), { role: 'user', text: 'hi', ts: null } as ChatItem]
    const out = trimChatItems('p', items, createChatOut())
    expect(out).not.toBe(items)
    expect(out[0]).toBe(items[0])
    expect(out[1]!.outFull).toBe(bytes(big))
    expect(out[2]).toBe(items[2])
  })
  it('cuts a late outcome and remembers it under the call id and revision', () => {
    const store = createChatOut()
    const [u] = trimToolUpdates('p', [{ id: 'c1', at: 42, out: big }], store)
    expect(u!.out).toContain(TRIM_CUT)
    expect(u!.outFull).toBe(bytes(big))
    expect(store.get('p', 't:c1', '42')).toEqual({ text: big })
  })
})

describe('the chatOut store', () => {
  it('bounds each pane and forgets a closed one', () => {
    const store = createChatOut({ maxPaneBytes: 3000, maxBytes: 1_000_000 })
    store.put('p', 'k:a', '', 'a'.repeat(2000))
    store.put('p', 'k:b', '', 'b'.repeat(2000)) // over the pane budget: the oldest leaves
    expect(store.get('p', 'k:a', '')).toBeNull()
    expect(store.get('p', 'k:b', '')).toEqual({ text: 'b'.repeat(2000) })
    expect(store.stats().panes).toBe(1)
    store.forget('p')
    expect(store.get('p', 'k:b', '')).toBeNull()
    expect(store.stats()).toEqual({ panes: 0, bytes: 0, entries: 0 })
  })
  // Per-pane eviction is LRU, not FIFO: a hit (get) or a repeated put moves the
  // entry to the end, so the oldest *used* entry leaves first.
  it('keeps a recently read output when the pane overflows', () => {
    const store = createChatOut({ maxPaneBytes: 3000, maxBytes: 1_000_000 })
    store.put('p', 'k:a', '', 'a'.repeat(2000))
    store.put('p', 'k:b', '', 'b'.repeat(2000)) // over budget: k:a (oldest) leaves
    expect(store.get('p', 'k:a', '')).toBeNull()

    // a, b, then read a again: b is now the oldest, then c overflows the pane.
    const s2 = createChatOut({ maxPaneBytes: 5000, maxBytes: 1_000_000 })
    s2.put('p', 'k:a', '', 'a'.repeat(2000))
    s2.put('p', 'k:b', '', 'b'.repeat(2000))
    expect(s2.get('p', 'k:a', '')).not.toBeNull() // a hit moves a to the end
    s2.put('p', 'k:c', '', 'c'.repeat(2000)) // 6000 > 5000: the LRU (b) leaves
    expect(s2.get('p', 'k:b', '')).toBeNull()
    expect(s2.get('p', 'k:a', '')).toEqual({ text: 'a'.repeat(2000) })
    expect(s2.get('p', 'k:c', '')).toEqual({ text: 'c'.repeat(2000) })
  })
  it('expires an entry not served for a while', () => {
    let t = 0
    const store = createChatOut({ now: () => t, ttl: 1000 })
    store.put('p', 'k:a', '', 'x')
    t = 900
    expect(store.get('p', 'k:a', '')).toEqual({ text: 'x' })
    t = 2000
    expect(store.get('p', 'k:a', '')).toBeNull()
  })
})

// A trimmed list still gives a delta: the signatures are of the trimmed form
// the client holds, so a poll with the token and count is incremental, and the
// client's "Show all" (a separate fetch) never changes that token.
describe('chatDelta over trimmed items', () => {
  it('sends a delta for a trimmed list, never the whole list again', async () => {
    const { createChatDelta } = await import('../server/utils/chatDelta')
    const d = createChatDelta()
    const store = createChatOut()
    const first = [bash(), { role: 'user', text: 'go on', ts: '2026-01-01T00:00:01.000Z' } as ChatItem]
    const trimmed = trimChatItems('p', first, store)
    const a = d.reply('p', 'f:100:0', trimmed, '', 0, true)
    expect(a.keep).toBeUndefined()
    // A poll with the token and count: the same list comes back unchanged.
    const again = d.reply('p', 'f:100:0', trimChatItems('p', first, store), a.token, trimmed.length, true)
    expect(again.keep).toBe(trimmed.length)
    expect(again.items).toEqual([])
    // One new message after it: only the suffix, spliced back over the trimmed list.
    const grown = [...first, { role: 'assistant', text: 'done', ts: '2026-01-01T00:00:02.000Z' } as ChatItem]
    const next = d.reply('p', 'f:200:0', trimChatItems('p', grown, store), a.token, trimmed.length, true)
    expect(next.keep).toBe(trimmed.length)
    expect(nextTail(trimmed, next)).toEqual(trimChatItems('p', grown, store))
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COALESCE_BYTES,
  DRAIN_IDLE_MS,
  DRAIN_MAX_MS,
  HOLD_TIMEOUT_MS,
  PREFIX_TIMEOUT_MS,
  createCoreSyncCoalesce,
  type CoreSyncCoalesceOptions,
} from '../server/utils/coreSyncCoalesce'

const PREFIX = '\x1b[?2026'
const OPEN = `${PREFIX}h`
const CLOSE = `${PREFIX}l`

function harness(options: CoreSyncCoalesceOptions = {}) {
  const emits: { text: string, bytes: number, credited: boolean }[] = []
  let immediateCredit = 0
  let coalesces = 0
  const c = createCoreSyncCoalesce({
    onEmit: (buf, credited) => {
      emits.push({ text: buf.toString('utf8'), bytes: buf.length, credited })
    },
    onCredit: (n) => {
      immediateCredit += n
    },
    onCoalesce: () => {
      coalesces++
    },
  }, options)
  let pushedBytes = 0
  const push = (s: string | Buffer) => {
    const buf = typeof s === 'string' ? Buffer.from(s, 'utf8') : s
    pushedBytes += buf.length
    c.push(buf)
  }
  // Exact byte-conservation check: every pushed byte is either credited
  // immediately (held/prefix/drained) or emitted with credited=false for the
  // browser to credit later. Never both, never neither.
  const uncreditedEmitted = () => emits.filter(e => !e.credited).reduce((n, e) => n + e.bytes, 0)
  return {
    c,
    emits,
    push,
    text: () => emits.map(e => e.text).join(''),
    immediateCredit: () => immediateCredit,
    uncreditedEmitted,
    pushedBytes: () => pushedBytes,
    coalesces: () => coalesces,
    expectConserved: () => expect(immediateCredit + uncreditedEmitted()).toBe(pushedBytes),
  }
}

afterEach(() => { vi.useRealTimers() })

describe('createCoreSyncCoalesce', () => {
  it('passes plain output and single-chunk complete 2026 frames through untouched without immediate credit', () => {
    const h = harness()
    h.push('hello world')
    h.push(`${OPEN}spinner tick${CLOSE}`)
    h.push(`before${OPEN}one${CLOSE}mid${OPEN}two${CLOSE}after`)
    expect(h.emits.map(e => [e.text, e.credited])).toEqual([
      ['hello world', false],
      [`${OPEN}spinner tick${CLOSE}`, false],
      [`before${OPEN}one${CLOSE}mid${OPEN}two${CLOSE}after`, false],
    ])
    expect(h.immediateCredit()).toBe(0)
    expect(h.coalesces()).toBe(0)
    h.expectConserved()
  })

  it('holds a small multi-chunk 2026 frame, credits immediately, and emits it already-credited on close', () => {
    const h = harness({ coalesceBytes: 1024 })
    h.push(`pre${OPEN}part1`)
    expect(h.emits).toEqual([{ text: 'pre', bytes: 3, credited: false }])
    expect(h.c.mode()).toBe('hold')
    h.push('-part2')
    expect(h.emits).toHaveLength(1)
    h.push(`${CLOSE}post`)
    expect(h.c.mode()).toBe('passthrough')
    expect(h.emits.map(e => [e.text, e.credited])).toEqual([
      ['pre', false],
      [`${OPEN}part1-part2${CLOSE}`, true],
      ['post', false],
    ])
    expect(h.coalesces()).toBe(0)
    h.expectConserved()
  })

  it.each([1, 2, 3, 4, 5, 6, 7])('bridges a split open marker at prefix length %i', (n) => {
    const h = harness({ coalesceBytes: 1024 })
    h.push(`before${PREFIX.slice(0, n)}`)
    expect(h.emits).toEqual([{ text: 'before', bytes: 6, credited: false }])
    h.push(`${PREFIX.slice(n)}hbody`)
    expect(h.c.mode()).toBe('hold')
    h.push(`${CLOSE}after`)
    expect(h.text()).toBe(`before${OPEN}body${CLOSE}after`)
    expect(h.coalesces()).toBe(0)
    h.expectConserved()
  })

  it.each([1, 2, 3, 4, 5, 6, 7])('bridges a split close marker inside hold at prefix length %i', (n) => {
    const h = harness({ coalesceBytes: 1024 })
    h.push(`${OPEN}frame${PREFIX.slice(0, n)}`)
    expect(h.c.mode()).toBe('hold')
    h.push(`${PREFIX.slice(n)}lafter`)
    expect(h.c.mode()).toBe('passthrough')
    expect(h.emits.map(e => [e.text, e.credited])).toEqual([
      [`${OPEN}frame${CLOSE}`, true],
      ['after', false],
    ])
    h.expectConserved()
  })

  it('flushes a trailing split prefix in passthrough after PREFIX_TIMEOUT_MS if no chunk follows', () => {
    vi.useFakeTimers()
    const h = harness()
    h.push('abc\x1b[')
    expect(h.emits).toEqual([{ text: 'abc', bytes: 3, credited: false }])
    vi.advanceTimersByTime(PREFIX_TIMEOUT_MS - 1)
    expect(h.emits).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(h.emits).toEqual([
      { text: 'abc', bytes: 3, credited: false },
      { text: '\x1b[', bytes: 2, credited: true },
    ])
    h.expectConserved()
  })

  it('flushes a small unclosed 2026 frame on HOLD_TIMEOUT_MS even when trickle chunks keep arriving', () => {
    vi.useFakeTimers()
    const h = harness({ coalesceBytes: 4096 })
    h.push(`${OPEN}chunk1`)
    vi.advanceTimersByTime(HOLD_TIMEOUT_MS / 2)
    h.push('chunk2')
    expect(h.emits).toHaveLength(0)
    // Timer was armed once at open, never extended by chunk2.
    vi.advanceTimersByTime(HOLD_TIMEOUT_MS / 2)
    expect(h.c.mode()).toBe('passthrough')
    expect(h.emits).toEqual([{ text: `${OPEN}chunk1chunk2`, bytes: OPEN.length + 12, credited: true }])
    expect(h.coalesces()).toBe(0)
    h.expectConserved()
  })

  it('drains a giant 2026 frame past coalesceBytes locally and invokes onCoalesce on close without forwarding it', () => {
    const h = harness({ coalesceBytes: 64 })
    h.push(`before${OPEN}${'A'.repeat(30)}`)
    expect(h.c.mode()).toBe('hold')
    h.push('B'.repeat(40))
    expect(h.c.mode()).toBe('draining')
    h.push('C'.repeat(100))
    expect(h.c.mode()).toBe('draining')
    expect(h.coalesces()).toBe(0)
    h.push(`end${CLOSE}trailing`)
    expect(h.c.mode()).toBe('passthrough')
    expect(h.coalesces()).toBe(1)
    // Only the prefix before OPEN was ever sent to the browser.
    expect(h.emits).toEqual([{ text: 'before', bytes: 6, credited: false }])
    h.expectConserved()
  })

  it.each([1, 2, 3, 4, 5, 6, 7])('detects a split close marker while draining at prefix length %i', (n) => {
    const h = harness({ coalesceBytes: 32 })
    h.push(`${OPEN}${'X'.repeat(40)}${PREFIX.slice(0, n)}`)
    expect(h.c.mode()).toBe('draining')
    expect(h.coalesces()).toBe(0)
    h.push(`${PREFIX.slice(n)}l`)
    expect(h.c.mode()).toBe('passthrough')
    expect(h.coalesces()).toBe(1)
    expect(h.emits).toEqual([])
    h.expectConserved()
  })

  it('coalesces on DRAIN_IDLE_MS if a giant frame goes quiet without closing', () => {
    vi.useFakeTimers()
    const h = harness({ coalesceBytes: 32 })
    h.push(`${OPEN}${'X'.repeat(40)}`)
    expect(h.c.mode()).toBe('draining')
    vi.advanceTimersByTime(DRAIN_IDLE_MS - 1)
    expect(h.coalesces()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(h.coalesces()).toBe(1)
    expect(h.c.mode()).toBe('passthrough')
    h.expectConserved()
  })

  it('coalesces on DRAIN_MAX_MS even when a broken program streams nonstop without closing', () => {
    vi.useFakeTimers()
    const h = harness({ coalesceBytes: 32 })
    h.push(`${OPEN}${'X'.repeat(40)}`)
    expect(h.c.mode()).toBe('draining')
    // Keep resetting the idle timer every 100 ms up to DRAIN_MAX_MS.
    for (let t = 0; t < DRAIN_MAX_MS - 100; t += 100) {
      vi.advanceTimersByTime(100)
      h.push('Y'.repeat(16))
      expect(h.coalesces()).toBe(0)
    }
    vi.advanceTimersByTime(100)
    expect(h.coalesces()).toBe(1)
    expect(h.c.mode()).toBe('passthrough')
    h.expectConserved()
  })

  it('flush() emits held bytes and ignores draining state; dispose() stops all timers', () => {
    vi.useFakeTimers()
    const held = harness({ coalesceBytes: 1024 })
    held.push(`${OPEN}partial`)
    held.c.flush()
    expect(held.emits).toEqual([{ text: `${OPEN}partial`, bytes: OPEN.length + 7, credited: true }])
    held.expectConserved()

    const draining = harness({ coalesceBytes: 32 })
    draining.push(`${OPEN}${'Z'.repeat(64)}`)
    draining.c.flush()
    expect(draining.emits).toEqual([])
    expect(draining.c.mode()).toBe('draining')
    draining.c.dispose()
    vi.advanceTimersByTime(DRAIN_MAX_MS * 2)
    expect(draining.coalesces()).toBe(0)
    expect(COALESCE_BYTES).toBe(128 * 1024)
  })
})

// Server-side DEC Mode 2026 (synchronized output) coalescer for herdr-core
// terminal streams.
//
// Antigravity (`agy`) answers SIGWINCH on a long conversation by clearing the
// screen and re-emitting its full history inside one synchronized frame
// (1–5+ MiB of per-character SGR and OSC-8 hyperlinks). Forwarding megabytes of
// throwaway scrollback over WebSocket stalls a phone's xterm for 10–30 s while
// the screen stays blank or crawls through old turns.
//
// Normal output (plain bytes, single-chunk 2026 frames, or multi-chunk frames
// under COALESCE_BYTES) passes through untouched. Once an open CSI ? 2026 h
// frame reaches COALESCE_BYTES, the server drains it locally at Unix-socket
// speed (returning credit to herdr-core immediately) and invokes `onCoalesce`
// when CSI ? 2026 l lands (or on safety bounds), so coreTerm can swap in a
// compact herdr-core snapshot instead.

export const COALESCE_BYTES = 128 * 1024
export const HOLD_TIMEOUT_MS = 400
export const DRAIN_IDLE_MS = 300
export const DRAIN_MAX_MS = 4000
export const PREFIX_TIMEOUT_MS = 25

export interface CoreSyncCoalesceHooks {
  // Emit bytes to the browser. When `credited` is true, these bytes were
  // already credited to herdr-core while held, so the caller must not add them
  // to `outstanding` or ask the browser to credit them again.
  onEmit: (bytes: Buffer, credited: boolean) => void
  // Credit bytes back to herdr-core immediately (held, split-prefix, or
  // drained bytes).
  onCredit: (bytes: number) => void
  // A giant synchronized frame finished draining (or hit its drain bound):
  // re-attach for a fresh herdr-core snapshot.
  onCoalesce: () => void
}

export interface CoreSyncCoalesceOptions {
  coalesceBytes?: number
  holdTimeoutMs?: number
  drainIdleMs?: number
  drainMaxMs?: number
  prefixTimeoutMs?: number
}

const OPEN = Buffer.from('\x1b[?2026h', 'ascii')
const CLOSE = Buffer.from('\x1b[?2026l', 'ascii')
const PREFIX = Buffer.from('\x1b[?2026', 'ascii')

// Longest suffix of buf[from..] that is a proper prefix of `\x1b[?2026` (1..7 B).
function splitPrefixAt(buf: Buffer, from: number): number {
  const max = Math.min(PREFIX.length, buf.length - from)
  for (let len = max; len > 0; len--) {
    const at = buf.length - len
    let ok = true
    for (let k = 0; k < len; k++) {
      if (buf[at + k] !== PREFIX[k]) { ok = false; break }
    }
    if (ok) return at
  }
  return -1
}

// Whether `buf` starting at 0 matches OPEN completely, is still a prefix of it,
// or diverges.
function matchOpenStart(buf: Buffer): 'full' | 'partial' | 'none' {
  const len = Math.min(buf.length, OPEN.length)
  for (let k = 0; k < len; k++) {
    if (buf[k] !== OPEN[k]) return 'none'
  }
  return buf.length >= OPEN.length ? 'full' : 'partial'
}

export function createCoreSyncCoalesce(hooks: CoreSyncCoalesceHooks, options: CoreSyncCoalesceOptions = {}) {
  const coalesceBytes = options.coalesceBytes ?? COALESCE_BYTES
  const holdTimeoutMs = options.holdTimeoutMs ?? HOLD_TIMEOUT_MS
  const drainIdleMs = options.drainIdleMs ?? DRAIN_IDLE_MS
  const drainMaxMs = options.drainMaxMs ?? DRAIN_MAX_MS
  const prefixTimeoutMs = options.prefixTimeoutMs ?? PREFIX_TIMEOUT_MS

  let mode: 'passthrough' | 'hold' | 'draining' = 'passthrough'
  // Buffered bytes of an open 2026 frame (all already credited to core).
  let holdParts: Buffer[] = []
  let holdLen = 0
  // Trailing 1..7-byte prefix of `\x1b[?2026` (all already credited to core).
  let tail: Buffer | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let drainMaxTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function stopTimer() {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
  }
  function stopDrainMax() {
    if (drainMaxTimer !== undefined) { clearTimeout(drainMaxTimer); drainMaxTimer = undefined }
  }
  function stopAllTimers() {
    stopTimer()
    stopDrainMax()
  }

  function clearHold() {
    holdParts = []
    holdLen = 0
  }

  function appendHold(slice: Buffer) {
    if (!slice.length) return
    holdParts.push(slice)
    holdLen += slice.length
  }

  function releaseHold() {
    if (tail) {
      appendHold(tail)
      tail = null
    }
    if (!holdLen) return
    const out = holdParts.length === 1 ? holdParts[0]! : Buffer.concat(holdParts, holdLen)
    clearHold()
    hooks.onEmit(out, true)
  }

  function enterHold() {
    mode = 'hold'
    stopTimer()
    // Armed once when entering hold; never extended by later chunks so a slow
    // or unclosed small frame cannot stall the screen.
    timer = setTimeout(() => {
      timer = undefined
      if (disposed || mode !== 'hold') return
      mode = 'passthrough'
      releaseHold()
    }, holdTimeoutMs)
  }

  function finishDrain() {
    stopAllTimers()
    clearHold()
    tail = null
    mode = 'passthrough'
    if (!disposed) hooks.onCoalesce()
  }

  function armDrainIdle() {
    stopTimer()
    timer = setTimeout(() => {
      timer = undefined
      if (disposed || mode !== 'draining') return
      finishDrain()
    }, drainIdleMs)
  }

  function enterDrain() {
    stopTimer()
    clearHold()
    mode = 'draining'
    // Hard upper bound so a broken program that streams nonstop without
    // closing 2026 still yields a fresh snapshot.
    stopDrainMax()
    drainMaxTimer = setTimeout(() => {
      drainMaxTimer = undefined
      if (disposed || mode !== 'draining') return
      finishDrain()
    }, drainMaxMs)
    armDrainIdle()
  }

  function armPrefixTimer() {
    stopTimer()
    timer = setTimeout(() => {
      timer = undefined
      if (disposed || mode !== 'passthrough' || !tail) return
      const out = tail
      tail = null
      hooks.onEmit(out, true)
    }, prefixTimeoutMs)
  }

  function scanPassthrough(chunk: Buffer, start: number) {
    let i = start
    while (i < chunk.length && !disposed) {
      const open = chunk.indexOf(OPEN, i)
      if (open < 0) {
        const prefix = splitPrefixAt(chunk, i)
        if (prefix >= 0) {
          if (prefix > i) hooks.onEmit(chunk.subarray(i, prefix), false)
          const p = Buffer.from(chunk.subarray(prefix))
          hooks.onCredit(p.length)
          tail = p
          armPrefixTimer()
          return
        }
        hooks.onEmit(i === 0 ? chunk : chunk.subarray(i), false)
        return
      }
      // Fast path: if this 2026 frame closes within the same chunk, advance
      // past it and keep coalescing plain/complete frames in one pass.
      const close = chunk.indexOf(CLOSE, open + OPEN.length)
      if (close >= 0) {
        // Check if the rest of the chunk also stays in passthrough with no
        // open frame or trailing split prefix.
        let cursor = close + CLOSE.length
        let staysClean = true
        while (cursor < chunk.length) {
          const nextOpen = chunk.indexOf(OPEN, cursor)
          if (nextOpen < 0) {
            if (splitPrefixAt(chunk, cursor) >= 0) staysClean = false
            break
          }
          const nextClose = chunk.indexOf(CLOSE, nextOpen + OPEN.length)
          if (nextClose < 0) { staysClean = false; break }
          cursor = nextClose + CLOSE.length
        }
        if (staysClean) {
          hooks.onEmit(i === 0 ? chunk : chunk.subarray(i), false)
          return
        }
        hooks.onEmit(chunk.subarray(i, close + CLOSE.length), false)
        i = close + CLOSE.length
        continue
      }
      // Open 2026 frame spanning past the end of this chunk: emit bytes before
      // OPEN with normal credit, hold and credit everything from OPEN onward.
      if (open > i) hooks.onEmit(chunk.subarray(i, open), false)
      const rest = chunk.subarray(open)
      hooks.onCredit(rest.length)
      enterHold()
      consumeIntoHold(rest)
      return
    }
  }

  // `slice` has ALREADY been credited to herdr-core and starts inside an open
  // 2026 frame (no CLOSE before the end, or we're checking for split prefix /
  // size threshold).
  function consumeIntoHold(slice: Buffer) {
    const prefix = splitPrefixAt(slice, 0)
    const total = holdLen + slice.length
    if (total >= coalesceBytes) {
      tail = prefix >= 0 ? Buffer.from(slice.subarray(prefix)) : null
      enterDrain()
      return
    }
    if (prefix >= 0) {
      if (prefix > 0) appendHold(Buffer.from(slice.subarray(0, prefix)))
      tail = Buffer.from(slice.subarray(prefix))
    } else {
      appendHold(Buffer.from(slice))
    }
  }

  function push(chunk: Buffer) {
    if (disposed || !chunk.length) return

    if (mode === 'draining') {
      hooks.onCredit(chunk.length)
      const combined = tail ? Buffer.concat([tail, chunk]) : chunk
      tail = null
      if (combined.indexOf(CLOSE) >= 0) {
        finishDrain()
        return
      }
      const prefix = splitPrefixAt(combined, 0)
      if (prefix >= 0) tail = Buffer.from(combined.subarray(prefix))
      armDrainIdle()
      return
    }

    if (mode === 'hold') {
      const prevTail = tail
      tail = null
      const combined = prevTail ? Buffer.concat([prevTail, chunk]) : chunk
      const close = combined.indexOf(CLOSE)
      if (close >= 0) {
        const end = close + CLOSE.length
        // Bytes of `chunk` consumed by this closing frame: `end - prevTailLen`.
        const prevLen = prevTail?.length ?? 0
        const consumedFromChunk = Math.max(0, end - prevLen)
        if (consumedFromChunk > 0) hooks.onCredit(consumedFromChunk)
        appendHold(Buffer.from(combined.subarray(0, end)))
        stopTimer()
        mode = 'passthrough'
        releaseHold()
        if (consumedFromChunk < chunk.length && !disposed) {
          scanPassthrough(chunk, consumedFromChunk)
        }
        return
      }
      // Still inside the open 2026 frame: credit all bytes of `chunk`.
      hooks.onCredit(chunk.length)
      consumeIntoHold(combined)
      return
    }

    // mode === 'passthrough'
    if (tail) {
      stopTimer()
      const prevTail = tail
      tail = null
      const combined = Buffer.concat([prevTail, chunk])
      const kind = matchOpenStart(combined)
      if (kind === 'partial') {
        hooks.onCredit(chunk.length)
        tail = combined
        armPrefixTimer()
        return
      }
      if (kind === 'full') {
        // The split prefix completed `\x1b[?2026h`.
        const afterOpen = OPEN.length - prevTail.length
        const close = combined.indexOf(CLOSE, OPEN.length)
        if (close >= 0) {
          const end = close + CLOSE.length
          const consumedFromChunk = end - prevTail.length
          hooks.onCredit(consumedFromChunk)
          hooks.onEmit(combined.subarray(0, end), true)
          if (consumedFromChunk < chunk.length && !disposed) {
            scanPassthrough(chunk, consumedFromChunk)
          }
          return
        }
        hooks.onCredit(chunk.length)
        enterHold()
        appendHold(Buffer.from(OPEN))
        if (afterOpen < chunk.length) consumeIntoHold(chunk.subarray(afterOpen))
        else if (holdLen >= coalesceBytes) enterDrain()
        return
      }
      // Resolved as something other than `\x1b[?2026h`: flush already-credited
      // prefix, then scan the new chunk normally.
      hooks.onEmit(prevTail, true)
      if (!disposed) scanPassthrough(chunk, 0)
      return
    }

    scanPassthrough(chunk, 0)
  }

  // Flush any buffered small frame or prefix (e.g. before a resize or on
  // program exit). Never flushes while draining (already discarded).
  function flush() {
    if (disposed || mode === 'draining') return
    stopTimer()
    if (mode === 'hold') {
      mode = 'passthrough'
      releaseHold()
      return
    }
    if (tail) {
      const out = tail
      tail = null
      hooks.onEmit(out, true)
    }
  }

  function reset() {
    stopAllTimers()
    mode = 'passthrough'
    clearHold()
    tail = null
  }

  return {
    push,
    flush,
    reset,
    mode: () => mode,
    dispose() {
      disposed = true
      reset()
    },
  }
}

export type CoreSyncCoalesce = ReturnType<typeof createCoreSyncCoalesce>

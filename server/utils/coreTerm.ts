// Terminal relay on herdr-core: one framed connection and one attach per viewer,
// so several viewers (phone, computer, herdr desktop) watch the same program.
// The browser keeps the legacy wire messages (terminal.frame, terminal.input…).
//
// Size: like v2, a viewer fits the terminal to its screen as soon as it opens
// (and follows its window resizes) while it is in control, so the program fills
// the width. When another viewer then sets another size, this one stops imposing
// its own until it types, presses a key or asks to take control again: the latest
// active viewer wins, and two viewers never resize each other in a loop.
// `takeover=0` opens a watch-only viewer that keeps the terminal's current size.
// Sizes set by others arrive as `size` events (events.subscribe), not by polling.
// core 0.1.17's `resize_notifications` is for `observe` attaches only, which can
// never type: these viewers type, so they do not ask for it.
// Replies the browser's terminal makes to a program's queries (colors, cursor,
// DECRQSS…) arrive as `terminal.input` with `auto`: they go as AUTOMATIC_INPUT
// when both core's hello and the attach confirm it, so core never takes them for
// typing (before herdr-core#374 such a reply left a draft that held every later
// send for the whole draft wait); else as DATA, as before. They never take control.
// Flow control: core grants 256 KiB; the browser returns credit after xterm has
// written the bytes, so the WebSocket queue stays bounded by that window.
import { CoreError } from './core'
import { FRAME, openFramed, type FramedCore } from './coreFramed'
import { createCoreSyncCoalesce, type CoreSyncCoalesce } from './coreSyncCoalesce'
import type { TermSession, WsLike } from './terminal'
import { termSendOptions } from './wsCompression'
import { COLD_HISTORY, clampHistoryLines } from '../../shared/terminalHistory'

const clamp = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Number.parseInt(String(v), 10)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
}
const WINDOW = 256 * 1024
// Never more than one credit window in flight, plus the first paint.
const MAX_OUTSTANDING = 8 * 1024 * 1024
const KEY_RE = /^[a-z0-9+\-]{1,24}$/i
// Mouse wheel reports (SGR or X10), see app/utils/terminalWheel.ts.
const WHEEL_RE = /^(?:\x1B\[<6[45];\d{1,3};\d{1,3}M|\x1B\[M[`a][!-\xFF]{2})+$/

interface CoreTermDeps {
  endpoint: string | undefined
  address: (pane: string) => string | null | undefined
  connect?: (endpoint: string) => Promise<FramedCore>
  log?: (msg: string) => void
}
interface Size { cols: number, rows: number }
interface Snapshot { channel: number, terminals?: { address: string, state: string, cols: number, rows: number }[] }

const closedText = (why: { reason?: string, exit_code?: number | null } | null) =>
  why?.reason === 'exited' ? `The program exited${typeof why.exit_code === 'number' ? ` (code ${why.exit_code})` : ''}`
    : why?.reason === 'killed' ? 'The program was stopped'
      : why?.reason ? `The terminal ended (${why.reason})` : 'The terminal ended'

export function openCoreTerm(ws: WsLike, url: URL, deps: CoreTermDeps): TermSession | null {
  const pane = url.searchParams.get('pane') || ''
  const address = deps.address(pane)
  if (!address) {
    ws.close(4400, 'Invalid pane')
    return null
  }
  // Frames of at least 1 KB (a repaint, a streamed answer) are deflated; a
  // keystroke echo or a cursor move goes out as it is, so typing never waits
  // on zlib (wsCompression.ts).
  const send = (obj: unknown) => {
    if (!ws.isOpen()) return
    const data = JSON.stringify(obj)
    ws.send(data, termSendOptions(data))
  }
  const end = (reason: string, code: number, wsReason: string, extra: object = {}) => {
    if (done) return
    done = true
    coalescer?.dispose()
    coalescer = null
    if (core && detaching >= 0) {
      core.send(detaching, FRAME.CLOSE)
      detaching = -1
    }
    send({ type: 'terminal.closed', reason, ...extra })
    ws.close(code, wsReason)
    core?.close()
  }
  if (!deps.endpoint) {
    send({ type: 'terminal.closed', reason: 'herdr-core is not configured' })
    ws.close(4503, 'core unavailable')
    return null
  }

  let want: Size = { cols: clamp(url.searchParams.get('cols'), 10, 400, 80), rows: clamp(url.searchParams.get('rows'), 5, 200, 24) }
  let size: Size | null = null
  // Whether this viewer imposes its size (see the header).
  let control = url.searchParams.get('takeover') !== '0'
  let core: FramedCore | null = null
  let channel = -1
  // Old channel kept open until a replacement attach succeeds so herdr-core
  // never bounces the size lease back to another viewer (avoiding a SIGWINCH
  // loop on agy during deep-history or sync-coalesce re-attaches).
  let detaching = -1
  let historyLines = COLD_HISTORY
  let coalescer: CoreSyncCoalesce | null = null
  let automatic = false
  let done = false
  let outstanding = 0
  // Input before the attach answers: delivered after it, in order.
  const early: (() => void)[] = []

  const resize = (s: Size) => {
    if (channel < 0 || !core) return
    coalescer?.flush()
    const p = Buffer.alloc(4)
    p.writeUInt16LE(s.cols, 0)
    p.writeUInt16LE(s.rows, 2)
    core.send(channel, FRAME.RESIZE, p)
    size = s
    // A zero-byte frame resizes the browser's xterm before the repaint arrives.
    send({ type: 'terminal.frame', encoding: 'ansi', width: s.cols, height: s.rows, bytes: '' })
  }
  // Tells the browser whether its size is the one shown (it offers to fit otherwise).
  const announce = () => send({ type: 'terminal.control', on: control })
  const takeControl = () => {
    if (control && size?.cols === want.cols && size.rows === want.rows) return
    control = true
    resize(want)
    announce()
  }
  // A wheel is not typing: it leaves the terminal's size to whoever has it.
  const input = (bytes: Buffer, take = true, auto = false) => {
    const go = () => {
      if (!core || channel < 0 || !bytes.length) return
      if (take) takeControl()
      core.send(channel, auto && automatic ? FRAME.AUTOMATIC_INPUT : FRAME.DATA, bytes)
    }
    if (channel < 0) { if (early.length < 64) early.push(go) }
    else go()
  }
  const keys = (list: string[]) => {
    const go = () => {
      takeControl()
      core?.call('terminal.keys', { terminal: address, keys: list }, 10000)
        .catch((e: CoreError) => send({ type: 'web.error', code: e.kind, message: e.message }))
    }
    if (channel < 0) { if (early.length < 64) early.push(go) }
    else go()
  }

  const onEvent = (payload: Buffer) => {
    for (const line of payload.toString('utf8').split('\n')) {
      if (!line.trim()) continue
      let m: { method?: string, params?: { type?: string, terminal?: string, data?: { cols?: number, rows?: number } } }
      try { m = JSON.parse(line) }
      catch { continue }
      const d = m.params?.data
      if (m.method !== 'event' || m.params?.type !== 'size' || !d || !Number.isInteger(d.cols) || !Number.isInteger(d.rows)) continue
      const next = { cols: d.cols!, rows: d.rows! }
      if (size && next.cols === size.cols && next.rows === size.rows) continue
      // Another viewer set this size: follow it, and stop imposing ours until we type.
      coalescer?.flush()
      control = false
      size = next
      send({ type: 'terminal.frame', encoding: 'ansi', width: next.cols, height: next.rows, bytes: '' })
      announce()
    }
  }

  // The attach in flight (a `terminal.history` re-attach), so a second request
  // while one runs changes nothing.
  let attaching = false
  let capabilitiesSent = false

  // One attach of this viewer's channel. `lines`: the history it asks for.
  // Returns false when the viewer ended meanwhile.
  //
  // The shared tail of every attach (the first and a `terminal.history`
  // re-attach): a fit that arrived while no channel was open is applied, then
  // the input queued meanwhile is delivered, in order. Both paths go through
  // here so they cannot drift — a re-attach that skipped it dropped whatever
  // the person typed while the deep history loaded.
  async function attach(lines: number): Promise<boolean> {
    if (!core || done) return false
    attaching = true
    try {
      // The size the terminal is at, never a new `want`: a re-attach keeps the
      // size lease and control exactly as they were.
      const at = size ?? want
      const attached = await core.call<{ channel: number, automatic_input?: boolean }>('terminal.attach', { terminal: address, cols: at.cols, rows: at.rows, history: lines })
      if (done) return false
      channel = attached.channel
      automatic = attached.automatic_input === true && core.features.includes('automatic_input')
      outstanding = 0
      // The browser reads `core` from the capabilities before it treats a full
      // frame as a replay (reveal gate): sent once, ahead of the first paint.
      if (!capabilitiesSent) {
        capabilitiesSent = true
        send({ type: 'web.capabilities', mouse: false, core: true })
      }
      send({ type: 'terminal.frame', encoding: 'ansi', full: true, width: at.cols, height: at.rows, bytes: '' })
      // Bound to its own channel: a frame the core had queued on a channel we
      // already detached never reaches the screen the new attach owns.
      const mine = channel
      coalescer?.dispose()
      const streamCoalescer = createCoreSyncCoalesce({
        onEmit: (bytes, credited) => {
          if (done || mine !== channel) return
          const cols = size?.cols ?? at.cols
          const rows = size?.rows ?? at.rows
          if (!credited) {
            outstanding += bytes.length
            if (outstanding > MAX_OUTSTANDING) return end('The terminal viewer fell behind', 4500, 'backpressure')
          }
          send({
            type: 'terminal.frame',
            encoding: 'ansi',
            width: cols,
            height: rows,
            bytes: bytes.toString('base64'),
            ...(credited ? {} : { credit: bytes.length }),
          })
        },
        onCredit: (bytes) => {
          if (bytes > 0 && core && !done && mine === channel) {
            core.send(mine, FRAME.CREDIT, u32(bytes))
          }
        },
        onCoalesce: () => {
          if (!done && mine === channel) void reattach(historyLines)
        },
      })
      coalescer = streamCoalescer
      core.stream(mine, (kind, payload) => {
        if (mine !== channel) return
        if (kind === FRAME.DATA) {
          streamCoalescer.push(payload)
        } else if (kind === FRAME.CLOSE) {
          streamCoalescer.flush()
          streamCoalescer.dispose()
          if (coalescer === streamCoalescer) coalescer = null
          let why = null
          try { why = payload.length ? JSON.parse(payload.toString('utf8')) : null }
          catch { /* reason unreadable */ }
          end(closedText(why), 4000, 'terminal ended')
        }
      })
      // A fit that arrived while no channel was open (the attach in flight) had
      // nowhere to go: this viewer imposes it now, if it is still in control.
      if (control && (want.cols !== size?.cols || want.rows !== size?.rows)) resize(want)
      announce()
      // Input sent while the attach answered: delivered now, in the order it
      // arrived. `end()` on a failed re-attach leaves it to the closed viewer.
      for (const go of early.splice(0)) go()
      return true
    } finally {
      attaching = false
    }
  }

  // Replace this viewer's channel on the same framed connection (deep history
  // fetch, or coalescing a giant synchronized repaint into a fresh snapshot).
  // The old channel stays open on herdr-core until the new attach succeeds so
  // the size lease never bounces back to another viewer, while `channel = -1`
  // immediately drops old-channel frames and queues input for the new channel.
  async function reattach(lines: number) {
    // Nothing to swap while the first attach is still on its way: the client
    // cannot ask before it has seen a paint anyway.
    if (!core || done || channel < 0 || attaching) return
    const old = channel
    channel = -1
    detaching = old
    coalescer?.dispose()
    coalescer = null
    // The detached channel's unreturned credit dies with it: a late `credit`
    // message must not grant the new channel bytes it never sent.
    outstanding = 0
    try {
      // attach() re-applies a pending fit and flushes the input queued while
      // the re-attach was in flight.
      if (!await attach(lines)) return
    } catch (e) {
      const err = e instanceof CoreError ? e : new CoreError('protocol', 'Invalid response from herdr-core')
      deps.log?.(`core term ${address}: re-attach failed (${err.kind})`)
      // The viewer ends: input still queued goes with it, never into a screen
      // nobody will see.
      return end(err.kind === 'not_found' ? closedText(null) : err.message, err.kind === 'not_found' ? 4000 : 4503, 'core unavailable')
    } finally {
      if (detaching === old) {
        detaching = -1
        core?.send(old, FRAME.CLOSE)
      }
    }
  }

  async function start() {
    try {
      core = await (deps.connect ?? openFramed)(deps.endpoint!)
      if (done) return core.close()
      core.onClose(() => end('Lost the connection to herdr-core', 4503, 'core disconnected'))
      const sub = await core.call<Snapshot>('events.subscribe', { terminal: address })
      const t = sub.terminals?.find(x => x.address === address) ?? sub.terminals?.[0]
      if (!t || t.state !== 'live') return end(closedText(null), 4000, 'terminal ended')
      core.stream(sub.channel, (kind, payload) => {
        if (kind !== FRAME.DATA) return
        core?.send(sub.channel, FRAME.CREDIT, u32(payload.length))
        onEvent(payload)
      })
      core.send(sub.channel, FRAME.CREDIT, u32(1024 * 1024))
      // A viewer in control attaches at its own size, which resizes the terminal
      // first: core's paint ends wrapped lines with hard newlines, so a paint
      // drawn at another width would not reflow to this one in xterm.
      size = control ? want : { cols: t.cols || want.cols, rows: t.rows || want.rows }
      // attach() applies a pending fit and flushes the input queued during the
      // handshake, so the first open and a re-attach share one tail.
      if (!await attach(COLD_HISTORY)) return
    } catch (e) {
      const err = e instanceof CoreError ? e : new CoreError('protocol', 'Invalid response from herdr-core')
      deps.log?.(`core term ${address}: ${err.kind}`)
      if (err.kind === 'not_found') end(closedText(null), 4000, 'terminal ended')
      else end(err.kind === 'unavailable' || err.kind === 'disconnected' ? 'herdr-core is unreachable' : err.message, 4503, 'core unavailable')
    }
  }
  void start()

  return {
    onMessage(raw: string) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let m: any
      try { m = JSON.parse(raw) }
      catch { return }
      switch (m?.type) {
        case 'ping':
          send({ type: 'pong' })
          break
        case 'credit': {
          const n = clamp(m.bytes, 0, WINDOW * 64, 0)
          const back = Math.min(n, outstanding)
          if (back > 0 && core && channel >= 0) {
            outstanding -= back
            core.send(channel, FRAME.CREDIT, u32(back))
          }
          break
        }
        case 'terminal.input':
          if (typeof m.text === 'string' && m.text.length <= 65536) input(Buffer.from(m.text, 'utf8'), m.auto !== true, m.auto === true)
          else if (typeof m.bytes === 'string' && m.bytes.length <= 90000) input(Buffer.from(m.bytes, 'base64'))
          break
        case 'terminal.wheel':
          if (typeof m.text === 'string' && m.text.length <= 8192 && WHEEL_RE.test(m.text)) input(Buffer.from(m.text, 'latin1'), false)
          break
        // A pasted file path: typed as text (xterm already brackets real pastes).
        case 'paste':
          if (typeof m.text === 'string' && m.text && m.text.length <= 65536) input(Buffer.from(m.text, 'utf8'))
          break
        case 'keys':
          if (Array.isArray(m.keys) && m.keys.length && m.keys.length <= 32 && m.keys.every((k: unknown) => typeof k === 'string' && KEY_RE.test(k))) keys(m.keys)
          break
        case 'take.control':
          if (channel >= 0) takeControl()
          break
        case 'terminal.resize':
          want = { cols: clamp(m.cols, 10, 400, want.cols), rows: clamp(m.rows, 5, 200, want.rows) }
          if (control && (want.cols !== size?.cols || want.rows !== size?.rows)) resize(want)
          break
        // The deep history, on the socket it already has: see reattach().
        case 'terminal.history': {
          const lines = clampHistoryLines(m.lines)
          if (lines !== null) {
            historyLines = lines
            void reattach(lines)
          }
          break
        }
        // Scrolling happens in the browser (history comes with the attach);
        // mouse reporting and visibility have no core equivalent here.
      }
    },
    onClose() {
      done = true
      coalescer?.dispose()
      coalescer = null
      if (core && detaching >= 0) {
        core.send(detaching, FRAME.CLOSE)
        detaching = -1
      }
      if (core && channel >= 0) core.send(channel, FRAME.CLOSE)
      core?.close()
    },
  }
}

function u32(n: number) {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0, 0)
  return b
}

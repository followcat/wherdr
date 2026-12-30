// Terminal of a pane: xterm.js connected to /ws/term (Herdr's ANSI frames).
// herdr-core (`web.capabilities.core`): the attach writes the raw stream with
// its history into xterm, which owns the scrollback and the viewport; the
// server owns the size and gets credit back once xterm has written each
// frame (see server/utils/coreTerm.ts).
import { createSocketProbe } from '~/utils/socketProbe'
import { backoff } from '~/utils/backoff'
import { DESK_QUERY } from '~/utils/layoutMode'
// Types only: the code is loaded when a terminal is shown (utils/xtermLoader.ts).
import type { Terminal, IBuffer, IMarker } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { WebglAddon } from '@xterm/addon-webgl'
import { loadWebgl, loadXterm } from '~/utils/xtermLoader'
import { offerNewBuild } from '~/composables/useAppVersion'
import { proposeTerminalSize, terminalPixelWidth } from '~/utils/terminalSize'
import { noteViewerGrid } from '~/utils/viewerGrid'
import { writeTerminalFrame } from '~/utils/terminalFrame'
import { createSyncOutput } from '~/utils/terminalSyncOutput'
import { kbOpen } from './useViewport'
import { guardWebglCanvasSize, MAX_WEBGL_PIXELS, webglBufferOf, webglBufferUnusable } from '~/utils/terminalRenderer'
import { bindTerminalSelection } from '~/utils/terminalSelection'
import { copyOnSelect } from './useCopyOnSelect'
import { bindTerminalLinks, type TerminalLinks } from '~/utils/terminalLinks'
import { bindTerminalKeys } from '~/utils/terminalKeys'
import { terminalReplies } from '~/utils/terminalReplies'
import { bindTerminalImagePaste } from '~/utils/terminalPaste'
import { fmtBytes } from '~/utils/bytes'
import { OSC52_MAX_BYTES, bindTerminalOsc52, copyAgentText } from '~/utils/terminalOsc52'
import { uploadPhoto } from '~/utils/photoUpload'
import { terminalClosedText, terminalUnavailableText } from '~/utils/terminalClosed'
import { bindTerminalMouse, terminalCell } from '~/utils/terminalMouse'
import { TERM_FONT, onFontsLoaded, scaledTermFont } from '~/utils/terminalFont'
import { createWheelPacer, trackSgrMouse, wheelReports, type SgrMouse } from '~/utils/terminalWheel'
import { displayVirtualChord, virtualNavigationBytes, virtualNavigationKeys } from '~/utils/keybarKeys'
import { createCompositionTracker, toggleVirtualModifier, virtualChord, virtualInputAction, type VirtualModifier } from '~/utils/terminalModifiers'
import { captureTerminalScreen, type TerminalCopySnapshot } from '~/utils/terminalCopy'
import { createRevealGate } from '~/utils/terminalReveal'
import { PARK_IDLE_MS, terminalPark } from '~/utils/terminalPark'
import { COLD_HISTORY, MAX_HISTORY } from '#shared/terminalHistory'
import { restoreFromBottom, shouldFetchDeep, viewForRestore } from '~/utils/terminalDeepHistory'
import { registerEraseInDisplay } from '~/utils/terminalScrollback'

const CORE_SCROLLBACK = 5000
// Coalesce resize bursts into one WebGL atlas + viewport rebuild after they settle.
export const REPAINT_SETTLE_MS = 150
// The view waits at most this long for the terminal font before its first fit;
// a slower load re-measures when it arrives (see mount).
const FONT_WAIT_MS = 150

export interface Banner { text: string, btn: string, fn: () => void }
export interface TerminalOptions {
  setBanner: (b: Banner | null) => void
  hasBanner: () => boolean
  fill?: () => boolean
  input?: () => boolean
  wheelAccel?: () => boolean
  keepSavedLines?: () => boolean
  // herdr-core attaches keep the terminal's current size (takeover=0) until
  // the first key, text or takeControl().
  watchOnly?: boolean
}

// `fill`: side-by-side cell, the terminal takes the whole cell instead of the
// reading column of a pane opened alone.
export function createTerminal(paneId: string, options: TerminalOptions) {
  // Swapped by rebind(): a parked controller is adopted by a new view whose
  // closures (live, copying, cell) are the ones that must count from then on.
  let opts = options
  let term: Terminal | null = null
  let fit: FitAddon | null = null
  let webgl: WebglAddon | null = null
  let el: HTMLElement | null = null
  let tws: WebSocket | null = null
  let twsRetry = 0
  let twsTimer: ReturnType<typeof setTimeout> | undefined
  let twsIntent = false
  let lastSize = { cols: 0, rows: 0 }
  let disposed = false
  // The view is gone but the xterm and its wire are kept (TerminalView parks
  // instead of disposing): output keeps being written, nothing else runs.
  let parked = false
  let parkTimer: ReturnType<typeof setTimeout> | undefined
  let visibilityWanted: boolean | null = null
  const loading = ref(false)
  // The deep history is being fetched (the strip at the top of the view).
  const loadingEarlier = ref(false)
  // xterm is being downloaded: what is asked meanwhile is done once it is there.
  let mountSeq = 0
  let mounting = false
  let takeoverQueued = false
  let focusQueued = false
  // A core repaint is being written: the view is covered and reacts to nothing
  // until it is complete (utils/terminalReveal.ts).
  const covering = ref(false)
  const kbdOn = ref(false)
  const scrollInputVersion = ref(0)
  // Resizes and viewport changes invalidate a gesture's coordinates but must
  // not cancel it — the finger still owns its touch.
  const scrollGeometryVersion = ref(0)
  // Count frames the core stream finished writing through xterm; the smooth
  // gesture path tracks them.
  const frameTick = ref(0)
  const virtualModifiers = ref<VirtualModifier[]>([])
  const lastVirtualChord = ref('')
  const composition = createCompositionTracker()
  const toggleModifier = (key: VirtualModifier) => { virtualModifiers.value = toggleVirtualModifier(virtualModifiers.value, key) }
  const clearVirtualModifiers = () => { virtualModifiers.value = [] }
  const selectionHint = useTerminalSelectionHint()
  let unbindSelection: (() => void) | null = null
  let unbindPaste: (() => void) | null = null
  let unbindOsc52: (() => void) | null = null
  let unbindFonts: (() => void) | null = null
  let links: TerminalLinks | null = null
  let mouse: ReturnType<typeof bindTerminalMouse> | null = null
  let mouseSupported = false
  // The program asked for SGR mouse coordinates (DECSET 1006): see wheelReports.
  let mouseSgr: SgrMouse | null = null
  // Wheel reports to the program, paced on its repaints (see createWheelPacer).
  let wheelCell = { column: 0, row: 0 }
  const wheel = createWheelPacer({
    send: n => sendTerm({ type: 'terminal.wheel', text: wheelReports(n, wheelCell, mouseSgr?.on() === true, (term?.rows || 24) + 1) }),
    page: () => term?.rows || 24,
    accel: opts.wheelAccel,
  })
  let coreStream = false
  // herdr-core: whether this viewer's size is the terminal's (see coreTerm.ts).
  let coreControl = true
  // A core program cleared its screen (ED 2) while watching. The rows the
  // screen held are gone (and, with ED 3 swallowed, so is any trace of where
  // the screen started): the next followCursor() scrolls back to the bottom
  // before placing the cursor row.
  let screenErased = false
  let sizeBanner: Banner | null = null
  // Asked before the stream was attached (composer focused on arrival): sent once it is.
  let controlPending = false
  // Watch-only until this viewer first types or takes control: no fit banner meanwhile.
  let watching = Boolean(opts.watchOnly)
  // The socket dropped while another viewer owned the size: the automatic
  // reconnect keeps watching (takeover=0) instead of taking the size back.
  let resumeWatching = false
  function takeControl() {
    watching = false
    resumeWatching = false
    if (coreStream && sendTerm({ type: 'take.control' })) controlPending = false
    else controlPending = true
  }
  // What a socket reported holds for that socket only. The controller outlives
  // the view (Conversation/Terminal toggle) and sockets get replaced: a stale
  // coreStream would skip the next fit and attach at xterm's default 80×24.
  function forgetStream() {
    wheel.cancel()
    cancelFollowSettle()
    mouseSupported = false
    syncOutput.reset()
    writingFrames = 0
    holdTail = false
    gateHeld = 0
    coreStream = false
    coreControl = true
    screenErased = false
    revealGate.cancel()
    covering.value = false
    // A cold re-open asks for the cold amount again and may fetch the deep
    // history once more (the brief's "one deep fetch per xterm").
    resetDeep()
    if (sizeBanner) { sizeBanner = null; opts.setBanner(null) }
  }
  // Watching a terminal taller than this screen (another viewer owns the size,
  // or the keyboard covers the bottom while typing elsewhere): shift it so the
  // cursor row, where the newest output is, stays in view. The host's box lands
  // on the layout pass, not in the tick that flips kbOpen, so a shift measured
  // while the height is still settling is re-measured on the next two frames.
  let followRaf1 = 0
  let followRaf2 = 0
  function cancelFollowSettle() {
    if (followRaf1) { cancelAnimationFrame(followRaf1); followRaf1 = 0 }
    if (followRaf2) { cancelAnimationFrame(followRaf2); followRaf2 = 0 }
  }
  function scheduleFollowSettle() {
    cancelFollowSettle()
    followRaf1 = requestAnimationFrame(() => {
      followRaf1 = 0
      followCursor()
      followRaf2 = requestAnimationFrame(() => {
        followRaf2 = 0
        followCursor()
      })
    })
  }
  const isWatching = () => (coreStream && !coreControl) || (kbOpen.value && !kbdOn.value)
  // Watching a terminal taller than this screen: the visible window's top is
  // a scalar buffer-row position. Positions inside scrollback ride xterm's
  // own viewport (view === viewportY); the clipped bottom of the grid is
  // reached by lifting the rendered screen (view - baseY rows). viewportY
  // alone has only baseY+1 stops, so it cannot reach every row or move one
  // row at a time.
  let view = 0
  // The window is pinned to live output while it sits on the cursor's tail
  // position; scrolling back releases the pin until the tail is reached.
  let atTail = true
  // Set for the synchronous onScroll our own scrollToLine produces.
  let viewDrive = false
  // The viewport position and base last seen: a DOM scroll event reporting no
  // move is the trailing echo of our own scrollToLine, and output arriving at
  // the bottom edge grows ybase and ydisp together — neither is a user seek.
  let lastY = -1
  let lastBaseY = -1
  // The buffer the owned view position belongs to: the alternate screen is a
  // different buffer object with its own scroll domain, and numeric values
  // like baseY 0 / viewportY 0 would otherwise read as output at the bottom
  // edge and keep a stale position from the previous buffer.
  let activeBuf: IBuffer | null = null
  // Frames queued in xterm whose write callback has not run yet. A repaint's
  // intermediate viewport events are not the reader seeking; the window is
  // placed once when the last one lands (see performWrite).
  let writingFrames = 0
  // atTail was true when the frame currently being written started.
  let holdTail = false
  // Bytes a synchronized frame keeps back, counted for the reveal gate.
  let gateHeld = 0
  // A parked position is anchored to the row under the window's top edge:
  // when the scrollback is full, each scrolling newline trims the oldest
  // row — every row's index shifts down one while ybase/ydisp hold — and a
  // plain buffer coordinate drifts onto different text. The public marker
  // carries the row's live index through lifts and parked history alike,
  // and the reader's own position is what distinguishes a genuine top-trim
  // from an in-place edit (a disposed marker always reports line -1).
  let anchor: IMarker | null = null
  function followCursor() {
    // A parked view has no host to measure and no window to drive: the adopt
    // places the window once (see mount's adopt branch).
    if (parked) return
    // The replay is still being written: the reveal positions the window once.
    if (covering.value) return
    // A deep fetch is in flight: its reveal restores the reading line.
    if (loadingEarlier.value) return
    const buf = term?.buffer.active
    if (!term || !buf) return
    if (buf !== activeBuf) {
      activeBuf = buf
      anchor?.dispose()
      anchor = null
      view = 0
      atTail = true
      lastY = -1
      lastBaseY = -1
    }
    if (coreStream && !coreControl && screenErased) {
      screenErased = false
      term.scrollToBottom()
    } else {
      screenErased = false
    }
    const watching = isWatching()
    const screen = term.element?.querySelector('.xterm-screen') as HTMLElement | null
    const rowPx = screen && term.rows ? screen.offsetHeight / term.rows : 0
    // Never project a lift from a zero, negative or disconnected host: layout
    // has not given the terminal a real height yet (the keyboard is still
    // sliding, the view is being re-parented), and the lift it implies would
    // move the whole grid off screen.
    const shown = el?.isConnected && screen ? el.clientHeight - (screen.offsetTop || 0) : 0
    if (rowPx > 0 && shown <= 0) {
      if (screen?.style.transform) screen.style.transform = ''
      return
    }
    const hostRows = rowPx ? shown / rowPx : term.rows
    // The live tail puts the cursor's bottom edge at the host bottom — never
    // less than the plain baseY tail a fitting terminal scrolls to anyway.
    const tail = buf.baseY + (watching ? Math.max(0, buf.cursorY + 1 - hostRows) : 0)
    // The scroll range spans the whole remote grid: a cursor that moved up
    // leaves the rendered rows below it parked and reachable, out to the
    // grid's own bottom edge.
    const limit = buf.baseY + (watching ? Math.max(0, term.rows - hostRows) : 0)
    if (atTail) view = tail
    view = Math.min(Math.max(view, 0), limit)
    // The pin re-engages at the live edge — within a row of the cursor's
    // tail. A position below it (rows still reachable while the cursor sits
    // higher) stays parked through output instead of snapping back.
    atTail = view >= tail && view < tail + 1
    // scrollToLine needs an integer line; whatever the floor drops — the
    // fractional part of a view inside history, or the whole clipped bottom
    // of the grid past baseY — the lift carries it, so the window's top is
    // exactly the view position at any host metric.
    const y = Math.floor(Math.min(view, buf.baseY))
    if (y !== buf.viewportY) {
      viewDrive = true
      try { term.scrollToLine(y) } finally { viewDrive = false }
    }
    const lift = watching ? Math.max(0, view - y) * rowPx : 0
    // Hundredth-pixel rounding keeps the text crisp while collapsing the
    // float noise in view*rowPx (a ceil would turn 126.00000000000001 into a
    // whole extra pixel, shifting the projected window by a visible step).
    if (screen) screen.style.transform = lift > 0 ? `translateY(${-Math.round(lift * 100) / 100}px)` : ''
    lastY = buf.viewportY
    lastBaseY = buf.baseY
    // Keep the anchor on the row the parked window top sits on. A marker is
    // registered at the cursor's row plus an offset, so convert the absolute
    // buffer row. Watching only: a controlled terminal's domain ends at
    // baseY and needs no anchor. Parked history rows get one too — at full
    // scrollback a trim and a one-row native seek step viewportY identically
    // and only the row's live line tells them apart; the top edge parked on
    // the oldest row (view 0.x) anchors row 0 for the exact-0 clamp.
    const top = Math.floor(view)
    if (watching && !atTail && view > 0) {
      if (!anchor || anchor.isDisposed || anchor.line !== top) {
        anchor?.dispose()
        anchor = term.registerMarker(top - (buf.baseY + buf.cursorY))
      }
    } else if (anchor) {
      anchor.dispose()
      anchor = null
    }
  }
  // Every attach replays the history, and nothing marks its end: cover the
  // terminal from the full frame until the writes have drained and the stream
  // has been quiet for a moment, then show it once at the live tail.
  const revealGate = createRevealGate({
    onBegin: () => {
      covering.value = true
      loading.value = true
    },
    onReveal: () => {
      covering.value = false
      const restore = deep.fromBottom
      // The deep paint replaced every row: put the window back on the line the
      // person was reading, measured from the tail, then clear the strip.
      if (restore !== null && term) {
        cancelDeepTimer()
        deep.fromBottom = null
        deep.pending = false
        loadingEarlier.value = false
        view = viewForRestore(term.buffer.active.baseY, restore)
        atTail = false
      }
      followCursor()
      if (term) selectionHint.refresh(term, mouseSupported)
      loading.value = false
      loadingEarlier.value = false
    },
  })
  // One run of bytes to xterm (a complete synchronized frame, or plain stream
  // bytes), keeping the reveal gate, the tail pin and the wheel pacer in step.
  function performWrite(frameBytes: Uint8Array, frameMeta: { width?: number, height?: number, reset?: boolean }, done: () => void) {
    const current = term
    if (!current) { done(); return }
    revealGate.pushed()
    writingFrames++
    if (atTail) holdTail = true
    writeTerminalFrame(current, { width: frameMeta.width, height: frameMeta.height, reset: frameMeta.reset, bytes: frameBytes }, {
      resized: () => {
        if (term !== current) return
        scrollGeometryVersion.value++
        scheduleRepaint()
        if (coreStream) offerFit()
        syncWebgl()
      },
      reset: () => mouseSgr?.reset(),
      written: () => {
        // Credits never wait for the reveal: the server stops relaying when
        // its window is spent.
        writingFrames = Math.max(0, writingFrames - 1)
        revealGate.written()
        if (smoothTouchScrolling.value) frameTick.value++
        if (frameBytes.length) wheel.frame()
        // A repaint's own viewport events are ignored (see viewportMoved): the
        // window is placed once, after the whole run has landed at the tail.
        if (writingFrames === 0) {
          const pinned = holdTail
          holdTail = false
          if (pinned || isWatching()) followCursor()
        }
        if (!covering.value) selectionHint.refresh(current, mouseSupported)
        done()
      },
    })
  }
  // DEC Mode 2026 (synchronized output): a program's complete frames reach
  // xterm whole, so a clear-and-repaint swaps in one step (utils/terminalSyncOutput.ts).
  // Built via a factory because dispose() permanently disables the gate while
  // AgentView can remount the same controller cold after a parked dispose.
  const makeSyncOutput = () => createSyncOutput({
    write: (bytes, meta, done) => performWrite(bytes, meta, done),
    onHold: () => {
      // Held back during a covered replay: the gate must not reveal on the
      // quiet timer while a frame is still on its way.
      if (!covering.value) return
      revealGate.pushed()
      gateHeld++
    },
    onDrain: () => {
      while (gateHeld > 0) { revealGate.written(); gateHeld-- }
    },
  })
  let syncOutput = makeSyncOutput()
  // The deep history of this xterm: asked once, when the person scrolls back
  // to the top of what the cold attach delivered (utils/terminalDeepHistory.ts).
  const deep = { asked: false, pending: false, fromBottom: null as number | null }
  // A relay that never answers (an older server after a rollback, or one that
  // ignored the message) must not leave the strip up and freeze the follow for
  // the life of the xterm: the fetch gives up after this deadline.
  let deepTimer: ReturnType<typeof setTimeout> | undefined
  function cancelDeepTimer() {
    clearTimeout(deepTimer)
    deepTimer = undefined
  }
  // One deep fetch per xterm: a cold re-open (wake, reconnect, eviction) starts
  // small again, so forgetStream clears it.
  function resetDeep() {
    cancelDeepTimer()
    deep.asked = false
    deep.pending = false
    deep.fromBottom = null
    loadingEarlier.value = false
  }
  // The fetch is abandoned: no paint is coming, so the strip goes and the view
  // follows live output again from where the reader left it. `deep.asked` stays
  // set — a silent relay would otherwise be asked on every seek to the top.
  function giveUpDeep() {
    if (!deep.pending) return
    cancelDeepTimer()
    deep.pending = false
    deep.fromBottom = null
    loadingEarlier.value = false
    followCursor()
  }
  // A full-screen app keeps its history to itself: it tracks the mouse, so a
  // scroll reaches it as wheel reports — the alternate screen has no rows for
  // xterm to move.
  function appTakesWheel() {
    return coreStream && term?.buffer.active.type === 'alternate'
      && ['vt200', 'drag', 'any'].includes(term.modes.mouseTrackingMode)
  }
  // Called on the reader's own seek only (scroll(), viewportMoved): never from
  // the reveal, so a short cold buffer showing its top on arrival waits for
  // the person to pull before anything is fetched.
  function maybeFetchDeep() {
    const buf = term?.buffer.active
    if (!term || !buf) return
    if (!shouldFetchDeep({
      atTop: view <= 0,
      covered: covering.value,
      alternate: buf.type === 'alternate',
      appTakesWheel: appTakesWheel(),
      alreadyAsked: deep.asked,
      pending: deep.pending,
      scrollbackRows: buf.baseY,
      rows: term.rows,
      // A watched grid taller than the host has no history to fetch beyond
      // what the cold paint delivered: xterm owns every row it holds.
      cold: COLD_HISTORY,
    })) return
    deep.asked = true
    deep.pending = true
    deep.fromBottom = restoreFromBottom(buf.baseY, buf.viewportY)
    loadingEarlier.value = true
    // A gesture measured against the screen about to be replaced dies with it.
    scrollInputVersion.value++
    if (!sendTerm({ type: 'terminal.history', lines: MAX_HISTORY })) {
      deep.pending = false
      loadingEarlier.value = false
      return
    }
    cancelDeepTimer()
    deepTimer = setTimeout(giveUpDeep, DEEP_FETCH_TIMEOUT_MS)
  }
  // A viewport move we did not make is an absolute position in xterm's own
  // domain: its bottom edge (viewportY === baseY) is the live tail. A move
  // where the viewport simply stayed pinned to the bottom edge is output
  // growing ybase and ydisp together — the reader's buffer row did not move.
  function viewportMoved(fromDom = false) {
    const buf = term?.buffer.active
    if (!term || !buf) return
    // xterm scrolls through the replay: that is not the reader seeking.
    if (covering.value) {
      lastY = buf.viewportY
      lastBaseY = buf.baseY
      return
    }
    // A repaint's own intermediate moves (`\x1b[3J` dropping baseY and
    // viewportY to 0, lines growing baseY back) are not the reader seeking:
    // the window is placed once the write lands (performWrite).
    if (writingFrames > 0 && holdTail) {
      lastY = buf.viewportY
      lastBaseY = buf.baseY
      return
    }
    // The viewport's trailing DOM scroll after a clear-and-repaint lands on the
    // tail: it is output, never an unpin.
    if (fromDom && atTail && buf.viewportY === buf.baseY) {
      lastY = buf.viewportY
      lastBaseY = buf.baseY
      return
    }
    if (buf.viewportY !== lastY || buf.baseY !== lastBaseY) {
      const trackedTail = lastY === lastBaseY && buf.viewportY === buf.baseY
      // Output moves rows, not the reader's position: growth that leaves the
      // viewport unmoved keeps every index (fraction included) intact, and
      // at capacity a trim slides the anchored row down to exactly the new
      // viewport edge — same text, shifted index. Anything the anchor does
      // not explain is an absolute native seek and replaces the position.
      const held = buf.viewportY === lastY && buf.baseY >= lastBaseY
      lastY = buf.viewportY
      lastBaseY = buf.baseY
      if (!viewDrive && !trackedTail && !held) {
        if (anchor && buf.viewportY === anchor.line) {
          const frac = view - Math.floor(view)
          view = anchor.line + frac
        } else {
          view = buf.viewportY
          atTail = view >= buf.baseY
        }
        // The native scrollbar's own seek to the top, like a drag there.
        maybeFetchDeep()
      }
    } else if (anchor && !atTail) {
      // Neither coordinate moved, yet the buffer scrolled: rows were trimmed
      // off the top and every row's index slid under the parked text. The
      // anchor reports the row's new index (the fraction is viewport
      // geometry, kept). A disposed anchor means its row is gone — and a
      // dead marker reports line -1 whether the loss was a top-trim or an
      // in-place edit (xterm disposes markers on lines it touches), so the
      // parked position is the context that decides: a park already on the
      // oldest row clamps exactly to 0; anywhere higher the index is still
      // valid, so keep the nearest position and re-anchor on whatever row
      // now sits there.
      const frac = view - Math.floor(view)
      if (!anchor.isDisposed) view = anchor.line + frac
      else if (Math.floor(view) === 0) view = 0
    }
    followCursor()
  }
  function offerFit() {
    // A parked view shows no banner and cannot measure its new host yet.
    if (parked) return
    followCursor()
    const fits = !term || !fit || (() => {
      const p = proposeTerminalSize(term!)
      return !p || (p.cols === term!.cols && p.rows === term!.rows)
    })()
    if (!coreStream || coreControl || fits || watching) {
      if (sizeBanner) { sizeBanner = null; opts.setBanner(null) }
      return
    }
    if (sizeBanner || opts.hasBanner()) return
    sizeBanner = {
      text: tl('Shown at the size of another screen.', 'Affiché à la taille d’un autre écran.'),
      btn: tl('Fit to this screen', 'Adapter à cet écran'),
      fn: () => fitThenControl(takeControl),
    }
    opts.setBanner(sizeBanner)
  }
  // Taking control from under the banner (Fit to this screen, typing, a key of
  // the keybar): fit to the full height once the banner is gone, then take
  // control, so the program is resized once, to its final size. `watching`
  // keeps that fit from offering the banner again before control is taken.
  function fitThenControl(take: () => void) {
    sizeBanner = null
    opts.setBanner(null)
    nextTick(() => { watching = true; fitNow(true); take() })
  }
  // Typing under the banner waits for that fit, in order.
  let heldInput: unknown[] | null = null

  const wsBase = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`

  // Resolves true once the terminal is in `host`, false if it was disposed (or
  // xterm could not be downloaded: a banner then offers to retry) meanwhile.
  async function mount(host: HTMLElement): Promise<boolean> {
    // Adopt: the xterm (and, when the wire stayed live, its stream) survived
    // the last view. Move the same element into the new host — no new xterm,
    // no new attach — then fit and repaint.
    if (term && parked) {
      // The xterm this adopt owns: another mount, or a dispose, can land while
      // the renderer move is awaited, and must not be touched from here.
      const adopted = term
      parked = false
      clearTimeout(parkTimer)
      parkTimer = undefined
      document.removeEventListener('visibilitychange', onVisibilityChange)
      el = host
      host.addEventListener('paste', clearVirtualModifiers, true)
      disposed = false
      twsRetry = 0
      const seq = ++mountSeq
      mounting = true
      host.append(adopted.element!)
      // A WebGL context can be lost by the detach (iOS, Android): rebuild the
      // addon through the same path as a first open, with its HTML fallback.
      if (terminalRenderer.value === 'webgl') await setRenderer('webgl')
      // The view went away while the renderer move was awaited — disposed, or
      // (the reachable case: TerminalView unmounts) parked again. This adopt no
      // longer owns the controller: it must not leave `mounting` set, nor finish
      // the adopt into a host that is gone. The state that now owns it stands:
      // dispose() cleared everything, park() detached the xterm again.
      if (seq !== mountSeq || disposed || parked || term !== adopted) {
        if (seq === mountSeq && !disposed) {
          mounting = false
          loading.value = false
        }
        return false
      }
      mounting = false
      // The existing buffer, not a replay: the window goes back to the live
      // tail, as it does after a Conversation/Terminal toggle.
      view = 0
      atTail = true
      lastY = -1
      lastBaseY = -1
      activeBuf = null
      anchor?.dispose()
      anchor = null
      fitNow(false)
      term.refresh(0, term.rows - 1)
      // A reveal withheld while parked shows now: the adopt places the window
      // once, since followCursor did nothing while parked.
      if (!covering.value) {
        // Re-parenting resets the DOM scroll position while xterm's own
        // viewport keeps its row, so scrollToBottom would see "already at the
        // bottom" and leave the view on the oldest row. Setting the viewport's
        // scroll position makes xterm sync again; the scroll event re-derives
        // the window, which followCursor then places at the tail.
        const vp = term.element?.querySelector('.xterm-viewport') as HTMLElement | null
        if (vp) vp.scrollTop = vp.scrollHeight
        followCursor()
      }
      if (visibilityWanted !== null) {
        const visible = visibilityWanted && !document.hidden
        visibilityWanted = null
        setVisible(visible)
      }
      if (focusQueued) focus()
      return true
    }
    el = host
    // Clear before xterm handles paste, including a one-character paste.
    host.addEventListener('paste', clearVirtualModifiers, true)
    disposed = false
    // dispose() permanently disables the syncOutput gate; recreate it for the
    // new xterm so frames on a reopened controller are not silently dropped.
    syncOutput.dispose()
    syncOutput = makeSyncOutput()
    webglDropped = false
    webglDroppedAt = null
    twsRetry = 0
    const seq = ++mountSeq
    mounting = true
    loading.value = true
    const renderer = terminalRenderer.value
    let xterm: Awaited<ReturnType<typeof loadXterm>>
    let gl: Awaited<ReturnType<typeof loadWebgl>> | null
    try {
      // Both at once: the WebGL renderer is in place before the first fit, as before.
      [xterm, gl] = await Promise.all([loadXterm(), renderer === 'webgl' ? loadWebgl().catch(() => null) : null])
    } catch {
      // A deployment may have removed this version's xterm files (not
      // precached, shared/precache.ts): the banner offers the new version.
      void offerNewBuild()
      if (seq !== mountSeq || disposed) return false
      mounting = false
      loading.value = false
      opts.setBanner({
        text: tl('The terminal could not be loaded.', 'Le terminal n’a pas pu être chargé.'),
        btn: t('Retry'),
        fn: () => {
          opts.setBanner(null)
          if (host.isConnected) void mount(host).then((ok) => { if (ok && !opts.hasBanner()) connect(false) })
        },
      })
      return false
    }
    if (seq !== mountSeq || disposed) return false
    term = new xterm.Terminal({
      fontFamily: TERM_FONT,
      fontSize: scaledFont(fontSize.value),
      // Line height 1: block characters (Claude Code logo) and
      // box-drawing lines must touch from one line to the next.
      lineHeight: 1,
      scrollback: 0, // raised to CORE_SCROLLBACK once the core stream attaches
      cursorBlink: false,
      allowProposedApi: true,
      macOptionIsMeta: true,
      macOptionClickForcesSelection: true,
      // Palette of the app theme (Settings → Theme), updated live.
      theme: terminalTheme.value,
    })
    fit = new xterm.FitAddon()
    term.loadAddon(fit)
    term.open(host)
    mouse = bindTerminalMouse(term, () => mouseSupported && opts.input?.() !== false, event => sendTerm(event))
    // Selection of the visible text, copied on release or with ⌘C.
    unbindSelection = bindTerminalSelection(term, () => toast(t('Copied')), () => copyOnSelect.value)
    // OSC 8 hyperlinks and http(s) URLs, opened in a new tab.
    links = bindTerminalLinks(term, t)
    // Pasted image: its path on the agent's machine, pasted through Herdr,
    // which the agent attaches as an image.
    unbindPaste = bindTerminalImagePaste(host, {
      upload: async f => (await uploadPhoto(paneId, f)).path,
      paste: text => sendTerm({ type: 'paste', text }),
      report: message => toast(message, true),
      enabled: () => opts.input?.() !== false,
    })
    // OSC 52: what the agent copies lands in this device's clipboard. Refused
    // without a gesture (iOS Safari): offered again on a tap.
    unbindOsc52 = bindTerminalOsc52(term, {
      enabled: () => agentClipboard.value,
      write: text => copyAgentText(text, navigator.clipboard, {
        copied: () => toast(t('The agent copied text')),
        refused: refused => toastAction(t('The agent copied text — tap to copy'), t('Copy'), () => {
          copyAgentText(refused, navigator.clipboard, { copied: () => toast(t('Copied')), refused: () => toast(t('Copy failed'), true) })
        }),
      }),
      tooLarge: bytes => toast(tl(
        `Agent copy ignored: ${fmtBytes(bytes)} (limit ${fmtBytes(OSC52_MAX_BYTES)})`,
        `Copie de l’agent ignorée : ${fmtBytes(bytes)} (limite ${fmtBytes(OSC52_MAX_BYTES)})`,
      )),
    })
    // The device's choice may change while the terminal stays mounted (and
    // while xterm was loading: then the add-on is fetched now).
    if (terminalRenderer.value === renderer && (renderer !== 'webgl' || gl)) applyRenderer(renderer, gl?.WebglAddon ?? null)
    else void setRenderer(terminalRenderer.value)
    // JetBrains Mono (bundled): once loaded, xterm re-measures its cells.
    const t0 = term
    const fonts = Promise.all([
      document.fonts?.load(`${scaledFont(fontSize.value)}px "JetBrains Mono Variable"`),
      document.fonts?.load(`${scaledFont(fontSize.value)}px "Wherdr Symbols"`, '─▀█⎿⏵⏺✻✳'),
    ]).catch(() => {})
    // The first fit and the attach wait for the real font metrics (bounded):
    // mounting at the fallback metrics and re-fitting a moment later sends a
    // second SIGWINCH right on open, and an agent answers it by wiping and
    // replaying its whole conversation.
    let fontReady = false
    await Promise.race([
      fonts.then(() => { fontReady = true }),
      new Promise<void>(resolve => setTimeout(resolve, FONT_WAIT_MS)),
    ])
    if (seq !== mountSeq || disposed || term !== t0) return false
    if (fontReady) {
      t0.options.fontFamily = TERM_FONT
      fitNow(true)
      t0.refresh(0, t0.rows - 1)
    } else {
      // The cap lost the race (a slow network): re-measure when the face arrives.
      void fonts.then(() => {
        if (disposed || term !== t0) return
        t0.options.fontFamily = TERM_FONT
        fitNow(true)
        t0.refresh(0, t0.rows - 1)
      })
    }
    // Nerd Font icons load on first use (unicode-range): the WebGL atlas
    // may already hold empty boxes for them, redraw once the face arrives.
    unbindFonts = onFontsLoaded(() => {
      if (disposed || term !== t0) return
      t0.clearTextureAtlas()
      t0.refresh(0, t0.rows - 1)
    })
    const ta = term.textarea
    if (ta) {
      ta.setAttribute('autocorrect', 'off')
      ta.setAttribute('autocapitalize', 'off')
      ta.setAttribute('spellcheck', 'false')
      ta.addEventListener('blur', () => { kbdOn.value = false })
      ta.addEventListener('focus', () => { kbdOn.value = true })
      ta.addEventListener('compositionstart', composition.start)
      ta.addEventListener('compositionend', () => {
        const gen = composition.end()
        // xterm's CompositionHelper reads the textarea on a 0 ms timer armed
        // by its own compositionend listener (attached at open, before this
        // one), so a real commit always reaches onData before this settle
        // runs; only a cancelled composition crosses the boundary still
        // pending. compositionend.data is unreliable on Chromium: the
        // ordering, not the event data, decides what was committed.
        setTimeout(() => composition.settle(gen), 0)
      })
    }
    // Capture on the terminal's element runs before xterm's own keydown
    // listener on the textarea, so the stale flag is dropped before xterm
    // emits the keystroke's data (cancelled IME, then Alt + ←).
    term.element?.addEventListener('keydown', composition.keydown, true)
    // Wheel: xterm must not see it (it would send ↑/↓ to the agent, see
    // utils/terminalWheel.ts); TerminalView scrolls the local viewport instead.
    term.attachCustomWheelEventHandler(() => false)
    mouseSgr = trackSgrMouse(term)
    // Antigravity (agy) answers SIGWINCH with `ESC[2J ESC[3J ESC[H`: it
    // clears the screen and the saved lines, then redraws only its footer. On
    // an agy pane the saved lines are this xterm's history: ED 3 is swallowed,
    // and ED 2 first scrolls the screen into the scrollback. Every other
    // program keeps xterm's stock erase behavior. A cleared screen blanks every
    // row a watching viewer could have scrolled onto, so followCursor()
    // returns xterm's viewport to the bottom before placing the cursor row.
    registerEraseInDisplay(term, () => coreStream && opts.keepSavedLines?.() === true, () => {
      if (!coreControl) screenErased = true
    })
    // Shift+Enter as a named key; Ctrl+V (outside Apple) and F12 left to the browser.
    bindTerminalKeys(term, key => sendVirtualKey(key))
    const isReply = terminalReplies(term)
    term.onData(d => {
      const reply = isReply()
      if (opts.input?.() === false) return
      // A programmatic blur is bookkeeping, not input: with focus reporting
      // (DECSET1004) xterm emits ESC[O through onData. Swallow only the
      // sequence this synchronous blur produced — a scroll drag, a keyboard
      // dismissal or copy entry must not send bytes or seize a watching
      // lease, while typed input and real focus events keep flowing.
      if (swallowFocusOut && d === '\x1b[O') return
      // The terminal answering a query: no typing, so no modifier, scroll or control
      // side effect (server/utils/coreTerm.ts sends it as AUTOMATIC_INPUT).
      if (reply) { if (tws?.readyState === 1) tws.send(JSON.stringify({ type: 'terminal.input', text: d, auto: true })); return }
      // IME-committed text is data, not a keystroke: a composed ASCII
      // character must not spend an armed modifier as a shortcut.
      if (composition.active || composition.takeEnded()) {
        clearVirtualModifiers()
        sendTerm({ type: 'terminal.input', text: d })
        return
      }
      if (virtualModifiers.value.length) {
        const action = virtualInputAction(d)
        if (action.kind === 'key') { void sendVirtualKey(action.key); return }
        // Unsupported text keeps its bytes and the chord does not apply —
        // say so instead of silently dropping the armed modifiers. A paste
        // is quiet.
        if (action.kind === 'blocked') toast(tl('Chord not applied — text sent as typed', 'Accord non appliqué — texte envoyé tel quel'), true)
        clearVirtualModifiers()
      }
      sendTerm({ type: 'terminal.input', text: d })
    })
    term.onBinary((d) => {
      if (opts.input?.() === false) return
      const bytes = Uint8Array.from(d, c => c.charCodeAt(0) & 0xff)
      sendTerm({ type: 'terminal.input', bytes: bytesToB64(bytes) })
    })
    // Any viewport move re-derives the window: onScroll covers programmatic
    // scrolls, and the viewport's own scroll event covers the native
    // scrollbar (xterm suppresses onScroll for changes it originates there).
    // The viewport dies with term.dispose() — no unbind needed.
    view = 0
    atTail = true
    lastY = -1
    lastBaseY = -1
    activeBuf = null
    anchor = null
    term.onScroll(() => viewportMoved())
    term.element?.querySelector('.xterm-viewport')?.addEventListener('scroll', () => viewportMoved(true))
    // Keep the cover across the bounded font wait after term.open(), clearing it
    // only once mount() is ready for the caller to connect or show the grid.
    mounting = false
    loading.value = false
    // If the view unmounted during the bounded font wait, park() detached the
    // new xterm; finish wiring its listeners above so a later adopt works, but
    // tell the leaving caller not to connect or focus a detached host.
    if (parked) return false
    if (focusQueued) focus()
    return true
  }

  const probe = createSocketProbe(() => tws)
  let handshake: ReturnType<typeof setTimeout> | undefined
  // Core may accept the attach without painting. Only DATA bytes prove it
  // painted: the relay's empty reset/resize frames do not. Even an idle core
  // sends an ANSI snapshot on attach, so no new program output is required.
  let frameWait: ReturnType<typeof setTimeout> | undefined
  watch(socketWake, () => {
    if (document.hidden || !twsIntent || disposed || opts.hasBanner()) return
    if (!isConnected()) connect(false)
    else void probe.recover(() => {
      if (!disposed && twsIntent && !document.hidden && !opts.hasBanner()) connect(false)
    })
  })

  function sendTerm(obj: unknown): boolean {
    const type = (obj as { type?: string })?.type
    // Paste goes through the input gate like every user action: an image
    // upload completing while the copy surface is open must not reach the agent.
    if (type === 'paste' && opts.input?.() === false) return false
    const typing = ['terminal.input', 'paste', 'keys'].includes(type || '')
    if (typing && heldInput) { heldInput.push(obj); return true }
    if (typing && sizeBanner && tws?.readyState === 1) {
      heldInput = [obj]
      fitThenControl(() => {
        const held = heldInput || []
        heldInput = null
        for (const o of held) sendTerm(o)
      })
      return true
    }
    if (type === 'paste') clearVirtualModifiers()
    if (typing) { watching = false; resumeWatching = false }
    // Typed or pasted bytes change the screen a gesture measured — invalid
    // in every scroll mode, locally without any remote cancel.
    if (['terminal.input', 'paste'].includes(type || '')) scrollInputVersion.value++
    if (tws && tws.readyState === 1) {
      tws.send(JSON.stringify(obj))
      return true
    }
    return false
  }

  // Logical keys (esc, up, shift+tab…), encoded by Herdr according to the terminal
  // mode: through the WebSocket if it is open, otherwise through the API.
  async function sendKeys(keys: string[]) {
    if (opts.input?.() === false) return
    scrollInputVersion.value++
    if (sendTerm({ type: 'keys', keys })) return
    try {
      await api('/api/input', { pane_id: paneId, keys })
      haptic()
    } catch (err) { toast((err as Error).message, true) }
  }

  async function sendVirtualKey(key: string) {
    if (opts.input?.() === false) return
    const chord = virtualChord(key, virtualModifiers.value)
    clearVirtualModifiers()
    lastVirtualChord.value = displayVirtualChord(chord)
    const bytes = virtualNavigationBytes(chord)
    if (bytes) {
      if (!sendTerm({ type: 'terminal.input', text: bytes })) await sendKeys(virtualNavigationKeys(chord, useRuntimeConfig().public.core === true))
      return
    }
    await sendKeys([chord])
  }

  let repaintTimer: ReturnType<typeof setTimeout> | undefined
  let kbRepaintRaf = 0
  function cancelRepaint() {
    clearTimeout(repaintTimer)
    repaintTimer = undefined
    if (kbRepaintRaf) {
      cancelAnimationFrame(kbRepaintRaf)
      kbRepaintRaf = 0
    }
  }
  // A resize reallocates the WebGL canvas, and opening/closing the phone
  // keyboard clips or uncovers it; on some mobile GPUs (Adreno 830, Chrome
  // Android) the glyph atlas or drawing buffer holds noise/blank tiles until
  // rebuilt once after the change settles.
  function repaintNow() {
    clearTimeout(repaintTimer)
    repaintTimer = undefined
    if (!term || !webgl || disposed) return
    term.clearTextureAtlas()
    if (term.rows > 0) term.refresh(0, term.rows - 1)
  }
  function scheduleRepaint() {
    if (!term || !webgl || disposed) return
    clearTimeout(repaintTimer)
    repaintTimer = setTimeout(repaintNow, REPAINT_SETTLE_MS)
  }

  function fitNow(send: boolean) {
    // A parked view is detached: it measures zero and must never resize the
    // terminal, locally or on the wire (the adopt fits once in its new host).
    if (parked) return
    if (!term || !fit || !el || !el.parentElement) return
    // Measured on the parent of .xterm (#term), not .xterm itself (as FitAddon does).
    // On the phone, the inset of #term already defines its width.
    const desktop = matchMedia(DESK_QUERY).matches && !opts.fill?.()
    el.style.width = desktop ? `${terminalPixelWidth(el.parentElement.clientWidth, contentWidth.value)}px` : ''
    const p = proposeTerminalSize(term)
    if (!p || !p.cols || !p.rows) { followCursor(); return }
    const d = { cols: p.cols, rows: p.rows }
    // The keyboard covering the window is a rows-only change: while it is
    // open and the terminal is not what is being typed in, resizing is pure
    // churn — a SIGWINCH and a full repaint for rows the keyboard hides. The
    // pane keeps its size, and the close fits back to it as a no-op. Typing
    // into the terminal itself still resizes: the prompt must stay visible.
    const covered = kbOpen.value && !kbdOn.value && d.cols === lastSize.cols
    if (!covered) noteViewerGrid(d.cols, d.rows)
    if (!coreStream && !covered && (d.cols !== term.cols || d.rows !== term.rows)) {
      term.resize(d.cols, d.rows)
      scheduleRepaint()
    }
    // Under the size banner the measure is short by the banner's height: never
    // stored as this viewer's size, or taking control would resize twice.
    if (send && !covered && !sizeBanner && (d.cols !== lastSize.cols || d.rows !== lastSize.rows)) {
      if (sendTerm({ type: 'terminal.resize', cols: d.cols, rows: d.rows })) lastSize = { cols: d.cols, rows: d.rows }
    }
    if (coreStream && !covered) offerFit()
    else followCursor()
    syncWebgl()
  }

  // Theme change while the terminal is shown.
  watch(terminalTheme, (th) => { if (term) term.options.theme = th })
  // Keyboard open/close clips or uncovers the WebGL canvas: rebuild once the
  // layout has settled, whatever the grid did.
  watch(kbOpen, (open, wasOpen) => {
    if (open === wasOpen || !term || disposed) return
    if (kbRepaintRaf) cancelAnimationFrame(kbRepaintRaf)
    kbRepaintRaf = requestAnimationFrame(() => {
      kbRepaintRaf = 0
      repaintNow()
    })
  }, { flush: 'post' })
  // The preference changes the width in pixels, then FitAddon re-measures.
  watch(contentWidth, () => nextTick(() => fitNow(true)))

  // The WebGL add-on is downloaded the first time it is chosen; until then (or
  // if that fails) xterm keeps the HTML renderer it starts with.
  let rendererSeq = 0
  // WebGL is dropped for a grid the browser cannot draw: its drawing buffer is
  // clamped (nothing reaches the screen) or its canvas is over the safe size.
  // `webglCap` starts at the safe size and tightens to what the browser really
  // gave the first time it clamped one, so a retry after a shrink is honest.
  let webglDropped = false
  let webglDroppedAt: { cols: number, rows: number } | null = null
  let webglCap = MAX_WEBGL_PIXELS
  function dropWebgl() {
    const old = webgl
    webgl = null
    webglDropped = true
    webglDroppedAt = term ? { cols: term.cols, rows: term.rows } : null
    try { old?.dispose() } catch { /* torn down with its terminal */ }
    reportTerminalRenderer('html-fallback')
    if (term && term.rows > 0) term.refresh(0, Math.max(0, term.rows - 1))
  }
  // The canvas the add-on would get for the current grid (device pixels).
  function intendedCanvas(): { width: number, height: number } | null {
    const cell = (term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number, height: number } } } } } })?._core?._renderService?.dimensions?.css?.cell
    if (!term || !cell?.width || !cell.height) return null
    const dpr = globalThis.devicePixelRatio || 1
    return { width: Math.round(term.cols * cell.width * dpr), height: Math.round(term.rows * cell.height * dpr) }
  }
  function inheritedWebglFits() {
    if (!term || webglCap <= 0) return false
    const intended = intendedCanvas()
    // Without xterm's measured cell (a bare terminal), the shrink itself is the
    // only evidence; the check after the add-on loads drops it again if not.
    return !intended || intended.width * intended.height <= webglCap
  }
  function syncWebgl() {
    if (!term || disposed) return
    if (webgl) {
      const buffer = webglBufferOf(webgl)
      if (!buffer) return
      const clamped = buffer.drawingBufferWidth < buffer.width - 2 || buffer.drawingBufferHeight < buffer.height - 2
      // What the browser really allowed becomes the ceiling for a retry.
      if (clamped) webglCap = Math.min(webglCap, buffer.drawingBufferWidth * buffer.drawingBufferHeight)
      if (webglBufferUnusable(buffer, webglCap)) dropWebgl()
      return
    }
    // A grid that shrank (Fit to this screen, a width change) may fit again:
    // reuse the normal WebGL load path. Until it shrinks there is nothing to
    // gain from re-creating an add-on the browser will clamp anyway.
    if (!webglDropped || terminalRenderer.value !== 'webgl') return
    if (!webglDroppedAt || (term.cols >= webglDroppedAt.cols && term.rows >= webglDroppedAt.rows)) return
    if (!inheritedWebglFits()) return
    webglDropped = false
    void setRenderer('webgl')
  }
  async function setRenderer(renderer: 'webgl' | 'html') {
    if (!term) return
    const seq = ++rendererSeq
    const current = term
    let Webgl: typeof WebglAddon | null = null
    if (renderer === 'webgl') {
      try { Webgl = (await loadWebgl()).WebglAddon }
      catch { /* offline: HTML renderer */ }
      if (seq !== rendererSeq || term !== current) return
    }
    applyRenderer(renderer, Webgl)
  }
  function applyRenderer(renderer: 'webgl' | 'html', Webgl: typeof WebglAddon | null) {
    if (!term) return
    rendererSeq++
    if (webgl) {
      const old = webgl
      webgl = null
      old.dispose()
    }
    if (renderer === 'webgl') {
      let addon: WebglAddon | null = null
      try {
        if (!Webgl) throw new Error('WebGL add-on not loaded')
        addon = new Webgl()
        const next = addon
        addon.onContextLoss(() => {
          if (webgl !== next) return
          webgl = null
          next.dispose()
          reportTerminalRenderer('html-fallback')
          fitNow(true)
        })
        term.loadAddon(addon)
        // Backing store at CSS size × devicePixelRatio, whatever the browser reports.
        guardWebglCanvasSize(addon, undefined, scheduleRepaint)
        webgl = addon
        webglDropped = false
        webglDroppedAt = null
        reportTerminalRenderer('webgl')
      } catch {
        try { addon?.dispose() } catch { /* addon partially activated */ }
        // WebGL unavailable: xterm keeps the HTML renderer.
        reportTerminalRenderer('html-fallback')
      }
    } else {
      webglDropped = false
      webglDroppedAt = null
      reportTerminalRenderer('html')
    }
    // The cell size may change with the renderer. The wheel and
    // the pane size stay handled by fitNow / TerminalView.
    fitNow(true)
    syncWebgl()
  }
  watch(terminalRenderer, r => void setRenderer(r))

  // Settings › Appearance › Interface size › Large also enlarges the terminal
  // text by ~15%; its own text size stays the base (8–20). Computer only —
  // uiScale is a desk media preference and phones have no such setting.
  const scaledFont = (n: number) => scaledTermFont(n, desk.value, uiScale.value)

  function setFontSize(n: number) {
    if (!term) return
    const s = scaledFont(n)
    if (term.options.fontSize === s) return
    term.options.fontSize = s
    // A cell-size change invalidates a gesture's pixel geometry like a resize.
    scrollGeometryVersion.value++
    fitNow(true)
  }
  watch([uiScale, desk], () => setFontSize(fontSize.value))

  function connect(takeover: boolean) {
    if (disposed) return
    // Before mount finishes (downloading xterm or awaiting fonts): the view connects
    // once mounted; a take-over asked meanwhile is kept for that connection.
    if (!term || mounting) { if (mounting && takeover) takeoverQueued = true; return }
    if (takeoverQueued) { takeover = true; takeoverQueued = false }
    clearTimeout(twsTimer)
    clearTimeout(handshake)
    clearTimeout(frameWait)
    probe.cancel()
    if (tws) {
      tws.onclose = null
      try { tws.close(1000) }
      catch { /* already closed */ }
    }
    forgetStream()
    fitNow(false)
    // The size this attach asks for: the server's, until a resize says otherwise.
    const asked = { cols: term.cols, rows: term.rows }
    const q = new URLSearchParams({ pane: paneId, cols: String(asked.cols), rows: String(asked.rows) })
    if (takeover) q.set('takeover', '1')
    else if (watching || resumeWatching) q.set('takeover', '0')
    loading.value = true
    twsIntent = true
    let closedReason: string | null = null
    let gotFrame = false
    let lastErr = ''
    scrollInputVersion.value++
    const ws = new WebSocket(`${wsBase()}/ws/term?${q}`)
    tws = ws
    // A CONNECTING socket fires nothing: if the handshake hangs (network not
    // really back yet) nothing retries -- close it on a deadline so onclose
    // schedules the next attempt.
    handshake = setTimeout(() => {
      if (tws === ws && ws.readyState === 0) { try { ws.close() } catch { /* ignore */ } }
    }, 6000)
    ws.onopen = () => {
      if (tws !== ws) return
      clearTimeout(handshake)
      frameWait = setTimeout(() => {
        if (tws !== ws || gotFrame) return
        lastErr = lastErr || t('the machine sent nothing in time')
        try { ws.close() } catch { /* already closed */ }
      }, 12000)
      lastSize = asked
      ws.send(JSON.stringify({ type: 'visibility', visible: !document.hidden }))
      // A fit measured while the socket connected had nowhere to go.
      fitNow(true)
    }
    ws.onmessage = (e) => {
      if (tws !== ws) return
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let m: any
      try { m = JSON.parse(e.data) }
      catch { return }
      if (m.type === 'web.capabilities') {
        mouseSupported = m.mouse === true
        coreStream = m.core === true
        if (term) term.options.scrollback = coreStream ? CORE_SCROLLBACK : 0
      } else if (m.type === 'terminal.frame') {
        const bytes = b64ToBytes(m.bytes || '')
        // A size event can precede capabilities; an empty frame is never paint.
        if (!gotFrame && bytes.length > 0) {
          gotFrame = true
          twsRetry = 0
          clearTimeout(frameWait)
        }
        // A core repaint is not shown piece by piece: it stays covered until the
        // replay is written (utils/terminalReveal.ts).
        if (gotFrame && !covering.value) loading.value = false
        if (!term) return
        const current = term
        const credit = coreStream && Number.isInteger(m.credit) && m.credit > 0 ? m.credit : 0
        // Size and reset apply in stream order (see utils/terminalFrame.ts).
        // Core repaints the screen and its history on each attach.
        // A full repaint replaces the screen the gesture measured — input
        // version kills it. A resize only invalidates its coordinates.
        const reset = coreStream && m.full === true
        const width = Number.isInteger(m.width) && m.width > 0 ? Number(m.width) : undefined
        const height = Number.isInteger(m.height) && m.height > 0 ? Number(m.height) : undefined
        // A new paint or a size change owns the screen from here: bytes a
        // synchronized frame kept back reach xterm first, in wire order.
        if (reset || (width && height && (width !== current.cols || height !== current.rows))) syncOutput.flush()
        if (reset) {
          scrollInputVersion.value++
          atTail = true
          revealGate.begin()
        }
        const frameMeta = { width, height, reset }
        const creditBack = () => {
          if (credit && tws === ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'credit', bytes: credit }))
        }
        if (!bytes.length) {
          // A meta-only frame (resize, reset): nothing to gate.
          if (width && height || reset) performWrite(bytes, frameMeta, creditBack)
          else creditBack()
          return
        }
        // A chunk a synchronized frame holds is credited at once.
        syncOutput.push(bytes, frameMeta, creditBack)
      } else if (m.type === 'terminal.control') {
        coreControl = m.on === true
        if (controlPending && !coreControl) takeControl()
        else controlPending = false
        offerFit()
      } else if (m.type === 'pong') {
        probe.pong(ws)
      } else if (m.type === 'terminal.closed') {
        closedReason = terminalClosedText(m)
      } else if (m.type === 'herdr.stderr') {
        if (!/^run 'herdr --help'/.test(m.message)) lastErr = m.message
      } else if (m.type === 'web.error') {
        toast(m.message, true)
      }
    }
    ws.onclose = () => {
      if (tws !== ws) return
      scrollInputVersion.value++
      clearTimeout(handshake)
      clearTimeout(frameWait)
      tws = null
      // A parked viewer whose wire died (taken over, woken, the terminal
      // ended) is dropped quietly: no banner, no retry. The next mount opens
      // cold, exactly as it did before parking existed.
      if (parked) {
        dispose()
        terminalPark.forget(self)
        return
      }
      if (coreStream) resumeWatching = !coreControl
      forgetStream()
      followCursor()
      loading.value = false
      probe.cancel()
      if (!twsIntent || disposed) return
      if (closedReason && /already has an attached client/.test(closedReason)) {
        return opts.setBanner({ text: t('This terminal is already open elsewhere.'), btn: t('Take control'), fn: () => { opts.setBanner(null); connect(true) } })
      }
      if (closedReason && /taken over/.test(closedReason)) {
        return opts.setBanner({ text: t('Another client took control.'), btn: t('Take back control'), fn: () => { opts.setBanner(null); connect(true) } })
      }
      if (!currentPane.value && herdrState.value.ok) return // pane closed: the banner is already there
      if (document.hidden) return // we will reconnect on return
      // Repeated failures without a single frame: we stop and show the error
      // rather than loop -- but only for a real reason (the server closed it
      // or reported an error). A transport that never connects deserves an
      // open-ended retry while the page is visible: the tunnel just is not
      // back yet.
      if (!gotFrame && twsRetry >= 3 && (lastErr || closedReason)) {
        twsRetry = 0
        const why = lastErr || closedReason
        return opts.setBanner({ text: terminalUnavailableText(why), btn: t('Retry'), fn: () => { opts.setBanner(null); connect(false) } })
      }
      twsTimer = setTimeout(() => connect(false), backoff(400, 6000, twsRetry++))
    }
  }

  function disconnect() {
    clearVirtualModifiers()
    scrollInputVersion.value++
    forgetStream()
    twsIntent = false
    clearTimeout(twsTimer)
    clearTimeout(handshake)
    clearTimeout(frameWait)
    probe.cancel()
    if (tws) {
      const ws = tws
      tws = null
      try { ws.close(1000) }
      catch { /* already closed */ }
    }
  }
  const isConnected = () => Boolean(tws && tws.readyState <= 1)

  function reset() {
    screenErased = false
    view = 0
    atTail = true
    anchor?.dispose()
    anchor = null
    syncOutput.reset()
    writingFrames = 0
    holdTail = false
    gateHeld = 0
    revealGate.cancel()
    covering.value = false
    term?.reset()
    mouseSgr?.reset()
  }
  function focus() {
    // A parked xterm is detached: it has no host to focus and must never send
    // a focus report (see the blur below).
    if (parked) return
    focusQueued = mounting
    term?.focus()
    kbdOn.value = true
  }
  // Set only around the synchronous textarea blur: the ESC[O that DECSET1004
  // reporting emits through onData for it is swallowed there.
  let swallowFocusOut = false
  function blur() {
    if (parked) return
    focusQueued = false
    swallowFocusOut = true
    try { term?.textarea?.blur() }
    finally { swallowFocusOut = false }
  }
  // Tap on the touch layer: opens the link under the finger, if any.
  const tapLink = (x: number, y: number) => links?.tap(x, y) ?? false
  // The phone copy layer's frozen screen: refused while an IME composition or
  // its deferred commit may still be in flight — entering copy must never
  // disturb the candidate window or drop the pending text. `pending` settles
  // one finalize tick after compositionend; `ended` can linger set after a
  // cancelled composition until the next keystroke and must not block copy.
  const captureScreen = (): TerminalCopySnapshot | null => {
    if (!term || covering.value || composition.active || composition.pending) return null
    return captureTerminalScreen(term)
  }
  // An active composition or a deferred commit that may still land: a
  // programmatic blur could disturb the candidate window or drop the text.
  const imeBusy = () => composition.active || composition.pending
  const hasFocus = () => Boolean(term && document.activeElement === term.textarea)
  const rowHeight = () => {
    // The rendered grid's own row height: a watching terminal can be taller
    // than the host (clipped + translateY'd), so host height must never
    // divide the grid's rows. Fall back to the host, then to a safe row.
    const screen = el?.querySelector('.xterm-screen') as HTMLElement | null
    if (term?.rows && screen?.clientHeight) return screen.clientHeight / term.rows
    return term?.rows && el?.clientHeight ? el.clientHeight / term.rows : 16
  }
  const pageRows = () => term?.rows || 24
  // The cell under a point, ignoring the touch preview's offset.
  function pointCell(x?: number, y?: number) {
    const screen = term?.element?.querySelector('.xterm-screen') as HTMLElement | null
    const rect = screen?.getBoundingClientRect()
    const offset = screen?.style.transform ? new DOMMatrixReadOnly(screen.style.transform).m42 : 0
    const fixedRect = rect ? { left: rect.left, top: rect.top - offset, width: rect.width, height: rect.height } : null
    return fixedRect && term && x !== undefined && y !== undefined ? terminalCell(x, y, fixedRect, term.cols, term.rows) : null
  }
  // Otherwise scrolling is local: the attach delivered the scrollback and xterm owns
  // the viewport — plus, for a watched grid taller than the host, the lifted
  // part below it. Positive lines look back: one line moves the window one
  // row, inside history and the clipped grid alike.
  function scroll(lines: number, x?: number, y?: number): boolean {
    if (!term) return false
    // The replay is not written yet: the finger has no window to move, and its
    // rows would land on a screen that is about to be replaced.
    if (covering.value) return false
    // A full-screen app (or a normal-screen app with no scrollback of its own)
    // tracking the mouse gets the wheel; when a normal-screen program leaves
    // mouse tracking on while writing into xterm's scrollback (e.g. agy after
    // its Swarm board), scroll xterm's local history instead of dropping drags.
    const buf = term.buffer.active
    const appOwnsWheel = term.modes.mouseTrackingMode !== 'none'
      && (buf.type === 'alternate' || buf.baseY === 0)
    if (appOwnsWheel && opts.input?.() !== false) {
      if (!tws || tws.readyState !== 1) return false
      wheelCell = pointCell(x, y) ?? { column: Math.floor(term.cols / 2), row: Math.floor(term.rows / 2) }
      // Not terminal.input: scrolling neither cancels a touch gesture nor takes control.
      wheel.push(lines)
      return true
    }
    view -= lines
    atTail = false
    followCursor()
    // Scrolling back (positive lines) to the oldest row xterm holds asks
    // for the deep history, once.
    if (lines > 0) maybeFetchDeep()
    return true
  }
  // A tap on the cursor's own row asks to type at the field; a tap anywhere
  // else only acts on the pane (stop inertia, open a link).
  function tapOnCursor(x: number, y: number): boolean {
    const screen = term?.element?.querySelector('.xterm-screen') as HTMLElement | null
    const rect = screen?.getBoundingClientRect()
    const cell = rect && term ? terminalCell(x, y, rect, term.cols, term.rows) : null
    if (!cell || !term) return false
    const buffer = term.buffer.active
    return cell.row + buffer.viewportY === buffer.cursorY + buffer.baseY
  }
  // These two end with the owning component, not with dispose(): the view can
  // be mounted again on this controller.
  watch(smoothTouchScrolling, () => {
    scrollInputVersion.value++
  }, { flush: 'sync' })
  // Lives for the owning component's effect scope, not dispose(): AgentView
  // re-mounts TerminalView on the same controller across Conversation/Terminal toggles.
  watch([kbOpen, kbdOn], ([open], [wasOpen]) => {
    if (!isWatching()) {
      cancelFollowSettle()
      followCursor()
      return
    }
    // The keyboard's open/close changes the host's box on the layout pass, not
    // in this tick; kbdOn flipping under an already-open keyboard can
    // re-project right away and settle on the frame.
    if (open !== wasOpen) scheduleFollowSettle()
    else {
      followCursor()
      scheduleFollowSettle()
    }
  }, { flush: 'post' })
  // Android Back can hide the IME while the textarea keeps its focus; the
  // next touch would reopen the keyboard instantly. On a coarse pointer the
  // IME closing releases the terminal focus it was held for — never while a
  // composition or a deferred commit is still in flight.
  watch(kbOpen, (open, wasOpen) => {
    if (wasOpen && !open && matchMedia('(hover: none) and (pointer: coarse)').matches && hasFocus() && !imeBusy()) blur()
  })

  function setVisible(visible: boolean) {
    // A parked viewer never reports visibility: it would read as visible while
    // nobody watches it. The adopt sends the current one instead.
    if (parked) { visibilityWanted = visible; return }
    if (!visible) scrollInputVersion.value++
    sendTerm({ type: 'visibility', visible })
    // Another client may have resized the pane while we were away, or the
    // host regained its height while covered.
    if (visible) nextTick(() => { fitNow(true); followCursor(); scheduleFollowSettle() })
  }

  // A view going away keeps its xterm and its stream: output keeps being
  // written into the parked terminal and credit keeps flowing back, so the
  // next mount adopts it with no download and no repaint. The idle limit runs
  // from here (not from entering the cross-pane cache), so a controller parked
  // inside its live view is bounded too.
  function park() {
    if (disposed || parked) return
    if (!term) {
      // Unmounted while a cold mount is still downloading xterm: cancel that
      // mount so it cannot open into a detached host or leave loading stuck.
      if (mounting) {
        mountSeq++
        mounting = false
        loading.value = false
        el?.removeEventListener('paste', clearVirtualModifiers, true)
        el = null
      }
      return
    }
    parked = true
    el?.removeEventListener('paste', clearVirtualModifiers, true)
    // The xterm element keeps its buffer, addons and pixels: only its host
    // changes, on adopt (mount).
    term.element?.parentElement?.removeChild(term.element)
    el = null
    kbdOn.value = false
    // The window position belongs to the host being left; the adopt re-derives
    // it (at the tail, as after a toggle).
    anchor?.dispose()
    anchor = null
    // A deep fetch still on its way belongs to the leaving view.
    if (deep.pending) {
      cancelDeepTimer()
      deep.pending = false
      deep.fromBottom = null
      loadingEarlier.value = false
    }
    // The reveal gate and the cover are deliberately kept: a view can unmount
    // in the middle of a replay, and the gate works on writes and timers alone
    // (see the adopt branch of mount).
    clearTimeout(parkTimer)
    document.addEventListener('visibilitychange', onVisibilityChange)
    parkTimer = setTimeout(() => {
      parkTimer = undefined
      if (!parked) return
      dispose()
      terminalPark.forget(self)
    }, PARK_IDLE_MS)
  }
  // A hidden page: a parked viewer has nobody watching it, so it goes at once
  // (a visible terminal behaves as it does today).
  function onVisibilityChange() {
    if (parked && document.hidden) {
      dispose()
      terminalPark.forget(self)
    }
  }

  function dispose() {
    el?.removeEventListener('paste', clearVirtualModifiers, true)
    el = null
    disposed = true
    mountSeq++
    cancelRepaint()
    cancelFollowSettle()
    const screen = term?.element?.querySelector('.xterm-screen') as HTMLElement | null
    if (screen) screen.style.transform = ''
    parked = false
    clearTimeout(parkTimer)
    parkTimer = undefined
    document.removeEventListener('visibilitychange', onVisibilityChange)
    visibilityWanted = null
    if (mounting) loading.value = false
    mounting = false
    takeoverQueued = false
    focusQueued = false
    wheel.cancel()
    disconnect()
    // A disposed controller accepts no more frames: a late push is a no-op.
    syncOutput.dispose()
    unbindSelection?.()
    unbindPaste?.()
    unbindOsc52?.()
    unbindOsc52 = null
    unbindFonts?.()
    unbindFonts = null
    unbindSelection = null
    unbindPaste = null
    mouse?.dispose()
    mouse = null
    links?.dispose()
    links = null
    anchor?.dispose()
    anchor = null
    webgl = null // term.dispose() destroys its addons
    webglDropped = false
    webglDroppedAt = null
    term?.dispose()
    term = null
  }

  // The cache holds this controller while its view is gone: a controller that
  // disposed itself (idle limit, a wire that died while parked) must not be
  // adopted as a live one.
  // `self`: the object other modules hold (the park cache, an adopting view).
  const self = {
    mount, connect, disconnect, takeControl, isConnected, sendTerm, sendKeys, fitNow, setFontSize,
    reset, scroll, focus, blur, tapLink, tapMouse: (x: number, y: number) => mouse?.tap(x, y), tapOnCursor, hasFocus, rowHeight, pageRows, setVisible, dispose, loading, kbdOn, captureScreen, imeBusy,
    hasBanner: () => opts.hasBanner(), selectionHint,
    scrollInputVersion, scrollGeometryVersion, frameTick,
    virtualModifiers, lastVirtualChord, toggleModifier, toggleVirtualModifier: toggleModifier, clearVirtualModifiers, sendVirtualKey,
    park, loadingEarlier,
    isParked: () => parked,
    // An adopted controller is bound to the view that adopts it: its closures
    // (live, copying, cell) are the ones that count from then on.
    rebind: (next: TerminalOptions) => { opts = next },
  }
  return self
}

export type TerminalCtl = ReturnType<typeof createTerminal>

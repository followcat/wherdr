import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { createTerminal } from '~/composables/useTerminal'
import { kbOpen } from '~/composables/useViewport'
import { terminalRenderer } from '~/composables/useHerdr'

// AgentView keeps one controller while TerminalView comes and goes with the
// Conversation/Terminal toggle, so every mount after the first runs on a
// controller that has already seen a stream.
const h1 = vi.hoisted(() => ({ terms: [] as FakeTerm[], fit: { cols: 47, rows: 40 } as { cols: number, rows: number } | undefined }))

class FakeTerm {
  cols = 80
  rows = 24
  options: Record<string, unknown> = { fontFamily: 'monospace', fontSize: 13, theme: {} }
  textarea = document.createElement('textarea')
  element = document.createElement('div')
  modes = { mouseTrackingMode: 'none' }
  buffer = { active: { viewportY: 0, baseY: 0, length: 0, cursorY: 0 } }
  writes: string[] = []
  constructor(init?: Record<string, unknown>) {
    if (init) Object.assign(this.options, init)
    h1.terms.push(this)
    this.element.append(this.textarea)
  }
  open(host: HTMLElement) { host.append(this.element) }
  resize(cols: number, rows: number) { this.cols = cols; this.rows = rows }
  focus() { this.textarea.focus() }
  write(d: unknown, cb?: () => void) {
    if (d instanceof Uint8Array && d.length) this.writes.push(new TextDecoder().decode(d))
    else if (typeof d === 'string' && d.length) this.writes.push(d)
    cb?.()
  }
  loadAddon() {} dispose() {} refresh() {} clearTextureAtlas() {} reset() {}
  parser = { registerCsiHandler: () => ({ dispose() {} }), registerEscHandler: () => ({ dispose() {} }) }
  attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {}
  onData() {} onBinary() {} onScroll() {}
  scrollToLine() {}
}

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerm }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }))
vi.mock('~/utils/terminalSize', async importOriginal => ({ ...(await importOriginal() as object), proposeTerminalSize: () => h1.fit }))
vi.mock('~/utils/terminalMouse', () => ({ bindTerminalMouse: () => ({ dispose() {} }) }))
vi.mock('~/utils/terminalSelection', () => ({ bindTerminalSelection: () => () => {} }))
vi.mock('~/utils/terminalLinks', () => ({ bindTerminalLinks: () => ({ dispose() {} }) }))
vi.mock('~/utils/terminalOsc52', () => ({ OSC52_MAX_BYTES: 1000, bindTerminalOsc52: () => () => {} }))
vi.mock('~/utils/terminalFont', async importOriginal => ({ ...(await importOriginal() as object), TERM_FONT: 'monospace', onFontsLoaded: () => () => {} }))

class FakeSocket {
  static all: FakeSocket[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  sent: Record<string, unknown>[] = []
  constructor(public url: string) { FakeSocket.all.push(this) }
  send(s: string) { this.sent.push(JSON.parse(s)) }
  close() {
    this.readyState = 3
    this.onclose?.()
  }

  open() { this.readyState = 1; this.onopen?.() }
  receive(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
  size() { const q = new URL(this.url, 'http://x').searchParams; return [q.get('cols'), q.get('rows')].map(Number) }
  resizes() { return this.sent.filter(m => m.type === 'terminal.resize').map(m => [m.cols, m.rows]) }
}

function setup() {
  let ctl!: ReturnType<typeof createTerminal>
  let banner: unknown = null
  const wrapper = mount(defineComponent({
    setup() {
      ctl = createTerminal('w1:p1', { setBanner: (b) => { banner = b }, hasBanner: () => banner !== null })
      return () => h('div')
    },
  }), { attachTo: document.body })
  terminalRenderer.value = 'html'
  const host = () => {
    const parent = document.createElement('div')
    const el = document.createElement('div')
    parent.append(el)
    document.body.append(parent)
    return el
  }
  // What TerminalView does on each mount.
  const open = async () => {
    expect(await ctl.mount(host())).toBe(true)
    await nextTick()
    ctl.fitNow(false)
    ctl.connect(false)
    return FakeSocket.all.at(-1)!
  }
  return { ctl, open, wrapper, banner: () => banner, clearBanner: () => { banner = null } }
}

// The attached stream of a core terminal.
function attach(ws: FakeSocket, control = true) {
  ws.open()
  ws.receive({ type: 'web.capabilities', core: true })
  ws.receive({ type: 'terminal.control', on: control })
}

beforeEach(() => {
  h1.terms.length = 0
  h1.fit = { cols: 47, rows: 40 }
  FakeSocket.all.length = 0
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => {
  vi.unstubAllGlobals()
  kbOpen.value = false
})

it('reopening the terminal attaches at this screen\'s size, not xterm\'s default', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    attach(await open())
    ctl.dispose()
    const second = await open()
    expect(second.size()).toEqual([47, 40])
    expect(h1.terms[1]).toMatchObject({ cols: 47, rows: 40 })
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('a socket replaced while live still attaches at this screen\'s size', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const first = await open()
    attach(first)
    // Watching another viewer's larger grid when the socket is replaced.
    first.receive({ type: 'terminal.frame', width: 152, height: 50, bytes: '' })
    expect(h1.terms[0]!.cols).toBe(152)
    ctl.connect(false)
    expect(FakeSocket.all.at(-1)!.size()).toEqual([47, 40])
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('a fit measured while the socket connects reaches the server once it is open', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    // Cells not measured yet: the attach can only ask for xterm's default.
    h1.fit = undefined
    const ws = await open()
    expect(ws.size()).toEqual([80, 24])
    h1.fit = { cols: 47, rows: 40 }
    ctl.fitNow(true)
    ws.open()
    expect(ws.resizes()).toEqual([[47, 40]])
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('offers to fit again when the terminal reopens on another viewer\'s size', async () => {
  const { ctl, open, wrapper, banner, clearBanner } = setup()
  try {
    const first = await open()
    attach(first, false)
    first.receive({ type: 'terminal.frame', width: 152, height: 50, bytes: '' })
    expect(banner()).not.toBeNull()
    // AgentView drops the banner when the view goes back to the conversation.
    clearBanner()
    ctl.dispose()
    const second = await open()
    attach(second, false)
    second.receive({ type: 'terminal.frame', width: 152, height: 50, bytes: '' })
    expect(banner()).not.toBeNull()
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('still releases the terminal focus when the keyboard closes after a reopen', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  const { ctl, open, wrapper } = setup()
  try {
    attach(await open())
    ctl.dispose()
    attach(await open())
    kbOpen.value = true
    await nextTick()
    ctl.focus()
    expect(ctl.hasFocus()).toBe(true)
    kbOpen.value = false
    await nextTick()
    expect(ctl.hasFocus()).toBe(false)
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('renders frames after a parked controller is disposed and reopened in the same AgentView', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const first = await open()
    attach(first)
    first.receive({ type: 'terminal.frame', encoding: 'ansi', full: true, width: 47, height: 40, bytes: '' })
    first.receive({ type: 'terminal.frame', encoding: 'ansi', width: 47, height: 40, bytes: btoa('first paint'), credit: 11 })
    expect(h1.terms[0]!.writes.join('')).toContain('first paint')

    // User switches back to Conversation (park), then the parked controller is
    // disposed (app backgrounded / idle timeout / socket drop while parked).
    ctl.park()
    first.close()
    expect(ctl.isParked()).toBe(false)

    // User switches back to Terminal on the same AgentView: mount() revives the
    // controller and must recreate syncOutput instead of silently dropping frames.
    const second = await open()
    attach(second)
    second.receive({ type: 'terminal.frame', encoding: 'ansi', full: true, width: 47, height: 40, bytes: '' })
    second.receive({ type: 'terminal.frame', encoding: 'ansi', width: 47, height: 40, bytes: btoa('reopened output'), credit: 15 })
    expect(h1.terms[1]!.writes.join('')).toContain('reopened output')
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('renders plain and DEC 2026 frames after page hide disposes a parked controller', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const first = await open()
    attach(first)
    first.receive({ type: 'terminal.frame', encoding: 'ansi', full: true, width: 47, height: 40, bytes: '' })
    first.receive({ type: 'terminal.frame', encoding: 'ansi', width: 47, height: 40, bytes: btoa('before hide'), credit: 11 })
    expect(h1.terms[0]!.writes.join('')).toContain('before hide')

    // Phone PWA flow: Terminal -> Conversation (park) -> switch app / lock screen.
    ctl.park()
    expect(ctl.isParked()).toBe(true)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      expect(ctl.isParked()).toBe(false)
      expect(first.readyState).toBe(3)
    } finally { hidden.mockRestore() }

    // Return to PWA on the same AgentView and tap Terminal again.
    const second = await open()
    attach(second)
    const syncFrame = '\x1b[?2026hhello from agy\x1b[?2026l'
    second.receive({ type: 'terminal.frame', encoding: 'ansi', full: true, width: 47, height: 40, bytes: '' })
    second.receive({ type: 'terminal.frame', encoding: 'ansi', width: 47, height: 40, bytes: btoa(syncFrame), credit: syncFrame.length })
    expect(h1.terms[1]!.writes.join('')).toContain('hello from agy')
  } finally { ctl.dispose(); wrapper.unmount() }
})

it('returns false when parked during the cold mount font wait and still adopts on reopen', async () => {
  let resolveFonts!: () => void
  const fontPromise = new Promise<void>((resolve) => { resolveFonts = resolve })
  const origFonts = document.fonts
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { load: () => fontPromise },
  })
  const { ctl, open, wrapper } = setup()
  try {
    const parent = document.createElement('div')
    const el = document.createElement('div')
    parent.append(el)
    document.body.append(parent)
    const mounting = ctl.mount(el)
    // Wait until xterm has opened and mount() is awaiting document.fonts.load.
    await vi.waitFor(() => expect(h1.terms).toHaveLength(1))
    ctl.park()
    expect(ctl.isParked()).toBe(true)
    resolveFonts()
    expect(await mounting).toBe(false)
    expect(ctl.loading.value).toBe(false)
    expect(ctl.isParked()).toBe(true)

    // Reopening adopts the parked terminal and connects normally.
    const ws = await open()
    attach(ws)
    ws.receive({ type: 'terminal.frame', encoding: 'ansi', full: true, width: 47, height: 40, bytes: '' })
    ws.receive({ type: 'terminal.frame', encoding: 'ansi', width: 47, height: 40, bytes: btoa('adopted after font wait'), credit: 23 })
    expect(h1.terms).toHaveLength(1)
    expect(h1.terms[0]!.writes.join('')).toContain('adopted after font wait')
  } finally {
    Object.defineProperty(document, 'fonts', { configurable: true, value: origFonts })
    ctl.dispose()
    wrapper.unmount()
  }
})

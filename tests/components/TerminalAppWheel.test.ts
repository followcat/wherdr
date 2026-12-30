import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { createTerminal } from '~/composables/useTerminal'
import { terminalRenderer } from '~/composables/useHerdr'

// A full-screen app on the alternate screen keeps its history to itself:
// xterm has no rows to move, so a scroll has to reach the app as the mouse
// wheel it asked for.
const h1 = vi.hoisted(() => ({ terms: [] as FakeTerm[], fit: { cols: 80, rows: 24 } as { cols: number, rows: number } | null }))

type Params = (number | number[])[]

class FakeTerm {
  cols = 80
  rows = 24
  options: Record<string, unknown> = { fontFamily: 'monospace', fontSize: 13, theme: {} }
  textarea = document.createElement('textarea')
  element = document.createElement('div')
  modes = { mouseTrackingMode: 'any' }
  buffer = { active: { type: 'alternate', viewportY: 0, baseY: 0, length: 24, cursorY: 0 } }
  csi: { id: { prefix?: string, final: string }, fn: (p: Params) => boolean }[] = []
  parser = {
    registerCsiHandler: (id: { prefix?: string, final: string }, fn: (p: Params) => boolean) => {
      this.csi.push({ id, fn })
      return { dispose() {} }
    },
    registerEscHandler: () => ({ dispose() {} }),
  }

  constructor(init?: Record<string, unknown>) {
    if (init) Object.assign(this.options, init)
    h1.terms.push(this)
    this.element.append(this.textarea)
  }

  // The bytes the app printed: DECSET (h) or DECRST (l) of these private modes.
  private(final: 'h' | 'l', ...modes: number[]) {
    for (const c of this.csi) if (c.id.prefix === '?' && c.id.final === final) c.fn(modes)
  }

  open(host: HTMLElement) { host.append(this.element) }
  resize(cols: number, rows: number) { this.cols = cols; this.rows = rows }
  focus() { this.textarea.focus() }
  write(_d: unknown, cb?: () => void) { cb?.() }
  loadAddon() {} dispose() {} clearTextureAtlas() {} refresh() {} reset() {}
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

function setup(input?: () => boolean) {
  let ctl!: ReturnType<typeof createTerminal>
  const wrapper = mount(defineComponent({
    setup() {
      ctl = createTerminal('w1:p1', { setBanner: () => {}, hasBanner: () => false, input })
      return () => h('div')
    },
  }), { attachTo: document.body })
  terminalRenderer.value = 'html'
  const open = async () => {
    const parent = document.createElement('div')
    const el = document.createElement('div')
    parent.append(el)
    document.body.append(parent)
    expect(await ctl.mount(el)).toBe(true)
    await nextTick()
    ctl.fitNow(false)
    ctl.connect(false)
    const ws = FakeSocket.all.at(-1)!
    ws.open()
    ws.receive({ type: 'web.capabilities', core: true })
    ws.receive({ type: 'terminal.control', on: true })
    return { ws, term: h1.terms.at(-1)! }
  }
  return { ctl, open, wrapper }
}

const wheeled = (ws: FakeSocket) => ws.sent.filter(m => m.type === 'terminal.wheel').map(m => m.text)
const UP = '\x1b[<64;41;13M'
const DOWN = '\x1b[<65;41;13M'
const X10_UP = '\x1b[M`I-'
// The pacer holds a burst until the program paints; a frame releases it.
const paint = (ws: FakeSocket) => ws.receive({ type: 'terminal.frame', bytes: 'eA==' })

beforeEach(() => {
  h1.terms.length = 0
  FakeSocket.all.length = 0
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => { vi.unstubAllGlobals() })

it('a scroll on a full-screen app reaches it as the wheel it asked for', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { ws, term } = await open()
    term.private('h', 1000, 1002, 1006)
    expect(ctl.scroll(3)).toBe(true)
    paint(ws)
    expect(ctl.scroll(-2)).toBe(true)
    expect(wheeled(ws)).toEqual([UP.repeat(3), DOWN.repeat(2)])
  } finally { wrapper.unmount() }
})

it('a wheel report is not typing: the gesture sending it carries on', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { term } = await open()
    term.private('h', 1006)
    const before = ctl.scrollInputVersion.value
    ctl.scroll(1)
    expect(ctl.scrollInputVersion.value).toBe(before)
  } finally { wrapper.unmount() }
})

it('a normal-screen program tracking the mouse still gets the wheel when there is no scrollback', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { ws, term } = await open()
    term.private('h', 1006)
    term.buffer.active.type = 'normal'
    term.buffer.active.baseY = 0
    ctl.scroll(3)
    expect(wheeled(ws)).toEqual([UP.repeat(3)])
  } finally { wrapper.unmount() }
})

it('scrolls local history instead of sending wheel reports when a normal-screen app has scrollback', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { ws, term } = await open()
    const scrollToLine = vi.spyOn(term, 'scrollToLine')
    term.private('h', 1002, 1003, 1006)
    term.buffer.active.type = 'normal'
    term.buffer.active.baseY = 120
    term.buffer.active.viewportY = 120
    // Initial tail sync before user scrolls up
    ws.receive({ type: 'terminal.frame', bytes: 'eA==' })
    scrollToLine.mockClear()
    expect(ctl.scroll(5)).toBe(true)
    expect(wheeled(ws)).toEqual([])
    expect(scrollToLine).toHaveBeenCalledWith(115)
  } finally { wrapper.unmount() }
})

it('an app that takes no wheel gets nothing, an X10 one gets encoded reports', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { ws, term } = await open()
    term.modes.mouseTrackingMode = 'none'
    ctl.scroll(3)
    expect(wheeled(ws)).toEqual([])
    term.modes.mouseTrackingMode = 'x10'
    ctl.scroll(3)
    expect(wheeled(ws)).toEqual([X10_UP.repeat(3)])
  } finally { wrapper.unmount() }
})

it('reports follow the encoding the app asked for', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { ws, term } = await open()
    ctl.scroll(1)
    term.private('h', 1006)
    paint(ws)
    ctl.scroll(1)
    term.private('l', 1006)
    paint(ws)
    ctl.scroll(1)
    expect(wheeled(ws)).toEqual([X10_UP, UP, X10_UP])
  } finally { wrapper.unmount() }
})

it('a closed input gate keeps the wheel local', async () => {
  const { ctl, open, wrapper } = setup(() => false)
  try {
    const { ws, term } = await open()
    term.private('h', 1006)
    expect(ctl.scroll(1)).toBe(true)
    expect(wheeled(ws)).toEqual([])
  } finally { wrapper.unmount() }
})

it('a socket swap keeps the mouse modes the terminal is tracking', async () => {
  const { ctl, open, wrapper } = setup()
  try {
    const { ws, term } = await open()
    term.private('h', 1006)
    ws.close()
    ctl.connect(false)
    const next = FakeSocket.all.at(-1)!
    next.open()
    next.receive({ type: 'web.capabilities', core: true })
    ctl.scroll(1)
    expect(wheeled(next)).toEqual([UP])
  } finally { wrapper.unmount() }
})

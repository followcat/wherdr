import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { createTerminal, type Banner } from '~/composables/useTerminal'

// herdr-core watching: a viewer showing another screen's size never takes the
// size back by itself (automatic reconnect), and taking control resizes the
// program once, never to a height measured with the banner on screen.

const state = vi.hoisted(() => ({
  terms: [] as FakeTerm[],
  fit: { cols: 54, rows: 33 } as { cols: number, rows: number } | undefined,
}))

class FakeTerm {
  cols = 80
  rows = 24
  options: Record<string, unknown> = { fontFamily: 'monospace', fontSize: 13, theme: {} }
  textarea = document.createElement('textarea')
  element = document.createElement('div')
  screen = document.createElement('div')
  modes = { mouseTrackingMode: 'none' }
  buffer = { active: { viewportY: 0, baseY: 0, length: 0, cursorY: 0 } }
  constructor(init?: Record<string, unknown>) {
    if (init) Object.assign(this.options, init)
    state.terms.push(this)
    this.screen.className = 'xterm-screen'
    Object.defineProperty(this.screen, 'offsetHeight', { configurable: true, get: () => this.rows * 16 })
    this.element.append(this.screen, this.textarea)
  }
  open(host: HTMLElement) { host.append(this.element) }
  resize(cols: number, rows: number) { this.cols = cols; this.rows = rows }
  focus() { this.textarea.focus() }
  write(_d: unknown, cb?: () => void) { cb?.() }
  loadAddon() {}
  dispose() {}
  refresh() {}
  clearTextureAtlas() {}
  reset() {}
  parser = { registerCsiHandler: () => ({ dispose() {} }), registerEscHandler: () => ({ dispose() {} }) }
  registerMarker(offset = 0) {
    const b = this.buffer.active
    return { line: b.baseY + b.cursorY + offset, isDisposed: false, dispose() { this.isDisposed = true }, onDispose() { return { dispose() {} } } }
  }
  attachCustomWheelEventHandler() {}
  attachCustomKeyEventHandler() {}
  onData() {}
  onBinary() {}
  onScroll() {}
  scrollToLine() {}
}

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerm }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() { return { dispose() {} } } dispose() {} } }))
vi.mock('~/utils/terminalSize', async importOriginal => ({ ...(await importOriginal() as object), proposeTerminalSize: () => state.fit }))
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
  close() { this.readyState = 3; this.onclose?.() }
  open() { this.readyState = 1; this.onopen?.() }
  receive(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
}

function setup() {
  let ctl!: ReturnType<typeof createTerminal>
  let banner: Banner | null = null
  const wrapper = mount(defineComponent({
    setup() {
      ctl = createTerminal('w1:p1', { setBanner: (b) => { banner = b }, hasBanner: () => banner !== null })
      return () => h('div')
    },
  }), { attachTo: document.body })
  // Attached, watching another viewer's 105×42 with the banner up.
  const watchOther = async () => {
    const parent = document.createElement('div')
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 640 })
    parent.append(el)
    document.body.append(parent)
    expect(await ctl.mount(el)).toBe(true)
    await nextTick()
    ctl.fitNow(false)
    ctl.connect(false)
    const ws = FakeSocket.all.at(-1)!
    ws.open()
    ws.receive({ type: 'web.capabilities', core: true })
    ws.receive({ type: 'terminal.control', on: false })
    ws.receive({ type: 'terminal.frame', width: 105, height: 42, bytes: '' })
    expect(banner).not.toBeNull()
    return ws
  }
  return { ctl, watchOther, wrapper, banner: () => banner }
}

const resizes = (ws: FakeSocket) => ws.sent.filter(m => m.type === 'terminal.resize' || m.type === 'take.control')
  .map(m => m.type === 'take.control' ? 'take' : `${m.cols}x${m.rows}`)

beforeEach(() => {
  state.terms.length = 0
  state.fit = { cols: 54, rows: 33 }
  FakeSocket.all.length = 0
  vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('watching another screen\'s size', () => {
  it('reconnects by itself still watching, until this viewer types', async () => {
    const { ctl, watchOther, wrapper } = setup()
    try {
      const ws = await watchOther()
      vi.useFakeTimers()
      ws.close()
      vi.advanceTimersByTime(7000)
      const again = FakeSocket.all.at(-1)!
      expect(again).not.toBe(ws)
      expect(new URL(again.url).searchParams.get('takeover')).toBe('0')

      // Typing takes control: the next reconnect attaches at this screen's size.
      again.open()
      again.receive({ type: 'web.capabilities', core: true })
      again.receive({ type: 'terminal.control', on: false })
      ctl.sendTerm({ type: 'terminal.input', text: 'a' })
      again.receive({ type: 'terminal.control', on: true })
      again.close()
      vi.advanceTimersByTime(7000)
      expect(new URL(FakeSocket.all.at(-1)!.url).searchParams.get('takeover')).toBeNull()
    } finally { ctl.dispose(); wrapper.unmount() }
  })

  it('Fit to this screen resizes the program once, to the height without the banner', async () => {
    const { ctl, watchOther, wrapper, banner } = setup()
    try {
      const ws = await watchOther()
      // The phone turns while watching: measured under the banner.
      state.fit = { cols: 119, rows: 14 }
      ctl.fitNow(true)
      expect(resizes(ws)).toEqual([])

      const fit = banner()!
      state.fit = { cols: 119, rows: 16 }
      fit.fn()
      await nextTick()
      expect(resizes(ws)).toEqual(['119x16', 'take'])
    } finally { ctl.dispose(); wrapper.unmount() }
  })

  it('typing under the banner after a turn resizes once, to the new size, before the keys', async () => {
    const { ctl, watchOther, wrapper, banner } = setup()
    try {
      const ws = await watchOther()
      state.fit = { cols: 119, rows: 14 }
      ctl.fitNow(true)
      state.fit = { cols: 119, rows: 16 }
      ctl.sendTerm({ type: 'terminal.input', text: 'a' })
      ctl.sendTerm({ type: 'keys', keys: ['Enter'] })
      expect(banner()).toBeNull()
      await nextTick()
      const order = ws.sent.filter(m => ['terminal.resize', 'terminal.input', 'keys'].includes(m.type as string))
        .map(m => m.type === 'terminal.resize' ? `${m.cols}x${m.rows}` : m.type)
      expect(order).toEqual(['119x16', 'terminal.input', 'keys'])
    } finally { ctl.dispose(); wrapper.unmount() }
  })
})

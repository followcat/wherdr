import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PluginSheetHost from '~/components/PluginSheetHost.vue'
import { herdrState, paneViewMode, setPaneViewMode } from '~/composables/useHerdr'
import { createAppPluginDeps } from '~/composables/useClientPlugins'
import { createPluginHost, type WherdrApi } from '~/utils/pluginHost'
import { resetPluginSheets } from '~/utils/pluginSheets'
import type { ClientPluginInfo } from '#shared/clientPlugins'
import type { Pane } from '#shared/types'

let phoneViewport = false
const mediaListeners = new Set<(e: { matches: boolean }) => void>()

function stubMatchMedia() {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    get matches() { return phoneViewport },
    media: query,
    onchange: null,
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => { mediaListeners.add(fn) },
    removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => { mediaListeners.delete(fn) },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList)
}

function stubResizeObserver() {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
}

function makePane(id: string): Pane {
  return {
    id,
    workspace: 'w1',
    tab: 't1',
    tabLabel: 'Tab 1',
    agent: 'claude',
    name: `Agent ${id}`,
    label: null,
    status: 'idle',
    title: null,
    cwd: '/home/user/acme-shop',
    agentSession: null,
  }
}

const pluginMeta: ClientPluginInfo = {
  id: 'sample',
  dirName: 'sample',
  source: 'user',
  name: 'Sample',
  version: '1.0.0',
  description: 'Sample sheet plugin',
  docs: [],
}

describe('PluginSheetHost & wherdr.sheet / wherdr.open', () => {
  beforeEach(() => {
    phoneViewport = false
    mediaListeners.clear()
    stubMatchMedia()
    stubResizeObserver()
    resetPluginSheets()
    localStorage.clear()
    herdrState.value = {
      ok: true,
      workspaces: [],
      panes: [makePane('p1'), makePane('p2')],
    }
  })

  afterEach(() => {
    resetPluginSheets()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('mounts plugin content inside AppSheet with wide/screen and a single close cross', async () => {
    const wrapper = await mountSuspended(PluginSheetHost, { attachTo: document.body })
    let api!: WherdrApi
    let cleanups = 0
    let closes = 0

    const host = createPluginHost(createAppPluginDeps(() => {}, {
      list: async () => ({ plugins: [pluginMeta], enabled: true }),
      load: async () => ({ default: (w: WherdrApi) => { api = w } }),
      onCommunity: () => {},
    }))
    await host.init()

    api.sheet({
      title: 'Inspector',
      wide: true,
      screen: true,
      render(el) {
        const div = document.createElement('div')
        div.dataset.testid = 'plugin-content'
        div.textContent = 'Hello from plugin'
        el.appendChild(div)
        return () => { cleanups++ }
      },
      onClose: () => { closes++ },
    })

    await vi.waitFor(() => {
      const content = document.body.querySelector('[data-testid="plugin-content"]')
      expect(content?.textContent).toBe('Hello from plugin')
    })

    const sheetEl = document.body.querySelector('.hw-sheet')
    expect(sheetEl?.classList.contains('wide')).toBe(true)
    expect(sheetEl?.classList.contains('screen')).toBe(true)

    const closeButtons = document.body.querySelectorAll('.hw-sheet-close')
    expect(closeButtons).toHaveLength(1)

    ;(closeButtons[0] as HTMLButtonElement).click()
    await nextTick()
    await nextTick()

    expect(cleanups).toBe(1)
    expect(closes).toBe(1)
    expect(document.body.querySelector('[data-testid="plugin-content"]')).toBeNull()

    await host.setEnabled('sample', false)
    wrapper.unmount()
  })

  it('closes and cleans up on Escape and on handle.close() / ctl.close()', async () => {
    const wrapper = await mountSuspended(PluginSheetHost, { attachTo: document.body })
    let api!: WherdrApi

    const host = createPluginHost(createAppPluginDeps(() => {}, {
      list: async () => ({ plugins: [pluginMeta], enabled: true }),
      load: async () => ({ default: (w: WherdrApi) => { api = w } }),
      onCommunity: () => {},
    }))
    await host.init()

    // 1. Escape
    let escCleanups = 0
    let escClosed = 0
    api.sheet({
      title: 'Esc Sheet',
      render(el) {
        const btn = document.createElement('button')
        btn.textContent = 'Focus me'
        el.appendChild(btn)
        btn.focus()
        return () => { escCleanups++ }
      },
      onClose: () => { escClosed++ },
    })
    await vi.waitFor(() => expect(document.body.querySelector('.hw-sheet-close')).not.toBeNull())
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    await nextTick()
    expect(escCleanups).toBe(1)
    expect(escClosed).toBe(1)

    // 2. ctl.close()
    let ctlCleanups = 0
    let ctlClosed = 0
    api.sheet({
      title: 'Ctl Sheet',
      render(el, ctl) {
        const btn = document.createElement('button')
        btn.dataset.testid = 'ctl-close'
        btn.addEventListener('click', () => ctl.close())
        el.appendChild(btn)
        return () => { ctlCleanups++ }
      },
      onClose: () => { ctlClosed++ },
    })
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="ctl-close"]')).not.toBeNull())
    ;(document.body.querySelector('[data-testid="ctl-close"]') as HTMLButtonElement).click()
    await nextTick()
    expect(ctlCleanups).toBe(1)
    expect(ctlClosed).toBe(1)

    // 3. Replacing sheet disposes first sheet before mounting second
    let firstCleanups = 0
    let firstClosed = 0
    let secondMounted = false
    api.sheet({
      title: 'First',
      render: () => () => { firstCleanups++ },
      onClose: () => { firstClosed++ },
    })
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="sheet-title"]')?.textContent).toBe('First'))

    const h2 = api.sheet({
      title: 'Second',
      render(el) {
        secondMounted = true
        el.textContent = 'Two'
      },
    })
    await vi.waitFor(() => expect(secondMounted).toBe(true))
    expect(firstCleanups).toBe(1)
    expect(firstClosed).toBe(1)
    expect(document.body.querySelector('[data-testid="sheet-title"]')?.textContent).toBe('Second')
    h2.close()
    await nextTick()

    await host.setEnabled('sample', false)
    wrapper.unmount()
  })

  it('auto-disposes open sheet on stop(id) and isolates render throws', async () => {
    const wrapper = await mountSuspended(PluginSheetHost, { attachTo: document.body })
    let api!: WherdrApi
    let cleanups = 0

    const host = createPluginHost(createAppPluginDeps(() => {}, {
      list: async () => ({ plugins: [pluginMeta], enabled: true }),
      load: async () => ({ default: (w: WherdrApi) => { api = w } }),
      onCommunity: () => {},
    }))
    await host.init()

    api.sheet({
      title: 'Stoppable',
      render(el) {
        el.textContent = 'alive'
        return () => { cleanups++ }
      },
    })
    await vi.waitFor(() => expect(document.body.querySelector('.hw-plugin-sheet')?.textContent).toBe('alive'))

    await host.setEnabled('sample', false)
    await nextTick()
    expect(cleanups).toBe(1)
    expect(document.body.querySelector('.hw-plugin-sheet')).toBeNull()
    await vi.waitFor(() => expect(document.body.querySelector('.hw-sheet-close')).toBeNull())

    // Failing render disposes cleanly and sets status to failed
    await host.setEnabled('sample', true)
    api.sheet({
      title: 'Boom',
      render() { throw new Error('boom inside mount') },
    })
    await vi.waitFor(() => {
      expect(host.rows().find(r => r.id === 'sample')?.status).toBe('failed')
    })
    await nextTick()
    expect(document.body.querySelector('.hw-plugin-sheet')).toBeNull()
    await vi.waitFor(() => expect(document.body.querySelector('.hw-sheet-close')).toBeNull())

    await host.setEnabled('sample', false)
    wrapper.unmount()
  })

  it('closes on phone swipe/back gesture and coordinates wherdr.open(id, { mode }) with useSheetBack', async () => {
    phoneViewport = true
    const depth = () => (history.state as { wherdrSheet?: number } | null)?.wherdrSheet ?? 0
    const goSpy = vi.spyOn(history, 'go')

    const wrapper = await mountSuspended(PluginSheetHost, { attachTo: document.body, route: '/' })
    const router = useRouter()
    await router.push('/')

    let api!: WherdrApi
    const host = createPluginHost(createAppPluginDeps(() => {}, {
      list: async () => ({ plugins: [pluginMeta], enabled: true }),
      load: async () => ({ default: (w: WherdrApi) => { api = w } }),
      onCommunity: () => {},
    }))
    await host.init()

    // 1. Phone back gesture closes the sheet and runs cleanup + onClose
    let backCleanups = 0
    let backClosed = 0
    api.sheet({
      title: 'Phone Sheet',
      render(el) {
        el.textContent = 'Swipeable'
        return () => { backCleanups++ }
      },
      onClose: () => { backClosed++ },
    })
    await vi.waitFor(() => expect(depth()).toBe(1))

    // Back gesture via history.back() closes the sheet cleanly
    history.back()
    await vi.waitFor(() => expect(backCleanups).toBe(1))
    expect(backClosed).toBe(1)
    await vi.waitFor(() => expect(depth()).toBe(0))

    // Swipe/handle dismiss on drawer closes the sheet too and reconciles history cleanly
    let swipeGestureCleanups = 0
    let swipeGestureClosed = 0
    api.sheet({
      title: 'Swipe Drawer',
      render(el) {
        el.textContent = 'Drag me down'
        return () => { swipeGestureCleanups++ }
      },
      onClose: () => { swipeGestureClosed++ },
    })
    await vi.waitFor(() => expect(document.body.querySelector('.hw-sheet-handle')).not.toBeNull())
    await vi.waitFor(() => expect(depth()).toBe(1))
    ;(document.body.querySelector('.hw-sheet-handle') as HTMLElement).click()
    await vi.waitFor(() => expect(swipeGestureCleanups).toBe(1))
    expect(swipeGestureClosed).toBe(1)
    await vi.waitFor(() => expect(depth()).toBe(0))

    // 2. wherdr.open(id, { mode }) closes open plugin sheet cleanly with useSheetBack, sets mode, and navigates to /a/<id>
    setPaneViewMode('p2', 'chat')
    let openFlowCleanups = 0
    let openFlowClosed = 0
    api.sheet({
      title: 'Picker Sheet',
      render(el) {
        el.textContent = 'Pick p2'
        return () => { openFlowCleanups++ }
      },
      onClose: () => { openFlowClosed++ },
    })
    await vi.waitFor(() => expect(depth()).toBe(1))
    const callsBeforeOpen = goSpy.mock.calls.length

    const ok = await api.open('p2', { mode: 'term' })
    await nextTick()

    expect(ok).toBe(true)
    expect(openFlowCleanups).toBe(1)
    expect(openFlowClosed).toBe(1)
    expect(paneViewMode('p2')).toBe('term')
    expect(router.currentRoute.value.fullPath).toBe('/a/p2')
    await vi.waitFor(() => expect(depth()).toBe(0))
    // After reconciliation completes, navigation remains on /a/p2 without being popped
    await nextTick()
    expect(router.currentRoute.value.fullPath).toBe('/a/p2')
    expect(goSpy.mock.calls.length - callsBeforeOpen).toBeLessThanOrEqual(1)

    // 3. Unknown agentId returns false and stays on /a/p2
    expect(await api.open('nonexistent-pane', { mode: 'chat' })).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe('/a/p2')

    await host.setEnabled('sample', false)
    wrapper.unmount()
  })
})

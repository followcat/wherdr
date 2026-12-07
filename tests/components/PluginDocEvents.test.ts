import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerEndpoint } from '@nuxt/test-utils/runtime'
import { connectEvents, herdrState } from '~/composables/useHerdr'
import { createAppPluginDeps } from '~/composables/useClientPlugins'
import { createPluginHost, type DocEvent, type WherdrApi } from '~/utils/pluginHost'

registerEndpoint('/api/client-plugins', () => ({ plugins: [], enabled: false }))
registerEndpoint('/api/auth/status', () => ({ enabled: false, unlocked: true }))

const sockets: FakeSocket[] = []
class FakeSocket {
  readyState = 0
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (() => void) | null
  constructor() { sockets.push(this) }
  send() {}
  close() { this.readyState = 3 }
  open() { this.readyState = 1; this.onopen?.() }
}

describe('useHerdr doc WebSocket dispatch and useClientPlugins doc I/O wiring', () => {
  beforeEach(() => {
    sockets.length = 0
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    for (const s of sockets) s.readyState = 3
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    herdrState.value = { ok: false, workspaces: [], panes: [] }
  })

  it('dispatches WS type === doc frames to allowed plugins without corrupting herdrState, and wires writeDoc/readDoc HTTP routes', async () => {
    connectEvents()
    expect(sockets).toHaveLength(1)
    const ws = sockets[0]!
    ws.open()

    // Establish initial HerdrState on herdrState.
    ws.onmessage?.({
      data: JSON.stringify({
        ok: true,
        workspaces: [{ id: 'w1', number: 1, label: 'Work', focused: true }],
        panes: [{ id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: 'demo', label: null, status: 'idle', title: 'Ready', cwd: '/home/user/app', agentSession: null }],
      }),
    })
    expect(herdrState.value.panes).toHaveLength(1)

    const seen: DocEvent[] = []
    let api!: WherdrApi
    const host = createPluginHost(createAppPluginDeps(() => {}, {
      list: async () => ({
        plugins: [{ id: 'notes', name: 'Notes', version: '1', description: '', main: 'index.js', docs: ['shared', 'plugin.notes.data'] }],
        enabled: true,
      }),
      load: async () => ({
        default: (w: WherdrApi) => {
          api = w
          w.onDoc(ev => seen.push(ev))
        },
      }),
      prefs: () => ({ off: [], failed: {} }),
      savePrefs: () => {},
    }))
    await host.init()

    // Doc invalidation arrives on /ws/events: routed to onDoc, must NOT call normalize/corrupt herdrState.
    ws.onmessage?.({
      data: JSON.stringify({ type: 'doc', session: 's1', machine: '', name: 'shared', version: 3 }),
    })
    ws.onmessage?.({
      data: JSON.stringify({ type: 'doc', session: 's1', machine: '', name: 'herdr-app', version: 99 }),
    })
    ws.onmessage?.({
      data: JSON.stringify({ type: 'doc', name: 42 }),
    })

    expect(herdrState.value.ok).toBe(true)
    expect(herdrState.value.panes).toHaveLength(1)
    expect(seen).toEqual([{ session: 's1', machine: '', name: 'shared', version: 3 }])

    // Verify writeDoc & readDoc fetch wiring.
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 1, etag: '"1"' }), { status: 200, headers: { 'content-type': 'application/json', etag: '"1"' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'version_conflict' }), { status: 409, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetchMock)

    expect(await api.writeDoc('plugin.notes.data', { text: 'hello' }, 0, { session: 's1' })).toEqual({ ok: true, version: 1, etag: '"1"' })
    expect(await api.writeDoc('plugin.notes.data', { text: 'stale' }, 0)).toEqual({ conflict: true })
    expect(await api.readDoc('shared', { etag: '"3"', session: 's1' })).toEqual({ notModified: true })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/client-plugins/notes/docs/plugin.notes.data?session=s1',
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        body: JSON.stringify({ value: { text: 'hello' }, version: 0 }),
      }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/api/client-plugins/notes/docs/shared?session=s1',
      expect.objectContaining({ cache: 'no-store' }),
    )

    await host.setCommunity(false)
  })
})

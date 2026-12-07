import { describe, expect, it, vi } from 'vitest'
import { createDocEventHub, createPluginHost, type DocEvent, type HostDeps, type PublicAgent, type PublicMachine, type WherdrApi } from '../app/utils/pluginHost'
import { readPrefs, type ClientPluginInfo, type PluginPrefs } from '../shared/clientPlugins'

const info = (id: string): ClientPluginInfo => ({ id, name: id, version: '1', description: '', main: 'index.js' })

function setup(plugins: Record<string, unknown>, prefs: PluginPrefs = { off: [], failed: {} }, enabled = true) {
  let saved = prefs
  let draftText: string | null = 'initial'
  const navs = new Set<(p: string) => void>()
  const agentSubs = new Set<(list: PublicAgent[]) => void>()
  const headerMounts = new Set<(el: unknown) => unknown>()
  const agentsData: PublicAgent[] = [
    { id: 'w1:p1', machine: null, name: 'demo', title: 'Working', agent: 'claude', status: 'idle', labels: { 'wherdr.task': 'WHR-1' } },
  ]
  const machinesData: PublicMachine[] = [
    { id: '', groupKey: '', label: 'local', local: true, status: 'online' },
  ]
  const insert = vi.fn((t: string) => {
    if (draftText !== null) draftText = draftText && !/\s$/.test(draftText) ? `${draftText} ${t}` : draftText + t
  })
  const focus = vi.fn()
  const deps: HostDeps = {
    list: async () => ({ plugins: Object.keys(plugins).map(info), enabled }),
    load: async i => ({ default: plugins[i.id] }),
    getDraft: () => draftText,
    setDraft: (t) => { if (draftText !== null) draftText = t },
    insertDraft: insert,
    focusDraft: focus,
    currentAgent: () => ({ id: 'w1:p1', agent: 'claude', name: 'demo', machine: null }),
    agents: () => agentsData,
    machines: () => machinesData,
    subscribeNavigate: (cb) => { navs.add(cb); return () => navs.delete(cb) },
    subscribeAgents: (cb) => { agentSubs.add(cb); return () => agentSubs.delete(cb) },
    mountHeaderAction: (render) => { headerMounts.add(render); return () => headerMounts.delete(render) },
    prefs: () => saved,
    savePrefs: (p) => { saved = p },
    changed: () => {},
    timeoutMs: 50,
  }
  const host = createPluginHost(deps)
  return {
    host, deps, insert, focus, navs, agentSubs, headerMounts, agentsData, machinesData,
    getDraft: () => draftText,
    setDraftRaw: (v: string | null) => { draftText = v },
    saved: () => saved,
    status: (id: string) => host.rows().find(r => r.id === id)?.status,
  }
}

describe('plugin host', () => {
  it('does nothing without plugins', async () => {
    const s = setup({})
    await s.host.init()
    expect(s.host.rows()).toEqual([])
  })

  it('gives the plugin the wherdr API', async () => {
    let seen: ReturnType<typeof Object> | null = null
    const s = setup({ ok: (w: { draft: { insert: (t: string) => void }, currentAgent: () => unknown, onNavigate: (cb: (p: string) => void) => void }) => {
      w.draft.insert('hello')
      seen = w.currentAgent() as object
      w.onNavigate(p => s.insert(`nav:${p}`))
    } })
    await s.host.init()
    expect(s.status('ok')).toBe('running')
    expect(s.insert).toHaveBeenCalledWith('hello')
    expect(seen).toMatchObject({ id: 'w1:p1', agent: 'claude' })
    s.navs.forEach(cb => cb('/settings'))
    expect(s.insert).toHaveBeenCalledWith('nav:/settings')
  })

  it('scopes readDoc to the plugin id, passes the ETag, and reads a failure as null', async () => {
    const got: unknown[] = []
    const readDoc = vi.fn(async (id: string, name: string, opts?: { etag?: string }) => {
      if (name === 'broken') throw new Error('core down')
      return { value: { id, name }, etag: opts?.etag ? '"2"' : '"1"' }
    })
    const s = setup({ reader: async (w: { readDoc: (n: string, o?: { etag?: string }) => Promise<unknown> }) => {
      got.push(await w.readDoc('backlot'))
      got.push(await w.readDoc('backlot', { etag: '"1"' }))
      got.push(await w.readDoc('broken'))
    } })
    s.deps.readDoc = readDoc
    await s.host.init()
    expect(s.status('reader')).toBe('running')
    expect(got).toEqual([
      { value: { id: 'reader', name: 'backlot' }, etag: '"1"' },
      { value: { id: 'reader', name: 'backlot' }, etag: '"2"' },
      null,
    ])
    expect(readDoc).toHaveBeenNthCalledWith(1, 'reader', 'backlot', undefined)
  })

  it('disables a plugin that throws, keeps the others', async () => {
    const s = setup({ bad: () => { throw new Error('boom') }, good: () => {} })
    await s.host.init()
    expect(s.status('bad')).toBe('failed')
    expect(s.status('good')).toBe('running')
    expect(s.host.rows().find(r => r.id === 'bad')?.error).toBe('boom')
    expect(s.saved().failed.bad).toBe('boom')
  })

  it('disables a plugin whose callback throws, and stops calling it', async () => {
    const cb = vi.fn(() => { throw new Error('late') })
    const s = setup({ p: (w: { onNavigate: (c: () => void) => void }) => w.onNavigate(cb) })
    await s.host.init()
    s.navs.forEach(f => f('/a'))
    s.navs.forEach(f => f('/b'))
    expect(cb).toHaveBeenCalledTimes(1)
    expect(s.status('p')).toBe('failed')
    expect(s.navs.size).toBe(0)
  })

  it('fails a bundle without a default export, a rejected load and a hang', async () => {
    const s = setup({ none: undefined, slow: () => new Promise(() => {}) })
    await s.host.init()
    expect(s.status('none')).toBe('failed')
    expect(s.status('slow')).toBe('failed')
    expect(s.host.rows().find(r => r.id === 'slow')?.error).toMatch(/timed out/)
  })

  it('does not start a plugin that is off or failed; enabling retries', async () => {
    const run = vi.fn()
    const s = setup({ a: run, b: run }, { off: ['a'], failed: { b: 'earlier' } })
    await s.host.init()
    expect(run).not.toHaveBeenCalled()
    expect([s.status('a'), s.status('b')]).toEqual(['off', 'failed'])
    await s.host.setEnabled('b', true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(s.status('b')).toBe('running')
    expect(s.saved().failed.b).toBeUndefined()
    await s.host.setEnabled('b', false)
    expect(s.status('b')).toBe('off')
    expect(s.saved().off).toContain('b')
  })

  it('disabling unsubscribes and calls deactivate', async () => {
    const deactivate = vi.fn()
    const s = setup({ p: { activate: (w: { onNavigate: (c: () => void) => void }) => w.onNavigate(() => {}), deactivate } })
    await s.host.init()
    expect(s.navs.size).toBe(1)
    await s.host.setEnabled('p', false)
    expect(s.navs.size).toBe(0)
    expect(deactivate).toHaveBeenCalled()
  })

  it('loads nothing while Community plugins is off, then starts the wanted ones', async () => {
    const run = vi.fn()
    const s = setup({ a: run, b: run }, { off: ['b'], failed: {} }, false)
    await s.host.init()
    expect(run).not.toHaveBeenCalled()
    expect(s.host.rows().map(r => [r.status, r.wanted])).toEqual([['off', true], ['off', false]])
    await s.host.setEnabled('b', true)
    expect(run).not.toHaveBeenCalled()
    await s.host.setCommunity(true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(s.status('a')).toBe('running')
    await s.host.setCommunity(false)
    expect(s.status('a')).toBe('off')
    expect(s.host.rows()[0]!.wanted).toBe(true)
  })

  it('drops a load still pending when Community plugins is turned off', async () => {
    let resolve!: (m: { default: unknown }) => void
    const activate = vi.fn()
    const s = setup({ p: activate })
    const h = createPluginHost({ ...s.deps, load: () => new Promise(r => { resolve = r }) })
    const init = h.init()
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    await h.setCommunity(false)
    resolve({ default: activate })
    await init
    expect(activate).not.toHaveBeenCalled()
    expect(h.rows()[0]!.status).toBe('off')
  })

  it('gives a plugin that failed a new try once an update changed its commit', async () => {
    let commit = 'a'
    const s = setup({ p: () => { if (commit === 'a') throw new Error('boom') } })
    const h = createPluginHost({ ...s.deps, list: async () => ({ plugins: [{ ...info('p'), source: { repo: 'me/p', ref: '', commit } }], enabled: true }) })
    await h.init()
    expect(h.rows()[0]).toMatchObject({ status: 'failed', error: 'boom' })
    await h.refresh()
    expect(h.rows()[0]!.status).toBe('failed')
    commit = 'b'
    await h.refresh()
    expect(h.rows()[0]).toMatchObject({ status: 'running', error: '' })
  })

  it('survives a failing manifest list', async () => {
    const s = setup({})
    const h = createPluginHost({ ...s.deps, list: async () => { throw new Error('offline') } })
    await h.init()
    expect(h.rows()).toEqual([])
    expect(h.listError()).toBe('offline')
  })

  it('exposes draft.get, draft.set and draft.focus with and without a conversation', async () => {
    let api!: Parameters<Exclude<Parameters<typeof setup>[0][string], undefined>>[0] & {
      draft: { get: () => string | null, set: (t: string) => void, insert: (t: string) => void, focus: () => void }
    }
    const s = setup({ p: (w: typeof api) => { api = w } })
    await s.host.init()
    expect(api.draft.get()).toBe('initial')
    api.draft.set('replaced')
    expect(api.draft.get()).toBe('replaced')
    api.draft.set('')
    expect(api.draft.get()).toBe('')
    api.draft.focus()
    expect(s.focus).toHaveBeenCalledTimes(1)
    s.setDraftRaw(null)
    expect(api.draft.get()).toBeNull()
    api.draft.set('ignored')
    expect(s.getDraft()).toBeNull()
  })

  it('disposes every registration when deactivate is missing, throws, or rejects, and disposers are idempotent', async () => {
    const rawOff = vi.fn()
    let navOff!: () => void
    let actionOff!: () => void
    let agentsOff!: () => void
    const customHost = (plugin: unknown) => {
      let saved: PluginPrefs = { off: [], failed: {} }
      const navs = new Set<() => void>()
      const mounts = new Set<() => void>()
      const agentSubs = new Set<() => void>()
      const host = createPluginHost({
        list: async () => ({ plugins: [info('p')], enabled: true }),
        load: async () => ({ default: plugin }),
        getDraft: () => null,
        setDraft() {},
        insertDraft() {},
        focusDraft() {},
        currentAgent: () => null,
        agents: () => [],
        machines: () => [],
        subscribeNavigate: (cb) => {
          const fn = () => { cb('/') }
          navs.add(fn)
          return () => { rawOff(); navs.delete(fn) }
        },
        subscribeAgents: (cb) => {
          const fn = () => { cb([]) }
          agentSubs.add(fn)
          return () => { rawOff(); agentSubs.delete(fn) }
        },
        mountHeaderAction: () => {
          const fn = () => {}
          mounts.add(fn)
          return () => mounts.delete(fn)
        },
        prefs: () => saved,
        savePrefs: (p) => { saved = p },
        changed: () => {},
        timeoutMs: 50,
      })
      return { host, navs, mounts, agentSubs }
    }

    // Function plugin (deactivate missing)
    const missing = customHost((w: { onNavigate: (c: () => void) => () => void, mountHeaderAction: (r: () => void) => () => void, onAgents: (c: () => void) => () => void }) => {
      navOff = w.onNavigate(() => {})
      actionOff = w.mountHeaderAction(() => {})
      agentsOff = w.onAgents(() => {})
    })
    await missing.host.init()
    expect(missing.navs.size).toBe(1)
    expect(missing.mounts.size).toBe(1)
    expect(missing.agentSubs.size).toBe(1)
    navOff()
    navOff()
    agentsOff()
    agentsOff()
    expect(rawOff).toHaveBeenCalledTimes(2)
    await missing.host.setEnabled('p', false)
    expect(missing.navs.size).toBe(0)
    expect(missing.mounts.size).toBe(0)
    expect(missing.agentSubs.size).toBe(0)
    actionOff()
    expect(missing.mounts.size).toBe(0)

    // Throwing deactivate
    const throwing = customHost({
      activate: (w: { onNavigate: (c: () => void) => () => void, mountHeaderAction: (r: () => void) => () => void }) => {
        w.onNavigate(() => {})
        w.mountHeaderAction(() => {})
      },
      deactivate: () => { throw new Error('teardown failed') },
    })
    await throwing.host.init()
    await throwing.host.setEnabled('p', false)
    expect(throwing.navs.size).toBe(0)
    expect(throwing.mounts.size).toBe(0)

    // Rejecting deactivate
    const rejecting = customHost({
      activate: (w: { onNavigate: (c: () => void) => () => void, mountHeaderAction: (r: () => void) => () => void }) => {
        w.onNavigate(() => {})
        w.mountHeaderAction(() => {})
      },
      deactivate: () => Promise.reject(new Error('async teardown failed')),
    })
    await rejecting.host.init()
    await rejecting.host.setEnabled('p', false)
    expect(rejecting.navs.size).toBe(0)
    expect(rejecting.mounts.size).toBe(0)
  })

  it('disables only a plugin whose callback rejects and disposes all its registrations while others keep running', async () => {
    const s = setup({
      bad: (w: { onNavigate: (c: () => Promise<void>) => void, mountHeaderAction: (r: () => void) => void }) => {
        w.onNavigate(async () => { throw new Error('async boom') })
        w.mountHeaderAction(() => {})
      },
      good: (w: { onNavigate: (c: (p: string) => void) => void, mountHeaderAction: (r: () => void) => void }) => {
        w.onNavigate(p => s.insert(`good:${p}`))
        w.mountHeaderAction(() => {})
      },
    })
    await s.host.init()
    expect(s.navs.size).toBe(2)
    expect(s.headerMounts.size).toBe(2)
    s.navs.forEach(cb => cb('/a'))
    await vi.waitFor(() => expect(s.status('bad')).toBe('failed'))
    expect(s.status('good')).toBe('running')
    expect(s.navs.size).toBe(1)
    expect(s.headerMounts.size).toBe(1)
    s.navs.forEach(cb => cb('/b'))
    expect(s.insert).toHaveBeenCalledWith('good:/b')
  })

  it('disposes all registrations across plugins when Community plugins is turned off', async () => {
    const s = setup({
      a: (w: { onNavigate: (c: () => void) => void, mountHeaderAction: (r: () => void) => void }) => {
        w.onNavigate(() => {})
        w.mountHeaderAction(() => {})
      },
      b: (w: { onNavigate: (c: () => void) => void, mountHeaderAction: (r: () => void) => void }) => {
        w.onNavigate(() => {})
        w.mountHeaderAction(() => {})
      },
    })
    await s.host.init()
    expect(s.navs.size).toBe(2)
    expect(s.headerMounts.size).toBe(2)
    await s.host.setCommunity(false)
    expect(s.navs.size).toBe(0)
    expect(s.headerMounts.size).toBe(0)
  })

  it('gives plugins copied PublicAgent and PublicMachine snapshots and isolates onAgents failures', async () => {
    const seenByB: PublicAgent[][] = []
    const s = setup({
      a: (w: { agents: () => PublicAgent[], machines: () => PublicMachine[], onAgents: (cb: (l: PublicAgent[]) => void) => void }) => {
        const list = w.agents()
        list[0]!.name = 'hacked'
        list[0]!.labels['wherdr.task'] = 'HACKED'
        const ms = w.machines()
        ms[0]!.label = 'hacked-machine'
        w.onAgents((next) => {
          next[0]!.labels['wherdr.task'] = 'MUTATED_IN_CB'
          throw new Error('agents cb failed')
        })
      },
      b: (w: { agents: () => PublicAgent[], machines: () => PublicMachine[], onAgents: (cb: (l: PublicAgent[]) => void) => void }) => {
        expect(w.agents()[0]!.name).toBe('demo')
        expect(w.agents()[0]!.labels['wherdr.task']).toBe('WHR-1')
        expect(w.machines()[0]!.label).toBe('local')
        w.onAgents(next => seenByB.push(next))
      },
    })
    await s.host.init()
    expect(s.agentSubs.size).toBe(2)

    const pushed: PublicAgent[] = [
      { id: 'w1:p1', machine: null, name: 'demo', title: 'Done', agent: 'claude', status: 'idle', labels: { 'wherdr.task': 'WHR-2' } },
    ]
    for (const cb of [...s.agentSubs]) cb(pushed)
    expect(s.status('a')).toBe('failed')
    expect(s.status('b')).toBe('running')
    expect(s.agentSubs.size).toBe(1)
    expect(seenByB).toHaveLength(1)
    expect(seenByB[0]![0]!.labels['wherdr.task']).toBe('WHR-2')

    await s.host.setCommunity(false)
    expect(s.agentSubs.size).toBe(0)
  })

  it('disables a plugin whose onAgents callback rejects asynchronously', async () => {
    const s = setup({
      bad: (w: { onAgents: (c: () => Promise<void>) => void, mountHeaderAction: (r: () => void) => void }) => {
        w.onAgents(async () => { throw new Error('async agents boom') })
        w.mountHeaderAction(() => {})
      },
      good: (w: { onAgents: (c: (l: PublicAgent[]) => void) => void }) => {
        w.onAgents(() => {})
      },
    })
    await s.host.init()
    expect(s.agentSubs.size).toBe(2)
    expect(s.headerMounts.size).toBe(1)
    for (const cb of [...s.agentSubs]) cb([])
    await vi.waitFor(() => expect(s.status('bad')).toBe('failed'))
    expect(s.status('good')).toBe('running')
    expect(s.agentSubs.size).toBe(1)
    expect(s.headerMounts.size).toBe(0)
  })
})

describe('plugin prefs', () => {
  it('reads defensively', () => {
    expect(readPrefs(null)).toEqual({ off: [], failed: {} })
    expect(readPrefs('{oops')).toEqual({ off: [], failed: {} })
    expect(readPrefs('{"off":["a",1],"failed":{"b":"x","c":2}}')).toEqual({ off: ['a'], failed: { b: 'x' } })
  })
})

describe('plugin sheets and open', () => {
  function makeSheetDeps(extra: Partial<HostDeps> = {}) {
    const plugins: Awaited<ReturnType<HostDeps['list']>>['plugins'] = [
      { id: 'alpha', dirName: 'alpha', source: 'user', name: 'Alpha', version: '1.0.0', description: 'Alpha plugin', docs: [] },
      { id: 'beta', dirName: 'beta', source: 'user', name: 'Beta', version: '1.0.0', description: 'Beta plugin', docs: [] },
    ]
    const mods = new Map<string, { default?: unknown }>()
    let prefs: Parameters<HostDeps['savePrefs']>[0] = { off: [], failed: {} }
    const deps: HostDeps = {
      list: async () => ({ plugins, enabled: true }),
      load: async info => mods.get(info.id) ?? {},
      getDraft: () => null,
      setDraft: () => {},
      insertDraft: () => {},
      focusDraft: () => {},
      currentAgent: () => null,
      agents: () => [],
      machines: () => [],
      subscribeNavigate: () => () => {},
      subscribeAgents: () => () => {},
      mountHeaderAction: () => () => {},
      prefs: () => prefs,
      savePrefs: (next) => { prefs = next },
      changed: () => {},
      ...extra,
    }
    return { mods, deps }
  }

  function createFakeSheetHost() {
    let active: {
      title: string
      wide?: boolean
      screen?: boolean
      mount: (el: HTMLElement, ctl: { close: () => void }) => () => void
      onClose?: () => void
      unmount?: () => void
      closed: boolean
    } | null = null
    const closedTitles: string[] = []

    const closeActive = () => {
      if (!active || active.closed) return
      const cur = active
      cur.closed = true
      active = null
      closedTitles.push(cur.title)
      cur.unmount?.()
      cur.unmount = undefined
      cur.onClose?.()
      cur.onClose = undefined
    }

    const openSheet: HostDeps['openSheet'] = (req) => {
      closeActive()
      const entry = {
        ...req,
        unmount: undefined as (() => void) | undefined,
        closed: false,
      }
      active = entry
      return () => {
        if (entry.closed) return
        entry.closed = true
        if (active === entry) active = null
        closedTitles.push(entry.title)
        entry.unmount?.()
        entry.unmount = undefined
        entry.onClose?.()
        entry.onClose = undefined
      }
    }

    const mountCurrent = (el: HTMLElement) => {
      if (!active || active.closed) return
      const cur = active
      cur.unmount = cur.mount(el, {
        close: () => {
          if (active === cur) closeActive()
        },
      })
    }

    return {
      openSheet,
      mountCurrent,
      closeActive,
      current: () => active,
      closedTitles,
    }
  }

  it('mounts a sheet, passes ctl.close and forwards wide/screen, and cleans up once on handle.close()', async () => {
    const fake = createFakeSheetHost()
    const cleanups: number[] = []
    const onCloses: number[] = []
    let ctlClose: (() => void) | undefined

    const { mods, deps } = makeSheetDeps({ openSheet: fake.openSheet })
    mods.set('alpha', {
      default: (w: WherdrApi) => {
        expect(w.apiVersion).toBe(1)
        const handle = w.sheet({
          title: 'Panel A',
          wide: true,
          screen: true,
          render(el, ctl) {
            ctlClose = ctl.close
            el.textContent = 'rendered'
            return () => { cleanups.push(1) }
          },
          onClose: () => { onCloses.push(1) },
        })
        const container = {} as unknown as HTMLElement
        fake.mountCurrent(container)
        expect((container as unknown as { textContent?: string }).textContent).toBe('rendered')
        expect(fake.current()?.wide).toBe(true)
        expect(fake.current()?.screen).toBe(true)
        expect(typeof ctlClose).toBe('function')
        handle.close()
        handle.close()
      },
    })

    const host = createPluginHost(deps)
    await host.init()
    expect(fake.current()).toBeNull()
    expect(cleanups).toHaveLength(1)
    expect(onCloses).toHaveLength(1)
  })

  it('validates sheet options and gracefully no-ops when host sheet support is absent', async () => {
    let api!: WherdrApi
    const { mods, deps } = makeSheetDeps()
    mods.set('alpha', {
      default: (w: WherdrApi) => { api = w },
    })
    const host = createPluginHost(deps)
    await host.init()

    expect(() => api.sheet({ title: '', render: () => {} })).toThrow(TypeError)
    expect(() => api.sheet({ title: '   ', render: () => {} })).toThrow(TypeError)
    expect(() => api.sheet({ title: 'Ok', render: null as unknown as () => void })).toThrow(TypeError)
    const noopHandle = api.sheet({ title: 'No host', render: () => {} })
    expect(() => noopHandle.close()).not.toThrow()
    expect(await api.open('p1')).toBe(false)
  })

  it('auto-disposes open sheet on stop(id) without affecting another plugin sheet', async () => {
    const fake = createFakeSheetHost()
    let alphaCleaned = 0
    let alphaClosed = 0
    let betaCleaned = 0
    let alphaHandle!: { close: () => void }

    const { mods, deps } = makeSheetDeps({ openSheet: fake.openSheet })
    mods.set('alpha', {
      default: (w: WherdrApi) => {
        alphaHandle = w.sheet({
          title: 'Alpha Sheet',
          render: () => () => { alphaCleaned++ },
          onClose: () => { alphaClosed++ },
        })
        fake.mountCurrent({} as unknown as HTMLElement)
      },
    })
    mods.set('beta', {
      default: () => {},
    })

    const host = createPluginHost(deps)
    await host.init()
    expect(fake.current()?.title).toBe('Alpha Sheet')

    await host.setEnabled('alpha', false)
    expect(fake.current()).toBeNull()
    expect(alphaCleaned).toBe(1)
    expect(alphaClosed).toBe(1)

    // Stopping alpha already disposed its handle; later handle.close() is a no-op even if beta opens a sheet.
    let betaApi!: WherdrApi
    mods.set('beta', {
      default: (w: WherdrApi) => {
        betaApi = w
        w.sheet({ title: 'Beta Sheet', render: () => () => { betaCleaned++ } })
        fake.mountCurrent({} as unknown as HTMLElement)
      },
    })
    await host.setEnabled('beta', false)
    await host.setEnabled('beta', true)
    expect(fake.current()?.title).toBe('Beta Sheet')
    alphaHandle.close()
    expect(fake.current()?.title).toBe('Beta Sheet')
    expect(betaCleaned).toBe(0)

    // Community off stops remaining active plugin sheets too
    await host.setCommunity(false)
    expect(fake.current()).toBeNull()
    expect(betaCleaned).toBe(1)
    expect(await Promise.resolve(betaApi.open('missing'))).toBe(false)
  })

  it('isolates synchronous throw and async rejection in render and runs late cleanup safely', async () => {
    const fake = createFakeSheetHost()
    const { mods, deps } = makeSheetDeps({ openSheet: fake.openSheet })
    let betaOpened = false

    mods.set('alpha', {
      default: (w: WherdrApi) => {
        w.sheet({
          title: 'Exploding Sync',
          render() { throw new Error('render boom') },
        })
        fake.mountCurrent({} as unknown as HTMLElement)
      },
    })
    mods.set('beta', {
      default: (w: WherdrApi) => {
        w.sheet({
          title: 'Healthy',
          render() { betaOpened = true },
        })
      },
    })

    const host = createPluginHost(deps)
    await host.init()
    const alphaRow = host.rows().find(r => r.id === 'alpha')
    expect(alphaRow?.status).toBe('failed')
    expect(fake.current()?.title).toBe('Healthy')
    fake.mountCurrent({} as unknown as HTMLElement)
    expect(betaOpened).toBe(true)

    // Async rejection in render marks plugin failed and disposes its open sheet.
    fake.closeActive()
    mods.set('beta', {
      default: (w: WherdrApi) => {
        w.sheet({
          title: 'Rejecting Async',
          async render() { throw new Error('async boom') },
        })
        fake.mountCurrent({} as unknown as HTMLElement)
      },
    })
    await host.setEnabled('beta', false)
    await host.setEnabled('beta', true)
    await vi.waitFor(() => {
      expect(host.rows().find(r => r.id === 'beta')?.status).toBe('failed')
    })
    expect(fake.current()).toBeNull()

    // Late-resolving render cleanup after ctl.close() still executes immediately instead of leaking.
    let resolveRender!: (fn: () => void) => void
    let lateCleanupRan = 0
    mods.set('alpha', {
      default: (w: WherdrApi) => {
        const h = w.sheet({
          title: 'Slow Render',
          render: () => new Promise<() => void>((resolve) => { resolveRender = resolve }),
        })
        fake.mountCurrent({} as unknown as HTMLElement)
        h.close()
      },
    })
    await host.setEnabled('alpha', true)
    resolveRender(() => { lateCleanupRan++ })
    await Promise.resolve()
    await Promise.resolve()
    expect(lateCleanupRan).toBe(1)
  })

  it('isolates throw and rejection in onClose and handles open(agentId, { mode }) checks', async () => {
    const fake = createFakeSheetHost()
    const openCalls: Array<{ id: string, opts?: { mode?: 'chat' | 'term' } }> = []
    let api!: WherdrApi

    const { mods, deps } = makeSheetDeps({
      openSheet: fake.openSheet,
      openAgent: async (agentId, opts) => {
        openCalls.push({ id: agentId, opts })
        return agentId === 'pane-1'
      },
    })

    mods.set('alpha', {
      default: (w: WherdrApi) => {
        api = w
        w.sheet({
          title: 'Bad OnClose',
          render: () => {},
          onClose: () => { throw new Error('onClose boom') },
        })
        fake.mountCurrent({} as unknown as HTMLElement)
      },
    })

    const host = createPluginHost(deps)
    await host.init()

    // Valid & invalid open() calls while alpha is running
    expect(await api.open('')).toBe(false)
    expect(await api.open('unknown')).toBe(false)
    expect(await api.open('pane-1', { mode: 'term' })).toBe(true)
    expect(openCalls).toEqual([
      { id: 'unknown', opts: undefined },
      { id: 'pane-1', opts: { mode: 'term' } },
    ])

    // Trigger throwing onClose during normal user close -> only alpha fails
    expect(() => fake.closeActive()).not.toThrow()
    expect(host.rows().find(r => r.id === 'alpha')?.status).toBe('failed')

    // Stopped plugin open() returns false without calling host openAgent
    const beforeStopCount = openCalls.length
    expect(await api.open('pane-1', { mode: 'chat' })).toBe(false)
    expect(openCalls).toHaveLength(beforeStopCount)
  })
})

describe('plugin onDoc, writeDoc, and doc event hub', () => {
  function makeDocSetup(plugins: ClientPluginInfo[], modules: Record<string, unknown>, extra: Partial<HostDeps> = {}) {
    const hub = createDocEventHub()
    const docSubWrappers = new Set<(ev: DocEvent) => void>()
    let prefs: PluginPrefs = { off: [], failed: {} }
    const deps: HostDeps = {
      list: async () => ({ plugins, enabled: true }),
      load: async i => ({ default: modules[i.id] }),
      getDraft: () => null,
      setDraft: () => {},
      insertDraft: () => {},
      focusDraft: () => {},
      currentAgent: () => null,
      agents: () => [],
      machines: () => [],
      subscribeNavigate: () => () => {},
      subscribeAgents: () => () => {},
      mountHeaderAction: () => () => {},
      subscribeDoc: (cb) => {
        docSubWrappers.add(cb)
        const off = hub.subscribe(cb)
        return () => { docSubWrappers.delete(cb); off() }
      },
      prefs: () => prefs,
      savePrefs: (p) => { prefs = p },
      changed: () => {},
      ...extra,
    }
    const host = createPluginHost(deps)
    return {
      host,
      hub,
      subCount: () => docSubWrappers.size,
      saved: () => prefs,
      status: (id: string) => host.rows().find(r => r.id === id)?.status,
    }
  }

  it('filters onDoc to declared manifest.docs and longest-prefix owned plugin.<id>.* with copy isolation', async () => {
    const readerSeen: DocEvent[] = []
    const acmeSeen: DocEvent[] = []
    const acmeToolsSeen: DocEvent[] = []
    const otherSeen: DocEvent[] = []

    const s = makeDocSetup(
      [
        { id: 'reader', name: 'Reader', version: '1', description: '', main: 'index.js', docs: ['alpha-doc', 'herdr-app', 'plugin.other.secret', 'bad doc!'] },
        { id: 'acme', name: 'Acme', version: '1', description: '', main: 'index.js', docs: ['shared'] },
        { id: 'acme.tools', name: 'Acme Tools', version: '1', description: '', main: 'index.js', docs: [] },
        { id: 'other', name: 'Other', version: '1', description: '', main: 'index.js' },
      ],
      {
        reader: (w: WherdrApi) => w.onDoc((ev) => {
          readerSeen.push({ ...ev })
          ev.name = 'tampered'
        }),
        acme: (w: WherdrApi) => w.onDoc(ev => acmeSeen.push(ev)),
        'acme.tools': (w: WherdrApi) => w.onDoc(ev => acmeToolsSeen.push(ev)),
        other: (w: WherdrApi) => w.onDoc(ev => otherSeen.push(ev)),
      },
    )
    await s.host.init()

    expect(s.hub.receive({ type: 'doc', session: 's1', machine: '', name: 'alpha-doc', version: 1 })).toBe(true)
    expect(s.hub.receive({ type: 'doc', session: 's1', machine: 'm1', name: 'shared', version: 2 })).toBe(true)
    expect(s.hub.receive({ type: 'doc', session: 's1', machine: '', name: 'herdr-app', version: 3 })).toBe(true)
    expect(s.hub.receive({ type: 'doc', session: 's1', machine: '', name: 'plugin.other.secret', version: 4 })).toBe(true)
    expect(s.hub.receive({ type: 'doc', session: 's1', machine: '', name: 'plugin.acme.tools.cfg', version: 5 })).toBe(true)
    expect(s.hub.receive({ type: 'doc', session: 's1', machine: '', name: 'plugin.acme.cfg', version: 6 })).toBe(true)

    expect(readerSeen).toEqual([{ session: 's1', machine: '', name: 'alpha-doc', version: 1 }])
    expect(acmeSeen).toEqual([
      { session: 's1', machine: 'm1', name: 'shared', version: 2 },
      { session: 's1', machine: '', name: 'plugin.acme.cfg', version: 6 },
    ])
    expect(acmeToolsSeen).toEqual([{ session: 's1', machine: '', name: 'plugin.acme.tools.cfg', version: 5 }])
    expect(otherSeen).toEqual([{ session: 's1', machine: '', name: 'plugin.other.secret', version: 4 }])

    // Tampering with reader's event does not corrupt other listeners on shared docs.
    const bothShared: DocEvent[] = []
    const s2 = makeDocSetup(
      [
        { id: 'first', name: 'First', version: '1', description: '', main: 'index.js', docs: ['shared'] },
        { id: 'second', name: 'Second', version: '1', description: '', main: 'index.js', docs: ['shared'] },
      ],
      {
        first: (w: WherdrApi) => w.onDoc((ev) => { ev.name = 'mutated' }),
        second: (w: WherdrApi) => w.onDoc(ev => bothShared.push(ev)),
      },
    )
    await s2.host.init()
    s2.hub.emit({ session: 's1', machine: '', name: 'shared', version: 9 })
    expect(bothShared).toEqual([{ session: 's1', machine: '', name: 'shared', version: 9 }])
  })

  it('tears down onDoc on stop, idempotent disposer, throw, and async rejection without harming siblings', async () => {
    let offGood!: () => void
    const goodSeen: DocEvent[] = []
    const throwerCalls: number[] = []
    const rejectorCalls: number[] = []
    const s = makeDocSetup(
      [
        { id: 'good', name: 'Good', version: '1', description: '', main: 'index.js', docs: ['shared'] },
        { id: 'thrower', name: 'Thrower', version: '1', description: '', main: 'index.js', docs: ['shared'] },
        { id: 'rejector', name: 'Rejector', version: '1', description: '', main: 'index.js', docs: ['shared'] },
      ],
      {
        good: (w: WherdrApi) => { offGood = w.onDoc(ev => goodSeen.push(ev)) },
        thrower: (w: WherdrApi) => {
          w.onDoc(() => {
            throwerCalls.push(1)
            throw new Error('sync doc fail')
          })
        },
        rejector: (w: WherdrApi) => {
          w.onDoc(async () => {
            rejectorCalls.push(1)
            throw new Error('async doc fail')
          })
        },
      },
    )
    await s.host.init()
    expect(s.subCount()).toBe(3)

    s.hub.emit({ session: 's1', machine: '', name: 'shared', version: 1 })
    await Promise.resolve()
    await Promise.resolve()

    expect(s.status('thrower')).toBe('failed')
    expect(s.status('rejector')).toBe('failed')
    expect(s.status('good')).toBe('running')
    expect(throwerCalls).toHaveLength(1)
    expect(rejectorCalls).toHaveLength(1)
    expect(s.subCount()).toBe(1)

    // Further events only reach good, and disposer is idempotent.
    s.hub.emit({ session: 's1', machine: '', name: 'shared', version: 2 })
    expect(goodSeen.map(e => e.version)).toEqual([1, 2])
    offGood()
    offGood()
    expect(s.subCount()).toBe(0)
    s.hub.emit({ session: 's1', machine: '', name: 'shared', version: 3 })
    expect(goodSeen.map(e => e.version)).toEqual([1, 2])

    // Community disable disposes surviving subscriptions too.
    await s.host.setEnabled('good', true)
    expect(s.subCount()).toBe(1)
    await s.host.setCommunity(false)
    expect(s.subCount()).toBe(0)
  })

  it('handles writeDoc 200/409/error results and enforces ownership and version checks', async () => {
    let api!: WherdrApi
    const writeCalls: Array<{ id: string, name: string, value: unknown, version: number, opts?: { session?: string } }> = []
    const s = makeDocSetup(
      [
        { id: 'writer', name: 'Writer', version: '1', description: '', main: 'index.js', docs: ['plugin.writer.state'] },
        { id: 'writer.tools', name: 'Writer Tools', version: '1', description: '', main: 'index.js', docs: [] },
      ],
      {
        writer: (w: WherdrApi) => { api = w },
        'writer.tools': () => {},
      },
      {
        writeDoc: async (id, name, value, version, opts) => {
          writeCalls.push({ id, name, value, version, opts })
          if (name.endsWith('.conflict')) return { conflict: true }
          if (name.endsWith('.boom')) throw new Error('network error')
          return { ok: true, version: version + 1, etag: `"${version + 1}"` }
        },
      },
    )
    await s.host.init()

    expect(await api.writeDoc('plugin.writer.state', { count: 1 }, 0)).toEqual({ ok: true, version: 1, etag: '"1"' })
    expect(await api.writeDoc('plugin.writer.state', null, 1, { session: 's2' })).toEqual({ ok: true, version: 2, etag: '"2"' })
    expect(await api.writeDoc('plugin.writer.conflict', { count: 1 }, 0)).toEqual({ conflict: true })
    expect(await api.writeDoc('plugin.writer.boom', { count: 1 }, 0)).toBeNull()
    expect(s.status('writer')).toBe('running')
    expect(writeCalls).toHaveLength(4)
    expect(writeCalls[0]).toEqual({ id: 'writer', name: 'plugin.writer.state', value: { count: 1 }, version: 0, opts: undefined })
    expect(writeCalls[1]).toEqual({ id: 'writer', name: 'plugin.writer.state', value: null, version: 1, opts: { session: 's2' } })

    // Invalid names, foreign/nested namespaces, invalid version, and undefined value never reach host writeDoc.
    const invalidCalls: Array<[string, unknown, number]> = [
      ['shared', { a: 1 }, 0],
      ['herdr-app', { a: 1 }, 0],
      ['plugin.other.state', { a: 1 }, 0],
      ['plugin.writer.tools.cfg', { a: 1 }, 0],
      ['bad doc!', { a: 1 }, 0],
      ['', { a: 1 }, 0],
      ['plugin.writer.state', { a: 1 }, -1],
      ['plugin.writer.state', { a: 1 }, 1.5],
      ['plugin.writer.state', { a: 1 }, Number.NaN],
      ['plugin.writer.state', undefined, 0],
    ]
    for (const [name, value, version] of invalidCalls) {
      expect(await api.writeDoc(name, value, version)).toBeNull()
    }
    expect(writeCalls).toHaveLength(4)

    // Stopped plugin and missing writeDoc handler return null.
    await s.host.setEnabled('writer', false)
    expect(await api.writeDoc('plugin.writer.state', { count: 2 }, 1)).toBeNull()
    expect(writeCalls).toHaveLength(4)

    let noHostApi!: WherdrApi
    const noHost = makeDocSetup(
      [{ id: 'plain', name: 'Plain', version: '1', description: '', main: 'index.js' }],
      { plain: (w: WherdrApi) => { noHostApi = w } },
    )
    await noHost.host.init()
    expect(await noHostApi.writeDoc('plugin.plain.state', { a: 1 }, 0)).toBeNull()
  })

  it('doc event hub intercepts type === doc frames without passing them to state normalization', () => {
    const hub = createDocEventHub()
    const received: DocEvent[] = []
    hub.subscribe(ev => received.push(ev))

    const stateFrames: unknown[] = []
    const handleFrame = (data: unknown) => {
      if (hub.receive(data)) return
      stateFrames.push(data)
    }

    handleFrame({ type: 'doc', session: 's1', name: 'backlot', version: 4 })
    handleFrame({ type: 'doc', name: 123, version: 'bad' })
    handleFrame({ ok: true, workspaces: [], panes: [] })

    expect(received).toEqual([{ session: 's1', machine: '', name: 'backlot', version: 4 }])
    expect(stateFrames).toEqual([{ ok: true, workspaces: [], panes: [] }])
  })
})

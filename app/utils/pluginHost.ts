// wherdr plugin host: loads prebuilt ESM plugins, hands each one a `wherdr`
// object and isolates their failures (a plugin that throws is disabled, the
// app keeps working). Framework-free: the page supplies what it touches.
import { clonePublicAgents, clonePublicMachines, isPluginDocName, type ClientPluginInfo, type PluginPrefs, type PublicAgent, type PublicMachine } from '../../shared/clientPlugins'
import type { HeaderActionCleanup, HeaderActionRender } from './headerActions'
import type { HostSheetMountRequest, PluginSheetControl } from './pluginSheets'

export type { HeaderActionCleanup, HeaderActionRender }

export type { PublicAgent, PublicMachine }

export interface CurrentAgent { id: string, agent: string | null, name: string | null, machine: string | null }
export interface ReadDocOptions { etag?: string, session?: string }
// A declared core document: its value and version tag, `notModified` for a
// matching ETag (304), or null (refused, missing, or core unavailable).
export type ReadDocResult = { value: unknown, etag: string } | { notModified: true } | null
export interface DocEvent { session: string, machine: string, name: string, version: number }
export interface WriteDocOptions { session?: string }
// Compare-and-set write outcome: updated version/ETag on 200, conflict on 409,
// or null when refused, invalid, stopped, or unavailable.
export type WriteDocResult = { ok: true, version: number, etag: string } | { conflict: true } | null

/** Extracts a valid `type === 'doc'` notification frame, or null when unrelated or malformed. */
export function parseDocEvent(raw: unknown): DocEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.type !== 'doc') return null
  if (typeof r.name !== 'string' || !r.name) return null
  if (typeof r.version !== 'number' || !Number.isFinite(r.version)) return null
  return {
    session: typeof r.session === 'string' ? r.session : '',
    machine: typeof r.machine === 'string' ? r.machine : '',
    name: r.name,
    version: r.version,
  }
}

/** Broadcasts `/ws/events` document invalidations with per-listener isolation. */
export function createDocEventHub() {
  const subs = new Set<(event: DocEvent) => void>()
  const subscribe = (cb: (event: DocEvent) => void): () => void => {
    subs.add(cb)
    return () => { subs.delete(cb) }
  }
  const emit = (event: DocEvent) => {
    for (const sub of [...subs]) {
      if (!subs.has(sub)) continue
      try { sub({ ...event }) } catch { /* a listener failure stays isolated */ }
    }
  }
  // Claims any `type === 'doc'` frame (even malformed) so callers skip HerdrState normalization.
  const receive = (raw: unknown): boolean => {
    if (!raw || typeof raw !== 'object' || (raw as { type?: unknown }).type !== 'doc') return false
    const ev = parseDocEvent(raw)
    if (ev) emit(ev)
    return true
  }
  return { subscribe, emit, receive }
}

function ownsPluginDoc(id: string, name: string, knownIds: Iterable<string>): boolean {
  if (!name.startsWith(`plugin.${id}.`)) return false
  let winner = id
  for (const pid of knownIds) {
    if (pid.length > winner.length && name.startsWith(`plugin.${pid}.`)) winner = pid
  }
  return winner === id
}

function canReceiveDoc(info: ClientPluginInfo, name: string, knownIds: Iterable<string>): boolean {
  if (name === 'herdr-app' || !isPluginDocName(name)) return false
  if (name.startsWith('plugin.')) return ownsPluginDoc(info.id, name, knownIds)
  return Boolean(info.docs?.includes(name))
}
export type PluginSheetCleanup = () => void
export type PluginSheetRender = (
  el: HTMLElement,
  ctl: PluginSheetControl,
) => PluginSheetCleanup | void | Promise<PluginSheetCleanup | void>
export interface PluginSheetOptions {
  title: string
  wide?: boolean
  screen?: boolean
  render: PluginSheetRender
  onClose?: () => unknown
}
export type OpenAgentMode = 'chat' | 'term'
export interface OpenAgentOptions {
  mode?: OpenAgentMode
}

export interface WherdrApi {
  apiVersion: 1
  draft: {
    get: () => string | null
    set: (text: string) => void
    insert: (text: string) => void
    focus: () => void
  }
  currentAgent: () => CurrentAgent | null
  agents: () => PublicAgent[]
  machines: () => PublicMachine[]
  // Returns the disposer.
  onNavigate: (cb: (path: string) => void) => () => void
  // Called when the projected agent list changes; returns the unsubscribe function.
  onAgents: (cb: (agents: PublicAgent[]) => unknown) => () => void
  // Mounts a widget into every [data-wherdr="header-actions"] slot; returns the disposer.
  mountHeaderAction: (render: HeaderActionRender) => () => void
  // Opens a modal/drawer sheet hosted by AppSheet.vue; returns its close handle.
  sheet: (opts: PluginSheetOptions) => PluginSheetControl
  // Closes any open plugin sheet, sets an optional view mode, and opens an agent pane.
  open: (agentId: string, opts?: OpenAgentOptions) => Promise<boolean>
  // Reads a name the plugin's manifest declares, through the host route.
  readDoc: (name: string, opts?: ReadDocOptions) => Promise<ReadDocResult>
  // Subscribes to live invalidations for manifest-declared or owned `plugin.<id>.*` docs; returns the disposer.
  onDoc: (cb: (event: DocEvent) => unknown) => () => void
  // Writes an owned `plugin.<id>.*` document with optimistic compare-and-set.
  writeDoc: (name: string, value: unknown, version: number, opts?: WriteDocOptions) => Promise<WriteDocResult>
}
type Plugin = ((w: WherdrApi) => unknown) | { activate: (w: WherdrApi) => unknown, deactivate?: () => unknown }

export interface HostDeps {
  // The installed plugins and the Community plugins switch (off: none loads).
  list: () => Promise<{ plugins: ClientPluginInfo[], enabled: boolean }>
  load: (info: ClientPluginInfo) => Promise<{ default?: unknown }>
  // The open conversation's draft: null when no conversation is open, writes no-op then.
  getDraft: () => string | null
  setDraft: (text: string) => void
  insertDraft: (text: string) => void
  focusDraft: () => void
  currentAgent: () => CurrentAgent | null
  agents: () => PublicAgent[]
  machines: () => PublicMachine[]
  // Subscribes to route changes; returns the unsubscribe function.
  subscribeNavigate: (cb: (path: string) => void) => () => void
  // Subscribes to projected agent list changes; returns the unsubscribe function.
  subscribeAgents: (cb: (agents: PublicAgent[]) => void) => () => void
  // Mounts a renderer into the [data-wherdr="header-actions"] slots; returns the disposer.
  mountHeaderAction: (render: HeaderActionRender) => () => void
  // Opens a host sheet backed by AppSheet.vue; returns its dismiss callback.
  openSheet?: (req: HostSheetMountRequest) => () => void
  // Navigates to an agent pane after closing plugin sheets and applying view mode.
  openAgent?: (agentId: string, opts?: OpenAgentOptions) => Promise<boolean>
  // Reads a declared document of a plugin; absent in tests that do not use it.
  readDoc?: (id: string, name: string, opts?: ReadDocOptions) => Promise<ReadDocResult>
  // Subscribes to live core document invalidations; absent in tests that do not use it.
  subscribeDoc?: (cb: (event: DocEvent) => void) => () => void
  // Writes an owned `plugin.<id>.*` document with CAS; absent in tests that do not use it.
  writeDoc?: (id: string, name: string, value: unknown, version: number, opts?: WriteDocOptions) => Promise<WriteDocResult>
  prefs: () => PluginPrefs
  savePrefs: (p: PluginPrefs) => void
  // Called when anything about a plugin's state changed (the Settings list).
  changed: () => void
  // The switch as the server gave it, before any plugin starts.
  onCommunity?: (on: boolean) => void
  timeoutMs?: number
}

export type PluginStatus = 'running' | 'off' | 'failed' | 'loading'
// `wanted`: the plugin's own switch, kept while Community plugins is off.
export interface PluginRow extends ClientPluginInfo { status: PluginStatus, error: string, wanted: boolean }

const msg = (e: unknown) => String((e as Error)?.message || e).slice(0, 300)
const isThenable = (v: unknown): v is PromiseLike<unknown> => Boolean(v && typeof (v as PromiseLike<unknown>).then === 'function')

export function createPluginHost(deps: HostDeps) {
  const infos: ClientPluginInfo[] = []
  const status = new Map<string, PluginStatus>()
  const subs = new Map<string, Set<() => void>>()
  const instances = new Map<string, Plugin>()
  let listError = ''
  let community = false
  // One number per plugin, raised when it is turned off: a load still pending
  // from before is dropped instead of activating. Its top-level code already
  // ran at import() and cannot be undone; only activate() is skipped (plugins
  // keep their side effects in activate, docs/plugins.md).
  const runs = new Map<string, number>()
  const cancel = (id: string) => {
    const next = (runs.get(id) ?? 0) + 1
    runs.set(id, next)
    return next
  }

  function fail(id: string, e: unknown) {
    const p = deps.prefs()
    deps.savePrefs({ off: p.off, failed: { ...p.failed, [id]: msg(e) } })
    stop(id)
    status.set(id, 'failed')
    deps.changed()
  }

  // The `wherdr` object of one plugin, scoped to one activation run: every
  // registration is tracked and its callback guarded, so that the host can
  // undo everything the plugin registered when it stops for any reason,
  // whether deactivate() exists or not, and a throw or a rejected promise in
  // a host-invoked callback disables that plugin only.
  function apiFor(info: ClientPluginInfo, run: number): WherdrApi {
    const id = info.id
    const own = new Set<() => void>()
    subs.set(id, own)
    const isCurrent = () => subs.get(id) === own && runs.get(id) === run
    // A registration's disposer: idempotent, and the registration is disposed
    // at once when the plugin it belongs to is already stopped.
    const track = (dispose: () => void): (() => void) => {
      if (!isCurrent()) {
        try { dispose() } catch { /* a failing teardown changes nothing */ }
        return () => {}
      }
      let done = false
      const wrap = () => {
        if (done) return
        done = true
        own.delete(wrap)
        try { dispose() } catch { /* a failing teardown changes nothing */ }
      }
      own.add(wrap)
      return wrap
    }
    // A host-invoked callback: skipped once the run is stale, a throw or a
    // rejection disables the plugin (which disposes its registrations).
    // onResult shapes what the callback returned (a render's cleanup).
    const guard = <T>(fn: () => T, onResult?: (res: T, current: boolean) => unknown): unknown => {
      if (!isCurrent()) return undefined
      try {
        const res = fn()
        if (isThenable(res)) {
          return Promise.resolve(res).then(
            v => (onResult ? onResult(v as T, isCurrent()) : undefined),
            (e) => { if (isCurrent()) fail(id, e); return undefined },
          )
        }
        return onResult ? onResult(res, isCurrent()) : res
      } catch (e) {
        if (isCurrent()) fail(id, e)
        return undefined
      }
    }
    const subscribeGuarded = <T>(
      name: string,
      subscribe: (dispatch: (value: T) => void) => () => void,
      cb: (value: T) => unknown,
      clone?: (value: T) => T,
    ): () => void => {
      if (typeof cb !== 'function') throw new TypeError(`${name} expects a function`)
      if (!isCurrent()) return () => {}
      const off = subscribe((value) => {
        if (!isCurrent() || status.get(id) !== 'running') return
        guard(() => cb(clone ? clone(value) : value))
      })
      return track(off)
    }
    return {
      apiVersion: 1,
      draft: {
        get: () => deps.getDraft(),
        set: (text) => { if (typeof text === 'string') deps.setDraft(text) },
        insert: (text) => { if (typeof text === 'string' && text) deps.insertDraft(text) },
        focus: () => { deps.focusDraft() },
      },
      currentAgent: () => deps.currentAgent(),
      agents: () => clonePublicAgents(deps.agents()),
      machines: () => clonePublicMachines(deps.machines()),
      onNavigate: cb => subscribeGuarded('onNavigate', deps.subscribeNavigate, cb),
      onAgents: cb => subscribeGuarded('onAgents', deps.subscribeAgents, cb, clonePublicAgents),
      mountHeaderAction: (render) => {
        if (typeof render !== 'function') throw new TypeError('mountHeaderAction expects a function')
        if (!isCurrent()) return () => {}
        const off = deps.mountHeaderAction((el) => {
          if (!isCurrent()) return
          // The renderer's own cleanup never breaks the slot's teardown.
          return guard(() => render(el), (cleanup, current) => {
            if (typeof cleanup !== 'function') return undefined
            const safe = () => { try { cleanup() } catch { /* a failing teardown changes nothing */ } }
            if (!current) { safe(); return undefined }
            return safe
          }) as HeaderActionCleanup | Promise<HeaderActionCleanup | void> | void
        })
        return track(off)
      },
      sheet: (opts) => {
        if (!opts || typeof opts !== 'object' || typeof opts.render !== 'function') {
          throw new TypeError('sheet expects options with a render function')
        }
        const title = typeof opts.title === 'string' ? opts.title.trim() : ''
        if (!title) throw new TypeError('sheet expects a non-empty title')
        if (!isCurrent() || !deps.openSheet) return { close: () => {} }

        let disposed = false
        let renderCleanup: (() => void) | undefined
        let dismissHost: (() => void) | undefined

        const safeCleanup = () => {
          const fn = renderCleanup
          renderCleanup = undefined
          if (fn) try { fn() } catch { /* a failing teardown changes nothing */ }
        }

        const runOnClose = () => {
          if (!opts.onClose) return
          if (!isCurrent()) {
            try {
              const res = opts.onClose()
              if (res && typeof (res as PromiseLike<unknown>).then === 'function') {
                void Promise.resolve(res).catch(() => {})
              }
            } catch { /* stopping ignores teardown errors */ }
            return
          }
          guard(() => opts.onClose!(), () => undefined)
        }

        const dispose = () => {
          if (disposed) return
          disposed = true
          safeCleanup()
          const dismiss = dismissHost
          dismissHost = undefined
          dismiss?.()
          runOnClose()
        }

        const trackedDispose = track(dispose)

        dismissHost = deps.openSheet({
          title,
          wide: Boolean(opts.wide),
          screen: Boolean(opts.screen),
          mount: (el, ctl) => {
            if (disposed || !isCurrent()) return () => {}
            const sheetCtl: PluginSheetControl = {
              close: () => {
                trackedDispose()
                ctl.close()
              },
            }
            guard(() => opts.render(el, sheetCtl), (cleanup, current) => {
              if (typeof cleanup !== 'function') return undefined
              const safe = () => { try { cleanup() } catch { /* a failing teardown changes nothing */ } }
              if (!current || disposed) {
                safe()
                return undefined
              }
              renderCleanup = safe
              return undefined
            })
            return () => {
              trackedDispose()
            }
          },
          onClose: () => {
            trackedDispose()
          },
        })

        if (disposed) {
          const dismiss = dismissHost
          dismissHost = undefined
          dismiss?.()
        }

        return { close: trackedDispose }
      },
      open: async (agentId, opts) => {
        if (typeof agentId !== 'string' || !agentId || !isCurrent()) return false
        if (!deps.openAgent) return false
        const mode = opts?.mode === 'chat' || opts?.mode === 'term' ? opts.mode : undefined
        try {
          const opened = await deps.openAgent(agentId, mode ? { mode } : undefined)
          return isCurrent() ? Boolean(opened) : false
        } catch { return false }
      },
      // A refused, missing or failed read is null: one plugin's read never
      // fails it, and a result arriving after it stopped is dropped.
      readDoc: async (name, opts) => {
        if (typeof name !== 'string' || !name || !isCurrent()) return null
        if (!deps.readDoc) return null
        try {
          const result = await deps.readDoc(id, name, opts)
          return isCurrent() ? result : null
        } catch { return null }
      },
      onDoc: cb => subscribeGuarded<DocEvent>('onDoc', (dispatch) => {
        if (!deps.subscribeDoc) return () => {}
        return deps.subscribeDoc((ev) => {
          if (ev && canReceiveDoc(info, ev.name, infos.map(i => i.id))) dispatch(ev)
        })
      }, cb, ev => ({ ...ev })),
      writeDoc: async (name, value, version, opts) => {
        if (!isCurrent() || !deps.writeDoc) return null
        if (typeof name !== 'string' || !name || !isPluginDocName(name)) return null
        if (!ownsPluginDoc(id, name, infos.map(i => i.id))) return null
        if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return null
        if (value === undefined) return null
        try {
          const result = await deps.writeDoc(id, name, value, version, opts)
          return isCurrent() ? result : null
        } catch { return null }
      },
    }
  }

  function stop(id: string) {
    cancel(id)
    const own = subs.get(id)
    subs.delete(id)
    if (own) {
      for (const off of [...own]) {
        try { off() } catch { /* a failing teardown changes nothing */ }
      }
    }
    const inst = instances.get(id)
    instances.delete(id)
    if (inst && typeof inst === 'object' && typeof inst.deactivate === 'function') {
      try { Promise.resolve(inst.deactivate()).catch(() => {}) } catch { /* a failing teardown changes nothing */ }
    }
  }

  async function start(info: ClientPluginInfo) {
    status.set(info.id, 'loading')
    deps.changed()
    const run = cancel(info.id)
    // Still wanted: not turned off (or off and on again) since this load began.
    const live = () => community && runs.get(info.id) === run
    try {
      const mod = await withTimeout(deps.load(info), deps.timeoutMs ?? 8000, 'Loading timed out')
      if (!live()) return
      const plugin = mod.default as Plugin
      const fn = typeof plugin === 'function' ? plugin : plugin && typeof plugin.activate === 'function' ? plugin.activate.bind(plugin) : null
      if (!fn) throw new Error('The bundle has no default export (a function or { activate })')
      if (typeof plugin === 'object') instances.set(info.id, plugin)
      await withTimeout(Promise.resolve(fn(apiFor(info, run))), deps.timeoutMs ?? 8000, 'Activation timed out')
      // Stale (turned off, failed or started again while it activated): stop()
      // already undid its registrations, and any late one disposes itself.
      if (!live()) return
      status.set(info.id, 'running')
      deps.changed()
    } catch (e) { if (live()) fail(info.id, e) }
  }

  // The plugins to start: wanted, not failed, not already started.
  function startAll() {
    const p = deps.prefs()
    for (const info of infos) {
      if (p.off.includes(info.id)) status.set(info.id, 'off')
      else if (p.failed[info.id]) status.set(info.id, 'failed')
    }
    deps.changed()
    // A plugin's failure never reaches the others or the app.
    return Promise.all(infos.filter(i => !status.has(i.id)).map(start))
  }

  async function init() {
    try {
      const res = await deps.list()
      infos.splice(0, infos.length, ...res.plugins)
      community = res.enabled
    } catch (e) { listError = msg(e); deps.changed(); return }
    deps.onCommunity?.(community)
    if (community) await startAll()
    else deps.changed()
  }

  // The plugins folder changed (installed, updated or removed from Settings):
  // a plugin gone or at another commit is stopped, then the wanted ones start.
  async function refresh() {
    const res = await deps.list()
    const before = new Map(infos.map(i => [i.id, i.source?.commit]))
    infos.splice(0, infos.length, ...res.plugins)
    const p = deps.prefs()
    const failed = { ...p.failed }
    for (const [id, commit] of before) {
      const now = infos.find(i => i.id === id)
      if (!now || now.source?.commit !== commit) { cancel(id); stop(id); status.delete(id); delete failed[id] }
    }
    // A failure belongs to the code that failed: another commit gets a new try.
    if (Object.keys(failed).length !== Object.keys(p.failed).length) deps.savePrefs({ off: p.off, failed })
    if (community) await startAll()
    else deps.changed()
  }

  // Community plugins turned on or off (here or on another device).
  async function setCommunity(on: boolean) {
    if (on === community) return
    community = on
    if (on) return startAll()
    for (const id of [...status.keys()]) {
      cancel(id)
      stop(id)
      if (status.get(id) !== 'failed') status.delete(id)
    }
    deps.changed()
  }

  // Turning on also clears an earlier failure (the person retries).
  async function setEnabled(id: string, on: boolean) {
    const info = infos.find(i => i.id === id)
    if (!info || !community) return
    const p = deps.prefs()
    const failed = { ...p.failed }
    delete failed[id]
    deps.savePrefs({ off: on ? p.off.filter(x => x !== id) : [...new Set([...p.off, id])], failed })
    if (on) await start(info)
    else { cancel(id); stop(id); status.set(id, 'off'); deps.changed() }
  }

  function rows(): PluginRow[] {
    const p = deps.prefs()
    return infos.map(i => ({ ...i, status: status.get(i.id) || 'off', error: p.failed[i.id] || '', wanted: !p.off.includes(i.id) }))
  }
  return { init, refresh, setEnabled, setCommunity, rows, listError: () => listError }
}

function withTimeout<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(why)), ms) })]).finally(() => clearTimeout(t))
}

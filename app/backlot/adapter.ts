// Host adapter bridging UI stores/actions to the core doc endpoints and
// private pane/session state without leaking internal fields on PublicAgent.
import type { BacklotReqDoc, BacklotRole } from '../../shared/backlot'
import { projectAgents, projectMachines, type PublicAgent, type PublicMachine } from '../../shared/clientPlugins'
import type { HerdrState, Pane } from '../../shared/types'
import { pluginSheets, type HostSheetMountRequest } from '../utils/pluginSheets'
import { paneSessionName } from '../utils/sessionTabs'

export type BacklotDocName = 'backlot' | 'backlot-cat' | 'plugin.backlot.req' | 'plugin.backlot.res'

export interface BacklotDocEvent {
  type?: 'doc'
  session: string
  machine: string
  name: BacklotDocName | string
  version: number | string
}

export interface BacklotDocTarget {
  machine?: string
  session?: string
  etag?: string | null
}

export type BacklotDocReadResult =
  | { status: 200, etag: string | null, value: unknown }
  | { status: 304, etag: string | null }
  | { status: 404, etag: null }

export interface BacklotDocWriteTarget {
  machine?: string
  session?: string
  version: number
}

export type BacklotDocWriteResult =
  | { ok: true, status: 200, version: number, etag: string }
  | { ok: false, status: 409, error: 'version_conflict' }
  | { ok: false, status: number, error: string }

export interface BacklotDesignDocQuery {
  studio: string
  file?: string
  machine?: string
  session?: string
}

export interface BacklotDesignDocResult {
  ok: boolean
  status?: number
  file?: string
  text?: string
  truncated?: boolean
  error?: string
}

export interface BacklotStorage {
  get: (key: string) => string | null
  set: (key: string, value: string) => void
  remove: (key: string) => void
}

export interface BacklotDraftAdapter {
  get: () => string | null
  set: (text: string) => void
  insert: (text: string) => void
}

export interface BacklotSheetAdapter {
  open: (req: HostSheetMountRequest) => void
  close: () => void
}

export interface BacklotHostAdapter {
  readonly apiVersion: 1
  agents: () => PublicAgent[]
  machines: () => PublicMachine[]
  onAgents: (cb: (agents: PublicAgent[], machines: PublicMachine[]) => void) => () => void
  resolveRoleAgent: (
    studio: string,
    role: Pick<BacklotRole, 'role' | 'terminal'>,
    docSession?: string | null,
  ) => PublicAgent | null
  open: (agentId: string) => Promise<boolean>
  sheet: BacklotSheetAdapter
  draft: BacklotDraftAdapter
  readDoc: (name: BacklotDocName, target?: BacklotDocTarget) => Promise<BacklotDocReadResult>
  onDoc: (cb: (ev: BacklotDocEvent) => void) => () => void
  writeDoc: (
    name: 'plugin.backlot.req',
    value: BacklotReqDoc,
    target: BacklotDocWriteTarget,
  ) => Promise<BacklotDocWriteResult>
  readDesignDoc?: (query: BacklotDesignDocQuery) => Promise<BacklotDesignDocResult>
  storage: BacklotStorage
}

export interface BacklotHostDeps {
  getState?: () => { allSessions?: HerdrState | null, active?: HerdrState | null }
  subscribeAgents?: (cb: (agents: PublicAgent[], machines: PublicMachine[]) => void) => () => void
  openPane?: (agentId: string) => Promise<boolean>
  sheet?: BacklotSheetAdapter
  draft?: Partial<BacklotDraftAdapter>
  fetch?: typeof globalThis.fetch
  readDoc?: (name: BacklotDocName, target?: BacklotDocTarget) => Promise<BacklotDocReadResult>
  onDoc?: (cb: (ev: BacklotDocEvent) => void) => () => void
  writeDoc?: (
    name: 'plugin.backlot.req',
    value: BacklotReqDoc,
    target: BacklotDocWriteTarget,
  ) => Promise<BacklotDocWriteResult>
  readDesignDoc?: (query: BacklotDesignDocQuery) => Promise<BacklotDesignDocResult>
  storage?: BacklotStorage
}

const EMPTY_STATE: HerdrState = { ok: false, workspaces: [], panes: [] }
const docBus = new Set<(ev: BacklotDocEvent) => void>()

export function emitBacklotDocEvent(ev: BacklotDocEvent): void {
  for (const cb of [...docBus]) {
    try { cb(ev) }
    catch { /* listener failure stays isolated */ }
  }
}

export function subscribeBacklotDocEvents(cb: (ev: BacklotDocEvent) => void): () => void {
  docBus.add(cb)
  return () => { docBus.delete(cb) }
}

function defaultStorage(): BacklotStorage {
  const memory = new Map<string, string>()
  return {
    get(key) {
      try { return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : (memory.get(key) ?? null) }
      catch { return memory.get(key) ?? null }
    },
    set(key, value) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
        else memory.set(key, value)
      }
      catch { memory.set(key, value) }
    },
    remove(key) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(key)
        else memory.delete(key)
      }
      catch { memory.delete(key) }
    },
  }
}

function mergedPanes(allSessions: HerdrState | null | undefined, active: HerdrState | null | undefined): Pane[] {
  const primary = allSessions?.panes ?? []
  const fallback = active?.panes ?? []
  if (!primary.length) return fallback
  if (!fallback.length) return primary
  const seen = new Set(primary.map(p => p.id))
  return [...primary, ...fallback.filter(p => !seen.has(p.id))]
}

function sessionScopedPanes(
  panes: readonly Pane[],
  allSessions: HerdrState | null | undefined,
  active: HerdrState | null | undefined,
  docSession: string,
): Pane[] {
  const refState = allSessions?.sessions?.length ? allSessions : active
  const tab = refState?.sessions?.find(s => s.key === docSession || s.name === docSession)
  const isSecondaryId = (id: string) => /^s[0-9a-f]+~/.test(id)
  if (tab) {
    if (tab.primary) {
      return panes.filter(p => !isSecondaryId(p.id) && paneSessionName(p, refState) === tab.name)
    }
    const prefix = tab.key ? `s${tab.key}~` : ''
    return panes.filter(p => (prefix && p.id.startsWith(prefix)) || paneSessionName(p, refState) === tab.name)
  }
  if (docSession === '') {
    const primaryTab = refState?.sessions?.find(s => s.primary)
    const targetName = primaryTab?.name ?? refState?.session ?? 'default'
    return panes.filter(p => !isSecondaryId(p.id) && paneSessionName(p, refState) === targetName)
  }
  const prefix = `s${docSession}~`
  return panes.filter(p => p.id.startsWith(prefix) || p.session === docSession || paneSessionName(p, refState) === docSession)
}

function matchPane(panes: readonly Pane[], studio: string, role: Pick<BacklotRole, 'role' | 'terminal'>): Pane | null {
  const byLabels = panes.find((p) => {
    if (p.labels?.['backlot.role'] !== role.role) return false
    if (role.role === 'hollywood' && !studio) return !p.labels?.['backlot.studio']
    return p.labels?.['backlot.studio'] === studio
  })
  if (byLabels) return byLabels
  const address = role.terminal
  if (!address) return null
  return panes.find(p => p.coreAddress === address || p.id === address) ?? null
}

// Resolves a role to a projected PublicAgent across sessions (#43):
// 1) In docSession: backlot labels first, then terminal coreAddress/id.
// 2) Across all sessions: backlot labels first, then terminal coreAddress/id.
// Session and coreAddress stay private to the adapter.
export function resolveRoleAgentFromState(
  allSessions: HerdrState | null | undefined,
  active: HerdrState | null | undefined,
  studio: string,
  role: Pick<BacklotRole, 'role' | 'terminal'>,
  docSession?: string | null,
): PublicAgent | null {
  const all = mergedPanes(allSessions, active)
  if (!all.length) return null
  if (docSession !== undefined && docSession !== null) {
    const scoped = sessionScopedPanes(all, allSessions, active, docSession)
    const hit = matchPane(scoped, studio, role)
    if (hit) return projectAgents([hit])[0] ?? null
  }
  const hit = matchPane(all, studio, role)
  return hit ? (projectAgents([hit])[0] ?? null) : null
}

export function buildBacklotDocUrl(name: BacklotDocName, target?: { machine?: string, session?: string }): string {
  const params = new URLSearchParams()
  if (target?.session !== undefined) params.set('session', target.session)
  if (target?.machine) params.set('on', target.machine)
  const qs = params.toString()
  return `/api/backlot/docs/${encodeURIComponent(name)}${qs ? `?${qs}` : ''}`
}

async function defaultReadDoc(
  fetchImpl: typeof globalThis.fetch,
  name: BacklotDocName,
  target?: BacklotDocTarget,
): Promise<BacklotDocReadResult> {
  const headers: Record<string, string> = {}
  if (target?.etag) headers['If-None-Match'] = target.etag
  const res = await fetchImpl(buildBacklotDocUrl(name, target), {
    method: 'GET',
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  if (res.status === 304) {
    return { status: 304, etag: res.headers.get('etag') ?? target?.etag ?? null }
  }
  if (res.status === 404) {
    return { status: 404, etag: null }
  }
  if (!res.ok) {
    throw new Error(`Failed reading ${name} (${res.status})`)
  }
  const body = await res.json() as { value?: unknown } | unknown
  const value = body && typeof body === 'object' && 'value' in body
    ? (body as { value: unknown }).value
    : body
  return { status: 200, etag: res.headers.get('etag'), value }
}

async function defaultWriteDoc(
  fetchImpl: typeof globalThis.fetch,
  name: 'plugin.backlot.req',
  value: BacklotReqDoc,
  target: BacklotDocWriteTarget,
): Promise<BacklotDocWriteResult> {
  if (typeof target.version !== 'number' || !Number.isSafeInteger(target.version) || target.version < 0) {
    return { ok: false, status: 400, error: 'invalid_version' }
  }
  const res = await fetchImpl(buildBacklotDocUrl(name, target), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify({ value, version: target.version }),
  })
  const body = await res.json().catch(() => null) as { version?: unknown, etag?: unknown, error?: string, message?: string } | null
  if (res.status === 409) {
    return { ok: false, status: 409, error: 'version_conflict' }
  }
  if (!res.ok) {
    return { ok: false, status: res.status, error: body?.error || body?.message || `HTTP ${res.status}` }
  }
  const version = typeof body?.version === 'number' && Number.isSafeInteger(body.version) && body.version >= 0
    ? body.version
    : 0
  const etag = typeof body?.etag === 'string' && body.etag ? body.etag : `"${version}"`
  return { ok: true, status: 200, version, etag }
}

async function defaultReadDesignDoc(
  fetchImpl: typeof globalThis.fetch,
  query: BacklotDesignDocQuery,
): Promise<BacklotDesignDocResult> {
  const params = new URLSearchParams({
    machine: query.machine ?? '',
    studio: query.studio,
    file: query.file ?? 'design/v1.md',
    ...(query.session !== undefined ? { session: query.session } : {}),
  })
  const res = await fetchImpl(`/api/backlot/doc?${params.toString()}`, { method: 'GET', credentials: 'same-origin' })
  const body = await res.json().catch(() => null) as BacklotDesignDocResult | null
  if (body && typeof body.ok === 'boolean') return body
  return { ok: false, status: res.status, error: `HTTP ${res.status}` }
}

export function createBacklotHostAdapter(deps: BacklotHostDeps = {}): BacklotHostAdapter {
  const getState = deps.getState ?? (() => ({ allSessions: EMPTY_STATE, active: EMPTY_STATE }))
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const storage = deps.storage ?? defaultStorage()
  let draftValue: string | null = null

  const draft: BacklotDraftAdapter = {
    get: () => (deps.draft?.get ? deps.draft.get() : draftValue),
    set: (text) => {
      if (deps.draft?.set) deps.draft.set(text)
      else draftValue = text
    },
    insert: (text) => {
      if (deps.draft?.insert) deps.draft.insert(text)
      else draftValue = (draftValue ?? '') + text
    },
  }

  const stateSnapshot = () => {
    const s = getState()
    const allSessions = s.allSessions ?? s.active ?? EMPTY_STATE
    const active = s.active ?? s.allSessions ?? EMPTY_STATE
    return { allSessions, active }
  }

  const readDoc: BacklotHostAdapter['readDoc'] = deps.readDoc
    ? deps.readDoc
    : (name, target) => defaultReadDoc(fetchImpl, name, target)

  const writeDoc: BacklotHostAdapter['writeDoc'] = deps.writeDoc
    ? deps.writeDoc
    : (name, value, target) => defaultWriteDoc(fetchImpl, name, value, target)

  const readDesignDoc: BacklotHostAdapter['readDesignDoc'] = deps.readDesignDoc
    ? deps.readDesignDoc
    : (query) => defaultReadDesignDoc(fetchImpl, query)

  const onDoc: BacklotHostAdapter['onDoc'] = (cb) => {
    const offBus = subscribeBacklotDocEvents(cb)
    const offExternal = deps.onDoc ? deps.onDoc(cb) : null
    return () => {
      offBus()
      offExternal?.()
    }
  }

  return {
    apiVersion: 1,
    agents() {
      const { allSessions, active } = stateSnapshot()
      return projectAgents(mergedPanes(allSessions, active))
    },
    machines() {
      const { allSessions, active } = stateSnapshot()
      return projectMachines(allSessions.machines ?? active.machines ?? [])
    },
    onAgents(cb) {
      return deps.subscribeAgents ? deps.subscribeAgents(cb) : () => {}
    },
    resolveRoleAgent(studio, role, docSession) {
      const { allSessions, active } = stateSnapshot()
      return resolveRoleAgentFromState(allSessions, active, studio, role, docSession)
    },
    open(agentId) {
      if (!agentId || typeof agentId !== 'string') return Promise.resolve(false)
      const { allSessions } = stateSnapshot()
      if (!allSessions.panes.some(p => p.id === agentId)) return Promise.resolve(false)
      return deps.openPane ? deps.openPane(agentId) : Promise.resolve(false)
    },
    sheet: deps.sheet ?? { open: pluginSheets.open, close: pluginSheets.closeActive },
    draft,
    readDoc,
    onDoc,
    writeDoc,
    readDesignDoc,
    storage,
  }
}

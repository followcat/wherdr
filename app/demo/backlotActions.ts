// Synchronous W5 Backlot management & W5a operational handlers + SHA-256 confirm-token generation for DemoServer.
import { BACKLOT_WIRE_VERSION, type BacklotCatalog, type BacklotDefaultCast, type BacklotReqAction, type BacklotStudio, type BacklotSummary } from '../../shared/backlot'
import { canonicalJson } from '../backlot/reqQueue'
import * as S from './scenario'

const TERMINAL_TASK_STATUSES = new Set(['done', 'accepted', 'partiallyaccepted', 'abandoned', 'closed'])

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const H_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
const rotr = (v: number, n: number) => (v >>> n) | (v << (32 - n))

export function sha256Hex(text: string): string {
  const raw = new TextEncoder().encode(text)
  const bitLen = raw.length * 8
  const paddedLen = Math.ceil((raw.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(raw)
  buf[raw.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)
  const h = [...H_INIT]
  const w = new Uint32Array(64)
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number]
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (hh + s1 + ch + K[i]! + w[i]!) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) >>> 0
      hh = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0
  }
  return h.map(v => v.toString(16).padStart(8, '0')).join('')
}

export interface DemoActionOutcome {
  ok: boolean
  mutated: boolean
  catalogMutated?: boolean
  code?: string
  error?: string
  result?: Record<string, unknown>
}

function makeDemoStudio(id: string, title: string, next: string, now: number): BacklotStudio {
  return {
    id,
    title,
    state: 'live',
    requirement_version: 1,
    next,
    waiting: 0,
    open_reviews: 0,
    tasks_done: 0,
    tasks_total: 0,
    roles: [
      { role: 'producer', name: 'Producer', runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high', state: 'idle', work: 'waiting', since_ms: now },
      { role: 'director', name: 'Director', runner: 'claude', model: 'claude-opus-4-1', effort: 'high', state: 'idle', work: 'waiting', since_ms: now },
      { role: 'writer', name: 'Writer', runner: 'codex', model: 'gpt-5-codex', effort: 'medium', state: 'idle', work: 'waiting', since_ms: now },
    ],
    tasks: [],
    exchange: [],
  }
}

export interface DemoHollywoodSwitchState {
  active: boolean
  handoff: Record<string, unknown> | null
}

export function applyDemoBacklotManagementAction(ctx: {
  action: BacklotReqAction
  confirmToken: string | null
  summary: BacklotSummary
  catalog: BacklotCatalog
  dirtyStudios: Set<string>
  hollywoodSwitch: DemoHollywoodSwitchState
  nextExchangeSeq: () => number
  now: number
}): DemoActionOutcome | null {
  const { action, confirmToken, summary, catalog, dirtyStudios, hollywoodSwitch, nextExchangeSeq, now } = ctx

  if (action.kind === 'repos') {
    const listed = S.backlotRepoEntries(action.from, Boolean(action.all))
    return { ok: true, mutated: false, result: { ok: true, ...listed } }
  }

  if (action.kind === 'runners') {
    return { ok: true, mutated: false, result: { ok: true, runners: JSON.parse(JSON.stringify(catalog.runners)) as unknown[] } }
  }

  if (action.kind === 'version') {
    return { ok: true, mutated: false, result: { ok: true, version: summary.backlot_version ?? BACKLOT_WIRE_VERSION } }
  }

  if (action.kind === 'studio-new') {
    if (summary.studios.some(s => s.id === action.id)) {
      return { ok: false, mutated: false, code: 'exists', error: 'Studio already exists' }
    }
    const report = { studio: action.id, title: action.title, repo: action.repo, mode: action.mode ?? 'new', dry_run: true }
    if (action.dry_run) {
      return { ok: true, mutated: false, result: { ok: true, dry_run: true, studio: action.id, title: action.title, repo: action.repo, report } }
    }
    summary.studios.push(makeDemoStudio(action.id, action.title, action.ask ? 'plan request — producer' : 'ready for goal', now))
    return { ok: true, mutated: true, result: { ok: true, studio: action.id, title: action.title } }
  }

  if (action.kind === 'studio-finish') {
    const s = summary.studios.find(x => x.id === action.studio)
    if (!s) return { ok: false, mutated: false, code: 'not_found', error: 'Studio not found' }
    const unfinished = (s.tasks ?? []).some(t => !TERMINAL_TASK_STATUSES.has(t.status))
    if (unfinished && !action.force) {
      return { ok: false, mutated: false, code: 'unfinished', error: 'Unfinished tasks require force' }
    }
    s.state = 'finished'
    s.next = action.reason ? `finished: ${action.reason}` : null
    return { ok: true, mutated: true, result: { ok: true, studio: s.id, state: 'finished' } }
  }

  if (action.kind === 'studio-prune') {
    const targets = action.studio
      ? summary.studios.filter(s => s.id === action.studio)
      : summary.studios.filter(s => s.state === 'finished' || s.state === 'done')
    if (action.studio && targets.length === 0) return { ok: false, mutated: false, code: 'not_found', error: 'Studio not found' }
    if (!action.force && targets.some(s => s.state !== 'finished' && s.state !== 'done')) {
      return { ok: false, mutated: false, code: 'not_finished', error: 'Studio is not finished; pass force to prune anyway' }
    }
    const studioRows = targets.map(s => ({
      studio: s.id,
      finished: s.state === 'finished' || s.state === 'done',
      dry_run: Boolean(action.dry_run),
      steps: [
        `archive ledger and logs for ${s.id}`,
        `remove ${s.tasks?.length ?? 0} task worktree(s)`,
        ...(action.force ? ['force-prune active studio state'] : []),
      ],
    }))
    const report = { studios: studioRows }
    const token = sha256Hex(canonicalJson({ action: 'prune', studios: targets.map(s => s.id), force: Boolean(action.force) }))
    if (action.dry_run) {
      return { ok: true, mutated: false, result: { ok: true, dry_run: true, report, confirm_token: token } }
    }
    if (confirmToken !== token) return { ok: false, mutated: false, code: 'confirm_mismatch', error: 'Confirm token required or mismatch' }
    const ids = new Set(targets.map(s => s.id))
    summary.studios = summary.studios.filter(s => !ids.has(s.id))
    return { ok: true, mutated: true, result: { ok: true, pruned: [...ids] } }
  }

  if (action.kind === 'studio-delete') {
    const s = action.studio ? summary.studios.find(x => x.id === action.studio) : undefined
    if (!s) return { ok: false, mutated: false, code: 'not_found', error: 'Studio not found' }
    const dirty = dirtyStudios.has(s.id)
    const dirtyWorktrees = dirty ? [`${S.HOME}/.wherdr/worktrees/${s.id}/t2`] : []
    const report = {
      action: 'delete',
      studio: s.id,
      dirty,
      force: Boolean(action.force),
      dirty_worktrees: dirtyWorktrees,
      steps: [
        `archive studio ${s.id} ledger to catalog`,
        dirty
          ? (action.force ? `force-remove dirty worktree (${dirtyWorktrees[0]})` : `blocked: dirty worktree (${dirtyWorktrees[0]}) requires Force`)
          : 'remove clean studio worktrees',
      ],
    }
    const token = sha256Hex(canonicalJson(report))
    if (action.dry_run) {
      return { ok: true, mutated: false, result: { ok: true, dry_run: true, report, confirm_token: token } }
    }
    if (dirty && !action.force) return { ok: false, mutated: false, code: 'dirty_worktree', error: 'Dirty worktree requires Force' }
    if (confirmToken !== token) return { ok: false, mutated: false, code: 'confirm_mismatch', error: 'Confirm token required or mismatch' }
    let archivedName = `${s.id}-20261208`
    let seq = 1
    while (catalog.archived.some(a => a.name === archivedName)) {
      archivedName = `${s.id}-20261208-${seq++}`
    }
    catalog.archived.unshift({
      name: archivedName,
      stamp: '20261208-000000',
      studio: s.id,
      repo: `${S.HOME}/code/${s.id}`,
      requirement: s.next ?? s.title ?? s.id,
      last_ms: now,
    })
    dirtyStudios.delete(s.id)
    summary.studios = summary.studios.filter(x => x.id !== s.id)
    return { ok: true, mutated: true, catalogMutated: true, result: { ok: true, studio: s.id, archived: archivedName } }
  }

  if (action.kind === 'studio-restore') {
    const entry = catalog.archived.find(a => a.name === action.archived)
    if (!entry) return { ok: false, mutated: false, code: 'not_found', error: 'Archived studio not found' }
    const requested = action.name?.trim()
    let targetId = requested || entry.studio
    if (!requested && summary.studios.some(s => s.id === targetId)) {
      targetId = `${entry.studio}-restored`
    }
    if (summary.studios.some(s => s.id === targetId)) {
      return { ok: false, mutated: false, code: 'exists', error: 'Target studio already exists' }
    }
    const renamed = targetId !== entry.studio
    const report = { action: 'restore', archived: entry.name, target: targetId, renamed }
    const token = sha256Hex(canonicalJson(report))
    if (action.dry_run) {
      return { ok: true, mutated: false, result: { ok: true, dry_run: true, renamed, report, ...(renamed ? { confirm_token: token } : {}) } }
    }
    if (renamed && confirmToken !== token) return { ok: false, mutated: false, code: 'confirm_mismatch', error: 'Confirm token required or mismatch' }
    catalog.archived = catalog.archived.filter(a => a.name !== entry.name)
    summary.studios.push(makeDemoStudio(targetId, targetId, entry.requirement ?? 'restored studio', now))
    return { ok: true, mutated: true, catalogMutated: true, result: { ok: true, archived: entry.name, studio: targetId, renamed } }
  }

  if (action.kind === 'card-apply' || action.kind === 'card-cancel') {
    const cards = summary.hollywood?.cards ?? []
    const idx = cards.findIndex(c => String(c.id) === String(action.id))
    if (idx < 0 || !summary.hollywood) return { ok: false, mutated: false, code: 'not_found', error: 'Hollywood card not found' }
    const [card] = cards.splice(idx, 1)
    summary.hollywood.pending = cards.length
    const text = action.kind === 'card-apply'
      ? `Applied card ${card!.id}: ${card!.action} (${card!.studio})`
      : `Cancelled card ${card!.id}: ${card!.action}${action.reason ? ` (${action.reason})` : ''}`
    summary.hollywood.exchange = [
      ...(summary.hollywood.exchange ?? []),
      { seq: nextExchangeSeq(), kind: 'card', from: 'user', card_id: card!.id, text, ts_ms: now },
    ]
    return { ok: true, mutated: true, result: { ok: true, id: card!.id, status: action.kind === 'card-apply' ? 'applied' : 'cancelled' } }
  }

  if (action.kind === 'hollywood-setup') {
    summary.hollywood = {
      ...(summary.hollywood ?? { cards: [], exchange: [] }),
      state: 'live',
      runner: action.runner,
      model: action.model,
      effort: action.effort ?? null,
      work: 'waiting',
    }
    catalog.hollywood_cfg = { configured: true, runner: action.runner, model: action.model, ...(action.effort ? { effort: action.effort } : {}) }
    if (action.default_cast) catalog.default_cast = action.default_cast as BacklotDefaultCast
    return { ok: true, mutated: true, catalogMutated: true, result: { ok: true, runner: action.runner, model: action.model, effort: action.effort ?? null } }
  }

  if (action.kind === 'hollywood-switch') {
    const handoff = { runner: action.runner, model: action.model, ...(action.effort ? { effort: action.effort } : {}), state: 'queued', requested_ms: now }
    hollywoodSwitch.active = true
    hollywoodSwitch.handoff = handoff
    return { ok: true, mutated: false, result: { ok: true, action: 'queued', handoff } }
  }

  if (action.kind === 'hollywood-switch-status') {
    return { ok: true, mutated: false, result: { ok: true, active: hollywoodSwitch.active, handoff: hollywoodSwitch.handoff } }
  }

  if (action.kind === 'hollywood-switch-cancel') {
    const handoff = hollywoodSwitch.handoff ? { ...hollywoodSwitch.handoff, state: 'cancelled' } : null
    hollywoodSwitch.active = false
    hollywoodSwitch.handoff = handoff
    return { ok: true, mutated: false, result: { ok: true, action: 'cancel-requested', handoff } }
  }

  if (action.kind === 'restart') {
    if (action.person === 'hollywood' && !action.studio) {
      if (!summary.hollywood) return { ok: false, mutated: false, code: 'not_found', error: 'Hollywood not active' }
      summary.hollywood.state = 'live'
      summary.hollywood.work = 'working'
      summary.hollywood.doing = action.reason ? `restarted: ${action.reason}` : 'restarted'
      return { ok: true, mutated: true, result: { ok: true, person: 'hollywood', fresh: Boolean(action.fresh) } }
    }
    const s = summary.studios.find(x => x.id === action.studio)
    const r = s?.roles.find(x => x.role === action.person)
    if (!s || !r) return { ok: false, mutated: false, code: 'not_found', error: 'Role not found' }
    r.state = 'live'
    r.work = 'waiting'
    r.failed = null
    r.standby = false
    r.held = false
    return { ok: true, mutated: true, result: { ok: true, studio: s.id, person: r.role, fresh: Boolean(action.fresh) } }
  }

  if (action.kind === 'recast') {
    const s = summary.studios.find(x => x.id === action.studio)
    const r = s?.roles.find(x => x.role === action.person)
    if (!s || !r) return { ok: false, mutated: false, code: 'not_found', error: 'Role not found' }
    r.runner = action.runner
    r.model = action.model
    if (action.effort) r.effort = action.effort
    r.state = 'live'
    r.standby = false
    return { ok: true, mutated: true, result: { ok: true, studio: s.id, person: r.role, runner: r.runner, model: r.model } }
  }

  if (action.kind === 'close' || action.kind === 'reopen') {
    const s = summary.studios.find(x => x.id === action.studio)
    const r = s?.roles.find(x => x.role === action.person)
    if (!s || !r) return { ok: false, mutated: false, code: 'not_found', error: 'Role not found' }
    if (action.kind === 'close') {
      r.state = 'closed'
      r.work = null
      r.doing = null
    } else {
      r.state = 'live'
      r.work = 'waiting'
      r.standby = false
    }
    return { ok: true, mutated: true, result: { ok: true, studio: s.id, person: r.role, state: r.state } }
  }

  if (action.kind === 'task-priority') {
    const s = summary.studios.find(x => x.id === action.studio)
    const t = s?.tasks?.find(x => x.id === action.task)
    if (!s || !t) return { ok: false, mutated: false, code: 'not_found', error: 'Task not found' }
    t.priority = action.level
    return { ok: true, mutated: true, result: { ok: true, studio: s.id, task: t.id, level: t.priority } }
  }

  if (action.kind === 'task-pause' || action.kind === 'task-resume' || action.kind === 'task-abandon') {
    const s = summary.studios.find(x => x.id === action.studio)
    const t = s?.tasks?.find(x => x.id === action.task)
    if (!s || !t) return { ok: false, mutated: false, code: 'not_found', error: 'Task not found' }
    const owner = t.actor_role ? s.roles.find(r => r.role === t.actor_role) : undefined
    if (action.kind === 'task-pause') {
      t.status = 'paused'
      if (owner) owner.held = true
    } else if (action.kind === 'task-resume') {
      t.status = 'running'
      if (owner) owner.held = false
    } else {
      t.status = 'abandoned'
      if (owner) owner.state = 'closed'
    }
    return { ok: true, mutated: true, result: { ok: true, studio: s.id, task: t.id, status: t.status } }
  }

  return null
}

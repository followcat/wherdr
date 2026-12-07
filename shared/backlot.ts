// The "backlot/1" summary document of each machine, published by backlot-stage
// (a herdr-core shared document named 'backlot'). wherdr only reads it, and
// validates every action the Studio view runs on the studio's machine.
export interface BacklotAccountRoleSummary {
  studio: string
  role: string
  model?: string | null
  active: boolean
  working: boolean
  held: boolean
  stalled: boolean
}

export interface BacklotAccountSummary {
  id: string
  runner: string
  source: string
  active: number
  working: number
  max_active?: number | null
  room?: number | null
  queued: number
  stalled: number
  last_stall_ms?: number | null
  reset_at_ms?: number | null
  window: 'short' | 'long' | 'unknown'
  roles: BacklotAccountRoleSummary[]
}

export type BacklotAgentSkillState = 'current' | 'stale' | 'foreign' | 'missing' | 'absent'

export interface BacklotAgentSkillRow {
  agent: string
  dir: string
  state: BacklotAgentSkillState
}

export interface BacklotAgentSkillSummary {
  version: string
  rows: BacklotAgentSkillRow[]
}

export interface BacklotSummary {
  schema: 'backlot/1'
  updated_ms: number
  backlot_version?: string | null
  studios: BacklotStudio[]
  hollywood?: BacklotHollywood | null
  accounts?: BacklotAccountSummary[]
  agent_skill?: BacklotAgentSkillSummary | null
}

export type BacklotDesignPhase =
  | 'idle'
  | 'suggest_skip'
  | 'waiting_proposal'
  | 'waiting_buildability'
  | 'waiting_summary'
  | 'waiting_user'
  | 'signed'

export interface BacklotDesignQuestion {
  id: string
  prompt: string
  recommendation: string
  section_ref?: string | null
}

export interface BacklotProposedCheck {
  name: string
  run: string
  working_dir?: string | null
  timeout_s?: number | null
  expect?: string | null
  min_matches?: number | null
  env?: Record<string, string> | null
}

export interface BacklotDesign {
  version: number
  round: number
  phase: BacklotDesignPhase
  waiting_user: boolean
  suggest_skip: boolean
  skip_reason?: string | null
  doc_file: string
  summary?: string | null
  questions: BacklotDesignQuestion[]
  waiting_since_ms?: number | null
  proposed_checks?: BacklotProposedCheck[]
}

export interface BacklotStudioExchangeItem {
  seq?: number
  from?: string
  to?: string
  text?: string
  ts_ms?: number
  kind?: string
}

export interface BacklotOutwardCard {
  id: string
  studio?: string
  role?: string
  command?: string
  rule?: string
  why?: string
  remote_url?: string | null
  commit_summary?: string | null
}

export interface BacklotStudio {
  id: string
  title: string
  state: string
  requirement_version: number
  mode?: string
  open_reviews: number
  waiting: number
  error?: string | null
  next?: string | null
  repo?: string | null
  machine?: string | null
  ready_to_finish?: boolean
  tasks_done?: number
  tasks_total?: number
  tasks?: BacklotTask[]
  roles: BacklotRole[]
  needs_upgrade?: boolean
  unknown_kinds?: string[]
  design?: BacklotDesign | null
  pending_tell?: unknown
  candidates?: Array<Record<string, unknown>>
  exchange?: BacklotStudioExchangeItem[]
  outward_cards?: BacklotOutwardCard[]
  finish_confirm?: boolean
}

export interface BacklotTask {
  id: string
  title: string
  status: string
  priority: string
  requirement_version: number
  behind?: boolean
  rework_rounds: number
  rework_cap: number
  actor_role?: string | null
  actor_name?: string | null
  waits_for?: string[]
  latest_delivery?: number | null
  latest_checks?: string | null
  latest_verdict?: string | null
}

export type BacklotRoleQueue = string | {
  kind?: string
  reason?: string
  detail?: string | null
}

export interface BacklotRole {
  role: string
  name: string
  terminal?: string | null
  runner?: string | null
  model?: string | null
  effort?: string | null
  state: string
  doing?: string | null
  work?: 'working' | 'waiting' | 'blocked' | null
  failed?: string | null
  workdir?: string | null
  task?: string | null
  priority?: string | null
  resumable?: boolean
  since_ms?: number
  attention?: string | null
  asks?: string | null
  attention_user?: boolean
  attention_seq?: number | null
  attention_detail?: string | null
  account?: string | null
  queue?: BacklotRoleQueue | null
  standby?: boolean
  waiting?: boolean
  can_answer_prompt?: boolean
}

export interface BacklotHollywoodExchangeItem {
  seq?: number
  kind?: 'tell' | 'report' | 'card' | string
  from?: string
  text?: string
  ts_ms?: number
  card_id?: string
}

export interface BacklotHollywood {
  state: string
  runner?: string | null
  model?: string | null
  effort?: string | null
  headline?: string | null
  cards?: BacklotCard[]
  account?: string | null
  work?: 'working' | 'waiting' | 'blocked' | null
  pending?: number
  doing?: string | null
  attention_user?: boolean
  headline_seq?: number | null
  exchange?: BacklotHollywoodExchangeItem[]
}

export interface BacklotCard {
  id: string
  studio: string
  action: string
  why: string
}

export interface BacklotMachineView {
  session?: string
  machine: string
  label: string
  stageRunning: boolean
  backlotVersion: string | null
  summary: BacklotSummary
}

export type BacklotVisualState = 'working' | 'blocked' | 'idle' | 'done' | 'inactive' | 'unknown'

export type BacklotAction =
  | { kind: 'approve', session?: string, machine: string, studio: string, person: string, decision: 'allow' | 'deny' }
  | { kind: 'tell', session?: string, machine: string, studio: string, role: string, text: string }
  | { kind: 'tell-hollywood', session?: string, machine: string, text: string }
  | { kind: 'attention-clear', session?: string, machine: string, studio: string, seq: number }
  | { kind: 'card-apply', session?: string, machine: string, cardId: string }
  | { kind: 'card-cancel', session?: string, machine: string, cardId: string }
  | { kind: 'stage-start', session?: string, machine: string }
  | { kind: 'design-sign', session?: string, machine: string, studio: string, skip: boolean, reason?: string, note?: string }
  | { kind: 'design-open', session?: string, machine: string, studio: string, req?: number }

export interface BacklotDocQuery {
  session?: string
  machine: string
  studio: string
  file: string
}

export interface BacklotDesignSection {
  id: string
  level: 2 | 3
  label: string
  text: string
}

export function backlotActionTarget(view: Pick<BacklotMachineView, 'machine' | 'session'>): { machine: string, session?: string } {
  return {
    machine: view.machine,
    ...(view.session !== undefined ? { session: view.session } : {}),
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const optStr = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const optNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const bool = (v: unknown): boolean => v === true

function parseRoleQueue(raw: unknown): BacklotRoleQueue | null {
  if (typeof raw === 'string') return raw
  if (!isObject(raw)) return null
  const out: { kind?: string, reason?: string, detail?: string | null } = {}
  if (typeof raw.kind === 'string') out.kind = raw.kind
  if (typeof raw.reason === 'string') out.reason = raw.reason
  if (typeof raw.detail === 'string' || raw.detail === null) out.detail = raw.detail
  return Object.keys(out).length ? out : null
}

function parseRole(raw: unknown): BacklotRole | null {
  const o = isObject(raw) ? raw : null
  const role = o ? str(o.role) : ''
  const name = o ? str(o.name) : ''
  if (!o || !role || !name) return null
  const work = o.work === 'working' || o.work === 'waiting' || o.work === 'blocked' ? o.work : null
  const queue = o.queue !== undefined ? parseRoleQueue(o.queue) : undefined
  return {
    role,
    name,
    terminal: optStr(o.terminal),
    runner: optStr(o.runner),
    model: optStr(o.model),
    effort: optStr(o.effort),
    state: str(o.state) || 'unknown',
    doing: optStr(o.doing),
    work,
    failed: optStr(o.failed),
    workdir: optStr(o.workdir),
    task: optStr(o.task),
    priority: optStr(o.priority),
    resumable: bool(o.resumable),
    ...(optNum(o.since_ms) != null ? { since_ms: o.since_ms as number } : {}),
    attention: optStr(o.attention),
    asks: optStr(o.asks),
    attention_user: bool(o.attention_user),
    attention_seq: optNum(o.attention_seq),
    attention_detail: optStr(o.attention_detail),
    ...(o.account !== undefined ? { account: optStr(o.account) } : {}),
    ...(queue !== undefined && queue !== null ? { queue } : {}),
    ...(typeof o.standby === 'boolean' ? { standby: o.standby } : {}),
    ...(typeof o.waiting === 'boolean' ? { waiting: o.waiting } : {}),
    ...(typeof o.can_answer_prompt === 'boolean' ? { can_answer_prompt: o.can_answer_prompt } : {}),
  }
}

const DESIGN_PHASES = new Set<BacklotDesignPhase>([
  'idle',
  'suggest_skip',
  'waiting_proposal',
  'waiting_buildability',
  'waiting_summary',
  'waiting_user',
  'signed',
])
const MAX_DESIGN_QUESTIONS = 3

function parseDesignQuestion(raw: unknown): BacklotDesignQuestion | null {
  const o = isObject(raw) ? raw : null
  const id = o ? str(o.id) : ''
  const prompt = o ? str(o.prompt) : ''
  if (!o || !id || !prompt) return null
  return {
    id,
    prompt,
    recommendation: str(o.recommendation),
    section_ref: optStr(o.section_ref),
  }
}

function parseProposedCheck(raw: unknown): BacklotProposedCheck | null {
  const o = isObject(raw) ? raw : null
  const name = o ? str(o.name) : ''
  const run = o ? str(o.run) : ''
  if (!o || !name || !run) return null
  let env: Record<string, string> | undefined
  if (isObject(o.env)) {
    env = {}
    for (const [k, v] of Object.entries(o.env)) {
      if (typeof v === 'string') env[k] = v
    }
  }
  return {
    name,
    run,
    ...(o.working_dir !== undefined ? { working_dir: optStr(o.working_dir) } : {}),
    ...(optNum(o.timeout_s) != null ? { timeout_s: o.timeout_s as number } : {}),
    ...(o.expect !== undefined ? { expect: optStr(o.expect) } : {}),
    ...(optNum(o.min_matches) != null ? { min_matches: o.min_matches as number } : {}),
    ...(env ? { env } : {}),
  }
}

function parseDesign(raw: unknown): BacklotDesign | null {
  const o = isObject(raw) ? raw : null
  const phaseRaw = o ? str(o.phase) : ''
  if (!o || !DESIGN_PHASES.has(phaseRaw as BacklotDesignPhase)) return null
  const phase = phaseRaw as BacklotDesignPhase
  const questions = Array.isArray(o.questions)
    ? o.questions.map(parseDesignQuestion).filter((q): q is BacklotDesignQuestion => q !== null).slice(0, MAX_DESIGN_QUESTIONS)
    : []
  const proposedChecks = Array.isArray(o.proposed_checks)
    ? o.proposed_checks.map(parseProposedCheck).filter((c): c is BacklotProposedCheck => c !== null)
    : []
  return {
    version: num(o.version),
    round: num(o.round),
    phase,
    waiting_user: typeof o.waiting_user === 'boolean' ? o.waiting_user : (phase === 'waiting_user' || phase === 'suggest_skip'),
    suggest_skip: typeof o.suggest_skip === 'boolean' ? o.suggest_skip : phase === 'suggest_skip',
    skip_reason: optStr(o.skip_reason),
    doc_file: str(o.doc_file),
    summary: optStr(o.summary),
    questions,
    waiting_since_ms: optNum(o.waiting_since_ms),
    ...(proposedChecks.length ? { proposed_checks: proposedChecks } : {}),
  }
}

function parseTask(raw: unknown): BacklotTask | null {
  const o = isObject(raw) ? raw : null
  if (!o || !str(o.id)) return null
  return {
    id: str(o.id),
    title: str(o.title),
    status: str(o.status),
    priority: str(o.priority),
    requirement_version: num(o.requirement_version),
    behind: bool(o.behind),
    rework_rounds: num(o.rework_rounds),
    rework_cap: num(o.rework_cap),
    actor_role: optStr(o.actor_role),
    actor_name: optStr(o.actor_name),
    waits_for: Array.isArray(o.waits_for) ? o.waits_for.map(str).filter(Boolean) : [],
    latest_delivery: optNum(o.latest_delivery),
    latest_checks: optStr(o.latest_checks),
    latest_verdict: optStr(o.latest_verdict),
  }
}

function parseStudioExchange(raw: unknown): BacklotStudioExchangeItem | null {
  if (!isObject(raw)) return null
  const out: BacklotStudioExchangeItem = {}
  if (optNum(raw.seq) != null) out.seq = raw.seq as number
  if (typeof raw.from === 'string') out.from = raw.from
  if (typeof raw.to === 'string') out.to = raw.to
  if (typeof raw.text === 'string') out.text = raw.text
  if (optNum(raw.ts_ms) != null) out.ts_ms = raw.ts_ms as number
  if (typeof raw.kind === 'string') out.kind = raw.kind
  return Object.keys(out).length ? out : null
}

function parseOutwardCard(raw: unknown): BacklotOutwardCard | null {
  if (!isObject(raw) || !str(raw.id)) return null
  return {
    id: str(raw.id),
    ...(typeof raw.studio === 'string' ? { studio: raw.studio } : {}),
    ...(typeof raw.role === 'string' ? { role: raw.role } : {}),
    ...(typeof raw.command === 'string' ? { command: raw.command } : {}),
    ...(typeof raw.rule === 'string' ? { rule: raw.rule } : {}),
    ...(typeof raw.why === 'string' ? { why: raw.why } : {}),
    ...(raw.remote_url !== undefined ? { remote_url: optStr(raw.remote_url) } : {}),
    ...(raw.commit_summary !== undefined ? { commit_summary: optStr(raw.commit_summary) } : {}),
  }
}

function parseStudio(raw: unknown): BacklotStudio | null {
  const o = isObject(raw) ? raw : null
  const id = o ? str(o.id) : ''
  if (!o || !id) return null
  const roles = Array.isArray(o.roles) ? o.roles.map(parseRole).filter((r): r is BacklotRole => r !== null) : []
  const tasks = Array.isArray(o.tasks) ? o.tasks.map(parseTask).filter((t): t is BacklotTask => t !== null) : []
  const unknown_kinds = Array.isArray(o.unknown_kinds) ? o.unknown_kinds.map(str).filter(Boolean) : []
  const exchange = Array.isArray(o.exchange) ? o.exchange.map(parseStudioExchange).filter((e): e is BacklotStudioExchangeItem => e !== null) : []
  const outwardCards = Array.isArray(o.outward_cards) ? o.outward_cards.map(parseOutwardCard).filter((c): c is BacklotOutwardCard => c !== null) : []
  const candidates = Array.isArray(o.candidates) ? o.candidates.filter(isObject) : []
  return {
    id,
    title: str(o.title) || id,
    state: str(o.state) || 'live',
    requirement_version: num(o.requirement_version),
    mode: optStr(o.mode) ?? undefined,
    open_reviews: num(o.open_reviews),
    waiting: num(o.waiting),
    error: optStr(o.error),
    next: optStr(o.next),
    repo: optStr(o.repo),
    ready_to_finish: bool(o.ready_to_finish),
    tasks_done: num(o.tasks_done),
    tasks_total: num(o.tasks_total),
    tasks,
    roles,
    needs_upgrade: bool(o.needs_upgrade),
    unknown_kinds,
    design: parseDesign(o.design),
    ...(o.pending_tell !== undefined ? { pending_tell: o.pending_tell } : {}),
    ...(candidates.length ? { candidates } : {}),
    ...(exchange.length ? { exchange } : {}),
    ...(outwardCards.length ? { outward_cards: outwardCards } : {}),
    ...(typeof o.finish_confirm === 'boolean' ? { finish_confirm: o.finish_confirm } : {}),
    ...(o.machine !== undefined ? { machine: optStr(o.machine) } : {}),
  }
}

function parseHollywoodExchange(raw: unknown): BacklotHollywoodExchangeItem | null {
  if (!isObject(raw)) return null
  const out: BacklotHollywoodExchangeItem = {}
  if (optNum(raw.seq) != null) out.seq = raw.seq as number
  if (typeof raw.kind === 'string') out.kind = raw.kind
  if (typeof raw.from === 'string') out.from = raw.from
  if (typeof raw.text === 'string') out.text = raw.text
  if (optNum(raw.ts_ms) != null) out.ts_ms = raw.ts_ms as number
  if (typeof raw.card_id === 'string') out.card_id = raw.card_id
  return Object.keys(out).length ? out : null
}

function parseHollywood(raw: unknown): BacklotHollywood | null {
  if (!isObject(raw)) return null
  const cards = Array.isArray(raw.cards)
    ? raw.cards.map((c): BacklotCard | null => {
      const o = isObject(c) ? c : null
      return o && str(o.id) ? { id: str(o.id), studio: str(o.studio), action: str(o.action), why: str(o.why) } : null
    }).filter((c): c is BacklotCard => c !== null)
    : []
  const work = raw.work === 'working' || raw.work === 'waiting' || raw.work === 'blocked' ? raw.work : undefined
  const exchange = Array.isArray(raw.exchange)
    ? raw.exchange.map(parseHollywoodExchange).filter((e): e is BacklotHollywoodExchangeItem => e !== null)
    : []
  return {
    state: str(raw.state) || 'down',
    runner: optStr(raw.runner),
    model: optStr(raw.model),
    effort: optStr(raw.effort),
    headline: optStr(raw.headline),
    cards,
    ...(raw.account !== undefined ? { account: optStr(raw.account) } : {}),
    ...(work !== undefined ? { work } : {}),
    ...(optNum(raw.pending) != null ? { pending: raw.pending as number } : {}),
    ...(raw.doing !== undefined ? { doing: optStr(raw.doing) } : {}),
    ...(typeof raw.attention_user === 'boolean' ? { attention_user: raw.attention_user } : {}),
    ...(raw.headline_seq !== undefined ? { headline_seq: optNum(raw.headline_seq) } : {}),
    ...(exchange.length ? { exchange } : {}),
  }
}

function parseAccountSummary(raw: unknown): BacklotAccountSummary | null {
  if (!isObject(raw) || !str(raw.id)) return null
  const win = raw.window === 'short' || raw.window === 'long' || raw.window === 'unknown' ? raw.window : 'unknown'
  const roles = Array.isArray(raw.roles)
    ? raw.roles.map((r): BacklotAccountRoleSummary | null => {
      if (!isObject(r) || !str(r.studio) || !str(r.role)) return null
      return {
        studio: str(r.studio),
        role: str(r.role),
        model: optStr(r.model),
        active: bool(r.active),
        working: bool(r.working),
        held: bool(r.held),
        stalled: bool(r.stalled),
      }
    }).filter((r): r is BacklotAccountRoleSummary => r !== null)
    : []
  return {
    id: str(raw.id),
    runner: str(raw.runner),
    source: str(raw.source),
    active: num(raw.active),
    working: num(raw.working),
    max_active: optNum(raw.max_active),
    room: optNum(raw.room),
    queued: num(raw.queued),
    stalled: num(raw.stalled),
    last_stall_ms: optNum(raw.last_stall_ms),
    reset_at_ms: optNum(raw.reset_at_ms),
    window: win,
    roles,
  }
}

const AGENT_SKILL_STATES = new Set<BacklotAgentSkillState>(['current', 'stale', 'foreign', 'missing', 'absent'])

function parseAgentSkillSummary(raw: unknown): BacklotAgentSkillSummary | null {
  if (!isObject(raw)) return null
  const rows = Array.isArray(raw.rows)
    ? raw.rows.map((r): BacklotAgentSkillRow | null => {
      if (!isObject(r) || !str(r.agent) || !AGENT_SKILL_STATES.has(r.state as BacklotAgentSkillState)) return null
      return { agent: str(r.agent), dir: str(r.dir), state: r.state as BacklotAgentSkillState }
    }).filter((r): r is BacklotAgentSkillRow => r !== null)
    : []
  return { version: str(raw.version), rows }
}

// A document of unknown shape reduced to what the Studio view reads; null when
// it is not a backlot/1 summary. Never throws on malformed or older documents.
export function parseBacklotDoc(value: unknown): BacklotSummary | null {
  if (!isObject(value) || value.schema !== 'backlot/1') return null
  const studios = Array.isArray(value.studios)
    ? value.studios.map(parseStudio).filter((s): s is BacklotStudio => s !== null)
    : []
  const accounts = Array.isArray(value.accounts)
    ? value.accounts.map(parseAccountSummary).filter((a): a is BacklotAccountSummary => a !== null)
    : []
  const agentSkill = value.agent_skill !== undefined && value.agent_skill !== null
    ? parseAgentSkillSummary(value.agent_skill)
    : null
  return {
    schema: 'backlot/1',
    updated_ms: num(value.updated_ms),
    backlot_version: optStr(value.backlot_version),
    studios,
    hollywood: parseHollywood(value.hollywood),
    ...(accounts.length ? { accounts } : {}),
    ...(agentSkill ? { agent_skill: agentSkill } : {}),
  }
}

// A role mapped onto wherdr's state tokens: attention first (the user's turn),
// then the work in progress, then its terminal state.
export function roleVisualState(role: BacklotRole): BacklotVisualState {
  if (role.state === 'live') {
    if ((role.attention || '').trim()) return 'blocked'
    if (role.work === 'working') return 'working'
    if (role.work === 'blocked') return 'blocked'
    if (role.work === 'waiting') return 'idle'
    if (role.failed) return 'blocked'
    return 'idle'
  }
  if (role.state === 'finished' || role.state === 'done') return 'done'
  if (role.state === 'lost' || role.state === 'closed' || role.state === 'paused') return 'inactive'
  return 'unknown'
}

// The studio's own health, for the square on its card in the Studio view.
export function studioVisualState(studio: BacklotStudio): BacklotVisualState {
  if (studio.error) return 'blocked'
  const states = studio.roles.map(roleVisualState)
  if (states.includes('blocked')) return 'blocked'
  if (states.includes('working')) return 'working'
  if (studio.state === 'finished') return 'done'
  if (states.length && states.every(s => s === 'inactive' || s === 'unknown')) return 'inactive'
  return 'idle'
}

// Roles waiting for the user, the ones only the user can unblock first.
export function studioWaitingAttentions(studio: BacklotStudio): BacklotRole[] {
  const seq = (r: BacklotRole) => r.attention_seq ?? Number.MAX_SAFE_INTEGER
  return studio.roles
    .filter(r => (r.attention || '').trim())
    .sort((a, b) => Number(Boolean(b.attention_user)) - Number(Boolean(a.attention_user)) || seq(a) - seq(b))
}

export function waitingDesign(studio: BacklotStudio): BacklotDesign | null {
  if (studio.needs_upgrade || studio.state === 'finished' || !studio.design) return null
  return studio.design.phase === 'waiting_user' || studio.design.phase === 'suggest_skip' ? studio.design : null
}

// Warm asks bucket: open role `tell user` questions plus a waiting design decision.
export function studioAsksCount(studio: BacklotStudio): number {
  const roleAsks = studio.roles.filter(r => Boolean(r.asks?.trim())).length
  return roleAsks + (waitingDesign(studio) ? 1 : 0)
}

export function designFrozenDoc(design: Pick<BacklotDesign, 'version' | 'doc_file'>): string {
  const raw = design.doc_file.trim()
  if (!raw) return `design/v${design.version}-final.md`
  return raw.endsWith('-final.md') ? raw : raw.replace(/\.md$/, '-final.md')
}

const QUIET_PHASE: Partial<Record<BacklotDesignPhase, string>> = {
  waiting_proposal: 'proposal',
  waiting_buildability: 'buildability',
  waiting_summary: 'summary',
  signed: 'signed',
}

export function designQuietStatus(design: BacklotDesign | null | undefined): string | null {
  if (!design) return null
  if (design.phase === 'signed' && design.suggest_skip) return 'design · skipped'
  const label = QUIET_PHASE[design.phase]
  return label ? `design · R${design.round} · ${label}` : null
}

// Extract jumpable `## R<r>` and `### §R<r>.<W|D|P|U>` headings outside code fences.
export function extractDesignSections(markdown: string): BacklotDesignSection[] {
  const sections: BacklotDesignSection[] = []
  let fence = false
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trim()
    if (/^(`{3,}|~{3,})/.test(line)) { fence = !fence; continue }
    if (fence) continue
    const r = /^##\s+(R\d+(?:\b.*)?)$/.exec(line)
    if (r) {
      const text = r[1]!.trim()
      sections.push({ id: `design-sec-${sections.length}`, level: 2, label: text.replace(/\s*\(#\d+\)$/, ''), text })
      continue
    }
    const s = /^###\s+(§R\d+\.[WDPU]\+?.*)$/.exec(line)
    if (s) {
      const text = s[1]!.trim()
      const label = text.replace(/\s*\(#\d+\)$/, '').replace(/\s*·\s*[^·]+$/, '')
      sections.push({ id: `design-sec-${sections.length}`, level: 3, label, text })
    }
  }
  return sections
}

// Machine of the action: '' is this one, otherwise a herdr-core machine name.
// Session of the action: '' is primary, otherwise the session tab key.
const SAFE_ID = /^[a-zA-Z0-9._-]{1,64}$/
const SAFE_MACHINE = /^$|^[a-zA-Z0-9._-]{1,64}$/
const SAFE_SESSION = /^$|^[a-zA-Z0-9._-]{1,64}$/
const CARD_ID = /^c\d{1,18}$/
const MAX_TEXT = 4000
export const BACKLOT_DESIGN_DOC_RE = /^design\/v[0-9]+(-final)?\.md$/

function parseTarget(input: Record<string, unknown>): { session?: string, machine: string } | null {
  const machine = typeof input.machine === 'string' && SAFE_MACHINE.test(input.machine) ? input.machine : null
  if (machine === null) return null
  const session = input.session === undefined
    ? undefined
    : typeof input.session === 'string' && SAFE_SESSION.test(input.session) ? input.session : null
  if (session === null) return null
  return session !== undefined ? { session, machine } : { machine }
}

// Every action the Studio view may run, from an untrusted body. Null refuses
// anything else: no unknown kind, no shell metacharacter, no oversized text.
export function validateBacklotAction(input: unknown): BacklotAction | null {
  if (!isObject(input)) return null
  const target = parseTarget(input)
  if (!target) return null
  switch (input.kind) {
    case 'approve': {
      const studio = typeof input.studio === 'string' && SAFE_ID.test(input.studio) ? input.studio : null
      const person = typeof input.person === 'string' && SAFE_ID.test(input.person) ? input.person : null
      const decision = input.decision === 'allow' || input.decision === 'deny' ? input.decision : null
      return studio && person && decision ? { kind: 'approve', ...target, studio, person, decision } : null
    }
    case 'tell': {
      const studio = typeof input.studio === 'string' && SAFE_ID.test(input.studio) ? input.studio : null
      const role = typeof input.role === 'string' && SAFE_ID.test(input.role) ? input.role : null
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      return studio && role && text && text.length <= MAX_TEXT ? { kind: 'tell', ...target, studio, role, text } : null
    }
    case 'tell-hollywood': {
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      return text && text.length <= MAX_TEXT ? { kind: 'tell-hollywood', ...target, text } : null
    }
    case 'attention-clear': {
      const studio = typeof input.studio === 'string' && SAFE_ID.test(input.studio) ? input.studio : null
      const seq = typeof input.seq === 'number' && Number.isInteger(input.seq) && input.seq > 0 ? input.seq : null
      return studio && seq !== null ? { kind: 'attention-clear', ...target, studio, seq } : null
    }
    case 'card-apply':
    case 'card-cancel': {
      const cardId = typeof input.cardId === 'string' && CARD_ID.test(input.cardId) ? input.cardId : null
      return cardId ? { kind: input.kind, ...target, cardId } : null
    }
    case 'stage-start':
      return { kind: 'stage-start', ...target }
    case 'design-sign': {
      const studio = typeof input.studio === 'string' && SAFE_ID.test(input.studio) ? input.studio : null
      const skip = typeof input.skip === 'boolean' ? input.skip : null
      if (!studio || skip === null) return null
      let reason: string | undefined
      if (input.reason !== undefined) {
        if (typeof input.reason !== 'string' || !skip) return null
        reason = input.reason.trim()
        if (!reason || reason.length > MAX_TEXT) return null
      }
      let note: string | undefined
      if (input.note !== undefined) {
        if (typeof input.note !== 'string') return null
        const trimmed = input.note.trim()
        if (trimmed.length > MAX_TEXT) return null
        if (trimmed) note = trimmed
      }
      return {
        kind: 'design-sign',
        ...target,
        studio,
        skip,
        ...(reason !== undefined ? { reason } : {}),
        ...(note !== undefined ? { note } : {}),
      }
    }
    case 'design-open': {
      const studio = typeof input.studio === 'string' && SAFE_ID.test(input.studio) ? input.studio : null
      if (!studio) return null
      let req: number | undefined
      if (input.req !== undefined) {
        if (typeof input.req !== 'number' || !Number.isInteger(input.req) || input.req <= 0) return null
        req = input.req
      }
      return {
        kind: 'design-open',
        ...target,
        studio,
        ...(req !== undefined ? { req } : {}),
      }
    }
    default:
      return null
  }
}

export function validateBacklotDocQuery(input: unknown): BacklotDocQuery | null {
  if (!isObject(input)) return null
  const machine = input.machine === undefined ? '' : input.machine
  const target = parseTarget({ machine, ...(input.session !== undefined ? { session: input.session } : {}) })
  if (!target) return null
  const studio = typeof input.studio === 'string' && SAFE_ID.test(input.studio) ? input.studio : null
  const file = typeof input.file === 'string' && BACKLOT_DESIGN_DOC_RE.test(input.file) ? input.file : null
  return studio && file ? { ...target, studio, file } : null
}

// The argv of the `backlot` command, in the order its CLI reads it.
export function buildBacklotCommand(action: BacklotAction): string[] {
  switch (action.kind) {
    case 'approve': return ['approve', '--studio', action.studio, '--person', action.person, '--decision', action.decision]
    case 'tell': return ['tell', '--studio', action.studio, action.role, '--text', action.text, '--as', 'user']
    case 'tell-hollywood': return ['tell', 'hollywood', '--text', action.text]
    case 'attention-clear': return ['attention', 'clear', '--studio', action.studio, String(action.seq)]
    case 'card-apply': return ['card', 'apply', action.cardId]
    case 'card-cancel': return ['card', 'cancel', action.cardId]
    case 'stage-start': return ['stage', 'start']
    case 'design-sign': return [
      'design', 'sign', '--studio', action.studio,
      ...(action.skip ? ['--skip', ...(action.reason ? ['--reason', action.reason] : [])] : []),
      ...(action.note ? ['--note', action.note] : []),
      '--as', 'user',
    ]
    case 'design-open': return [
      'design', 'open', '--studio', action.studio,
      ...(action.req !== undefined ? ['--req', String(action.req)] : []),
      '--as', 'user',
    ]
  }
}

export function buildBacklotReportCommand(studio: string, file: string): string[] {
  return ['report', 'show', '--studio', studio, '--file', file]
}

// ---------------------------------------------------------------------------
// Backlot 0.6.28 wire schemas: backlot-catalog/1, backlot-req/1, backlot-res/1
// ---------------------------------------------------------------------------

export const BACKLOT_WIRE_VERSION = '0.6.28'
export const BACKLOT_REQ_QUEUE_MAX = 32
export const BACKLOT_REQ_EXPIRY_MS = 60_000
export const BACKLOT_REQ_ACK_TIMEOUT_MS = 15_000
export const BACKLOT_REQ_CAS_RETRIES = 3
export const BACKLOT_RES_ACKS_MAX = 64
export const BACKLOT_RES_RESULT_MAX_BYTES = 64 * 1024

export interface BacklotRunnerInfo {
  runner: string
  status: string
  version?: string | null
  path?: string | null
  needs_path: boolean
  models: string[]
  efforts: string[]
}

export interface BacklotHollywoodCfg {
  configured: boolean
  runner?: string | null
  model?: string | null
  effort?: string | null
  endpoint?: string | null
  key_hint?: string | null
}

export interface BacklotDefaultCast {
  producer?: Record<string, unknown>
  director?: Record<string, unknown>
  writer?: Record<string, unknown>
  candidates?: Array<Record<string, unknown>>
  limits?: Record<string, number>
}

export interface BacklotArchivedStudio {
  name: string
  stamp: string
  studio: string
  repo?: string | null
  requirement?: string | null
  last_ms: number
}

export interface BacklotCatalog {
  schema: 'backlot-catalog/1'
  server_id: string
  ts_ms: number
  runners: BacklotRunnerInfo[]
  hollywood_cfg: BacklotHollywoodCfg | null
  default_cast: BacklotDefaultCast | null
  archived: BacklotArchivedStudio[]
  home: string
}

export type BacklotReadView =
  | { of: 'hollywood-show', seq: number }
  | { of: 'report-show', studio: string, file: string }
  | { of: 'msg-show', studio: string, seq: number, json?: boolean }
  | { of: 'status', studio: string, json?: boolean, full?: boolean }
  | { of: 'records', studio: string, json?: boolean, kind?: string }

export type BacklotCardRef = string | number

export type BacklotReqAction =
  | { kind: 'tell', studio: string, role: string, text: string }
  | { kind: 'tell-hollywood', text: string, answers?: number[] }
  | { kind: 'card-apply', id: BacklotCardRef }
  | { kind: 'card-cancel', id: BacklotCardRef, reason?: string }
  | { kind: 'card-show', id: BacklotCardRef }
  | { kind: 'attention-clear', studio: string, target?: string, seq?: number }
  | { kind: 'recast', studio: string, person: string, runner: string, model: string, effort?: string, permission_profile?: string, reason?: string }
  | { kind: 'restart', studio?: string, person: string, fresh?: boolean, reason?: string }
  | { kind: 'close', studio: string, person: string }
  | { kind: 'reopen', studio: string, person: string }
  | { kind: 'task-priority', studio: string, task: string, level: 'low' | 'normal' | 'high' }
  | { kind: 'task-pause', studio: string, task: string, reason?: string }
  | { kind: 'task-resume', studio: string, task: string, reason?: string }
  | { kind: 'task-abandon', studio: string, task: string, reason?: string }
  | { kind: 'hollywood-setup', runner: string, model: string, effort?: string, key?: string, default_cast?: Record<string, unknown>, force_offline?: boolean }
  | { kind: 'hollywood-switch', runner: string, model: string, effort?: string, timeout_s?: number, force?: boolean }
  | { kind: 'hollywood-switch-cancel' }
  | { kind: 'hollywood-switch-status' }
  | { kind: 'design-sign', studio: string, skip?: boolean, reason?: string, note?: string, no_checks?: boolean }
  | { kind: 'design-start-round', studio: string }
  | { kind: 'studio-new', id: string, title: string, repo: string, cast: string, mode?: string, init?: string | boolean, no_git?: boolean, ask?: string, dry_run?: boolean }
  | { kind: 'studio-finish', studio: string, reason?: string, force?: boolean }
  | { kind: 'studio-prune', studio?: string, all_finished?: boolean, dry_run?: boolean, force?: boolean }
  | { kind: 'studio-delete', studio?: string, dry_run?: boolean, force?: boolean }
  | { kind: 'studio-restore', archived: string, name?: string, dry_run?: boolean }
  | { kind: 'repos', from?: string, all?: boolean }
  | { kind: 'runners' }
  | { kind: 'version' }
  | { kind: 'skill.install', agents?: string[], force?: boolean }
  | { kind: 'skill.uninstall', agents?: string[] }
  | { kind: 'read', view: BacklotReadView, offset?: number }

export const BACKLOT_REQ_ACTION_KINDS = [
  'tell',
  'tell-hollywood',
  'card-apply',
  'card-cancel',
  'card-show',
  'attention-clear',
  'recast',
  'restart',
  'close',
  'reopen',
  'task-priority',
  'task-pause',
  'task-resume',
  'task-abandon',
  'hollywood-setup',
  'hollywood-switch',
  'hollywood-switch-cancel',
  'hollywood-switch-status',
  'design-sign',
  'design-start-round',
  'studio-new',
  'studio-finish',
  'studio-prune',
  'studio-delete',
  'studio-restore',
  'repos',
  'runners',
  'version',
  'skill.install',
  'skill.uninstall',
  'read',
] as const satisfies ReadonlyArray<BacklotReqAction['kind']>

export interface BacklotReqItem {
  req_id: string
  ts_ms: number
  action: BacklotReqAction
  confirm_token: string | null
  as?: 'user'
}

export interface BacklotReqDoc {
  schema: 'backlot-req/1'
  queue: BacklotReqItem[]
}

export interface BacklotResAck {
  req_id: string
  ts_ms: number
  ok: boolean
  result?: unknown
  error?: string
}

export interface BacklotResDoc {
  schema: 'backlot-res/1'
  acks: BacklotResAck[]
}

const SAFE_REQ_ID = /^[a-zA-Z0-9._:-]{1,64}$/
const MAX_REQ_BODY = 16 * 1024
const FORBIDDEN_REQ_KINDS = new Set([
  'approve', 'permission', 'dialog', 'answer', 'prompt', 'prompt-answer',
  'role-approval', 'exec', 'shell', 'run', 'terminal', 'terminal-send', 'outward',
])

const safeId = (v: unknown): string | null => (typeof v === 'string' && SAFE_ID.test(v) ? v : null)
const safeStr = (v: unknown, max = MAX_REQ_BODY): string | null => {
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  return trimmed && trimmed.length <= max && !trimmed.includes('\0') ? trimmed : null
}
const optSafeId = (v: unknown): { ok: true, value?: string } | { ok: false } => {
  if (v === undefined) return { ok: true }
  const id = safeId(v)
  return id ? { ok: true, value: id } : { ok: false }
}
const optBool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

const safeCardRef = (v: unknown): BacklotCardRef | null => {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null
  return typeof v === 'string' && /^c?\d+$/.test(v) ? v : null
}
const nonNegInt = (v: unknown): number | null => {
  const n = optNum(v)
  return n !== null && Number.isInteger(n) && n >= 0 ? n : null
}
const optIntArray = (v: unknown): number[] | undefined | null => {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) return null
  const out: number[] = []
  for (const item of v) {
    const n = nonNegInt(item)
    if (n === null) return null
    out.push(n)
  }
  return out
}
const optAgentList = (v: unknown): string[] | undefined | null => {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) return null
  const out: string[] = []
  for (const item of v) {
    const id = safeId(item)
    if (!id) return null
    out.push(id)
  }
  return out
}

function validateReadView(raw: unknown): BacklotReadView | null {
  if (!isObject(raw) || typeof raw.of !== 'string') return null
  switch (raw.of) {
    case 'hollywood-show': {
      const seq = nonNegInt(raw.seq)
      return seq !== null ? { of: 'hollywood-show', seq } : null
    }
    case 'report-show': {
      const studio = safeId(raw.studio)
      const file = safeStr(raw.file, 256)
      if (!studio || !file || file.includes('..')) return null
      return { of: 'report-show', studio, file }
    }
    case 'msg-show': {
      const studio = safeId(raw.studio)
      const seq = nonNegInt(raw.seq)
      if (!studio || seq === null) return null
      return {
        of: 'msg-show',
        studio,
        seq,
        ...(typeof raw.json === 'boolean' ? { json: raw.json } : {}),
      }
    }
    case 'status': {
      const studio = safeId(raw.studio)
      if (!studio) return null
      return {
        of: 'status',
        studio,
        ...(typeof raw.json === 'boolean' ? { json: raw.json } : {}),
        ...(typeof raw.full === 'boolean' ? { full: raw.full } : {}),
      }
    }
    case 'records': {
      const studio = safeId(raw.studio)
      const recKind = raw.kind === undefined ? undefined : (safeId(raw.kind) ?? null)
      if (!studio || recKind === null) return null
      return {
        of: 'records',
        studio,
        ...(typeof raw.json === 'boolean' ? { json: raw.json } : {}),
        ...(recKind ? { kind: recKind } : {}),
      }
    }
    default:
      return null
  }
}

export type BacklotReqActionValidation =
  | { ok: true, action: BacklotReqAction }
  | { ok: false, error: string }

// Validates an untrusted action payload against the 0.6.28 backlot-req/1 surface.
// Explicitly refuses permission approval verbs and removed 0.6.28 action names.
export function validateBacklotReqAction(raw: unknown): BacklotReqActionValidation {
  if (!isObject(raw) || typeof raw.kind !== 'string') {
    return { ok: false, error: 'Missing request action kind' }
  }
  const kind = raw.kind
  if (FORBIDDEN_REQ_KINDS.has(kind)) {
    return { ok: false, error: 'not available through the server yet' }
  }
  if (kind === 'hollywood-show') {
    return { ok: false, error: 'Use read view "hollywood-show" instead of "hollywood-show"' }
  }
  if (kind === 'server-stop') {
    return { ok: false, error: 'Action "server-stop" was removed in 0.6.28' }
  }
  if (kind === 'design-open') {
    return { ok: false, error: 'Use "design-start-round" instead of "design-open"' }
  }

  switch (kind) {
    case 'tell': {
      const studio = safeId(raw.studio)
      const role = safeId(raw.role)
      const text = safeStr(raw.text, MAX_TEXT)
      if (!studio || !role || !text) return { ok: false, error: 'Invalid tell payload' }
      return { ok: true, action: { kind, studio, role, text } }
    }
    case 'tell-hollywood': {
      const text = safeStr(raw.text, MAX_TEXT)
      const answers = optIntArray(raw.answers)
      if (!text || answers === null) return { ok: false, error: 'Invalid tell-hollywood payload' }
      return { ok: true, action: { kind, text, ...(answers ? { answers } : {}) } }
    }
    case 'card-apply':
    case 'card-show': {
      const id = safeCardRef(raw.id)
      return id !== null ? { ok: true, action: { kind, id } } : { ok: false, error: `Invalid ${kind} id` }
    }
    case 'card-cancel': {
      const id = safeCardRef(raw.id)
      const reason = raw.reason === undefined ? undefined : (safeStr(raw.reason, MAX_TEXT) ?? null)
      if (id === null || reason === null) return { ok: false, error: 'Invalid card-cancel payload' }
      return { ok: true, action: { kind, id, ...(reason ? { reason } : {}) } }
    }
    case 'attention-clear': {
      const studio = safeId(raw.studio)
      const target = raw.target === undefined ? undefined : (safeStr(raw.target, 128) ?? null)
      const seq = raw.seq === undefined ? undefined : nonNegInt(raw.seq)
      if (!studio || target === null || seq === null || (!target && seq === undefined)) {
        return { ok: false, error: 'Invalid attention-clear payload' }
      }
      return {
        ok: true,
        action: {
          kind,
          studio,
          ...(target ? { target } : {}),
          ...(seq !== undefined ? { seq } : {}),
        },
      }
    }
    case 'recast': {
      const studio = safeId(raw.studio)
      const person = safeId(raw.person)
      const runner = safeId(raw.runner)
      const model = safeStr(raw.model, 128)
      const effort = raw.effort === undefined ? undefined : (safeId(raw.effort) ?? null)
      const permProfile = raw.permission_profile === undefined ? undefined : (safeId(raw.permission_profile) ?? null)
      const reason = raw.reason === undefined ? undefined : (safeStr(raw.reason, MAX_TEXT) ?? null)
      if (!studio || !person || !runner || !model || effort === null || permProfile === null || reason === null) {
        return { ok: false, error: 'Invalid recast payload' }
      }
      return {
        ok: true,
        action: {
          kind,
          studio,
          person,
          runner,
          model,
          ...(effort ? { effort } : {}),
          ...(permProfile ? { permission_profile: permProfile } : {}),
          ...(reason ? { reason } : {}),
        },
      }
    }
    case 'restart': {
      const studio = optSafeId(raw.studio)
      const person = safeId(raw.person)
      const reason = raw.reason === undefined ? undefined : (safeStr(raw.reason, MAX_TEXT) ?? null)
      if (!studio.ok || !person || reason === null || (!studio.value && person !== 'hollywood')) {
        return { ok: false, error: 'Invalid restart payload' }
      }
      return {
        ok: true,
        action: {
          kind,
          ...(studio.value ? { studio: studio.value } : {}),
          person,
          ...(typeof raw.fresh === 'boolean' ? { fresh: raw.fresh } : {}),
          ...(reason ? { reason } : {}),
        },
      }
    }
    case 'close':
    case 'reopen': {
      const studio = safeId(raw.studio)
      const person = safeId(raw.person)
      return studio && person ? { ok: true, action: { kind, studio, person } } : { ok: false, error: `Invalid ${kind} payload` }
    }
    case 'task-priority': {
      const studio = safeId(raw.studio)
      const task = safeId(raw.task)
      const level = raw.level === 'low' || raw.level === 'normal' || raw.level === 'high' ? raw.level : null
      return studio && task && level
        ? { ok: true, action: { kind, studio, task, level } }
        : { ok: false, error: 'Invalid task-priority payload' }
    }
    case 'task-pause':
    case 'task-resume':
    case 'task-abandon': {
      const studio = safeId(raw.studio)
      const task = safeId(raw.task)
      const reason = raw.reason === undefined ? undefined : (safeStr(raw.reason, MAX_TEXT) ?? null)
      if (!studio || !task || reason === null) return { ok: false, error: `Invalid ${kind} payload` }
      return { ok: true, action: { kind, studio, task, ...(reason ? { reason } : {}) } }
    }
    case 'hollywood-setup': {
      const runner = safeId(raw.runner)
      const model = safeStr(raw.model, 128)
      const effort = raw.effort === undefined ? undefined : (safeId(raw.effort) ?? null)
      const key = raw.key === undefined ? undefined : (typeof raw.key === 'string' && !raw.key.includes('\0') ? raw.key : null)
      const defaultCast = raw.default_cast === undefined ? undefined : (isObject(raw.default_cast) ? raw.default_cast : null)
      if (!runner || !model || effort === null || key === null || defaultCast === null) {
        return { ok: false, error: 'Invalid hollywood-setup payload' }
      }
      return {
        ok: true,
        action: {
          kind,
          runner,
          model,
          ...(effort ? { effort } : {}),
          ...(key !== undefined ? { key } : {}),
          ...(defaultCast ? { default_cast: defaultCast } : {}),
          ...(typeof raw.force_offline === 'boolean' ? { force_offline: raw.force_offline } : {}),
        },
      }
    }
    case 'hollywood-switch': {
      const runner = safeId(raw.runner)
      const model = safeStr(raw.model, 128)
      const effort = raw.effort === undefined ? undefined : (safeId(raw.effort) ?? null)
      const timeoutS = raw.timeout_s === undefined ? undefined : nonNegInt(raw.timeout_s)
      if (!runner || !model || effort === null || timeoutS === null) {
        return { ok: false, error: 'Invalid hollywood-switch payload' }
      }
      return {
        ok: true,
        action: {
          kind,
          runner,
          model,
          ...(effort ? { effort } : {}),
          ...(timeoutS !== undefined ? { timeout_s: timeoutS } : {}),
          ...(typeof raw.force === 'boolean' ? { force: raw.force } : {}),
        },
      }
    }
    case 'hollywood-switch-cancel':
    case 'hollywood-switch-status':
    case 'runners':
    case 'version':
      return { ok: true, action: { kind } }
    case 'design-sign': {
      const studio = safeId(raw.studio)
      const reason = raw.reason === undefined ? undefined : (safeStr(raw.reason, MAX_TEXT) ?? null)
      const note = raw.note === undefined ? undefined : (safeStr(raw.note, MAX_TEXT) ?? null)
      if (!studio || reason === null || note === null) return { ok: false, error: 'Invalid design-sign payload' }
      return {
        ok: true,
        action: {
          kind,
          studio,
          ...(typeof raw.skip === 'boolean' ? { skip: raw.skip } : {}),
          ...(reason ? { reason } : {}),
          ...(note ? { note } : {}),
          ...(typeof raw.no_checks === 'boolean' ? { no_checks: raw.no_checks } : {}),
        },
      }
    }
    case 'design-start-round': {
      const studio = safeId(raw.studio)
      return studio ? { ok: true, action: { kind, studio } } : { ok: false, error: 'Invalid design-start-round studio' }
    }
    case 'studio-new': {
      const id = safeId(raw.id)
      const title = safeStr(raw.title, 256)
      const repo = safeStr(raw.repo, 512)
      const cast = safeStr(raw.cast, MAX_REQ_BODY)
      const mode = raw.mode === undefined ? undefined : (safeId(raw.mode) ?? null)
      const init = raw.init === undefined
        ? undefined
        : (typeof raw.init === 'boolean' ? raw.init : (safeStr(raw.init, MAX_REQ_BODY) ?? null))
      const ask = raw.ask === undefined ? undefined : (safeStr(raw.ask, MAX_REQ_BODY) ?? null)
      if (!id || !title || !repo || !cast || mode === null || init === null || ask === null) {
        return { ok: false, error: 'Invalid studio-new payload' }
      }
      return {
        ok: true,
        action: {
          kind,
          id,
          title,
          repo,
          cast,
          ...(mode ? { mode } : {}),
          ...(init !== undefined ? { init } : {}),
          ...(typeof raw.no_git === 'boolean' ? { no_git: raw.no_git } : {}),
          ...(ask ? { ask } : {}),
          ...(typeof raw.dry_run === 'boolean' ? { dry_run: raw.dry_run } : {}),
        },
      }
    }
    case 'studio-finish': {
      const studio = safeId(raw.studio)
      const reason = raw.reason === undefined ? undefined : (safeStr(raw.reason, MAX_TEXT) ?? null)
      if (!studio || reason === null) return { ok: false, error: 'Invalid studio-finish payload' }
      return {
        ok: true,
        action: {
          kind,
          studio,
          ...(reason ? { reason } : {}),
          ...(typeof raw.force === 'boolean' ? { force: raw.force } : {}),
        },
      }
    }
    case 'studio-prune': {
      const studio = optSafeId(raw.studio)
      const allFinished = optBool(raw.all_finished)
      if (!studio.ok || (!studio.value && !allFinished)) {
        return { ok: false, error: 'studio-prune requires studio or all_finished' }
      }
      return {
        ok: true,
        action: {
          kind,
          ...(studio.value ? { studio: studio.value } : {}),
          ...(allFinished !== undefined ? { all_finished: allFinished } : {}),
          ...(typeof raw.dry_run === 'boolean' ? { dry_run: raw.dry_run } : {}),
          ...(typeof raw.force === 'boolean' ? { force: raw.force } : {}),
        },
      }
    }
    case 'studio-delete': {
      const studio = optSafeId(raw.studio)
      if (!studio.ok) return { ok: false, error: 'Invalid studio-delete studio' }
      return {
        ok: true,
        action: {
          kind,
          ...(studio.value ? { studio: studio.value } : {}),
          ...(typeof raw.dry_run === 'boolean' ? { dry_run: raw.dry_run } : {}),
          ...(typeof raw.force === 'boolean' ? { force: raw.force } : {}),
        },
      }
    }
    case 'studio-restore': {
      const archived = safeId(raw.archived)
      const name = optSafeId(raw.name)
      if (!archived || !name.ok) return { ok: false, error: 'Invalid studio-restore payload' }
      return {
        ok: true,
        action: {
          kind,
          archived,
          ...(name.value ? { name: name.value } : {}),
          ...(typeof raw.dry_run === 'boolean' ? { dry_run: raw.dry_run } : {}),
        },
      }
    }
    case 'repos': {
      const from = raw.from === undefined ? undefined : (safeStr(raw.from, 512) ?? null)
      if (from === null) return { ok: false, error: 'Invalid repos path' }
      return {
        ok: true,
        action: {
          kind,
          ...(from ? { from } : {}),
          ...(typeof raw.all === 'boolean' ? { all: raw.all } : {}),
        },
      }
    }
    case 'skill.install': {
      const agents = optAgentList(raw.agents)
      if (agents === null) return { ok: false, error: 'Invalid skill.install agents' }
      return {
        ok: true,
        action: {
          kind,
          ...(agents ? { agents } : {}),
          ...(typeof raw.force === 'boolean' ? { force: raw.force } : {}),
        },
      }
    }
    case 'skill.uninstall': {
      const agents = optAgentList(raw.agents)
      if (agents === null) return { ok: false, error: 'Invalid skill.uninstall agents' }
      return {
        ok: true,
        action: {
          kind,
          ...(agents ? { agents } : {}),
        },
      }
    }
    case 'read': {
      const view = validateReadView(raw.view)
      const offset = raw.offset === undefined ? undefined : optNum(raw.offset)
      if (!view || (offset !== undefined && (offset === null || !Number.isInteger(offset) || offset < 0))) {
        return { ok: false, error: 'Invalid read request' }
      }
      return { ok: true, action: { kind, view, ...(offset != null ? { offset } : {}) } }
    }
    default:
      return { ok: false, error: `Unsupported action kind "${kind}"` }
  }
}

export function parseBacklotCatDoc(raw: unknown): BacklotCatalog | null {
  if (!isObject(raw) || raw.schema !== 'backlot-catalog/1') return null
  const runners = Array.isArray(raw.runners)
    ? raw.runners.map((r): BacklotRunnerInfo | null => {
      if (!isObject(r) || !str(r.runner)) return null
      return {
        runner: str(r.runner),
        status: str(r.status) || 'unknown',
        version: optStr(r.version),
        path: optStr(r.path),
        needs_path: bool(r.needs_path),
        models: Array.isArray(r.models) ? r.models.map(str).filter(Boolean) : [],
        efforts: Array.isArray(r.efforts) ? r.efforts.map(str).filter(Boolean) : [],
      }
    }).filter((r): r is BacklotRunnerInfo => r !== null)
    : []
  const hCfg = isObject(raw.hollywood_cfg)
    ? {
      configured: bool(raw.hollywood_cfg.configured),
      runner: optStr(raw.hollywood_cfg.runner),
      model: optStr(raw.hollywood_cfg.model),
      effort: optStr(raw.hollywood_cfg.effort),
      endpoint: optStr(raw.hollywood_cfg.endpoint),
      key_hint: optStr(raw.hollywood_cfg.key_hint),
    }
    : null
  const dcRaw = isObject(raw.default_cast) ? raw.default_cast : null
  const defaultCast: BacklotDefaultCast | null = dcRaw
    ? {
      ...(isObject(dcRaw.producer) ? { producer: dcRaw.producer } : {}),
      ...(isObject(dcRaw.director) ? { director: dcRaw.director } : {}),
      ...(isObject(dcRaw.writer) ? { writer: dcRaw.writer } : {}),
      ...(Array.isArray(dcRaw.candidates) ? { candidates: dcRaw.candidates.filter(isObject) } : {}),
      ...(isObject(dcRaw.limits)
        ? {
          limits: Object.fromEntries(
            Object.entries(dcRaw.limits).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])),
          ),
        }
        : {}),
    }
    : null
  const archived = Array.isArray(raw.archived)
    ? raw.archived.map((a): BacklotArchivedStudio | null => {
      if (!isObject(a) || !str(a.name)) return null
      return {
        name: str(a.name),
        stamp: str(a.stamp),
        studio: str(a.studio),
        repo: optStr(a.repo),
        requirement: optStr(a.requirement),
        last_ms: num(a.last_ms),
      }
    }).filter((a): a is BacklotArchivedStudio => a !== null)
    : []
  return {
    schema: 'backlot-catalog/1',
    server_id: str(raw.server_id),
    ts_ms: num(raw.ts_ms),
    runners,
    hollywood_cfg: hCfg,
    default_cast: defaultCast,
    archived,
    home: str(raw.home),
  }
}

export function parseBacklotReqDoc(raw: unknown): BacklotReqDoc | null {
  if (!isObject(raw) || raw.schema !== 'backlot-req/1') return null
  const queue = Array.isArray(raw.queue)
    ? raw.queue.map((item): BacklotReqItem | null => {
      if (!isObject(item)) return null
      const reqId = typeof item.req_id === 'string' && SAFE_REQ_ID.test(item.req_id) ? item.req_id : null
      const tsMs = optNum(item.ts_ms)
      if (!reqId || tsMs == null) return null
      if (item.as !== undefined && item.as !== 'user') return null
      const actionRes = validateBacklotReqAction(item.action)
      if (!actionRes.ok) return null
      const confirmToken = item.confirm_token === null || item.confirm_token === undefined
        ? null
        : (typeof item.confirm_token === 'string' ? item.confirm_token : null)
      return {
        req_id: reqId,
        ts_ms: tsMs,
        action: actionRes.action,
        confirm_token: confirmToken,
        ...(item.as === 'user' ? { as: 'user' as const } : {}),
      }
    }).filter((x): x is BacklotReqItem => x !== null)
    : []
  return { schema: 'backlot-req/1', queue }
}

export function parseBacklotResDoc(raw: unknown): BacklotResDoc | null {
  if (!isObject(raw) || raw.schema !== 'backlot-res/1') return null
  const acks = Array.isArray(raw.acks)
    ? raw.acks.map((ack): BacklotResAck | null => {
      if (!isObject(ack)) return null
      const reqId = typeof ack.req_id === 'string' && SAFE_REQ_ID.test(ack.req_id) ? ack.req_id : null
      const tsMs = optNum(ack.ts_ms)
      if (!reqId || tsMs == null || typeof ack.ok !== 'boolean') return null
      return {
        req_id: reqId,
        ts_ms: tsMs,
        ok: ack.ok,
        ...(ack.result !== undefined ? { result: ack.result } : {}),
        ...(typeof ack.error === 'string' ? { error: ack.error } : {}),
      }
    }).filter((x): x is BacklotResAck => x !== null).slice(0, BACKLOT_RES_ACKS_MAX)
    : []
  return { schema: 'backlot-res/1', acks }
}

// Pure helpers for Backlot cast TOML building, slugging, dry-run formatting, and dirty-worktree gating.
import type { BacklotArchivedStudio, BacklotDefaultCast, BacklotRunnerInfo } from '#shared/backlot'

export interface CastRolePick {
  runner: string
  model: string
  effort: string
}

export type CandidatePermissionProfile = 'worktree' | 'standard' | 'readonly'

export interface CastDraft {
  producer: CastRolePick
  director: CastRolePick
  writer: CastRolePick
  candidateName: string
  candidate: CastRolePick
  permissionProfile: CandidatePermissionProfile
  rolePermissions?: {
    producer: CandidatePermissionProfile
    director: CandidatePermissionProfile
    writer: CandidatePermissionProfile
  }
  maxActors: number
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function normalizePermissionProfile(v: unknown, fallback: CandidatePermissionProfile): CandidatePermissionProfile {
  const s = asStr(v)
  return s === 'standard' || s === 'readonly' || s === 'worktree' ? s : fallback
}

function tomlStr(v: string): string {
  return JSON.stringify(v)
}

const READY_RUNNER_STATUSES = new Set(['found', 'ready', 'available', 'ok'])

export function pickRoleDefaults(
  raw: Record<string, unknown> | undefined,
  runners: BacklotRunnerInfo[],
  fallback?: CastRolePick,
): CastRolePick {
  const ready = runners.find(r => !r.needs_path && READY_RUNNER_STATUSES.has(r.status))
    ?? runners.find(r => !r.needs_path)
    ?? runners[0]
  const runner = asStr(raw?.runner) || fallback?.runner || ready?.runner || 'claude'
  const info = runners.find(r => r.runner === runner) ?? ready
  const rawModel = asStr(raw?.model)
  const model = rawModel || fallback?.model || info?.models[0] || ''
  const rawEffort = asStr(raw?.effort)
  const effort = rawEffort || (info?.efforts.length ? (fallback?.effort && info.efforts.includes(fallback.effort) ? fallback.effort : info.efforts[0]!) : '')
  return { runner, model, effort }
}

export function createCastDraft(defaultCast: BacklotDefaultCast | null | undefined, runners: BacklotRunnerInfo[]): CastDraft {
  const producer = pickRoleDefaults(defaultCast?.producer, runners)
  const director = pickRoleDefaults(defaultCast?.director, runners, producer)
  const writer = pickRoleDefaults(defaultCast?.writer, runners, producer)
  const firstCandidate = Array.isArray(defaultCast?.candidates) ? defaultCast.candidates[0] : undefined
  const candidateName = asStr(firstCandidate?.name) || 'actor-a'
  const candidate = pickRoleDefaults(firstCandidate, runners, producer)
  const permissionProfile = normalizePermissionProfile(firstCandidate?.permission_profile, 'worktree')
  const rolePermissions = {
    producer: normalizePermissionProfile(defaultCast?.producer?.permission_profile, 'standard'),
    director: normalizePermissionProfile(defaultCast?.director?.permission_profile, 'standard'),
    writer: normalizePermissionProfile(defaultCast?.writer?.permission_profile, 'standard'),
  }
  const rawMax = defaultCast?.max_actors ?? defaultCast?.limits?.max_actors
  const maxActors = typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : 4
  return { producer, director, writer, candidateName, candidate, permissionProfile, rolePermissions, maxActors }
}

function renderRoleSection(header: string, pick: CastRolePick, permissionProfile: CandidatePermissionProfile = 'standard'): string {
  const lines = [`[${header}]`, `runner = ${tomlStr(pick.runner)}`]
  if (pick.model.trim()) lines.push(`model = ${tomlStr(pick.model.trim())}`)
  if (pick.effort.trim()) lines.push(`effort = ${tomlStr(pick.effort.trim())}`)
  lines.push(`permission_profile = ${tomlStr(permissionProfile)}`)
  return lines.join('\n')
}

export function renderCastToml(draft: CastDraft, defaultCast?: BacklotDefaultCast | null): string {
  const rolePerms = draft.rolePermissions
  const producerPerm = rolePerms?.producer ?? normalizePermissionProfile(defaultCast?.producer?.permission_profile, 'standard')
  const directorPerm = rolePerms?.director ?? normalizePermissionProfile(defaultCast?.director?.permission_profile, 'standard')
  const writerPerm = rolePerms?.writer ?? normalizePermissionProfile(defaultCast?.writer?.permission_profile, 'standard')
  const maxActors = Math.max(1, Math.floor(draft.maxActors || 4))
  const sections = [
    renderRoleSection('producer', draft.producer, producerPerm),
    renderRoleSection('director', draft.director, directorPerm),
    renderRoleSection('writer', draft.writer, writerPerm),
    [
      '[[candidates]]',
      `name = ${tomlStr(draft.candidateName.trim() || 'actor-a')}`,
      `runner = ${tomlStr(draft.candidate.runner)}`,
      ...(draft.candidate.model.trim() ? [`model = ${tomlStr(draft.candidate.model.trim())}`] : []),
      ...(draft.candidate.effort.trim() ? [`effort = ${tomlStr(draft.candidate.effort.trim())}`] : []),
      `permission_profile = ${tomlStr(draft.permissionProfile)}`,
    ].join('\n'),
  ]

  const extraLimits: string[] = []
  if (defaultCast?.limits) {
    for (const [key, val] of Object.entries(defaultCast.limits)) {
      if (key === 'max_actors' || typeof val !== 'number' || !Number.isFinite(val)) continue
      extraLimits.push(`${key} = ${Math.floor(val)}`)
    }
  }
  if (extraLimits.length) sections.push(['[limits]', ...extraLimits].join('\n'))
  return `max_actors = ${maxActors}\n\n${sections.join('\n\n')}\n`
}

export function slugifyStudioId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export function titleFromSlug(name: string): string {
  const words = name.trim().split(/[-_.\s]+/).filter(Boolean)
  return words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || name.trim()
}

export function parentDirPath(path: string): string | null {
  const clean = path.trim().replace(/\/+$/, '')
  if (!clean || clean === '/') return null
  const idx = clean.lastIndexOf('/')
  if (idx <= 0) return idx === 0 ? '/' : null
  return clean.slice(0, idx)
}

export function extractDryRunReportLines(result: Record<string, unknown> | null | undefined): string[] {
  if (!result || typeof result !== 'object') return []
  const lines: string[] = []
  const report = (result.report && typeof result.report === 'object' ? result.report : result) as Record<string, unknown>

  if (typeof report.studio === 'string') lines.push(`studio: ${report.studio}`)
  if (typeof report.archived === 'string') lines.push(`archived: ${report.archived}`)
  if (typeof report.repo === 'string') lines.push(`repo: ${report.repo}`)
  if (report.renamed === true) lines.push('renamed: true (confirm token required)')
  if (Array.isArray(report.dirty_worktrees) && report.dirty_worktrees.length) {
    lines.push(`dirty worktrees: ${report.dirty_worktrees.map(String).join(', ')}`)
  }
  if (Array.isArray(report.worktree_notes)) {
    for (const note of report.worktree_notes) {
      if (typeof note === 'string' && note.trim()) lines.push(note.trim())
    }
  }
  if (Array.isArray(report.steps)) {
    for (const step of report.steps) {
      if (typeof step === 'string' && step.trim()) lines.push(step.trim())
      else if (step && typeof step === 'object') lines.push(JSON.stringify(step))
    }
  }
  if (Array.isArray(report.studios)) {
    for (const st of report.studios) {
      if (!st || typeof st !== 'object') continue
      const row = st as Record<string, unknown>
      const name = typeof row.studio === 'string' ? row.studio : 'studio'
      const steps = Array.isArray(row.steps) ? row.steps.map(String).join('; ') : ''
      lines.push(steps ? `${name}: ${steps}` : name)
    }
  }
  if (typeof report.output === 'string' && report.output.trim()) lines.push(report.output.trim())
  return lines
}

export function hasDirtyWorktreeSignal(
  result?: Record<string, unknown> | null,
  errorMsg?: string | null,
): boolean {
  const dirtyRe = /\b(dirty|uncommitted|unmerged)\b|--force|\brequires?\s+force\b/i
  if (errorMsg && dirtyRe.test(errorMsg)) return true
  if (!result || typeof result !== 'object') return false
  const report = (result.report && typeof result.report === 'object' ? result.report : result) as Record<string, unknown>
  if (report.dirty === true || report.has_dirty === true || report.blocked_by_dirty === true) return true
  if (Array.isArray(report.dirty_worktrees) && report.dirty_worktrees.length > 0) return true
  return extractDryRunReportLines(result).some(line => dirtyRe.test(line))
}

export function extractRestoreRenamedFlag(result: Record<string, unknown> | null | undefined): boolean {
  if (!result || typeof result !== 'object') return false
  const obj = result as { renamed?: unknown, confirm_token?: unknown, report?: { renamed?: unknown } }
  if (obj.renamed === true || obj.report?.renamed === true) return true
  return typeof obj.confirm_token === 'string' && obj.confirm_token.trim().length > 0
}

export function extractArchivedRestoreTarget(
  result: Record<string, unknown> | null | undefined,
  studioId: string,
  beforeArchived: BacklotArchivedStudio[],
  afterArchived: BacklotArchivedStudio[],
): string | null {
  if (result && typeof result === 'object') {
    const obj = result as { archived?: unknown, archive_name?: unknown, report?: { archived?: unknown, archive_name?: unknown } }
    for (const val of [obj.archived, obj.archive_name, obj.report?.archived, obj.report?.archive_name]) {
      if (typeof val === 'string' && val.trim()) return val.trim()
    }
  }
  const beforeNames = new Set(beforeArchived.map(a => a.name))
  const added = afterArchived.find(a => !beforeNames.has(a.name) && a.studio === studioId)
  return added ? added.name : null
}

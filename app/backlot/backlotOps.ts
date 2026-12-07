// Role/task state classification and MenuSheet item builders for BacklotStudioSheet.
import type { BacklotReqAction, BacklotRole, BacklotTask } from '../../shared/backlot'
import type { MenuItem } from '../composables/useUi'

export type BacklotTaskPriorityLevel = 'low' | 'normal' | 'high'

export type BacklotStudioOpsState =
  | { kind: 'recast', role: BacklotRole }
  | { kind: 'restart', role: BacklotRole }
  | { kind: 'task-priority', task: BacklotTask }
  | { kind: 'task-pause' | 'task-abandon', task: BacklotTask }

const FIXED_SEATS = new Set(['producer', 'director', 'writer'])
const TERMINAL_TASK_STATUSES = new Set(['accepted', 'partiallyaccepted', 'abandoned', 'done', 'closed'])

export function isStandbyRole(role: BacklotRole): boolean {
  return Boolean(role.standby) || role.state === 'standby'
}

export function isClosedRole(role: BacklotRole): boolean {
  return !isStandbyRole(role) && role.state === 'closed'
}

export function isWaitingRole(role: BacklotRole): boolean {
  return !isStandbyRole(role) && (Boolean(role.waiting) || role.work === 'waiting' || Boolean(role.queue))
}

export function isFixedSeat(role: BacklotRole): boolean {
  return FIXED_SEATS.has(role.role)
}

export function isHeldOrReopenedSeat(role: BacklotRole): boolean {
  if (isFixedSeat(role) || isClosedRole(role) || isStandbyRole(role)) return false
  return Boolean(role.held) || role.state === 'held' || role.state === 'reopened'
}

export function isTerminalTask(task: BacklotTask): boolean {
  return TERMINAL_TASK_STATUSES.has(task.status)
}

export function roleHasMenu(role: BacklotRole, finished: boolean): boolean {
  return isClosedRole(role) || !finished
}

export function taskHasMenu(task: BacklotTask, finished: boolean): boolean {
  return !finished && !isTerminalTask(task)
}

export function normalizePriorityLevel(raw?: string | null): BacklotTaskPriorityLevel {
  if (raw === 'low' || raw === 'high') return raw
  return 'normal'
}

export function standbyNote(role: BacklotRole, t: (s: string) => string): string {
  if (role.doing?.trim()) return role.doing.trim()
  if (role.role === 'writer') return t('Starts when the director plans')
  if (role.role === 'supervisor') return t('Starts when first asked')
  return t('Starts with the studio')
}

export function queueNote(role: BacklotRole): string {
  const q = role.queue
  if (!q) return ''
  if (typeof q === 'string') return q.trim()
  const parts: string[] = []
  if (q.reason?.trim()) parts.push(q.reason.trim())
  if (q.detail?.trim()) parts.push(q.detail.trim())
  if (!parts.length && q.kind?.trim()) parts.push(q.kind.trim())
  return parts.join(' · ')
}

export function buildRoleMenuItems(opts: {
  role: BacklotRole
  locked: boolean
  finished: boolean
  busy: boolean
  t: (s: string) => string
  onRecast: () => void
  onRestart: () => void
  onClose: () => void
  onReopen: () => void
}): MenuItem[] {
  const { role, locked, finished, busy, t } = opts
  const disabled = locked || busy
  if (isClosedRole(role)) {
    return [
      { label: t('Reopen'), icon: 'i-lucide-rotate-ccw', disabled, run: opts.onReopen },
    ]
  }
  if (finished) return []
  if (isStandbyRole(role)) {
    return [
      { label: t('Recast…'), icon: 'i-lucide-sliders-horizontal', disabled, run: opts.onRecast },
    ]
  }
  const items: MenuItem[] = [
    { label: t('Recast…'), icon: 'i-lucide-sliders-horizontal', disabled, run: opts.onRecast },
    { label: t('Restart…'), icon: 'i-lucide-refresh-cw', disabled, run: opts.onRestart },
  ]
  if (isHeldOrReopenedSeat(role)) {
    items.push({ label: t('Close'), icon: 'i-lucide-x', danger: true, disabled, run: opts.onClose })
  }
  return items
}

export function buildTaskMenuItems(opts: {
  task: BacklotTask
  locked: boolean
  finished: boolean
  busy: boolean
  t: (s: string) => string
  onPriority: () => void
  onPause: () => void
  onResume: () => void
  onAbandon: () => void
}): MenuItem[] {
  const { task, locked, finished, busy, t } = opts
  if (finished || isTerminalTask(task)) return []
  const disabled = locked || busy
  const items: MenuItem[] = [
    { label: t('Priority…'), icon: 'i-lucide-arrow-up-down', disabled, run: opts.onPriority },
  ]
  if (task.status === 'paused') {
    items.push({ label: t('Resume'), icon: 'i-lucide-play', disabled, run: opts.onResume })
  }
  else {
    items.push({ label: t('Pause…'), icon: 'i-lucide-pause', disabled, run: opts.onPause })
  }
  items.push({ label: t('Abandon…'), icon: 'i-lucide-ban', danger: true, disabled, run: opts.onAbandon })
  return items
}

export function createStudioOpsActions(ctx: {
  studioId: () => string | null
  locked: () => boolean
  finished: () => boolean
  busy: () => boolean
  t: (s: string) => string
  act: (key: string, action: BacklotReqAction) => Promise<boolean>
  runModal: (key: string, action: BacklotReqAction) => void
  openModal: (next: BacklotStudioOpsState) => void
  openMenu: (items: MenuItem[], title?: string) => void
}) {
  function openRoleMenu(role: BacklotRole) {
    const sid = ctx.studioId()
    if (!sid) return
    const items = buildRoleMenuItems({
      role,
      locked: ctx.locked(),
      finished: ctx.finished(),
      busy: ctx.busy(),
      t: ctx.t,
      onRecast: () => ctx.openModal({ kind: 'recast', role }),
      onRestart: () => ctx.openModal({ kind: 'restart', role }),
      onClose: () => { void ctx.act(`close-${role.role}`, { kind: 'close', studio: sid, person: role.role }) },
      onReopen: () => { void ctx.act(`reopen-${role.role}`, { kind: 'reopen', studio: sid, person: role.role }) },
    })
    if (items.length) ctx.openMenu(items, role.name)
  }

  function openTaskMenu(task: BacklotTask) {
    const sid = ctx.studioId()
    if (!sid) return
    const items = buildTaskMenuItems({
      task,
      locked: ctx.locked(),
      finished: ctx.finished(),
      busy: ctx.busy(),
      t: ctx.t,
      onPriority: () => ctx.openModal({ kind: 'task-priority', task }),
      onPause: () => ctx.openModal({ kind: 'task-pause', task }),
      onResume: () => { void ctx.act(`resume-${task.id}`, { kind: 'task-resume', studio: sid, task: task.id }) },
      onAbandon: () => ctx.openModal({ kind: 'task-abandon', task }),
    })
    if (items.length) ctx.openMenu(items, task.id)
  }

  function submitRecast(input: { person: string, runner: string, model: string, effort?: string, reason?: string }) {
    const sid = ctx.studioId()
    if (sid) ctx.runModal(`recast-${input.person}`, { kind: 'recast', studio: sid, ...input })
  }

  function submitRestart(input: { person: string, fresh: boolean, reason?: string }) {
    const sid = ctx.studioId()
    if (sid) ctx.runModal(`restart-${input.person}`, { kind: 'restart', studio: sid, ...input })
  }

  function submitTaskPriority(input: { task: string, level: BacklotTaskPriorityLevel }) {
    const sid = ctx.studioId()
    if (sid) ctx.runModal(`prio-${input.task}`, { kind: 'task-priority', studio: sid, ...input })
  }

  function submitTaskReason(kind: 'task-pause' | 'task-abandon', input: { task: string, reason: string }) {
    const sid = ctx.studioId()
    if (sid) ctx.runModal(`${kind}-${input.task}`, { kind, studio: sid, ...input })
  }

  return { openRoleMenu, openTaskMenu, submitRecast, submitRestart, submitTaskPriority, submitTaskReason }
}

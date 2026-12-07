// Pure view-model selectors for Backlot header LOT pill, Call Sheet ordering,
// Round-8 Hollywood exchange states, stopped-server detection, and session choice mapping.
import {
  roleVisualState,
  studioAsksCount,
  studioVisualState,
  studioWaitingAttentions,
  waitingDesign,
  type BacklotCard,
  type BacklotCatalog,
  type BacklotDesign,
  type BacklotHollywood,
  type BacklotHollywoodExchangeItem,
  type BacklotOutwardCard,
  type BacklotRole,
  type BacklotStudio,
  type BacklotSummary,
  type BacklotVisualState,
} from '../../shared/backlot'
import { isBacklotDaemonTerminal } from '../../shared/backlotDaemon'
import type { PublicAgent } from '../../shared/clientPlugins'

export const AUTO_SESSION_CHOICE = 'session:__auto__'

export function sessionChoiceFromPref(pref: string | undefined, validKeys: ReadonlySet<string>): string {
  if (pref === undefined) return AUTO_SESSION_CHOICE
  return validKeys.has(pref) ? `session:${pref}` : AUTO_SESSION_CHOICE
}

export function sessionPrefFromChoice(choice: string): string | undefined {
  if (choice === AUTO_SESSION_CHOICE || !choice.startsWith('session:')) return undefined
  return choice.slice(8)
}

export function effectiveSessionFromPref(pref: string | undefined, detected: string | undefined): string | undefined {
  return pref !== undefined ? pref : detected
}

export type LotBucketKey = 'urgent' | 'asks' | 'cards' | 'ready'

const LOT_BUCKETS: ReadonlySet<string> = new Set<LotBucketKey>(['urgent', 'asks', 'cards', 'ready'])

export function normalizeLotBucket(raw: string | null | undefined): LotBucketKey | null {
  if (!raw) return null
  const normalized = raw.trim().toLowerCase()
  return LOT_BUCKETS.has(normalized) ? (normalized as LotBucketKey) : null
}

export interface LotBuckets {
  studiosCount: number
  blockingCount: number
  errorCount: number
  urgentCount: number
  asksCount: number
  cardsCount: number
  readyCount: number
}

export interface StoppedServerInfo {
  command: string
  secondaryCommand: string | null
  sessionName: string
}

export type BacklotWaitingItem =
  | {
      id: string
      bucket: 'urgent'
      kind: 'role-prompt'
      blocking: true
      studio: BacklotStudio
      role: BacklotRole
      title: string
      detail: string | null
    }
  | {
      id: string
      bucket: 'urgent'
      kind: 'hollywood-blocked'
      blocking: true
      title: string
      detail: string | null
    }
  | {
      id: string
      bucket: 'asks'
      kind: 'role-ask'
      blocking: false
      studio: BacklotStudio
      role: BacklotRole
      title: string
    }
  | {
      id: string
      bucket: 'asks'
      kind: 'design'
      blocking: false
      studio: BacklotStudio
      design: BacklotDesign
      title: string
    }
  | {
      id: string
      bucket: 'cards'
      kind: 'card'
      blocking: false
      card: BacklotCard
    }
  | {
      id: string
      bucket: 'cards'
      kind: 'outward-card'
      blocking: false
      studio: BacklotStudio
      card: BacklotOutwardCard
    }
  | {
      id: string
      bucket: 'urgent'
      kind: 'hollywood-error'
      blocking: false
      title: string
    }
  | {
      id: string
      bucket: 'urgent'
      kind: 'studio-error'
      blocking: false
      studio: BacklotStudio
      role: BacklotRole | null
      title: string
    }
  | {
      id: string
      bucket: 'ready'
      kind: 'studio-ready'
      blocking: false
      studio: BacklotStudio
      title: string
    }

export type ExchangeStatusKind = 'sending' | 'working' | 'asks' | 'unanswered' | 'idle'

export interface BacklotExchangeView {
  statusKind: ExchangeStatusKind
  doing: string | null
  allItems: BacklotHollywoodExchangeItem[]
  recentItems: BacklotHollywoodExchangeItem[]
  earlierCount: number
}

export function isHollywoodBlocked(hollywood: BacklotHollywood | null | undefined): boolean {
  if (!hollywood) return false
  return Boolean(hollywood.attention_user) || hollywood.work === 'blocked' || hollywood.state === 'blocked'
}

export function isHollywoodWorking(hollywood: BacklotHollywood | null | undefined): boolean {
  if (!hollywood) return false
  return hollywood.work === 'working' || hollywood.state === 'working'
}

export function isHollywoodUnconfigured(summary: BacklotSummary | null, catalog: BacklotCatalog | null): boolean {
  if (catalog?.hollywood_cfg) return !catalog.hollywood_cfg.configured
  return !summary?.hollywood || summary.hollywood.state === 'off'
}

export function detectStoppedServer(
  agents: readonly PublicAgent[],
  catalog: BacklotCatalog | null,
  sessionName?: string | null,
): StoppedServerInfo | null {
  if (!catalog) return null
  const daemonLive = agents.some(a => isBacklotDaemonTerminal({ name: a.name, labels: a.labels }))
  if (daemonLive) return null
  const cleanSession = (sessionName || '').trim() || 'default'
  const isCustomSession = cleanSession !== 'default'
  const safeArg = /^[A-Za-z0-9._:/-]+$/.test(cleanSession) ? cleanSession : `'${cleanSession.replace(/'/g, "'\\''")}'`
  return {
    command: isCustomSession ? `backlot server start --session ${safeArg}` : 'backlot server start',
    secondaryCommand: 'systemctl --user start backlot-server.service',
    sessionName: cleanSession,
  }
}

export function computeLotBuckets(summary: BacklotSummary | null, stoppedServer: boolean): LotBuckets {
  const studios = summary?.studios ?? []
  const hollywood = summary?.hollywood ?? null
  let blockingCount = 0
  let errorCount = 0
  let asksCount = 0
  let cardsCount = hollywood?.cards?.length ?? 0
  let readyCount = 0

  for (const studio of studios) {
    blockingCount += studioWaitingAttentions(studio).length
    asksCount += studioAsksCount(studio)
    cardsCount += studio.outward_cards?.length ?? 0
    if (studio.error || studio.roles.some(r => Boolean(r.failed?.trim()) && !(r.attention || '').trim())) {
      errorCount += 1
    }
    if (studio.ready_to_finish || studio.state === 'ready') {
      readyCount += 1
    }
  }

  if (isHollywoodBlocked(hollywood)) blockingCount += 1
  if (hollywood?.state === 'error') errorCount += 1
  if (stoppedServer) errorCount += 1

  return {
    studiosCount: studios.length,
    blockingCount,
    errorCount,
    urgentCount: blockingCount + errorCount,
    asksCount,
    cardsCount,
    readyCount,
  }
}

export function lotPillVisualState(buckets: LotBuckets, summary: BacklotSummary | null): BacklotVisualState {
  // Blocked (red) tone ONLY when actual user-blocking prompts exist (`blockingCount > 0`).
  if (buckets.blockingCount > 0) return 'blocked'
  if (isHollywoodWorking(summary?.hollywood) || summary?.studios.some(s => studioVisualState(s) === 'working')) {
    return 'working'
  }
  if (buckets.readyCount > 0) return 'done'
  return 'idle'
}

export function hollywoodVisualState(hollywood: BacklotHollywood | null | undefined, unconfigured: boolean): BacklotVisualState {
  if (unconfigured || !hollywood) return 'inactive'
  if (isHollywoodBlocked(hollywood) || hollywood.state === 'error') return 'blocked'
  if (isHollywoodWorking(hollywood)) return 'working'
  if (hollywood.state === 'done' || hollywood.state === 'finished') return 'done'
  if (hollywood.state === 'off' || hollywood.state === 'lost') return 'inactive'
  return 'idle'
}

export function studioRowVisualState(studio: BacklotStudio): BacklotVisualState {
  return studioVisualState(studio)
}

export function roleRowVisualState(role: BacklotRole): BacklotVisualState {
  return roleVisualState(role)
}

export function buildWaitingItems(summary: BacklotSummary | null): BacklotWaitingItem[] {
  if (!summary) return []
  const hollywood = summary.hollywood ?? null
  const studios = summary.studios ?? []

  // 1. Blocking prompts (`attention_user` sorted first across all studios)
  const blocking: BacklotWaitingItem[] = []
  const rolePrompts: Array<{ studio: BacklotStudio, role: BacklotRole }> = []
  for (const studio of studios) {
    for (const role of studioWaitingAttentions(studio)) {
      rolePrompts.push({ studio, role })
    }
  }
  rolePrompts.sort((a, b) => {
    const userDiff = Number(Boolean(b.role.attention_user)) - Number(Boolean(a.role.attention_user))
    if (userDiff) return userDiff
    return (a.role.attention_seq ?? Number.MAX_SAFE_INTEGER) - (b.role.attention_seq ?? Number.MAX_SAFE_INTEGER)
  })
  for (const { studio, role } of rolePrompts) {
    blocking.push({
      id: `prompt:${studio.id}:${role.name}`,
      bucket: 'urgent',
      kind: 'role-prompt',
      blocking: true,
      studio,
      role,
      title: (role.attention || '').trim(),
      detail: role.attention_detail?.trim() || null,
    })
  }
  if (isHollywoodBlocked(hollywood)) {
    blocking.push({
      id: 'hollywood-blocked',
      bucket: 'urgent',
      kind: 'hollywood-blocked',
      blocking: true,
      title: (hollywood?.doing || hollywood?.headline || '').trim(),
      detail: null,
    })
  }

  // 2. Asks (role questions + waiting design decisions)
  const asks: BacklotWaitingItem[] = []
  for (const studio of studios) {
    for (const role of studio.roles) {
      const q = role.asks?.trim()
      if (!q) continue
      asks.push({
        id: `ask:${studio.id}:${role.name}`,
        bucket: 'asks',
        kind: 'role-ask',
        blocking: false,
        studio,
        role,
        title: q,
      })
    }
    const design = waitingDesign(studio)
    if (design) {
      asks.push({
        id: `design:${studio.id}:v${design.version}:r${design.round}`,
        bucket: 'asks',
        kind: 'design',
        blocking: false,
        studio,
        design,
        title: (design.summary || design.questions[0]?.prompt || design.doc_file || '').trim(),
      })
    }
  }

  // 3. Open cards (Hollywood cards + studio outward cards)
  const cards: BacklotWaitingItem[] = []
  for (const card of hollywood?.cards ?? []) {
    cards.push({ id: `card:${card.id}`, bucket: 'cards', kind: 'card', blocking: false, card })
  }
  for (const studio of studios) {
    for (const card of studio.outward_cards ?? []) {
      cards.push({ id: `outward:${studio.id}:${card.id}`, bucket: 'cards', kind: 'outward-card', blocking: false, studio, card })
    }
  }

  // 4. Errors (Hollywood error + studio/role failures not already shown as prompt)
  const errors: BacklotWaitingItem[] = []
  if (hollywood?.state === 'error') {
    errors.push({
      id: 'hollywood-error',
      bucket: 'urgent',
      kind: 'hollywood-error',
      blocking: false,
      title: (hollywood.doing || hollywood.headline || '').trim(),
    })
  }
  for (const studio of studios) {
    const failedRole = studio.roles.find(r => Boolean(r.failed?.trim()) && !(r.attention || '').trim()) ?? null
    const msg = (studio.error || failedRole?.failed || '').trim()
    if (!msg) continue
    errors.push({
      id: `error:${studio.id}`,
      bucket: 'urgent',
      kind: 'studio-error',
      blocking: false,
      studio,
      role: failedRole,
      title: msg,
    })
  }

  // 5. Ready studios
  const ready: BacklotWaitingItem[] = []
  for (const studio of studios) {
    if (!studio.ready_to_finish && studio.state !== 'ready') continue
    ready.push({
      id: `ready:${studio.id}`,
      bucket: 'ready',
      kind: 'studio-ready',
      blocking: false,
      studio,
      title: (studio.next || studio.title || studio.id).trim(),
    })
  }

  return [...blocking, ...asks, ...cards, ...errors, ...ready]
}

const EXCHANGE_FOCUS_LIMIT = 8

export function computeExchangeView(
  hollywood: BacklotHollywood | null | undefined,
  sending: boolean,
): BacklotExchangeView {
  const allItems = (hollywood?.exchange ?? []).filter(item => Boolean(item?.text?.trim()))
  const recentItems = allItems.slice(-EXCHANGE_FOCUS_LIMIT)
  const earlierCount = Math.max(0, allItems.length - recentItems.length)
  const doing = hollywood?.doing?.trim() || null

  let statusKind: ExchangeStatusKind = 'idle'
  if (sending) statusKind = 'sending'
  else if (isHollywoodBlocked(hollywood)) statusKind = 'asks'
  else if (isHollywoodWorking(hollywood)) statusKind = 'working'
  else if (allItems.at(-1)?.kind === 'tell') statusKind = 'unanswered'

  return { statusKind, doing, allItems, recentItems, earlierCount }
}

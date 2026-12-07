// Unit tests for app/backlot/selectors.ts: session choice mapping, LOT buckets,
// waiting item priority ordering, stopped-server detection, and Round-8 exchange states.
import { describe, expect, it } from 'vitest'
import type { BacklotCatalog, BacklotSummary } from '../shared/backlot'
import type { PublicAgent } from '../shared/clientPlugins'
import {
  AUTO_SESSION_CHOICE,
  buildWaitingItems,
  computeExchangeView,
  computeLotBuckets,
  detectStoppedServer,
  effectiveSessionFromPref,
  isHollywoodUnconfigured,
  lotPillVisualState,
  normalizeLotBucket,
  sessionChoiceFromPref,
  sessionPrefFromChoice,
} from '../app/backlot/selectors'

function makeSummary(overrides: Partial<BacklotSummary> = {}): BacklotSummary {
  return {
    schema: 'backlot/1',
    updated_ms: 1_700_000_000_000,
    backlot_version: '0.4.20',
    studios: [],
    hollywood: {
      state: 'idle',
      work: 'waiting',
      headline: 'All quiet',
      cards: [],
      exchange: [],
    },
    ...overrides,
  }
}

function makeCatalog(overrides: Partial<BacklotCatalog> = {}): BacklotCatalog {
  return {
    schema: 'backlot-catalog/1',
    updated_ms: 1_700_000_000_000,
    backlot_version: '0.4.20',
    runners: [{ runner: 'claude', status: 'available', models: ['sonnet'], efforts: ['high'] }],
    hollywood_cfg: { configured: true, runner: 'claude', model: 'sonnet', effort: 'high' },
    ...overrides,
  }
}

describe('Backlot session selector helpers', () => {
  it('maps auto, primary, and named sessions round-trip without ambiguity', () => {
    const valid = new Set(['', 'studio-b', 'ops'])
    expect(sessionChoiceFromPref(undefined, valid)).toBe(AUTO_SESSION_CHOICE)
    expect(sessionChoiceFromPref('', valid)).toBe('session:')
    expect(sessionChoiceFromPref('studio-b', valid)).toBe('session:studio-b')
    expect(sessionChoiceFromPref('missing', valid)).toBe(AUTO_SESSION_CHOICE)
    expect(sessionChoiceFromPref('__primary__', valid)).toBe(AUTO_SESSION_CHOICE)

    expect(sessionPrefFromChoice(AUTO_SESSION_CHOICE)).toBeUndefined()
    expect(sessionPrefFromChoice('session:')).toBe('')
    expect(sessionPrefFromChoice('session:studio-b')).toBe('studio-b')

    expect(effectiveSessionFromPref(undefined, 'detected-1')).toBe('detected-1')
    expect(effectiveSessionFromPref(undefined, undefined)).toBeUndefined()
    expect(effectiveSessionFromPref('', 'detected-1')).toBe('')
    expect(effectiveSessionFromPref('studio-b', 'detected-1')).toBe('studio-b')

    expect(normalizeLotBucket('Cards')).toBe('cards')
    expect(normalizeLotBucket(' URGENT ')).toBe('urgent')
    expect(normalizeLotBucket('bad')).toBeNull()
    expect(normalizeLotBucket(null)).toBeNull()
  })
})

describe('LOT pill buckets and visual state', () => {
  it('sets blocked state strictly when blockingCount > 0, never on working/asks/cards/ready alone', () => {
    const nonBlocking = makeSummary({
      hollywood: {
        state: 'working',
        work: 'working',
        headline: 'Coordinating',
        cards: [{ id: 'c1', studio: 'acme-shop', action: 'deliver', why: 'Ready to ship' }],
        exchange: [],
      },
      studios: [{
        id: 'acme-shop',
        title: 'Acme Shop',
        state: 'ready',
        attention: null,
        ready_to_finish: true,
        tasks_done: 3,
        tasks_total: 3,
        next: 'Ready to finish',
        error: null,
        roles: [
          { role: 'actor', name: 'alice', status: 'working', working: true, attention: null, asks: 'Which port?', failed: null, terminal: 'w1:p1' },
        ],
      }],
    })

    const buckets = computeLotBuckets(nonBlocking, false)
    expect(buckets).toEqual({
      studiosCount: 1,
      blockingCount: 0,
      errorCount: 0,
      urgentCount: 0,
      asksCount: 1,
      cardsCount: 1,
      readyCount: 1,
    })
    expect(lotPillVisualState(buckets, nonBlocking)).toBe('working')

    const withError = makeSummary({
      hollywood: { state: 'error', headline: 'Error' },
    })
    const errBuckets = computeLotBuckets(withError, true)
    expect(errBuckets.blockingCount).toBe(0)
    expect(errBuckets.urgentCount).toBe(2)
    expect(lotPillVisualState(errBuckets, withError)).toBe('idle')

    const blocking = makeSummary({
      hollywood: { state: 'blocked', work: 'blocked', attention_user: true, headline: 'Need answer' },
    })
    const blockingBuckets = computeLotBuckets(blocking, false)
    expect(blockingBuckets.blockingCount).toBe(1)
    expect(lotPillVisualState(blockingBuckets, blocking)).toBe('blocked')
  })
})

describe('detectStoppedServer and Hollywood unconfigured checks', () => {
  it('detects stopped server only when catalog exists and no backlot-daemon terminal is live', () => {
    const cat = makeCatalog()
    const plainAgent: PublicAgent = {
      id: 'w0:p1',
      machine: null,
      name: 'shell',
      title: 'shell',
      agent: null,
      status: null,
      labels: {},
    }
    const stoppedCustom = detectStoppedServer([plainAgent], cat, 'work')
    expect(stoppedCustom).toEqual({
      command: 'backlot server start --session work',
      secondaryCommand: 'systemctl --user start backlot-server.service',
      sessionName: 'work',
    })

    const stoppedDefault = detectStoppedServer([plainAgent], cat, 'default')
    expect(stoppedDefault).toEqual({
      command: 'backlot server start',
      secondaryCommand: 'systemctl --user start backlot-server.service',
      sessionName: 'default',
    })

    const stoppedQuoted = detectStoppedServer([plainAgent], cat, 'my session')
    expect(stoppedQuoted?.command).toBe("backlot server start --session 'my session'")

    const daemonAgent: PublicAgent = {
      ...plainAgent,
      id: 'w0:p2',
      name: 'backlot-server',
      labels: { 'backlot.role': 'server' },
    }
    expect(detectStoppedServer([daemonAgent], cat, 'work')).toBeNull()
    expect(detectStoppedServer([plainAgent], null, 'work')).toBeNull()
  })

  it('prefers catalog.hollywood_cfg.configured over summary.hollywood.state', () => {
    expect(isHollywoodUnconfigured(makeSummary({ hollywood: { state: 'off' } }), makeCatalog({ hollywood_cfg: { configured: false, runner: '', model: '', effort: '' } }))).toBe(true)
    expect(isHollywoodUnconfigured(makeSummary({ hollywood: { state: 'idle' } }), makeCatalog({ hollywood_cfg: { configured: true, runner: 'claude', model: 'sonnet', effort: 'high' } }))).toBe(false)
    expect(isHollywoodUnconfigured(makeSummary({ hollywood: { state: 'off' } }), null)).toBe(true)
  })
})

describe('buildWaitingItems ordering and computeExchangeView states', () => {
  it('orders blocking prompts -> asks/design -> cards -> errors -> ready studios', () => {
    const summary = makeSummary({
      hollywood: {
        state: 'blocked',
        work: 'blocked',
        attention_user: true,
        headline: 'Choose release track',
        cards: [{ id: 'card-1', studio: 'acme-shop', action: 'deliver', why: 'All checks passed' }],
        exchange: [],
      },
      studios: [
        {
          id: 'acme-api',
          title: 'Acme API',
          state: 'ready',
          attention: null,
          ready_to_finish: true,
          tasks_done: 2,
          tasks_total: 2,
          next: 'Ship build',
          error: 'Build warning',
          design: {
            version: 1,
            round: 2,
            phase: 'waiting_user',
            waiting_user: true,
            suggest_skip: false,
            doc_file: 'docs/plan.md',
            questions: [],
          },
          outward_cards: [{ id: 9, rule: 'auto-check', command: 'npm test', why: 'Verify integration' }],
          roles: [
            { role: 'actor', name: 'alice', status: 'blocked', working: false, attention: 'Permission check?', attention_user: true, attention_seq: 1, asks: 'Port 8080?', failed: 'Exited', terminal: 'w1:p1' },
          ],
        },
      ],
    })

    const kinds = buildWaitingItems(summary).map(item => item.kind)
    expect(kinds).toEqual([
      'role-prompt',
      'hollywood-blocked',
      'role-ask',
      'design',
      'card',
      'outward-card',
      'studio-error',
      'studio-ready',
    ])
  })

  it('derives sending, asks, working, unanswered, idle, and 8-line focus window', () => {
    const items = Array.from({ length: 10 }, (_, idx) => ({
      seq: idx + 1,
      kind: idx === 9 ? 'tell' as const : 'report' as const,
      text: `Message ${idx + 1}`,
      from: idx === 9 ? 'user' : 'hollywood',
    }))
    const idleUnanswered = { state: 'idle', work: 'waiting' as const, doing: null, exchange: items }
    const viewUnanswered = computeExchangeView(idleUnanswered, false)
    expect(viewUnanswered.statusKind).toBe('unanswered')
    expect(viewUnanswered.allItems).toHaveLength(10)
    expect(viewUnanswered.recentItems).toHaveLength(8)
    expect(viewUnanswered.earlierCount).toBe(2)

    expect(computeExchangeView(idleUnanswered, true).statusKind).toBe('sending')
    expect(computeExchangeView({ state: 'working', work: 'working', doing: 'Reviewing studio', exchange: items }, false).statusKind).toBe('working')
    expect(computeExchangeView({ state: 'blocked', work: 'blocked', attention_user: true, exchange: items }, false).statusKind).toBe('asks')
    expect(computeExchangeView({ state: 'idle', work: 'waiting', exchange: [{ seq: 1, kind: 'report', text: 'Done', from: 'hollywood' }] }, false).statusKind).toBe('idle')
  })
})

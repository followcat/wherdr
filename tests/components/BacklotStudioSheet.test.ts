// Principle-1 BacklotStudioSheet over BacklotHostAdapter + BacklotReqQueue +
// BacklotStore: zero Allow/Deny/approve/stage-start, Open terminal (#43), CAS req/res.
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type {
  BacklotDesign,
  BacklotReqDoc,
  BacklotReqItem,
  BacklotResDoc,
  BacklotRole,
  BacklotStudio,
  BacklotSummary,
} from '#shared/backlot'
import BacklotStudioSheet from '~/backlot/BacklotStudioSheet.vue'
import { createBacklotHostAdapter, type BacklotDocEvent, type BacklotDocName, type BacklotDocTarget, type BacklotDocWriteTarget } from '~/backlot/adapter'
import { createBacklotReqQueue } from '~/backlot/reqQueue'
import { createBacklotStore } from '~/backlot/state'
import { BACKLOT_RUNTIME_KEY, type BacklotRuntime } from '~/backlot/studioSheetContext'
import { allSessionsState, herdrState } from '~/composables/useHerdr'

interface FakeServerState {
  summary: BacklotSummary
  summaryVersion: number
  reqQueue: BacklotReqItem[]
  reqVersion: number
  resDoc: BacklotResDoc
  resVersion: number
  failWrite: boolean
  ackOk: boolean
  ackOutput: string
  ackError: string
}

function createFakeDocHarness(initialSummary: BacklotSummary) {
  const state: FakeServerState = {
    summary: initialSummary,
    summaryVersion: 1,
    reqQueue: [],
    reqVersion: 1,
    resDoc: { schema: 'backlot-res/1', acks: [] },
    resVersion: 1,
    failWrite: false,
    ackOk: true,
    ackOutput: 'done',
    ackError: 'The request failed.',
  }
  const writtenReqs: BacklotReqItem[] = []
  const listeners = new Set<(ev: BacklotDocEvent) => void>()

  const emitDoc = (name: BacklotDocName, version: number, session = '', machine = '') => {
    for (const cb of [...listeners]) cb({ type: 'doc', name, version, session, machine })
  }

  const readDoc = async (name: BacklotDocName, _target?: BacklotDocTarget) => {
    if (name === 'backlot') return { status: 200 as const, etag: `"${state.summaryVersion}"`, value: state.summary }
    if (name === 'plugin.backlot.req') {
      return {
        status: 200 as const,
        etag: `"${state.reqVersion}"`,
        value: { schema: 'backlot-req/1', queue: state.reqQueue } satisfies BacklotReqDoc,
      }
    }
    if (name === 'plugin.backlot.res') {
      return { status: 200 as const, etag: `"${state.resVersion}"`, value: state.resDoc }
    }
    return { status: 404 as const, etag: null }
  }

  const writeDoc = async (name: 'plugin.backlot.req', value: BacklotReqDoc, target: BacklotDocWriteTarget) => {
    if (name !== 'plugin.backlot.req') return { ok: false as const, status: 404, error: 'Not found' }
    if (target.version !== state.reqVersion) return { ok: false as const, status: 409, error: 'version_conflict' as const }
    if (state.failWrite) return { ok: false as const, status: 502, error: 'Write failed' }

    const incoming = value.queue[value.queue.length - 1]
    state.reqVersion++
    state.reqQueue = value.queue
    if (incoming) writtenReqs.push(incoming)

    queueMicrotask(() => {
      if (incoming) {
        state.resDoc = {
          schema: 'backlot-res/1',
          acks: [
            ...state.resDoc.acks,
            state.ackOk
              ? { req_id: incoming.req_id, ts_ms: incoming.ts_ms + 5, ok: true, result: { ok: true, output: state.ackOutput } }
              : { req_id: incoming.req_id, ts_ms: incoming.ts_ms + 5, ok: false, error: state.ackError },
          ],
        }
        state.resVersion++
        emitDoc('plugin.backlot.res', state.resVersion, target.session ?? '', target.machine ?? '')
      }
    })
    return { ok: true as const, status: 200, version: state.reqVersion, etag: `"${state.reqVersion}"` }
  }

  return {
    state,
    writtenReqs,
    emitDoc,
    readDoc,
    writeDoc,
    onDoc: (cb: (ev: BacklotDocEvent) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
}

const role = (more: Partial<BacklotRole> = {}): BacklotRole => ({
  role: 'dev',
  name: 'alice',
  terminal: 'host-a/t1',
  state: 'live',
  work: 'working',
  doing: 'writing the form',
  ...more,
})

const design = (more: Partial<BacklotDesign> = {}): BacklotDesign => ({
  version: 1,
  round: 1,
  phase: 'waiting_user',
  waiting_user: true,
  suggest_skip: false,
  doc_file: 'design/v1.md',
  summary: 'Two-step checkout design.',
  questions: [{ id: 'Q1', prompt: 'Enable Stripe Link?', recommendation: 'Yes', section_ref: '§R1.P' }],
  ...more,
})

const studio = (more: Partial<BacklotStudio> = {}): BacklotStudio => ({
  id: 'shop',
  title: 'Acme shop',
  state: 'live',
  requirement_version: 4,
  open_reviews: 0,
  waiting: 1,
  roles: [],
  ...more,
})

const summaryOf = (studios: BacklotStudio[], cards: BacklotSummary['hollywood'] = null): BacklotSummary => ({
  schema: 'backlot/1',
  updated_ms: 1,
  studios,
  hollywood: cards,
})

const $ = <T extends Element = HTMLElement>(sel: string) => document.body.querySelector<T>(sel)
const $$ = <T extends Element = HTMLElement>(sel: string) => [...document.body.querySelectorAll<T>(sel)]
const wait = (sel: string) => vi.waitFor(() => expect($(sel)).not.toBeNull())

async function type(sel: string, value: string) {
  const input = $<HTMLInputElement>(sel)!
  input.value = value
  input.dispatchEvent(new Event('input'))
  await nextTick()
}

async function press(sel: string) {
  await vi.waitFor(() => expect($<HTMLButtonElement>(sel)?.disabled).toBe(false))
  $<HTMLButtonElement>(sel)!.click()
}

let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
let activeRuntime: BacklotRuntime | null = null
const openPaneSpy = vi.fn(async (_agentId: string) => true)
const routerPushSpy = vi.fn(async (_path: string) => undefined)

afterEach(() => {
  activeRuntime?.store.stop()
  activeRuntime = null
  w?.unmount()
  w = null
  openPaneSpy.mockClear()
  routerPushSpy.mockClear()
  allSessionsState.value = { ok: false, workspaces: [], panes: [] }
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  document.body.innerHTML = ''
})

async function mountSheet(
  s: BacklotStudio,
  opts: {
    session?: string
    machine?: string
    cards?: BacklotSummary['hollywood']
    useRealOpenPane?: boolean
    provideViaInjection?: boolean
  } = {},
) {
  const harness = createFakeDocHarness(summaryOf([s], opts.cards ?? null))
  const readDesignDoc = vi.fn(async () => ({
    ok: true,
    file: 'design/v1.md',
    text: '# Design\n\n## R1\n\n### §R1.W Proposal\n\nBody\n',
    truncated: false,
  }))

  const adapter = createBacklotHostAdapter({
    getState: () => ({ allSessions: allSessionsState.value, active: herdrState.value }),
    readDoc: harness.readDoc,
    writeDoc: harness.writeDoc,
    onDoc: harness.onDoc,
    readDesignDoc,
    openPane: opts.useRealOpenPane
      ? async (agentId: string) => {
          await routerPushSpy(`/a/${encodeURIComponent(agentId)}`)
          return true
        }
      : openPaneSpy,
  })
  const store = createBacklotStore(adapter, { enabled: ref(true) })
  const queue = createBacklotReqQueue(adapter, { ackTimeoutMs: 500, pollIntervalMs: 10 })
  const rt: BacklotRuntime = { adapter, store, queue }
  activeRuntime = rt
  await store.start()

  const target = { machine: opts.machine ?? '', ...(opts.session !== undefined ? { session: opts.session } : {}), studioId: s.id }
  await store.refresh({ machine: target.machine, ...(target.session !== undefined ? { session: target.session } : {}) })
  store.openStudioSheet(target)

  w = await mountSuspended(BacklotStudioSheet, {
    ...(opts.provideViaInjection
      ? { global: { provide: { [BACKLOT_RUNTIME_KEY as symbol]: rt } } }
      : { props: { adapter, store, queue }, global: { provide: { [BACKLOT_RUNTIME_KEY as symbol]: rt } } }),
    attachTo: document.body,
  })
  await wait('[data-testid="backlot-studio-sheet"]')
  return { rt, harness, readDesignDoc }
}

it('shows attentions, standby/waiting cast, tasks, and Hollywood cards with zero Allow/Deny/stage-start controls', async () => {
  const s = studio({
    roles: [
      role({ attention: 'permission prompt', attention_user: true, attention_seq: 7, attention_detail: 'git status', can_answer_prompt: true, waiting: true }),
      role({ role: 'qa', name: 'bob', terminal: null, work: 'idle', state: 'standby', standby: true, doing: 'awaiting build' }),
    ],
    tasks: [{ id: 'T1', title: 'Checkout', status: 'doing', priority: 'high', requirement_version: 4, rework_rounds: 0, rework_cap: 2, actor_role: 'dev', actor_name: 'alice', latest_verdict: 'pass' }],
  })
  await mountSheet(s, { cards: { state: 'live', cards: [{ id: 'c1', studio: 'shop', action: 'merge', why: 'green' }] } })

  const sheet = $('[data-testid="backlot-studio-sheet"]')!
  const text = sheet.textContent || ''
  expect(text).toContain('Waiting for you')
  expect(text).toContain('alice')
  expect(text).toContain('USER')
  expect(text).toContain('permission prompt')
  expect(text).toContain('git status')
  expect(text).toContain('Open terminal')
  expect(text).toContain('Cast')
  expect(text).toContain('bob')
  expect(text).toContain('Standby')
  expect(text).toContain('Waiting')
  expect(text).toContain('Tasks')
  expect(text).toContain('T1')
  expect(text).toContain('Hollywood cards')
  expect(text).toContain('c1')

  expect($('[data-testid="backlot-allow"]')).toBeNull()
  expect($('[data-testid="backlot-deny"]')).toBeNull()
  expect($('[data-testid="backlot-sheet-stage-start"]')).toBeNull()
  expect(text).not.toMatch(/\bAllow\b|\bDeny\b|Start stage/)
  expect($$('.hw-sheet-close')).toHaveLength(1)
})

it('opens terminal on permission prompt across sessions (#43) and clears attention cleanly via plugin.backlot.req', async () => {
  const secKey = 's0123456789abcdef'
  allSessionsState.value = {
    ok: true,
    ready: true,
    workspaces: [],
    panes: [
      { id: 'w1:p1', coreAddress: 't1', session: 'default', status: 'idle', agent: 'claude', workspace: 'w1', tab: 'w1:t1', tabLabel: null, name: null, label: null, title: null, cwd: null, agentSession: null },
      { id: `w6:p2`, coreAddress: 'demo/studio-actor', session: 'studio', status: 'blocked', agent: 'claude', workspace: 'w6', tab: 'w6:t2', tabLabel: 'actor-b t2', name: 'bl-shop-dev', backlotRole: 'dev', backlotStudio: 'shop', labels: { 'backlot.studio': 'shop', 'backlot.role': 'dev' }, title: null, cwd: null, agentSession: null },
    ],
    sessions: [
      { key: '', name: 'default', primary: true, status: 'online' },
      { key: secKey, name: 'studio', primary: false, status: 'online' },
    ],
  }
  const s = studio({
    roles: [role({ terminal: 'demo/studio-actor', attention: 'permission prompt', attention_seq: 9, can_answer_prompt: true })],
  })
  const { harness, rt } = await mountSheet(s, { session: secKey, useRealOpenPane: true, provideViaInjection: true })

  await press('[data-testid="backlot-open-terminal"]')
  await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith('/a/w6%3Ap2'))
  expect(rt.store.studioSheetTarget.value).toBeNull()
  expect(harness.writtenReqs).toEqual([])

  // Reopen and verify attention-clear + card-apply/cancel + tell over reqQueue.
  rt.store.openStudioSheet({ machine: '', session: secKey, studioId: 'shop' })
  await wait('[data-testid="backlot-clear"]')
  await press('[data-testid="backlot-clear"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({ kind: 'attention-clear', studio: 'shop', target: 'dev', seq: 9 }))
  expect(harness.writtenReqs.at(-1)?.as).toBe('user')
  await vi.waitFor(() => expect($('[data-testid="backlot-feedback"]')?.textContent).toBe('done'))
})

it('applies cards, tells roles, reads design doc, and handles design-sign & error feedback', async () => {
  const s = studio({
    id: 'acme-shop',
    roles: [role({ role: 'producer', name: 'producer', terminal: 'host-a/t2' }), role()],
    design: design(),
  })
  const { harness, readDesignDoc } = await mountSheet(s, {
    cards: { state: 'live', cards: [{ id: 'c4', studio: 'acme-shop', action: 'merge', why: 'green' }] },
  })

  await press('[data-testid="backlot-sheet-card-apply"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({ kind: 'card-apply', id: 'c4' }))

  await press('[data-testid="backlot-sheet-card-cancel"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({ kind: 'card-cancel', id: 'c4' }))

  $('[data-testid="backlot-role-dev"] [data-testid="backlot-role-tell"]')!.click()
  await wait('[data-testid="backlot-tell-send"]')
  await type('[data-testid="backlot-role-dev"] input', 'ship the form')
  await press('[data-testid="backlot-tell-send"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({ kind: 'tell', studio: 'acme-shop', role: 'dev', text: 'ship the form' }))

  // Design Reply focuses producer Tell input; Read fetches design doc.
  await press('[data-testid="backlot-design-reply"]')
  await wait('[data-testid="backlot-role-producer"] [data-testid="backlot-tell-send"]')
  await type('[data-testid="backlot-role-producer"] input', 'Proceed with Stripe Link')
  await press('[data-testid="backlot-role-producer"] [data-testid="backlot-tell-send"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({ kind: 'tell', studio: 'acme-shop', role: 'producer', text: 'Proceed with Stripe Link' }))

  await press('[data-testid="backlot-design-read"]')
  await wait('[data-testid="backlot-design-doc-sheet"]')
  expect(readDesignDoc).toHaveBeenCalledWith({ machine: '', studio: 'acme-shop', file: 'design/v1.md' })

  // Design sign confirmation: cancel sends nothing; confirm enqueues design-sign.
  await press('[data-testid="backlot-design-sign"]')
  expect($('[data-testid="backlot-design-confirm"]')?.textContent).toContain('design/v1-final.md')
  const countBefore = harness.writtenReqs.length
  await press('[data-testid="backlot-design-confirm-cancel"]')
  expect($('[data-testid="backlot-design-confirm"]')).toBeNull()
  expect(harness.writtenReqs).toHaveLength(countBefore)

  await press('[data-testid="backlot-design-sign"]')
  await press('[data-testid="backlot-design-confirm-submit"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({ kind: 'design-sign', studio: 'acme-shop', skip: false }))

  // Server ack error surfaces in feedback.
  harness.state.ackOk = false
  harness.state.ackError = 'reqQueue rejected'
  await press('[data-testid="backlot-sheet-card-apply"]')
  await vi.waitFor(() => expect($('[data-testid="backlot-feedback"]')?.textContent).toBe('reqQueue rejected'))
})

it('closes via built-in hw-sheet-close and disables actions when needs_upgrade is true', async () => {
  const s = studio({
    id: 'acme-shop',
    needs_upgrade: true,
    unknown_kinds: ['design.v2'],
    roles: [role({ attention: 'permission prompt', attention_seq: 9, can_answer_prompt: true })],
    design: design(),
  })
  const { rt } = await mountSheet(s)

  expect($('[data-testid="backlot-upgrade-banner"]')?.textContent?.toLowerCase()).toContain('upgrade backlot')
  expect($<HTMLButtonElement>('[data-testid="backlot-clear"]')?.disabled).toBe(true)
  expect($<HTMLButtonElement>('[data-testid="backlot-role-tell"]')?.disabled).toBe(true)
  expect($<HTMLButtonElement>('[data-testid="backlot-design-sign"]')?.disabled).toBe(true)

  $<HTMLButtonElement>('.hw-sheet-close')!.click()
  await vi.waitFor(() => expect(rt.store.studioSheetTarget.value).toBeNull())
})

it('subscribes to adapter.onDoc only while enabled and open, and unsubscribes on disable, close, and unmount', async () => {
  const s = studio({ id: 'acme-shop' })
  const harness = createFakeDocHarness(summaryOf([s]))
  let activeListeners = 0
  let unsubCount = 0
  const onDocSpy = vi.fn((cb: (ev: BacklotDocEvent) => void) => {
    activeListeners++
    const off = harness.onDoc(cb)
    return () => {
      unsubCount++
      activeListeners--
      off()
    }
  })
  const adapter = createBacklotHostAdapter({
    getState: () => ({ allSessions: allSessionsState.value, active: herdrState.value }),
    readDoc: harness.readDoc,
    writeDoc: harness.writeDoc,
    onDoc: onDocSpy,
    openPane: openPaneSpy,
  })
  const enabled = ref(false)
  const store = createBacklotStore(adapter, { enabled })
  const queue = createBacklotReqQueue(adapter, { ackTimeoutMs: 500, pollIntervalMs: 10 })
  activeRuntime = { adapter, store, queue }

  w = await mountSuspended(BacklotStudioSheet, {
    props: { adapter, store, queue },
    attachTo: document.body,
  })
  await nextTick()
  expect(onDocSpy).toHaveBeenCalledTimes(0)
  expect(activeListeners).toBe(0)

  store.openStudioSheet({ machine: '', studioId: 'acme-shop' })
  await nextTick()
  expect(onDocSpy).toHaveBeenCalledTimes(0)
  expect(activeListeners).toBe(0)

  enabled.value = true
  await nextTick()
  expect(onDocSpy).toHaveBeenCalledTimes(1)
  expect(activeListeners).toBe(1)

  enabled.value = false
  await nextTick()
  expect(unsubCount).toBe(1)
  expect(activeListeners).toBe(0)

  enabled.value = true
  await nextTick()
  expect(onDocSpy).toHaveBeenCalledTimes(2)
  expect(activeListeners).toBe(1)

  store.closeStudioSheet()
  await nextTick()
  expect(unsubCount).toBe(2)
  expect(activeListeners).toBe(0)

  store.openStudioSheet({ machine: '', studioId: 'acme-shop' })
  await nextTick()
  expect(onDocSpy).toHaveBeenCalledTimes(3)
  expect(activeListeners).toBe(1)

  w.unmount()
  w = null
  expect(unsubCount).toBe(3)
  expect(activeListeners).toBe(0)
})

// Principle-1 BacklotStudioSheet over BacklotHostAdapter + BacklotReqQueue +
// BacklotStore: zero Allow/Deny/approve/stage-start, Open terminal (#43), CAS req/res.
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type {
  BacklotCatalog,
  BacklotDesign,
  BacklotReqDoc,
  BacklotReqItem,
  BacklotResDoc,
  BacklotRole,
  BacklotStudio,
  BacklotSummary,
  BacklotTask,
} from '#shared/backlot'
import { useRouter } from '#app'
import AppSheet from '~/components/AppSheet.vue'
import BacklotStudioSheet from '~/backlot/BacklotStudioSheet.vue'
import MenuSheet from '~/components/MenuSheet.vue'
import { menuState } from '~/composables/useUi'
import { createBacklotHostAdapter, type BacklotDocEvent, type BacklotDocName, type BacklotDocTarget, type BacklotDocWriteTarget } from '~/backlot/adapter'
import { createBacklotReqQueue } from '~/backlot/reqQueue'
import { createBacklotStore } from '~/backlot/state'
import { BACKLOT_RUNTIME_KEY, type BacklotRuntime } from '~/backlot/studioSheetContext'
import { allSessionsState, herdrState } from '~/composables/useHerdr'

interface FakeServerState {
  summary: BacklotSummary
  catalog: BacklotCatalog | null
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

function createFakeDocHarness(initialSummary: BacklotSummary, initialCatalog: BacklotCatalog | null = null) {
  const state: FakeServerState = {
    summary: initialSummary,
    catalog: initialCatalog,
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
    if (name === 'backlot-cat' && state.catalog) return { status: 200 as const, etag: '"c1"', value: state.catalog }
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
  menuState.open = false
  menuState.items = []
  menuState.title = undefined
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
    catalog?: BacklotCatalog | null
    useRealOpenPane?: boolean
    provideViaInjection?: boolean
    withMenu?: boolean
  } = {},
) {
  const harness = createFakeDocHarness(summaryOf([s], opts.cards ?? null), opts.catalog ?? null)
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
  const includeCatalog = Boolean(opts.catalog)
  const store = createBacklotStore(adapter, { enabled: ref(true), includeCatalog })
  const queue = createBacklotReqQueue(adapter, { ackTimeoutMs: 500, pollIntervalMs: 10 })
  const rt: BacklotRuntime = { adapter, store, queue }
  activeRuntime = rt
  await store.start()

  const target = { machine: opts.machine ?? '', ...(opts.session !== undefined ? { session: opts.session } : {}), studioId: s.id }
  await store.refresh({ machine: target.machine, ...(target.session !== undefined ? { session: target.session } : {}) }, { includeCatalog })
  store.openStudioSheet(target)

  const SheetHost = opts.withMenu
    ? { components: { BacklotStudioSheet, MenuSheet }, template: '<div><BacklotStudioSheet /><MenuSheet /></div>' }
    : BacklotStudioSheet

  w = await mountSuspended(SheetHost, {
    ...(opts.provideViaInjection || opts.withMenu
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

const testCatalog: BacklotCatalog = {
  schema: 'backlot-catalog/1',
  updated_ms: 1_700_000_000_000,
  backlot_version: '0.4.20',
  runners: [
    { runner: 'claude', status: 'available', needs_path: false, models: ['sonnet', 'opus'], efforts: ['high', 'medium'] },
    { runner: 'codex', status: 'available', needs_path: false, models: ['gpt-5.4', 'gpt-5.3-codex'], efforts: ['xhigh', 'high', 'medium'] },
  ],
  hollywood_cfg: { configured: true, runner: 'claude', model: 'sonnet', effort: 'high' },
}

async function clickMenuAction(label: string) {
  await vi.waitFor(() => {
    const btns = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter(el => el.textContent?.trim() === label)
    expect(btns.length).toBeGreaterThan(0)
  })
  const btn = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(el => el.textContent?.trim() === label)!
  btn.click()
  await nextTick()
}

it('shows standby/waiting details and gates Role MenuSheet actions including Close strictly on held/reopened seats', async () => {
  const s = studio({
    id: 'acme-shop',
    roles: [
      role({ role: 'producer', name: 'producer', state: 'live', terminal: 'w1:p0', runner: 'claude', model: 'sonnet', effort: 'high' }),
      role({ role: 'director', name: 'director', state: 'standby', standby: true, terminal: null, doing: 'Starts when asked' }),
      role({
        role: 'actor-t1-c1',
        name: 'alice',
        state: 'live',
        terminal: 'w1:p1',
        runner: 'claude',
        model: 'sonnet',
        effort: 'high',
        resumable: true,
        waiting: true,
        work: 'waiting',
        queue: { kind: 'wait', reason: 'awaiting CI', detail: 'suite running' },
      }),
      role({ role: 'held-seat', name: 'carol', state: 'held', held: true, terminal: null, runner: 'claude', model: 'sonnet', effort: 'high', resumable: false }),
      role({ role: 'closed-seat', name: 'dave', state: 'closed', terminal: null, runner: 'claude', model: 'sonnet' }),
    ],
  })
  const { harness } = await mountSheet(s, { catalog: testCatalog, withMenu: true })

  // Waiting row displays queue details; standby row dims and cannot open terminal.
  expect($('[data-testid="backlot-role-actor-t1-c1"]')?.textContent).toContain('awaiting CI')
  expect($('[data-testid="backlot-role-director"]')?.className).toContain('is-standby')

  // Fixed seat (producer): NO Close.
  await press('[data-testid="backlot-role-producer"] [data-testid="backlot-role-menu"]')
  await vi.waitFor(() => expect(menuState.open).toBe(true))
  expect(menuState.items.map(i => i.label)).toEqual(['Recast…', 'Restart…'])
  menuState.open = false
  await nextTick()

  // Standby seat (director): ONLY Recast….
  await press('[data-testid="backlot-role-director"] [data-testid="backlot-role-menu"]')
  await vi.waitFor(() => expect(menuState.open).toBe(true))
  expect(menuState.items.map(i => i.label)).toEqual(['Recast…'])
  menuState.open = false
  await nextTick()

  // Normal live task actor (actor-t1-c1): Recast… and Restart…, NO Close!
  await press('[data-testid="backlot-role-actor-t1-c1"] [data-testid="backlot-role-menu"]')
  await vi.waitFor(() => expect(menuState.open).toBe(true))
  expect(menuState.items.map(i => i.label)).toEqual(['Recast…', 'Restart…'])

  // Trigger Restart… from MenuSheet -> defaults to Resume when role.resumable is true; toggle to Fresh start + reason.
  await clickMenuAction('Restart…')
  await wait('[data-testid="backlot-restart-sheet"]')
  expect($('[data-testid="backlot-restart-mode"] [data-state="on"]')?.getAttribute('data-value')).toBe('resume')
  $('[data-testid="backlot-restart-mode"] [data-value="fresh"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await nextTick()
  await type('[data-testid="backlot-restart-reason"]', 'clean workspace')
  await press('[data-testid="backlot-restart-submit"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'restart',
    studio: 'acme-shop',
    person: 'actor-t1-c1',
    fresh: true,
    reason: 'clean workspace',
  }))

  // Trigger Recast… -> cascading BacklotIdentityPicker submits recast.
  await press('[data-testid="backlot-role-actor-t1-c1"] [data-testid="backlot-role-menu"]')
  await clickMenuAction('Recast…')
  await wait('[data-testid="backlot-recast-sheet"]')
  $('[data-testid="backlot-recast-runner"] [data-value="codex"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await nextTick()
  await press('[data-testid="backlot-recast-submit"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'recast',
    studio: 'acme-shop',
    person: 'actor-t1-c1',
    runner: 'codex',
    model: 'gpt-5.4',
    effort: 'high',
  }))

  // Held seat: Close is allowed and enqueues close.
  await press('[data-testid="backlot-role-held-seat"] [data-testid="backlot-role-menu"]')
  await vi.waitFor(() => expect(menuState.items.map(i => i.label)).toEqual(['Recast…', 'Restart…', 'Close']))
  await clickMenuAction('Close')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'close',
    studio: 'acme-shop',
    person: 'held-seat',
  }))

  // Closed seat: ONLY Reopen.
  await press('[data-testid="backlot-role-closed-seat"] [data-testid="backlot-role-menu"]')
  await vi.waitFor(() => expect(menuState.items.map(i => i.label)).toEqual(['Reopen']))
  await clickMenuAction('Reopen')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'reopen',
    studio: 'acme-shop',
    person: 'closed-seat',
  }))
})

it('handles Task MenuSheet Priority, Pause (required 1-line reason), Resume, and Abandon (required 1-line reason)', async () => {
  const tasks: BacklotTask[] = [
    { id: 'T1', title: 'Checkout', status: 'running', priority: 'normal', requirement_version: 2, rework_rounds: 0, rework_cap: 2 },
    { id: 'T2', title: 'Webhook', status: 'paused', priority: 'high', requirement_version: 2, rework_rounds: 0, rework_cap: 2 },
    { id: 'T3', title: 'Setup', status: 'accepted', priority: 'normal', requirement_version: 1, rework_rounds: 0, rework_cap: 2 },
    { id: 'T4', title: 'Legacy', status: 'partiallyaccepted', priority: 'normal', requirement_version: 1, rework_rounds: 0, rework_cap: 2 },
  ]
  const s = studio({ id: 'acme-shop', tasks })
  const { harness } = await mountSheet(s, { catalog: testCatalog, withMenu: true })

  // Accepted / partiallyaccepted terminal tasks offer no mutating task menu trigger.
  expect($('[data-testid="backlot-task-T3"] [data-testid="backlot-task-menu"]')).toBeNull()
  expect($('[data-testid="backlot-task-T4"] [data-testid="backlot-task-menu"]')).toBeNull()

  // Priority… -> high.
  await press('[data-testid="backlot-task-T1"] [data-testid="backlot-task-menu"]')
  await vi.waitFor(() => expect(menuState.items.map(i => i.label)).toEqual(['Priority…', 'Pause…', 'Abandon…']))
  await clickMenuAction('Priority…')
  await wait('[data-testid="backlot-task-priority-sheet"]')
  $('[data-testid="backlot-task-priority-choice"] [data-value="high"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await nextTick()
  await press('[data-testid="backlot-task-priority-submit"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'task-priority',
    studio: 'acme-shop',
    task: 'T1',
    level: 'high',
  }))

  // Pause… requires non-empty 1-line reason.
  await press('[data-testid="backlot-task-T1"] [data-testid="backlot-task-menu"]')
  await clickMenuAction('Pause…')
  await wait('[data-testid="backlot-task-reason-sheet"]')
  expect($<HTMLButtonElement>('[data-testid="backlot-task-reason-submit"]')?.disabled).toBe(true)

  await type('[data-testid="backlot-task-reason-input"]', 'waiting on API spec')
  await press('[data-testid="backlot-task-reason-submit"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'task-pause',
    studio: 'acme-shop',
    task: 'T1',
    reason: 'waiting on API spec',
  }))

  // Paused task offers Resume -> 1-tap task-resume.
  await press('[data-testid="backlot-task-T2"] [data-testid="backlot-task-menu"]')
  await vi.waitFor(() => expect(menuState.items.map(i => i.label)).toEqual(['Priority…', 'Resume', 'Abandon…']))
  await clickMenuAction('Resume')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'task-resume',
    studio: 'acme-shop',
    task: 'T2',
  }))

  // Abandon… requires non-empty 1-line reason.
  await press('[data-testid="backlot-task-T1"] [data-testid="backlot-task-menu"]')
  await clickMenuAction('Abandon…')
  await wait('[data-testid="backlot-task-reason-sheet"]')
  expect($<HTMLButtonElement>('[data-testid="backlot-task-reason-submit"]')?.disabled).toBe(true)
  await type('[data-testid="backlot-task-reason-input"]', 'superseded by T4')
  await press('[data-testid="backlot-task-reason-submit"]')
  await vi.waitFor(() => expect(harness.writtenReqs.at(-1)?.action).toEqual({
    kind: 'task-abandon',
    studio: 'acme-shop',
    task: 'T1',
    reason: 'superseded by T4',
  }))
})

it('binds AppSheet routed prop to Boolean(route.query.studio) for phone Back vs ?studio= navigation', async () => {
  const router = useRouter()
  await router.replace('/')
  const s = studio({ id: 'acme-shop' })
  try {
    await mountSheet(s, { catalog: testCatalog })
    await wait('[data-testid="backlot-studio-sheet"]')
    expect(w!.findComponent(AppSheet).props('routed')).toBe(false)

    await router.replace('/?studio=acme-shop')
    await vi.waitFor(() => expect(w!.findComponent(AppSheet).props('routed')).toBe(true))
  }
  finally {
    await router.replace('/')
  }
})

it('refreshes when target.studioId changes to an uncached studio on the same machine/session and refreshes catalog on backlot-cat events', async () => {
  const studioA = studio({
    id: 'studio-a',
    title: 'Alpha Shop',
    roles: [role({ role: 'actor-t1-c1', runner: 'claude', model: 'sonnet', effort: 'high' })],
  })
  const studioB = studio({
    id: 'studio-b',
    title: 'Beta Shop',
    roles: [role({ role: 'actor-t2-c1', name: 'bob', runner: 'claude', model: 'sonnet', effort: 'high' })],
  })
  const initialCatalog: BacklotCatalog = {
    schema: 'backlot-catalog/1',
    runners: [{ runner: 'claude', status: 'found', needs_path: false, models: ['sonnet'], efforts: ['high'] }],
  }
  const { harness } = await mountSheet(studioA, { catalog: initialCatalog, withMenu: true })
  await wait('[data-testid="backlot-studio-sheet"]')
  expect(document.body.textContent).toContain('Alpha Shop')

  // Switching to an uncached studioId on the same machine/session triggers refresh automatically.
  harness.state.summary = summaryOf([studioA, studioB])
  activeRuntime!.store.openStudioSheet({ machine: '', studioId: 'studio-b' })
  await vi.waitFor(() => expect(document.body.textContent).toContain('Beta Shop'))

  // Live backlot-cat event refreshes catalog (includeCatalog: true) while Recast… modal is open.
  await press('[data-testid="backlot-role-actor-t2-c1"] [data-testid="backlot-role-menu"]')
  await clickMenuAction('Recast…')
  await wait('[data-testid="backlot-recast-sheet"]')
  expect($('[data-testid="backlot-recast-runner"] [data-value="codex"]')).toBeNull()

  harness.state.catalog = {
    schema: 'backlot-catalog/1',
    runners: [
      { runner: 'claude', status: 'found', needs_path: false, models: ['sonnet'], efforts: ['high'] },
      { runner: 'codex', status: 'found', needs_path: false, models: ['gpt-5.4'], efforts: ['high'] },
    ],
  }
  harness.emitDoc('backlot-cat', 2)
  await vi.waitFor(() => expect($('[data-testid="backlot-recast-runner"] [data-value="codex"]')).not.toBeNull())
})

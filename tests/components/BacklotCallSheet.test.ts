// Component tests for Header LOT pill, BacklotCallSheet, ordered Waiting on you,
// stopped-server command banner, setup card, Round-8 Exchange states, and Tell Hollywood.
import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, inject, nextTick, ref } from 'vue'
import BacklotHollywoodOpsSheet from '~/backlot/BacklotHollywoodOpsSheet.vue'
import BacklotCallSheet from '~/backlot/BacklotCallSheet.vue'
import BacklotHeaderPill from '~/backlot/BacklotHeaderPill.vue'
import { BACKLOT_RUNTIME_KEY, createBacklotRuntime, setBacklotRuntime } from '~/backlot/boot'
import { socketWake } from '~/composables/useHerdr'
import { panePath } from '~/composables/useWorkspaces'
import type { BacklotHostAdapter } from '~/backlot/adapter'
import type { BacklotCatalog, BacklotReqAction, BacklotReqDoc, BacklotResDoc, BacklotSummary } from '#shared/backlot'
import type { PublicAgent, PublicMachine } from '#shared/clientPlugins'
import type { SessionTab } from '~/utils/sessionTabs'

const global = { stubs: { UTooltip: { template: '<span><slot /></span>' } } }

function makeHarness(opts: {
  enabled?: boolean
  summary?: BacklotSummary | null
  catalog?: BacklotCatalog | null
  agents?: PublicAgent[]
  ackResult?: (action: BacklotReqAction) => Record<string, unknown>
} = {}) {
  const enabled = ref(opts.enabled ?? true)
  const sessionPref = ref<string | undefined>(undefined)
  const sessionTabs = ref<SessionTab[]>([
    { key: '', name: 'default', primary: true },
    { key: 'work', name: 'work', primary: false },
  ])
  let currentSummary = opts.summary ?? null
  let currentCatalog = opts.catalog ?? null
  let currentReqDoc: BacklotReqDoc | null = null
  let currentResDoc: BacklotResDoc | null = null
  let reqVersion = 0
  let resVersion = 0
  const reads: string[] = []
  let currentAgents: PublicAgent[] = opts.agents ?? []
  const machines: PublicMachine[] = [{ id: 'host-a', groupKey: 'host-a', label: 'host-a', local: true, status: 'up' }]
  const openedPanes: string[] = []
  const writes: Array<{ name: string, value: BacklotReqDoc }> = []
  const docListeners = new Set<(ev: { name: string, session?: string, machine?: string, version?: number | string }) => void>()
  const agentListeners = new Set<(agents: PublicAgent[], machines: PublicMachine[]) => void>()

  const adapter: BacklotHostAdapter = {
    apiVersion: 1,
    agents: () => currentAgents,
    machines: () => machines,
    onAgents: (cb) => {
      agentListeners.add(cb)
      return () => agentListeners.delete(cb)
    },
    resolveRoleAgent: (studio, role) => {
      if (role.role === 'hollywood') {
        return currentAgents.find(a => a.labels['backlot.role'] === 'hollywood') ?? null
      }
      return currentAgents.find(a => a.labels['backlot.studio'] === studio && a.labels['backlot.role'] === role.role) ?? null
    },
    open: async (agentId) => {
      openedPanes.push(agentId)
      return true
    },
    sheet: { open: () => {}, close: () => {} },
    draft: { get: () => '', set: () => {}, insert: () => {} },
    readDoc: async (name) => {
      reads.push(name)
      if (name === 'backlot' && currentSummary) {
        return { status: 200, value: currentSummary, etag: '"s1"' }
      }
      if (name === 'backlot-cat' && currentCatalog) {
        return { status: 200, value: currentCatalog, etag: '"c1"' }
      }
      if (name === 'plugin.backlot.req' && currentReqDoc) {
        return { status: 200, value: currentReqDoc, etag: `"${reqVersion}"` }
      }
      if (name === 'plugin.backlot.res' && currentResDoc) {
        return { status: 200, value: currentResDoc, etag: `"${resVersion}"` }
      }
      return { status: 404, etag: null }
    },
    onDoc: (cb) => {
      docListeners.add(cb)
      return () => docListeners.delete(cb)
    },
    writeDoc: async (name, value) => {
      writes.push({ name, value })
      reqVersion += 1
      currentReqDoc = value
      const existingAcks = currentResDoc?.acks ?? []
      const newAcks = value.queue.map(item => ({
        req_id: item.req_id,
        ts_ms: Date.now(),
        ok: true,
        result: opts.ackResult ? opts.ackResult(item.action) : {},
      }))
      resVersion += 1
      currentResDoc = { schema: 'backlot-res/1', acks: [...existingAcks, ...newAcks] }
      queueMicrotask(() => docListeners.forEach(cb => cb({ name: 'plugin.backlot.res' })))
      return { ok: true, status: 200, version: reqVersion, etag: `"${reqVersion}"` }
    },
    storage: { get: () => null, set: () => {}, remove: () => {} },
  }

  const runtime = createBacklotRuntime({ enabled, sessionPref, sessionTabs, adapter })
  setBacklotRuntime(runtime)
  return {
    runtime,
    enabled,
    sessionPref,
    openedPanes,
    writes,
    reads,
    setCatalog(next: BacklotCatalog | null) {
      currentCatalog = next
      docListeners.forEach(cb => cb({ name: 'backlot-cat' }))
    },
    setSummary(next: BacklotSummary | null) {
      currentSummary = next
      docListeners.forEach(cb => cb({ name: 'backlot' }))
    },
    setAgents(next: PublicAgent[]) {
      currentAgents = next
      agentListeners.forEach(cb => cb(currentAgents, machines))
    },
  }
}

const daemonAgent: PublicAgent = {
  id: 'w0:p1',
  machine: null,
  name: 'backlot-server',
  title: 'backlot-server',
  agent: null,
  status: null,
  labels: { 'backlot.role': 'server' },
}

const hollywoodAgent: PublicAgent = {
  id: 'w0:p2',
  machine: null,
  name: 'hollywood',
  title: 'hollywood',
  agent: null,
  status: 'working',
  labels: { 'backlot.role': 'hollywood' },
}

const actorAgent: PublicAgent = {
  id: 'w1:p1',
  machine: null,
  name: 'alice',
  title: 'alice',
  agent: 'claude',
  status: 'waiting',
  labels: { 'backlot.studio': 'acme-shop', 'backlot.role': 'actor' },
}

const sampleCatalog: BacklotCatalog = {
  schema: 'backlot-catalog/1',
  updated_ms: 1_700_000_000_000,
  backlot_version: '0.4.20',
  runners: [{ runner: 'claude', status: 'available', models: ['sonnet', 'opus'], efforts: ['high', 'medium'] }],
  hollywood_cfg: { configured: true, runner: 'claude', model: 'sonnet', effort: 'high' },
}

afterEach(() => {
  setBacklotRuntime(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('renders nothing for Header LOT pill when disabled or no data, and only applies .blocked when blockingCount > 0', async () => {
  const nonBlockingSummary: BacklotSummary = {
    schema: 'backlot/1',
    updated_ms: 1_700_000_000_000,
    backlot_version: '0.4.20',
    hollywood: {
      state: 'working',
      work: 'working',
      doing: 'Checking suite',
      cards: [{ id: 'c1', studio: 'acme-shop', action: 'deliver', why: 'Ship changes' }],
      exchange: [],
    },
    studios: [{
      id: 'acme-shop',
      title: 'Acme Shop',
      state: 'ready',
      attention: null,
      ready_to_finish: true,
      tasks_done: 2,
      tasks_total: 2,
      next: 'Finish',
      error: null,
      roles: [{ role: 'actor', name: 'alice', status: 'working', working: true, attention: null, asks: 'Port?', failed: null, terminal: 'w1:p1' }],
    }],
  }

  const h = makeHarness({ enabled: false, summary: nonBlockingSummary, catalog: sampleCatalog, agents: [daemonAgent] })
  await h.runtime.start()

  const pill = await mountSuspended(BacklotHeaderPill, { global })
  try {
    expect(pill.find('[data-testid="backlot-header-pill"]').exists()).toBe(false)

    h.enabled.value = true
    await vi.waitFor(() => expect(pill.find('[data-testid="backlot-header-pill"]').exists()).toBe(true))
    expect(pill.get('[data-testid="backlot-header-pill"]').classes()).not.toContain('blocked')
    expect(pill.get('[data-testid="backlot-lot-studios"]').text()).toBe('1')
    expect(pill.find('[data-testid="backlot-lot-bucket-asks"]').exists()).toBe(true)
    expect(pill.find('[data-testid="backlot-lot-bucket-cards"]').exists()).toBe(true)
    expect(pill.find('[data-testid="backlot-lot-bucket-ready"]').exists()).toBe(true)

    await pill.get('[data-testid="backlot-lot-bucket-cards"]').trigger('click')
    expect(h.runtime.callSheetOpen.value).toBe(true)
    expect(h.runtime.callSheetBucket.value).toBe('cards')

    h.setSummary({
      ...nonBlockingSummary,
      hollywood: { ...nonBlockingSummary.hollywood, state: 'blocked', work: 'blocked', attention_user: true },
    })
    await vi.waitFor(() => expect(pill.get('[data-testid="backlot-header-pill"]').classes()).toContain('blocked'))
  }
  finally {
    pill.unmount()
    h.runtime.stop()
  }
})

it('shows ordered Waiting on you with zero Allow/Deny buttons, Studio navigation, and Tell Hollywood over reqQueue', async () => {
  const summary: BacklotSummary = {
    schema: 'backlot/1',
    updated_ms: 1_700_000_000_000,
    backlot_version: '0.4.20',
    hollywood: {
      state: 'blocked',
      work: 'blocked',
      attention_user: true,
      runner: 'claude',
      model: 'sonnet',
      effort: 'high',
      headline: 'Review acme-shop delivery',
      cards: [{ id: 'c1', studio: 'acme-shop', action: 'deliver', why: 'Tests pass on host-a' }],
      exchange: [
        ...Array.from({ length: 9 }, (_, i) => ({ seq: i + 1, kind: 'report' as const, from: 'hollywood', text: `Report ${i + 1}` })),
        { seq: 10, kind: 'ask' as const, from: 'hollywood', text: 'Should we deliver acme-shop?' },
      ],
    },
    studios: [{
      id: 'acme-shop',
      title: 'Acme Shop',
      state: 'ready',
      attention: null,
      ready_to_finish: true,
      tasks_done: 3,
      tasks_total: 3,
      next: 'Deliver branch',
      error: null,
      roles: [
        { role: 'actor', name: 'alice', status: 'blocked', working: false, attention: 'Confirm overwrite?', attention_user: true, attention_seq: 1, asks: 'Use port 4000?', failed: null, terminal: 'w1:p1' },
      ],
    }],
  }

  const h = makeHarness({ summary, catalog: sampleCatalog, agents: [daemonAgent, hollywoodAgent, actorAgent] })
  await h.runtime.start()
  h.runtime.openCallSheet('urgent')

  const sheet = await mountSuspended(BacklotCallSheet, { global, attachTo: document.body })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-call-sheet"]')).not.toBeNull())
    const bucketText = document.querySelector('.bl-cs-bucket-bar')?.textContent ?? ''
    expect(bucketText).toContain('1 studio')
    expect(bucketText).toContain('1 ask')
    expect(bucketText).toContain('1 card')
    expect(bucketText).not.toContain('1 asks')
    expect(bucketText).not.toContain('1 cards')
    const kinds = Array.from(document.querySelectorAll('[data-waiting-kind]')).map(el => el.getAttribute('data-waiting-kind'))
    expect(kinds).toEqual(['role-prompt', 'hollywood-blocked', 'role-ask', 'card', 'studio-ready'])

    // Principle 1: zero Allow / Deny buttons anywhere in BacklotCallSheet.
    const sheetButtons = Array.from(document.querySelector('[data-testid="backlot-call-sheet"]')!.querySelectorAll('button'))
    const buttonTexts = sheetButtons.map(b => b.textContent?.trim().toLowerCase() ?? '')
    expect(buttonTexts).not.toContain('allow')
    expect(buttonTexts).not.toContain('deny')
    expect(buttonTexts).toContain('open terminal')
    expect(buttonTexts).toContain('apply')

    // Round-8 Exchange shows asks state + 8-line focus + Show earlier toggle.
    expect(document.querySelector('[data-testid="backlot-exchange-status"]')?.getAttribute('data-exchange-state')).toBe('asks')
    expect(document.querySelectorAll('[data-testid="backlot-exchange-feed"] .bl-ex-turn')).toHaveLength(8)
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-exchange-toggle"]')!.click()
    await nextTick()
    expect(document.querySelectorAll('[data-testid="backlot-exchange-feed"] .bl-ex-turn')).toHaveLength(10)

    // Tell Hollywood sends request via reqQueue.
    const input = document.querySelector<HTMLInputElement>('[data-testid="backlot-tell-hollywood-input"] input, input[data-testid="backlot-tell-hollywood-input"]')!
    input.value = 'Deliver acme-shop now'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document.querySelector<HTMLFormElement>('[data-testid="backlot-tell-hollywood-form"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(h.writes.some(w => w.value.queue.some(item => item.action.kind === 'tell-hollywood'))).toBe(true))

    // Card Apply uses exact { kind: 'card-apply', id: 'c1' } payload.
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-card-apply"]')!.click()
    await vi.waitFor(() => expect(h.writes.some(w => w.value.queue.some(item => {
      const a = item.action
      return a.kind === 'card-apply' && a.id === 'c1'
    }))).toBe(true))

    // Open terminal on blocking prompt resolves actor pane and closes Call Sheet.
    const openBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="backlot-waiting-open"]'))
    openBtns[0]!.click()
    await vi.waitFor(() => expect(h.openedPanes).toContain('w1:p1'))
    expect(h.runtime.callSheetOpen.value).toBe(false)

    // Clicking Studio row switches to BacklotStudioSheet.
    h.runtime.openCallSheet()
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-call-studio-acme-shop"]')!.click()
    await nextTick()
    expect(h.runtime.callSheetOpen.value).toBe(false)
    expect(h.runtime.studioSheetTarget.value?.studioId).toBe('acme-shop')
  }
  finally {
    sheet.unmount()
    h.runtime.stop()
  }
})

it('shows stopped-server banner with Copy button when no daemon pane is live, and renders Setup card when unconfigured', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

  const unconfiguredCatalog: BacklotCatalog = {
    ...sampleCatalog,
    hollywood_cfg: { configured: false, runner: '', model: '', effort: '' },
  }
  const h = makeHarness({
    summary: { schema: 'backlot/1', updated_ms: 1_700_000_000_000, backlot_version: '0.4.20', studios: [] },
    catalog: unconfiguredCatalog,
    agents: [],
  })
  await h.runtime.start()
  h.runtime.openCallSheet()

  const sheet = await mountSuspended(BacklotCallSheet, { global, attachTo: document.body })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-stopped-banner"]')).not.toBeNull())
    const stoppedCmd = document.querySelector('[data-testid="backlot-stopped-cmd"]')
    expect(stoppedCmd?.textContent).toBe('backlot server start')
    expect(stoppedCmd?.classList.contains('bl-cs-code')).toBe(true)
    h.sessionPref.value = 'work'
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="backlot-stopped-cmd"]')?.textContent).toBe('backlot server start --session work')
    })
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-copy-start-cmd"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))

    // Once daemon starts, Setup card form submits hollywood-setup over reqQueue.
    h.setAgents([daemonAgent])
    await nextTick()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-setup-submit"]')).not.toBeNull())
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-setup-submit"]')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(h.writes.some(w => w.value.queue.some(item => item.action.kind === 'hollywood-setup'))).toBe(true))
  }
  finally {
    sheet.unmount()
    h.runtime.stop()
  }
})

it('provides shared runtime via BACKLOT_RUNTIME_KEY and wakes store on socketWake and visibilitychange when enabled', async () => {
  expect(BACKLOT_RUNTIME_KEY).toBe(Symbol.for('wherdr.backlot.runtime'))

  const Probe = defineComponent({
    setup() {
      return { provided: inject(Symbol.for('wherdr.backlot.runtime')) as Record<string, unknown> | undefined }
    },
    template: '<span data-testid="probe" />',
  })
  const probeMount = await mountSuspended(Probe)
  try {
    const provided = (probeMount.vm as unknown as { provided?: Record<string, unknown> }).provided
    expect(provided).toBeTruthy()
    expect(provided?.adapter).toBeTruthy()
    expect(provided?.store).toBeTruthy()
    expect(provided?.queue).toBeTruthy()
    expect(provided?.queue).toBe(provided?.reqQueue)
  }
  finally {
    probeMount.unmount()
  }

  const h = makeHarness({
    enabled: true,
    summary: {
      schema: 'backlot/1',
      updated_ms: 1_700_000_000_000,
      backlot_version: '0.4.20',
      studios: [],
    },
  })
  expect(h.runtime.queue).toBe(h.runtime.reqQueue)

  let hiddenFlag = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenFlag })
  try {
    await h.runtime.start()
    const baseReads = h.reads.filter(r => r === 'backlot').length
    expect(baseReads).toBeGreaterThanOrEqual(1)

    socketWake.value += 1
    await vi.waitFor(() => {
      expect(h.reads.filter(r => r === 'backlot').length).toBeGreaterThan(baseReads)
    })

    const afterSocketReads = h.reads.filter(r => r === 'backlot').length
    hiddenFlag = true
    document.dispatchEvent(new Event('visibilitychange'))
    await nextTick()
    expect(h.reads.filter(r => r === 'backlot').length).toBe(afterSocketReads)

    hiddenFlag = false
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => {
      expect(h.reads.filter(r => r === 'backlot').length).toBeGreaterThan(afterSocketReads)
    })

    const beforeDisableReads = h.reads.filter(r => r === 'backlot').length
    h.enabled.value = false
    await nextTick()
    socketWake.value += 1
    document.dispatchEvent(new Event('visibilitychange'))
    await nextTick()
    expect(h.reads.filter(r => r === 'backlot').length).toBe(beforeDisableReads)
  }
  finally {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    h.runtime.stop()
  }
})

it('navigates via captured router outside setup(), closes both sheets, and normalizes bucket casing', async () => {
  const pushStates: Array<{ to: string, callSheetOpen: boolean, studioSheetTarget: unknown }> = []
  let runtimeRef: ReturnType<typeof createBacklotRuntime> | null = null
  const push = vi.fn(async (to: string) => {
    pushStates.push({
      to,
      callSheetOpen: runtimeRef ? runtimeRef.callSheetOpen.value : true,
      studioSheetTarget: runtimeRef ? runtimeRef.studioSheetTarget.value : 'unset',
    })
    return undefined
  })
  const runtime = createBacklotRuntime({
    enabled: ref(true),
    sessionPref: ref<string | undefined>(undefined),
    sessionTabs: ref<SessionTab[]>([{ key: '', name: 'default', primary: true }]),
    hostDeps: {
      getState: () => ({
        allSessions: null,
        active: {
          ok: true,
          workspaces: [],
          panes: [{
            id: 'pane-director',
            workspace: 'w1',
            tab: 't1',
            index: 0,
            title: 'dir',
            labels: { 'backlot.studio': 'alpha', 'backlot.role': 'director' },
          } as never],
        },
      }),
      subscribeAgents: () => () => {},
      readDoc: async () => ({ status: 404, etag: null }),
      writeDoc: async () => ({ ok: true, status: 200, version: 1, etag: 'e1' }),
      onDoc: () => () => {},
    },
  })
  runtimeRef = runtime
  runtime.setRouter({ push })
  await runtime.start()
  try {
    runtime.openCallSheet('Cards')
    expect(runtime.callSheetOpen.value).toBe(true)
    expect(runtime.callSheetBucket.value).toBe('cards')
    runtime.openStudioSheet('alpha')
    expect(runtime.studioSheetTarget.value).toEqual({ machine: '', studioId: 'alpha' })

    const opened = await runtime.openRole('alpha', { role: 'director', terminal: null })
    expect(opened).toBe(true)
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith(panePath('pane-director'))
    expect(pushStates).toEqual([{
      to: panePath('pane-director'),
      callSheetOpen: false,
      studioSheetTarget: null,
    }])
  }
  finally {
    runtime.stop()
  }
})

it('attaches zero visibilitychange listeners while disabled and removes them when disabled later', async () => {
  const addSpy = vi.spyOn(document, 'addEventListener')
  const removeSpy = vi.spyOn(document, 'removeEventListener')
  const countVis = (spy: typeof addSpy) => spy.mock.calls.filter(args => args[0] === 'visibilitychange').length

  const enabled = ref(false)
  const runtime = createBacklotRuntime({
    enabled,
    sessionPref: ref<string | undefined>(undefined),
    sessionTabs: ref<SessionTab[]>([{ key: '', name: 'default', primary: true }]),
    hostDeps: {
      getState: () => ({ allSessions: null, active: null }),
      subscribeAgents: () => () => {},
      readDoc: async () => ({ status: 404, etag: null }),
      writeDoc: async () => ({ ok: true, status: 200, version: 1, etag: 'e1' }),
      onDoc: () => () => {},
    },
  })
  try {
    await runtime.start()
    expect(countVis(addSpy)).toBe(0)

    enabled.value = true
    await nextTick()
    expect(countVis(addSpy)).toBe(1)

    enabled.value = false
    await nextTick()
    expect(countVis(removeSpy)).toBe(1)
  }
  finally {
    runtime.stop()
    addSpy.mockRestore()
    removeSpy.mockRestore()
  }
})

it('uses BacklotIdentityPicker for Hollywood setup and supports Agent… switch/status/cancel and Restart… on configured strip', async () => {
  const multiRunnerCatalog: BacklotCatalog = {
    schema: 'backlot-catalog/1',
    updated_ms: 1_700_000_000_000,
    backlot_version: '0.4.20',
    runners: [
      { runner: 'claude', status: 'available', needs_path: false, models: ['sonnet', 'opus'], efforts: ['high', 'medium'] },
      { runner: 'codex', status: 'available', needs_path: false, models: ['gpt-5.4', 'gpt-5.3-codex'], efforts: ['xhigh', 'high', 'medium'] },
    ],
    hollywood_cfg: { configured: false },
  }
  const summaryUnconfigured: BacklotSummary = {
    schema: 'backlot/1',
    updated_ms: 1_700_000_000_000,
    backlot_version: '0.4.20',
    studios: [],
  }

  let switchStatusReply: Record<string, unknown> = { active: false }
  const h = makeHarness({
    enabled: true,
    summary: summaryUnconfigured,
    catalog: multiRunnerCatalog,
    agents: [daemonAgent],
    ackResult: (action) => {
      if (action.kind === 'hollywood-switch-status') return switchStatusReply
      if (action.kind === 'hollywood-switch') {
        return {
          action: 'queued',
          handoff: { phase: 'draining', runner: action.runner, model: action.model, ...(action.effort ? { effort: action.effort } : {}) },
        }
      }
      if (action.kind === 'hollywood-switch-cancel') {
        return {
          action: 'cancel-requested',
          handoff: { status: 'cancelling', runner: 'codex', message: 'Cancel queued' },
        }
      }
      return {}
    },
  })
  await h.runtime.start()
  h.runtime.openCallSheet('all')

  const sheet = await mountSuspended(BacklotCallSheet, { global, attachTo: document.body })
  try {
    // 1. Setup via BacklotIdentityPicker cascading to codex defaults.
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-setup-runner"]')).not.toBeNull())
    document.querySelector('[data-testid="backlot-setup-runner"] [data-value="codex"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(document.querySelector('[data-testid="backlot-setup-model"] [data-state="on"]')?.getAttribute('data-value')).toBe('gpt-5.4')
    document.querySelector('[data-testid="backlot-setup-submit"]')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => {
      const setupWrite = h.writes.find(w => w.value.queue.some(q => q.action.kind === 'hollywood-setup'))
      expect(setupWrite?.value.queue[0]?.action).toEqual({
        kind: 'hollywood-setup',
        runner: 'codex',
        model: 'gpt-5.4',
        effort: 'high',
      })
    })

    // 2. Switch to configured Hollywood strip and exercise Agent… + Restart….
    h.setCatalog({
      ...multiRunnerCatalog,
      hollywood_cfg: { configured: true, runner: 'claude', model: 'sonnet', effort: 'high' },
    })
    h.setSummary({
      schema: 'backlot/1',
      updated_ms: 1_700_000_001_000,
      backlot_version: '0.4.20',
      hollywood: {
        state: 'working',
        work: 'working',
        runner: 'claude',
        model: 'sonnet',
        effort: 'high',
        cards: [],
        exchange: [],
      },
      studios: [],
    })
    h.setAgents([daemonAgent, hollywoodAgent])
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-hollywood-strip"]')).not.toBeNull())

    // Agent… opens modal: idle status disables Cancel switch and shows "No active agent switch".
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-agent"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-hollywood-agent-sheet"]')).not.toBeNull())
    await vi.waitFor(() => {
      expect(h.writes.some(w => w.value.queue.some(q => q.action.kind === 'hollywood-switch-status'))).toBe(true)
    })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="backlot-hollywood-switch-status"]')?.textContent).toContain('No active agent switch')
      expect(document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-switch-cancel"]')?.disabled).toBe(true)
    })

    // Queued switch stores action=queued + nested handoff on hollywoodSwitchStatus.
    document.querySelector('[data-testid="backlot-hollywood-picker-runner"] [data-value="codex"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-switch-submit"]')!.click()
    await vi.waitFor(() => {
      const sw = h.writes.at(-1)?.value.queue.at(-1)?.action
      expect(sw).toEqual({ kind: 'hollywood-switch', runner: 'codex', model: 'gpt-5.4', effort: 'high' })
    })
    await vi.waitFor(() => {
      expect(h.runtime.hollywoodSwitchStatus.value).toEqual({
        action: 'queued',
        handoff: { phase: 'draining', runner: 'codex', model: 'gpt-5.4', effort: 'high' },
      })
    })

    // Reopen Agent… with active: true handoff, verify summary + enabled Cancel switch, then Cancel switch retains res.result.
    switchStatusReply = {
      active: true,
      handoff: { status: 'switching', phase: 'handoff', state: 'draining', runner: 'codex', model: 'gpt-5.4', effort: 'high', detail: 'Turn finishing' },
    }
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-agent"]')!.click()
    await vi.waitFor(() => {
      const statusText = document.querySelector('[data-testid="backlot-hollywood-switch-status"]')?.textContent ?? ''
      expect(statusText).toContain('switching · handoff · draining · codex · gpt-5.4 · high · Turn finishing')
      expect(document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-switch-cancel"]')?.disabled).toBe(false)
    })

    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-switch-cancel"]')!.click()
    await vi.waitFor(() => {
      const cancelAct = h.writes.at(-1)?.value.queue.at(-1)?.action
      expect(cancelAct).toEqual({ kind: 'hollywood-switch-cancel' })
    })
    await vi.waitFor(() => {
      expect(h.runtime.hollywoodSwitchStatus.value).toEqual({
        action: 'cancel-requested',
        handoff: { status: 'cancelling', runner: 'codex', message: 'Cancel queued' },
      })
    })

    // Reopening Agent… with cancel-requested keeps summary visible (not "No active agent switch") and disables Cancel switch.
    switchStatusReply = {
      active: false,
      action: 'cancel-requested',
      handoff: { status: 'cancelling', runner: 'codex', message: 'Cancel queued' },
    }
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-agent"]')!.click()
    await vi.waitFor(() => {
      const statusText = document.querySelector('[data-testid="backlot-hollywood-switch-status"]')?.textContent ?? ''
      expect(statusText).toContain('cancel-requested · cancelling · codex · Cancel queued')
      expect(statusText).not.toContain('No active agent switch')
      expect(document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-switch-cancel"]')?.disabled).toBe(true)
    })
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-agent-sheet"] button:not([data-testid])')?.click()
    await nextTick()

    // Restart… sends restart with person: 'hollywood', fresh, reason.
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-restart"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-hollywood-restart-sheet"]')).not.toBeNull())
    document.querySelector('[data-testid="backlot-hollywood-restart-mode"] [data-value="fresh"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    const reasonEl = document.querySelector<HTMLInputElement>('[data-testid="backlot-hollywood-restart-reason"]')!
    reasonEl.value = 'reset context'
    reasonEl.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-restart-submit"]')!.click()
    await vi.waitFor(() => {
      const restartAct = h.writes.at(-1)?.value.queue.at(-1)?.action
      expect(restartAct).toEqual({
        kind: 'restart',
        person: 'hollywood',
        fresh: true,
        reason: 'reset context',
      })
    })
  }
  finally {
    sheet.unmount()
    h.runtime.stop()
    document.body.innerHTML = ''
  }
})

it('formats BacklotHollywoodOpsSheet switchSummary across flat fallback, queued, cancel-requested, and idle disabled edge cases', async () => {
  const switchStatus = ref<Record<string, unknown> | null>(null)
  const Host = defineComponent({
    components: { BacklotHollywoodOpsSheet },
    setup: () => ({
      switchStatus,
      runners: [],
    }),
    template: `
      <BacklotHollywoodOpsSheet
        mode="agent"
        :hollywood="null"
        :hollywood-cfg="{ configured: true, runner: 'claude', model: 'sonnet', effort: 'high' }"
        :runners="runners"
        :busy="false"
        error=""
        :switch-status="switchStatus"
        :stopped="false"
      />
    `,
  })

  const sheet = await mountSuspended(Host, { attachTo: document.body })
  try {
    const cancelBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="backlot-hollywood-switch-cancel"]')!
    const summaryText = () => document.querySelector('.bl-ops-status-text')?.textContent?.trim()

    // Null / empty / active: false without queued or cancel-requested => inactive + disabled.
    expect(summaryText()).toBe('No active agent switch')
    expect(cancelBtn().disabled).toBe(true)

    switchStatus.value = { active: false, handoff: { runner: 'codex', model: 'gpt-5.4' } }
    await nextTick()
    expect(summaryText()).toBe('No active agent switch')
    expect(cancelBtn().disabled).toBe(true)

    // Flat fallback without nested handoff keeps Cancel switch enabled when active status is switching.
    switchStatus.value = { status: 'switching', phase: 'handoff', runner: 'codex', model: 'gpt-5.4', effort: 'high', message: 'Applying switch' }
    await nextTick()
    expect(summaryText()).toBe('switching · handoff · codex · gpt-5.4 · high · Applying switch')
    expect(cancelBtn().disabled).toBe(false)

    // active: false with action=queued remains cancellable and displays queued + nested handoff.
    switchStatus.value = { active: false, action: 'queued', handoff: { runner: 'codex', model: 'gpt-5.4', effort: 'xhigh' } }
    await nextTick()
    expect(summaryText()).toBe('queued · codex · gpt-5.4 · xhigh')
    expect(cancelBtn().disabled).toBe(false)

    // active: false with action=cancel-requested displays summary instead of No active agent switch, with Cancel switch disabled.
    switchStatus.value = { active: false, action: 'cancel-requested', handoff: { detail: 'Cancellation pending' } }
    await nextTick()
    expect(summaryText()).toBe('cancel-requested · Cancellation pending')
    expect(cancelBtn().disabled).toBe(true)
  }
  finally {
    sheet.unmount()
    document.body.innerHTML = ''
  }
})

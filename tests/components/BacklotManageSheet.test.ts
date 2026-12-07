// Component tests for W5b Studio Management sheets (Manage, New Studio, Cast Editor, Archive/Finish/Prune/Delete/Restore).
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BacklotCallSheet from '~/backlot/BacklotCallSheet.vue'
import BacklotStudioSheet from '~/backlot/BacklotStudioSheet.vue'
import BacklotManageSheet from '~/backlot/BacklotManageSheet.vue'
import BacklotNewStudioSheet from '~/backlot/BacklotNewStudioSheet.vue'
import BacklotCastEditor from '~/backlot/BacklotCastEditor.vue'
import BacklotArchiveSheet from '~/backlot/BacklotArchiveSheet.vue'
import { createCastDraft, extractArchivedRestoreTarget, pickRoleDefaults, renderCastToml } from '~/backlot/castToml'
import { computeConfirmToken } from '~/backlot/reqQueue'
import { setBacklotRuntime, createBacklotRuntime } from '~/backlot/boot'
import { setToaster } from '~/composables/useHerdr'
import type { BacklotHostAdapter } from '~/backlot/adapter'
import type { BacklotCatalog, BacklotReqAction, BacklotReqDoc, BacklotResDoc, BacklotSummary } from '#shared/backlot'
import type { PublicAgent, PublicMachine } from '#shared/clientPlugins'
import type { SessionTab } from '~/utils/sessionTabs'

const global = {
  stubs: {
    UTooltip: { template: '<span><slot /></span>' },
  },
}

async function pickDomChoice(testId: string, valOrLabel: string) {
  const root = document.querySelector(`[data-testid="${testId}"]`)
  const btns = [...(root?.querySelectorAll('button') ?? [])]
  const match = btns.find(b =>
    b.getAttribute('data-value') === valOrLabel
    || b.getAttribute('value') === valOrLabel
    || b.textContent?.trim().toLowerCase() === valOrLabel.toLowerCase(),
  )
  expect(match).toBeTruthy()
  ;(match as HTMLButtonElement).click()
  await nextTick()
}

interface ToastCall {
  title?: string
  description?: string
  actions?: Array<{ label: string, onClick?: () => void }>
}

function makeHarness(opts: {
  summary?: BacklotSummary | null
  catalog?: BacklotCatalog | null
  handleAction?: (action: BacklotReqAction, confirmToken: string | null) => Promise<{ ok: boolean, code?: string, error?: string, result?: Record<string, unknown> }>
} = {}) {
  const enabled = ref(true)
  const sessionPref = ref<string | undefined>(undefined)
  const sessionTabs = ref<SessionTab[]>([{ key: '', name: 'default', primary: true }])
  let currentSummary = opts.summary ?? null
  let currentCatalog = opts.catalog ?? null
  let currentReqDoc: BacklotReqDoc | null = null
  let currentResDoc: BacklotResDoc | null = null
  let reqVersion = 0
  let resVersion = 0
  const machines: PublicMachine[] = [{ id: 'host-a', groupKey: 'host-a', label: 'host-a', local: true, status: 'up' }]
  const agents: PublicAgent[] = []
  const reqHistory: Array<{ action: BacklotReqAction, confirm_token: string | null }> = []
  const docListeners = new Set<(ev: { name: string, session?: string, machine?: string, version?: number | string }) => void>()

  const adapter: BacklotHostAdapter = {
    apiVersion: 1,
    agents: () => agents,
    machines: () => machines,
    onAgents: () => () => {},
    resolveRoleAgent: () => null,
    open: async () => true,
    sheet: { open: () => {}, close: () => {} },
    draft: { get: () => '', set: () => {}, insert: () => {} },
    readDoc: async (name) => {
      if (name === 'backlot' && currentSummary) return { status: 200, value: currentSummary, etag: '"s1"' }
      if (name === 'backlot-cat' && currentCatalog) return { status: 200, value: currentCatalog, etag: '"c1"' }
      if (name === 'plugin.backlot.req' && currentReqDoc) return { status: 200, value: currentReqDoc, etag: `"${reqVersion}"` }
      if (name === 'plugin.backlot.res' && currentResDoc) return { status: 200, value: currentResDoc, etag: `"${resVersion}"` }
      return { status: 404, etag: null }
    },
    onDoc: (cb) => {
      docListeners.add(cb)
      return () => docListeners.delete(cb)
    },
    writeDoc: async (_name, value) => {
      reqVersion += 1
      currentReqDoc = value
      const existingAcks = currentResDoc?.acks ?? []
      const newAcks = await Promise.all(value.queue.map(async (item) => {
        reqHistory.push({ action: item.action, confirm_token: item.confirm_token })
        const res = opts.handleAction
          ? await opts.handleAction(item.action, item.confirm_token)
          : { ok: true, result: { ok: true } }
        return {
          req_id: item.req_id,
          ts_ms: Date.now(),
          ok: res.ok,
          ...(res.error ? { error: res.error } : {}),
          ...(res.result ? { result: res.result } : {}),
        }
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
    reqHistory,
    setSummary(next: BacklotSummary | null) {
      currentSummary = next
      docListeners.forEach(cb => cb({ name: 'backlot' }))
    },
    setCatalog(next: BacklotCatalog | null) {
      currentCatalog = next
      docListeners.forEach(cb => cb({ name: 'backlot-cat' }))
    },
  }
}

const baseCatalog: BacklotCatalog = {
  schema: 'backlot-catalog/1',
  server_id: 'srv-1',
  ts_ms: 1_700_000_000_000,
  runners: [
    { runner: 'claude', status: 'ready', needs_path: false, models: ['claude-sonnet-4-5', 'claude-opus-4-1'], efforts: ['high', 'medium'] },
    { runner: 'codex', status: 'ready', needs_path: false, models: ['gpt-5-codex'], efforts: ['high', 'low'] },
  ],
  hollywood_cfg: { configured: true, runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high' },
  default_cast: {
    max_actors: 4,
    producer: { runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high', permission_profile: 'standard' },
    director: { runner: 'claude', model: 'claude-opus-4-1', effort: 'high', permission_profile: 'standard' },
    writer: { runner: 'codex', model: 'gpt-5-codex', effort: 'medium', permission_profile: 'standard' },
    candidates: [{ name: 'actor-a', runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high', permission_profile: 'worktree' }],
  },
  archived: [
    { name: 'acme-api-20261201', stamp: '20261201', studio: 'acme-api', repo: '/home/user/code/acme-api', requirement: 'API v1', last_ms: 1_700_000_000_000 },
  ],
  home: '/home/user',
}

const baseSummary: BacklotSummary = {
  schema: 'backlot/1',
  backlot_version: '0.6.28',
  updated_ms: 1_700_000_000_000,
  hollywood: { state: 'working', work: 'working', runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high', cards: [], exchange: [] },
  studios: [
    {
      id: 'acme-shop',
      title: 'Acme Shop',
      state: 'live',
      requirement_version: 2,
      open_reviews: 0,
      waiting: 0,
      ready_to_finish: true,
      tasks_done: 2,
      tasks_total: 2,
      repo: '/home/user/code/acme-shop',
      next: 'Ready to finish',
      roles: [{ role: 'producer', name: 'producer', state: 'live', work: 'waiting', standby: false, waiting: true }],
      tasks: [],
    },
    {
      id: 'acme-pay',
      title: 'Acme Pay',
      state: 'finished',
      requirement_version: 1,
      open_reviews: 0,
      waiting: 0,
      ready_to_finish: false,
      tasks_done: 1,
      tasks_total: 1,
      repo: '/home/user/code/acme-pay',
      next: 'Finished',
      roles: [],
      tasks: [],
    },
  ],
  accounts: [],
  agent_skill: null,
}

afterEach(() => {
  setBacklotRuntime(null)
  setToaster(null as unknown as Parameters<typeof setToaster>[0])
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

it('opens Manage sheet from BacklotCallSheet and Archive sheet from BacklotStudioSheet', async () => {
  const h = makeHarness({ summary: baseSummary, catalog: baseCatalog })
  await h.runtime.start()
  h.runtime.openCallSheet('all')

  const callSheet = await mountSuspended(BacklotCallSheet, { global, attachTo: document.body })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-studios-manage"]')).not.toBeNull())
    ;(document.querySelector('[data-testid="backlot-studios-manage"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-manage-sheet"]')).not.toBeNull())
    expect(document.querySelector('[data-testid="backlot-manage-studio-acme-shop"]')).not.toBeNull()
  }
  finally {
    callSheet.unmount()
  }

  h.runtime.openStudioSheet('acme-shop')
  const studioSheet = await mountSuspended(BacklotStudioSheet, {
    props: {
      adapter: h.runtime.adapter,
      store: h.runtime.store,
      queue: h.runtime.queue,
    },
    global,
    attachTo: document.body,
  })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-studio-archive"]')).not.toBeNull())
    ;(document.querySelector('[data-testid="backlot-studio-archive"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-archive-sheet"]')).not.toBeNull())
  }
  finally {
    studioSheet.unmount()
    h.runtime.stop()
  }
})

it('browses repos, edits default_cast via BacklotIdentityPicker, previews dry_run, and creates a new studio', async () => {
  const h = makeHarness({
    summary: baseSummary,
    catalog: baseCatalog,
    handleAction: async (action) => {
      if (action.kind === 'repos') {
        if (action.from === '/home/user/code/experimental') {
          return {
            ok: true,
            result: {
              cwd: '/home/user/code/experimental',
              entries: [
                { name: 'acme-lab', path: '/home/user/code/experimental/acme-lab', kind: 'repo', branch: 'main', in_use_studio: null },
              ],
            },
          }
        }
        return {
          ok: true,
          result: {
            cwd: '/home/user/code',
            entries: [
              { name: 'acme-shop', path: '/home/user/code/acme-shop', kind: 'repo', branch: 'main', in_use_studio: 'acme-shop' },
              { name: 'experimental', path: '/home/user/code/experimental', kind: 'dir', branch: null, in_use_studio: null },
            ],
          },
        }
      }
      if (action.kind === 'studio-new') {
        return {
          ok: true,
          result: {
            studio: action.id,
            title: action.title,
            repo: action.repo,
            ...(action.dry_run ? { dry_run: true, worktree_notes: ['claude uses standard permission mode'] } : { seq: 1 }),
          },
        }
      }
      return { ok: true, result: {} }
    },
  })
  await h.runtime.start()

  const open = ref(true)
  const w = await mountSuspended(BacklotNewStudioSheet, {
    props: {
      open: open.value,
      runners: baseCatalog.runners,
      defaultCast: baseCatalog.default_cast,
      home: baseCatalog.home,
      queue: h.runtime.queue,
      'onUpdate:open': (v: boolean) => { open.value = v },
    },
    global,
    attachTo: document.body,
  })

  try {
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'repos')).toBe(true))
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-repo-entry-experimental"]')).not.toBeNull())

    // Drill into directory then select repo entry
    ;(document.querySelector('[data-testid="backlot-repo-entry-experimental"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-repo-entry-acme-lab"]')).not.toBeNull())
    ;(document.querySelector('[data-testid="backlot-repo-entry-acme-lab"]') as HTMLButtonElement).click()
    await nextTick()

    const idInput = document.querySelector('[data-testid="backlot-new-studio-id"]') as HTMLInputElement
    const titleInput = document.querySelector('[data-testid="backlot-new-studio-title"]') as HTMLInputElement
    const repoInput = document.querySelector('[data-testid="backlot-new-studio-repo"]') as HTMLInputElement
    expect(repoInput.value).toBe('/home/user/code/experimental/acme-lab')
    expect(idInput.value).toBe('acme-lab')
    expect(titleInput.value).toBeTruthy()

    // Switch Producer runner in Cast Editor via BacklotIdentityPicker and verify cast TOML updates
    await pickDomChoice('cast-producer-runner', 'codex')
    await nextTick()
    const tomlEl = document.querySelector('[data-testid="backlot-cast-toml"]') as HTMLTextAreaElement
    expect(tomlEl.value).toContain('[producer]')
    expect(tomlEl.value).toContain('runner = "codex"')

    // Dry run first
    ;(document.querySelector('[data-testid="backlot-new-studio-dry-run"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-new' && r.action.dry_run === true)).toBe(true))
    expect(document.querySelector('[data-testid="backlot-new-studio-preview"]')?.textContent).toContain('claude uses standard permission mode')

    // Commit create
    ;(document.querySelector('[data-testid="backlot-new-studio-submit"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-new' && !r.action.dry_run)).toBe(true))
    const createReq = h.reqHistory.find(r => r.action.kind === 'studio-new' && !r.action.dry_run)!
    expect(createReq.action).toMatchObject({
      kind: 'studio-new',
      id: 'acme-lab',
      repo: '/home/user/code/experimental/acme-lab',
    })
  }
  finally {
    w.unmount()
    h.runtime.stop()
  }
})

it('enforces dry_run + exact confirm_token, dirty-worktree Force gate, and toast Restore in BacklotArchiveSheet', async () => {
  const toasts: ToastCall[] = []
  setToaster({
    clear: () => {},
    add: (t: ToastCall) => { toasts.push(t) },
  } as unknown as Parameters<typeof setToaster>[0])

  let catalogState: BacklotCatalog = { ...baseCatalog, archived: [...baseCatalog.archived] }
  const h = makeHarness({
    summary: baseSummary,
    catalog: catalogState,
    handleAction: async (action, confirmToken) => {
      if (action.kind === 'studio-finish') {
        return { ok: true, result: { studio: action.studio, seq: 1 } }
      }
      if (action.kind === 'studio-delete') {
        const dirty = !action.force
        const report = {
          studio: action.studio,
          dirty,
          dirty_worktrees: dirty ? ['work/t2'] : [],
          steps: [dirty ? 'dirty worktree work/t2 requires --force' : 'archive ledger & remove worktrees'],
          archive_name: `${action.studio}-20261208`,
        }
        const expected = await computeConfirmToken(report)
        if (action.dry_run) {
          return { ok: true, result: { report, confirm_token: expected } }
        }
        if (dirty) {
          return { ok: false, code: 'dirty_worktree', error: 'Dirty worktree requires --force' }
        }
        if (confirmToken !== expected) {
          return { ok: false, code: 'confirm_token_mismatch', error: 'Confirm token mismatch' }
        }
        catalogState = {
          ...catalogState,
          archived: [
            ...catalogState.archived,
            { name: `${action.studio}-20261208`, stamp: '20261208', studio: action.studio!, repo: '/home/user/code/acme-shop', requirement: 'Acme Shop', last_ms: 1_700_000_005_000 },
          ],
        }
        return { ok: true, result: { studio: action.studio, archived: `${action.studio}-20261208`, steps: report.steps } }
      }
      if (action.kind === 'studio-prune') {
        const report = {
          studios: [{ studio: action.studio ?? 'acme-pay', finished: true, dry_run: Boolean(action.dry_run), steps: ['remove worktree'] }],
        }
        const expected = await computeConfirmToken({ action: 'prune', studio: action.studio ?? 'acme-pay', force: Boolean(action.force) })
        if (action.dry_run) return { ok: true, result: { report, confirm_token: expected } }
        if (confirmToken !== expected) return { ok: false, error: 'Confirm token mismatch' }
        return { ok: true, result: report }
      }
      if (action.kind === 'studio-restore') {
        const renamed = Boolean(action.name) || action.archived === 'acme-shop-20261208'
        const target = action.name || (action.archived === 'acme-shop-20261208' ? 'acme-shop-restored' : 'acme-api')
        const report = { archived: action.archived, studio: target, renamed, steps: [`restore ${action.archived} as ${target}`] }
        const expected = renamed ? await computeConfirmToken(report) : null
        if (action.dry_run) return { ok: true, result: { report, ...(expected ? { confirm_token: expected } : {}) } }
        if (renamed && confirmToken !== expected) return { ok: false, error: 'Confirm token mismatch' }
        return { ok: true, result: { archived: action.archived, studio: target, renamed } }
      }
      return { ok: true, result: {} }
    },
  })
  await h.runtime.start()

  const w = await mountSuspended(BacklotArchiveSheet, {
    props: {
      open: true,
      mode: 'delete',
      'onUpdate:open': (v: boolean) => { void w.setProps({ open: v }) },
      studio: baseSummary.studios[0],
      studios: baseSummary.studios,
      archived: catalogState.archived,
      queue: h.runtime.queue,
      refreshCatalog: async () => {
        h.setCatalog(catalogState)
        await h.runtime.store.refresh(undefined, { includeCatalog: true })
      },
    },
    global,
    attachTo: document.body,
  })

  try {
    // Delete runs dry_run first and surfaces dirty worktree warning, blocking commit until Force is checked
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-delete' && r.action.dry_run === true)).toBe(true))
    const commitBtn = () => document.querySelector('[data-testid="backlot-archive-commit"]') as HTMLButtonElement
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-archive-dirty-warning"]')).not.toBeNull())
    expect(commitBtn().disabled).toBe(true)

    // Enable Force -> triggers fresh dry_run with force: true and unlocks Commit with matching confirm_token
    const forceHost = document.querySelector('[data-testid="backlot-archive-force"]') as HTMLElement
    ;(forceHost.querySelector('button') ?? forceHost).click()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-delete' && r.action.dry_run === true && r.action.force === true)).toBe(true))
    await vi.waitFor(() => expect(commitBtn().disabled).toBe(false))

    commitBtn().click()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-delete' && !r.action.dry_run && r.action.force === true)).toBe(true))
    const deleteCommit = h.reqHistory.find(r => r.action.kind === 'studio-delete' && !r.action.dry_run)!
    expect(deleteCommit.confirm_token).toMatch(/^[a-f0-9]{64}$/)

    // Toast includes Restore action!
    await vi.waitFor(() => expect(toasts.some(t => t.actions?.some(a => a.label === 'Restore'))).toBe(true))
    const toastWithRestore = toasts.find(t => t.actions?.some(a => a.label === 'Restore'))!
    toastWithRestore.actions![0]!.onClick!()
    // Clicking toast Restore must dry_run restore first and require confirm when renamed=true
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-restore' && r.action.dry_run === true)).toBe(true))
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-archive-commit"]')).not.toBeNull())

    // Confirm renamed restore -> passes exact confirm_token and closes sheet
    commitBtn().click()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-restore' && !r.action.dry_run)).toBe(true))
    const restoreCommit = h.reqHistory.find(r => r.action.kind === 'studio-restore' && !r.action.dry_run)!
    expect(restoreCommit.confirm_token).toMatch(/^[a-f0-9]{64}$/)
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-archive-sheet"]')).toBeNull())

    // Re-open in Prune mode and verify dry_run + exact confirm_token
    await w.setProps({ open: true })
    await vi.waitFor(() => {
      const btn = document.querySelector('[data-testid="backlot-archive-dry-run"]') as HTMLButtonElement | null
      expect(btn && !btn.disabled).toBe(true)
    })
    await pickDomChoice('backlot-archive-mode', 'Prune')
    await nextTick()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-prune' && r.action.dry_run === true)).toBe(true))
    await vi.waitFor(() => expect(commitBtn().disabled).toBe(false))
    commitBtn().click()
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-prune' && !r.action.dry_run)).toBe(true))
    const pruneCommit = h.reqHistory.find(r => r.action.kind === 'studio-prune' && !r.action.dry_run)!
    expect(pruneCommit.confirm_token).toMatch(/^[a-f0-9]{64}$/)
  }
  finally {
    w.unmount()
    h.runtime.stop()
  }
})

it('fires dry_run once on open with changed props.mode and suppresses Restore toast on prune', async () => {
  const toasts: ToastCall[] = []
  setToaster({
    clear: () => {},
    add: (t: ToastCall) => { toasts.push(t) },
  } as unknown as Parameters<typeof setToaster>[0])

  const preExistingCatalog: BacklotCatalog = {
    ...baseCatalog,
    archived: [
      { name: 'acme-pay-20261201', stamp: '20261201', studio: 'acme-pay', repo: '/home/user/code/acme-pay', requirement: 'Pay v1', last_ms: 1_700_000_000_000 },
    ],
  }
  // Old heuristic would have matched preExistingCatalog entry; strict extraction must return null unless result carries archive name
  expect(extractArchivedRestoreTarget({ ok: true }, 'acme-pay', preExistingCatalog.archived, preExistingCatalog.archived)).toBeNull()
  expect(extractArchivedRestoreTarget({ report: { archived: 'acme-pay-20261208' } }, 'acme-pay', [], [])).toBe('acme-pay-20261208')

  const h = makeHarness({
    summary: baseSummary,
    catalog: preExistingCatalog,
    handleAction: async (action) => {
      if (action.kind === 'studio-prune') {
        const report = { studios: [{ studio: 'acme-pay', finished: true, dry_run: Boolean(action.dry_run), steps: ['remove worktree'] }] }
        const token = await computeConfirmToken({ action: 'prune', studio: action.studio ?? null })
        if (action.dry_run) return { ok: true, result: { report, confirm_token: token } }
        return { ok: true, result: report }
      }
      return { ok: true, result: { report: { studio: 'acme-shop', dirty: false, steps: ['preview'] }, confirm_token: 'a'.repeat(64) } }
    },
  })
  await h.runtime.start()

  const w = await mountSuspended(BacklotArchiveSheet, {
    props: {
      open: false,
      mode: 'delete',
      'onUpdate:open': (v: boolean) => { void w.setProps({ open: v }) },
      studio: baseSummary.studios[1],
      studios: baseSummary.studios,
      archived: preExistingCatalog.archived,
      queue: h.runtime.queue,
    },
    global,
    attachTo: document.body,
  })

  try {
    // Open simultaneously switching mode from 'delete' -> 'prune'
    await w.setProps({ open: true, mode: 'prune' })
    await vi.waitFor(() => expect(h.reqHistory.some(r => r.action.kind === 'studio-prune' && r.action.dry_run === true)).toBe(true))
    await nextTick()
    await nextTick()
    const dryRuns = h.reqHistory.filter(r => r.action.dry_run === true)
    expect(dryRuns).toHaveLength(1)
    expect(dryRuns[0]!.action.kind).toBe('studio-prune')

    const commitBtn = document.querySelector('[data-testid="backlot-archive-commit"]') as HTMLButtonElement
    await vi.waitFor(() => expect(commitBtn.disabled).toBe(false))
    commitBtn.click()
    await vi.waitFor(() => expect(toasts.some(t => t.title === 'Studio pruned')).toBe(true))
    const pruneToast = toasts.find(t => t.title === 'Studio pruned')!
    expect(pruneToast.actions).toBeUndefined()
  }
  finally {
    w.unmount()
    h.runtime.stop()
  }
})

it('disables studioLocked archive actions, renders Prune… for done studios, invalidates preview on mode/cast change, and preserves picker edits', async () => {
  // 1. pickRoleDefaults prefers ready statuses ('found', 'ready', etc.) over 'missing'
  const picked = pickRoleDefaults(undefined, [
    { runner: 'missing-cli', status: 'missing', needs_path: false, models: ['m0'], efforts: ['high'] },
    { runner: 'needs-path-cli', status: 'found', needs_path: true, models: ['m1'], efforts: ['medium'] },
    { runner: 'codex', status: 'found', needs_path: false, models: ['gpt-5'], efforts: ['medium'] },
  ])
  expect(picked).toEqual({ runner: 'codex', model: 'gpt-5', effort: 'medium' })

  // 2. BacklotStudioSheet locks archive trigger when needs_upgrade: true
  const lockedSummary: BacklotSummary = {
    ...baseSummary,
    studios: [
      { ...baseSummary.studios[0]!, id: 'locked-studio', state: 'done', needs_upgrade: true },
    ],
  }
  const h = makeHarness({
    summary: lockedSummary,
    catalog: baseCatalog,
    handleAction: async (action) => {
      if (action.kind === 'repos') {
        return { ok: true, result: { cwd: '/home/user/code', entries: [{ name: 'demo', path: '/home/user/code/demo', kind: 'repo', branch: 'main' }] } }
      }
      if (action.kind === 'studio-new') {
        return { ok: true, result: { studio: action.id, ...(action.dry_run ? { dry_run: true, steps: ['preview ok'] } : {}) } }
      }
      return { ok: true, result: {} }
    },
  })
  await h.runtime.start()
  h.runtime.openStudioSheet('locked-studio')
  const studioSheet = await mountSuspended(BacklotStudioSheet, {
    props: { adapter: h.runtime.adapter, store: h.runtime.store, queue: h.runtime.queue },
    global,
    attachTo: document.body,
  })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-studio-archive"]')).not.toBeNull())
    expect((document.querySelector('[data-testid="backlot-studio-archive"]') as HTMLButtonElement).disabled).toBe(true)
  }
  finally {
    studioSheet.unmount()
  }

  // 3. BacklotManageSheet locks needs_upgrade studios as Upgrade backlot while showing Prune… for state === 'done'
  const mixedSummary: BacklotSummary = {
    ...lockedSummary,
    studios: [
      lockedSummary.studios[0]!,
      { ...baseSummary.studios[0]!, id: 'acme-done', title: 'Acme Done', state: 'done', needs_upgrade: false },
    ],
  }
  const manage = await mountSuspended(BacklotManageSheet, {
    props: {
      open: true,
      studios: lockedSummary.studios,
      catalog: { ...baseCatalog, archived: [] },
      queue: h.runtime.queue,
    },
    global,
    attachTo: document.body,
  })
  try {
    const lockedCard = document.querySelector('[data-testid="backlot-manage-studio-locked-studio"]') as HTMLElement
    expect(lockedCard.textContent?.toLowerCase()).toContain('upgrade backlot')
    const doneBtn = document.querySelector('[data-testid="backlot-manage-finish-locked-studio"]') as HTMLButtonElement
    const delBtn = document.querySelector('[data-testid="backlot-manage-delete-locked-studio"]') as HTMLButtonElement
    expect(doneBtn.textContent?.trim()).toBe('Prune…')
    expect(doneBtn.disabled).toBe(true)
    expect(delBtn.disabled).toBe(true)
    expect(document.querySelector('[data-testid="backlot-manage-prune-all"]')).toBeNull()

    await manage.setProps({ studios: mixedSummary.studios })
    await nextTick()
    const pruneAllBtn = document.querySelector('[data-testid="backlot-manage-prune-all"]') as HTMLButtonElement
    expect(pruneAllBtn).not.toBeNull()
    expect(pruneAllBtn.textContent).toContain('1')
    expect((document.querySelector('[data-testid="backlot-manage-finish-acme-done"]') as HTMLButtonElement).disabled).toBe(false)
    expect((document.querySelector('[data-testid="backlot-manage-finish-locked-studio"]') as HTMLButtonElement).disabled).toBe(true)
  }
  finally {
    manage.unmount()
  }

  // 4. BacklotCastEditor preserves BacklotIdentityPicker edits when runners/defaultCast update
  const tomlModel = ref('')
  const editor = await mountSuspended(BacklotCastEditor, {
    props: {
      modelValue: tomlModel.value,
      runners: baseCatalog.runners,
      defaultCast: baseCatalog.default_cast,
      'onUpdate:modelValue': (v: string) => { tomlModel.value = v },
    },
    global,
    attachTo: document.body,
  })
  try {
    await pickDomChoice('cast-producer-runner', 'codex')
    await nextTick()
    expect(tomlModel.value).toContain('runner = "codex"')
    await editor.setProps({ runners: [...baseCatalog.runners], defaultCast: { ...baseCatalog.default_cast!, limits: { max_actors: 6 } } })
    await nextTick()
    expect(tomlModel.value).toContain('runner = "codex"')
    ;(document.querySelector('[data-testid="backlot-cast-reset"]') as HTMLButtonElement).click()
    await nextTick()
    expect(tomlModel.value).toContain('runner = "claude"')
  }
  finally {
    editor.unmount()
  }

  // 5. BacklotNewStudioSheet invalidates preview on mode change and castToml edit
  const ns = await mountSuspended(BacklotNewStudioSheet, {
    props: {
      open: true,
      runners: baseCatalog.runners,
      defaultCast: baseCatalog.default_cast,
      home: baseCatalog.home,
      queue: h.runtime.queue,
    },
    global,
    attachTo: document.body,
  })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-repo-entry-demo"]')).not.toBeNull())
    ;(document.querySelector('[data-testid="backlot-repo-entry-demo"]') as HTMLButtonElement).click()
    await nextTick()
    ;(document.querySelector('[data-testid="backlot-new-studio-dry-run"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-new-studio-preview"]')).not.toBeNull())
    expect((document.querySelector('[data-testid="backlot-new-studio-submit"]') as HTMLButtonElement).textContent?.trim()).toBe('Confirm create')

    await pickDomChoice('backlot-new-studio-mode', 'Experimental')
    await nextTick()
    expect(document.querySelector('[data-testid="backlot-new-studio-preview"]')).toBeNull()
    expect((document.querySelector('[data-testid="backlot-new-studio-submit"]') as HTMLButtonElement).textContent?.trim()).toBe('Create studio')

    ;(document.querySelector('[data-testid="backlot-new-studio-dry-run"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-new-studio-preview"]')).not.toBeNull())
    const tomlEl = document.querySelector('[data-testid="backlot-cast-toml"]') as HTMLTextAreaElement
    tomlEl.value += '\n# comment'
    tomlEl.dispatchEvent(new Event('input'))
    await nextTick()
    expect(document.querySelector('[data-testid="backlot-new-studio-preview"]')).toBeNull()
  }
  finally {
    ns.unmount()
    h.runtime.stop()
  }
})

it('renders top-level max_actors, omits empty [limits], and writes fixed-role permission_profile in cast.toml', () => {
  const draft = createCastDraft(
    {
      max_actors: 4,
      producer: { runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high' },
      director: { runner: 'claude', model: 'claude-opus-4-1', effort: 'high', permission_profile: 'worktree' },
      writer: { runner: 'codex', model: 'gpt-5-codex', effort: 'medium', permission_profile: 'readonly' },
      candidates: [{ name: 'actor-a', runner: 'claude', model: 'claude-sonnet-4-5', effort: 'medium', permission_profile: 'worktree' }],
    },
    baseCatalog.runners,
  )
  const toml = renderCastToml(draft)
  expect(toml.indexOf('max_actors = 4')).toBeGreaterThanOrEqual(0)
  expect(toml.indexOf('max_actors = 4')).toBeLessThan(toml.indexOf('[producer]'))
  expect(toml).not.toContain('[limits]')
  expect(toml).toMatch(/\[producer\][\s\S]*?permission_profile = "standard"/)
  expect(toml).toMatch(/\[director\][\s\S]*?permission_profile = "worktree"/)
  expect(toml).toMatch(/\[writer\][\s\S]*?permission_profile = "readonly"/)

  // Legacy limits.max_actors is lifted to top-level and [limits] only emits per-runner caps when present
  const legacyWithCaps = {
    producer: { runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high' },
    director: { runner: 'claude', model: 'claude-opus-4-1', effort: 'high' },
    writer: { runner: 'codex', model: 'gpt-5-codex', effort: 'medium' },
    candidates: [{ name: 'actor-a', runner: 'claude', model: 'claude-sonnet-4-5', effort: 'medium', permission_profile: 'worktree' }],
    limits: { max_actors: 5, claude: 3 },
  }
  const capsToml = renderCastToml(createCastDraft(legacyWithCaps, baseCatalog.runners), legacyWithCaps)
  expect(capsToml.indexOf('max_actors = 5')).toBeLessThan(capsToml.indexOf('[producer]'))
  expect(capsToml).toMatch(/\[limits\]\nclaude = 3\b/)
  expect(capsToml).not.toMatch(/\[limits\][\s\S]*max_actors/)
})

it('disables archive pickers while busy and drops stale out-of-order dry_run responses', async () => {
  const deferred: Array<{ studio?: string, resolve: (val: { ok: boolean, error?: string, result?: unknown }) => void }> = []
  const submittedCommits: Array<{ action: BacklotReqAction, token?: string | null }> = []
  const raceQueue = {
    enqueue(action: BacklotReqAction, options?: { confirm_token?: string | null }) {
      if ('dry_run' in action && action.dry_run) {
        return new Promise<{ ok: boolean, error?: string, result?: unknown }>((resolve) => {
          deferred.push({ studio: 'studio' in action ? action.studio : undefined, resolve })
        })
      }
      submittedCommits.push({ action, token: options?.confirm_token })
      return Promise.resolve({ ok: true, result: { ok: true } })
    },
  }
  const studios = [
    baseSummary.studios[0]!,
    { ...baseSummary.studios[0]!, id: 'acme-api', title: 'Acme API' },
  ]
  const wrapper = await mountSuspended(BacklotArchiveSheet, {
    props: {
      open: true,
      mode: 'delete',
      studio: studios[0]!,
      studios,
      archived: baseCatalog.archived,
      queue: raceQueue,
    },
    global,
    attachTo: document.body,
  })
  try {
    await vi.waitFor(() => expect(deferred.length).toBe(1))
    expect(deferred[0]!.studio).toBe('acme-shop')
    expect((document.querySelector('[data-testid="backlot-archive-studio-acme-api"]') as HTMLButtonElement).disabled).toBe(true)

    // Switch mode via close+reopen while first dry_run is still in flight
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, studio: studios[1]! })
    await vi.waitFor(() => expect(deferred.length).toBe(2))
    expect(deferred[1]!.studio).toBe('acme-api')

    // Newer request (#2) resolves first
    deferred[1]!.resolve({ ok: true, result: { confirm_token: 'tok-api', steps: ['delete acme-api'] } })
    await vi.waitFor(() => expect(document.querySelector('[data-testid="backlot-archive-preview"]')?.textContent).toContain('delete acme-api'))
    const submitBtn = document.querySelector('[data-testid="backlot-archive-commit"]') as HTMLButtonElement
    expect(submitBtn.disabled).toBe(false)

    // Stale request (#1) arrives late with an error/different studio and must be ignored
    deferred[0]!.resolve({ ok: false, error: 'stale acme-shop error', result: { dirty_worktree: true } })
    await nextTick()
    await nextTick()
    expect(document.querySelector('[data-testid="backlot-archive-preview"]')?.textContent).toContain('delete acme-api')
    expect(document.body.textContent).not.toContain('stale acme-shop error')
    expect(submitBtn.disabled).toBe(false)
    submitBtn.click()
    await vi.waitFor(() => expect(submittedCommits.length).toBe(1))
    expect(submittedCommits[0]!.token).toBe('tok-api')
  }
  finally {
    wrapper.unmount()
  }
})

it('resets removed archived selection and form fields on reopen, and locks needs_upgrade studios in BacklotArchiveSheet', async () => {
  const dryRuns: BacklotReqAction[] = []
  const queue = {
    enqueue(action: BacklotReqAction) {
      dryRuns.push(action)
      return Promise.resolve({ ok: true, result: { confirm_token: 'tok-ok', steps: ['preview ok'] } })
    },
  }
  const archAlpha = { name: 'arch-alpha', stamp: '20261201', studio: 'alpha', last_ms: 1_700_000_000_000 }
  const archBeta = { name: 'arch-beta', stamp: '20261202', studio: 'beta', last_ms: 1_700_000_001_000 }
  const unlocked = baseSummary.studios[0]!
  const locked = { ...unlocked, id: 'locked-studio', title: 'Locked Studio', state: 'done', needs_upgrade: true }

  const wrapper = await mountSuspended(BacklotArchiveSheet, {
    props: {
      open: true,
      mode: 'restore',
      studio: unlocked,
      studios: [unlocked, locked],
      archived: [archAlpha, archBeta],
      initialArchived: 'arch-alpha',
      allFinished: true,
      queue,
    },
    global,
    attachTo: document.body,
  })
  try {
    await vi.waitFor(() => expect(dryRuns.length).toBe(1))
    expect((document.querySelector('[data-testid="backlot-restore-entry-arch-alpha"]') as HTMLButtonElement).disabled).toBe(false)

    const restoreInput = document.querySelector('[data-testid="backlot-restore-name"]') as HTMLInputElement
    restoreInput.value = 'custom-restore'
    restoreInput.dispatchEvent(new Event('input'))
    await nextTick()

    // Reopen after arch-alpha was removed and archived is empty
    await wrapper.setProps({ open: false })
    dryRuns.length = 0
    await wrapper.setProps({
      open: true,
      mode: 'restore',
      archived: [],
      initialArchived: null,
      allFinished: false,
    })
    await nextTick()
    await nextTick()
    expect(dryRuns.length).toBe(0)
    expect((document.querySelector('[data-testid="backlot-archive-commit"]') as HTMLButtonElement).disabled).toBe(true)

    // Reopen with remaining archive arch-beta when initialArchived is null: restores selection cleanly and clears restoreName
    await wrapper.setProps({ open: false })
    dryRuns.length = 0
    await wrapper.setProps({
      open: true,
      mode: 'restore',
      archived: [archBeta],
      initialArchived: null,
    })
    await vi.waitFor(() => expect(dryRuns.length).toBe(1))
    expect((dryRuns[0] as { archived?: string }).archived).toBe('arch-beta')
    expect((document.querySelector('[data-testid="backlot-restore-name"]') as HTMLInputElement).value).toBe('')

    // Dirty finishReason resets on reopen in finish mode
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, mode: 'finish', studio: unlocked, initialArchived: null })
    await nextTick()
    const reasonInput = document.querySelector('[data-testid="backlot-finish-reason"]') as HTMLInputElement
    reasonInput.value = 'stale finish reason'
    reasonInput.dispatchEvent(new Event('input'))
    await nextTick()
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, mode: 'finish', studio: unlocked, initialArchived: null })
    await nextTick()
    expect((document.querySelector('[data-testid="backlot-finish-reason"]') as HTMLInputElement).value).toBe('')

    // Reopen in delete mode for needs_upgrade studio: locked, displays Upgrade backlot, skips dry_run until switching
    await wrapper.setProps({ open: false })
    dryRuns.length = 0
    await wrapper.setProps({
      open: true,
      mode: 'delete',
      studio: locked,
      studios: [unlocked, locked],
      stopped: false,
    })
    await nextTick()
    await nextTick()
    expect(document.body.textContent?.toLowerCase()).toContain('upgrade backlot')
    expect(dryRuns.length).toBe(0)
    expect((document.querySelector('[data-testid="backlot-archive-dry-run"]') as HTMLButtonElement).disabled).toBe(true)
    expect((document.querySelector('[data-testid="backlot-archive-commit"]') as HTMLButtonElement).disabled).toBe(true)
    expect((document.querySelector('[data-testid="backlot-archive-studio-locked-studio"]') as HTMLButtonElement).disabled).toBe(true)

    const unlockedPicker = document.querySelector('[data-testid="backlot-archive-studio-acme-shop"]') as HTMLButtonElement
    expect(unlockedPicker.disabled).toBe(false)
    unlockedPicker.click()
    await nextTick()
    expect((document.querySelector('[data-testid="backlot-archive-dry-run"]') as HTMLButtonElement).disabled).toBe(false)
    ;(document.querySelector('[data-testid="backlot-archive-dry-run"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(dryRuns.length).toBe(1))
    expect((dryRuns[0] as { studio?: string }).studio).toBe('acme-shop')
  }
  finally {
    wrapper.unmount()
  }
})

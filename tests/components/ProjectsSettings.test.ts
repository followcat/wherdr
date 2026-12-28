import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery, readBody, setResponseStatus } from 'h3'
import { nextTick } from 'vue'
import ProjectsSettings from '~/components/ProjectsSettings.vue'
import { loadCoordinators, stopWokenCoordinators } from '~/composables/useCoordinators'
import { settingsLoaded } from '~/composables/useSyncedSettings'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { PmOverview, Project } from '#shared/pm/project'
import { pick, selectValue, selectLabels } from '../helpers/select'

// A fake server: the same rules as server/utils/pmStore.ts, in memory.
let state: PmOverview
const calls: { url: string, body: Record<string, unknown> }[] = []
const web = (): Project => ({ key: 'WEB', name: 'Web', machine: '', path: '/home/u/src/web', addedAt: 1, from: { template: 'vibe', version: 2 }, visibility: { value: 'public', at: 1, by: 'check' } })
const reset = () => {
  state = { enabled: false, projects: [], templates: [{ id: 'vibe', version: 2 }] }
  calls.length = 0
}
reset()
const post = (url: string, fn: (b: Record<string, unknown>) => unknown) => registerEndpoint(url, {
  method: 'POST',
  handler: async (event) => {
    const body = await readBody(event)
    calls.push({ url, body })
    return fn(body)
  },
})
const edit = (b: Record<string, unknown>, change: Partial<Project>) => {
  state = { ...state, projects: state.projects.map(p => p.key === b.key ? { ...p, ...change } : p) }
  return { project: state.projects.find(p => p.key === b.key) }
}
// The overview's read: held by `gate` (loading), refused while `down`.
let gate: Promise<void> = Promise.resolve()
let down = false
registerEndpoint('/api/pm/overview', async (event) => {
  const read = state // what the server had when the read came in
  await gate
  if (!down) return read
  setResponseStatus(event, 503)
  return { error: 'Overview unavailable' }
})
let saved: Record<string, unknown> = { protected: ['main'] } // the guards as saved
let worktree: Record<string, unknown> = { share: [] } // the worktree setup as saved: each field sent merged
// A read answers with the guards saved when it came in; held while `reads` is set (each waits for its own release).
let reads: (() => void)[] | null = null
registerEndpoint('/api/pm/project', async (event) => {
  const inherited = state.projects.find(p => p.key === getQuery(event).key)?.workspace // a member runs its workspace's
  const guards = { ...saved }
  if (reads) await new Promise<void>(r => reads!.push(r))
  return { project: state.projects[0], workflow: { id: 'web', steps: [], taskTypes: {}, guards, prefs: { agent: 'claude', model: 'sonnet' }, worktree: { ...worktree } }, log: [], ...(inherited ? { inherited } : {}) }
})
registerEndpoint('/api/pm/branches', () => ({ branches: [], current: 'main', local: ['main'] })) // no origin
// A member's overrides (shared/pm/workspace.ts): a field sent becomes its own; follow gives back the workspace's value.
const SHARED = ['base', 'branchName', 'commitMessage', 'onStateChange', 'archiveAfter', 'deleteBranch', 'instructionsFiles', 'prefs', 'worktree'] as const
const own = (b: Record<string, unknown>) => {
  const p = state.projects.find(x => x.key === b.key)!, ws = state.projects.find(x => x.key === p.workspace)
  if (!ws) return {}
  if (b.follow) return { overrides: (p.overrides ?? []).filter(f => f !== b.follow), [b.follow as string]: ws.shared?.[b.follow as 'base'] }
  return { overrides: [...new Set([...(p.overrides ?? []), ...SHARED.filter(f => b[f] !== undefined)])] }
}
post('/api/pm/enabled', (b) => { state = { ...state, enabled: b.enabled as boolean }; return state })
// Refused while `refuse` is set, as the server does on a bad value.
let refuse = ''
registerEndpoint('/api/pm/project-update', { method: 'POST', handler: async (event) => {
  const b = await readBody(event)
  calls.push({ url: '/api/pm/project-update', body: b })
  if (!refuse) worktree = Object.fromEntries(Object.entries({ ...worktree, ...b.worktree as object }).filter(([k, v]) => (Array.isArray(v) ? v.length || k === 'share' : v !== '' && v !== null)))
  if (!refuse) return edit(b, { ...(b.onStateChange !== undefined ? { onStateChange: b.onStateChange as Project['onStateChange'] } : {}), ...own(b), ...(b.name !== undefined ? { name: b.name as string } : {}), ...(b.base !== undefined ? { base: b.base as string } : {}), ...(b.releaseIdleMinutes !== undefined ? { releaseIdleMinutes: b.releaseIdleMinutes as number } : {}), ...(b.branchName !== undefined ? { branchName: b.branchName as string } : {}), ...(b.newKey ? { label: b.newKey as string } : {}), ...(b.stopWoken !== undefined ? { stopWoken: b.stopWoken as boolean ?? undefined } : {}) })
  setResponseStatus(event, 400)
  return { error: refuse }
} })
let saveGate: Promise<void> = Promise.resolve() // holds a guards save
registerEndpoint('/api/pm/project-guards', { method: 'POST', handler: async (event) => {
  const b = await readBody(event)
  calls.push({ url: '/api/pm/project-guards', body: b })
  await saveGate
  saved = b.guards as Record<string, unknown>
  return {}
} })
let coordinators: { project: string, name: string, proposal?: { diff: string, at: number, said?: string } }[] = []
let coordinatorReads = 0
registerEndpoint('/api/pm/coordinators', () => { coordinatorReads++; return coordinators })
let outdated = false
registerEndpoint('/api/pm/template-proposal', { method: 'POST', handler: async (event) => {
  calls.push({ url: '/api/pm/template-proposal', body: await readBody(event) })
  coordinators = [{ project: 'WEB', name: 'Web' }] // answered either way: the server drops it
  if (!outdated) return { accepted: true }
  setResponseStatus(event, 409)
  return { error: 'The template changed since this proposal: ask the coordinator to propose again' }
} })
post('/api/pm/project-visibility', b => edit(b, { visibility: { value: b.value as 'private', at: 2, by: 'user' } }))

const inSheet = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
let mounted: { unmount: () => void } | null = null
afterEach(() => { mounted?.unmount(); mounted = null; reset(); refuse = ''; saved = { protected: ['main'] }; worktree = { share: [] }; saveGate = Promise.resolve(); reads = null; newAgentOpen.value = false; newProjectOpen.value = false; gate = Promise.resolve(); down = false })

// WHR-328: while the overview loads, no off switch and no empty list: skeletons,
// the buttons disabled; a failed read shows its error and Try again.
it('loading shows skeletons, then the real values; a failed read shows Try again', async () => {
  let open!: () => void
  gate = new Promise((r) => { open = r })
  state = { ...state, enabled: true, projects: [web()] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  expect(w.find('[data-testid="pm-switch"]').exists()).toBe(false)
  expect(w.find('[data-testid="skeleton-switch"]').exists()).toBe(true)
  expect(w.findAll('[data-testid="skeleton-row"]')).toHaveLength(3)
  expect(w.get('[data-testid="pm-add"]').attributes('disabled')).toBeDefined()
  expect(w.get('[data-testid="pm-board"]').attributes('disabled')).toBeDefined()
  open()
  await vi.waitFor(() => expect(w.findAll('[data-testid="pm-project"]')).toHaveLength(1))
  expect(w.get('[data-testid="pm-switch"]').attributes('aria-checked')).toBe('true')
  expect(w.find('[data-testid="skeleton-row"]').exists()).toBe(false)
  w.unmount()

  down = true
  const v = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = v
  await vi.waitFor(() => expect(v.get('[data-testid="load-error"]').text()).toContain('Overview unavailable'))
  expect(v.find('[data-testid="pm-switch"]').exists()).toBe(false)
  down = false
  await v.get('[data-testid="load-retry"]').trigger('click')
  await vi.waitFor(() => expect(v.findAll('[data-testid="pm-project"]')).toHaveLength(1))
})

// A late read never overrides a newer one: the list shows the newest answer.
it('an older overview read answering last does not bring back the older project', async () => {
  state = { ...state, enabled: true, projects: [{ ...web(), name: 'Website' }] }
  const w = mounted = await mountSuspended(ProjectsSettings, { props: { active: true } })
  await vi.waitFor(() => expect(w.get('[data-testid="pm-project"]').text()).toContain('Website'))
  let open!: () => void
  gate = new Promise((r) => { open = r })
  newAgentOpen.value = true; await nextTick(); newAgentOpen.value = false; await nextTick() // read 1, held
  state = { ...state, projects: [{ ...web(), name: 'Website 2' }] }
  gate = Promise.resolve()
  newAgentOpen.value = true; await nextTick(); newAgentOpen.value = false; await nextTick() // read 2
  await vi.waitFor(() => expect(w.get('[data-testid="pm-project"]').text()).toContain('Website 2'))
  open()
  await new Promise(r => setTimeout(r, 50))
  expect(w.get('[data-testid="pm-project"]').text()).toContain('Website 2')
})

it('switches project management on; Add project opens New › Project, no Set up a project', async () => {
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  await vi.waitFor(() => expect(w.find('[data-testid="pm-switch"]').attributes('disabled')).toBeUndefined())
  expect(w.find('[data-testid="pm-add"]').exists()).toBe(false)

  await w.find('[data-testid="pm-switch"]').trigger('click')
  await vi.waitFor(() => expect(w.find('[data-testid="pm-empty"]').exists()).toBe(true))
  expect(w.find('[data-testid="pm-setup"]').exists()).toBe(false)
  await w.find('[data-testid="pm-add"]').trigger('click')
  expect(newProjectOpen.value && newAgentOpen.value).toBe(true)
  expect(w.find('[data-testid="pm-library"]').exists()).toBe(false)
})

// WHR-243: Alfred's `ui open --target projects.setup` opens Add project's form, not only a halo.
it('the projects.setup target opens New › Project', async () => {
  state = { ...state, enabled: true }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&target=projects.setup' })
  await vi.waitFor(() => expect(newProjectOpen.value && newAgentOpen.value).toBe(true))
})
// Projects off: the halo goes on the switch, the form waits until it is turned on.
it('the projects.setup target with projects off points at the switch, then opens New › Project', async () => {
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&target=projects.setup' })
  mounted = w
  await vi.waitFor(() => expect(w.get('[data-testid="pm-switch"]').attributes('data-ui-target')).toBe('projects.setup'))
  expect(newAgentOpen.value).toBe(false)
  await w.get('[data-testid="pm-switch"]').trigger('click')
  await vi.waitFor(() => expect(newProjectOpen.value && newAgentOpen.value).toBe(true))
  expect(w.get('[data-testid="pm-add"]').attributes('data-ui-target')).toBe('projects.setup')
})

it('opens the project sheet on the URL\'s tab; Guards saves a branch added; General saves only what changed: the name, worktree setup, other projects its coordinator may act on, and the visibility', async () => {
  state = { ...state, enabled: true, projects: [web(), { ...web(), key: 'DOC', name: 'Docs', visibility: undefined }] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=guards' })
  mounted = w
  await vi.waitFor(() => expect(inSheet('guard-chip')?.textContent).toContain('main'))
  expect(document.body.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab')).toBe('guards')
  const branch = inSheet('guard-add')!.querySelector('input') ?? inSheet('guard-add') as HTMLInputElement
  ;(branch as HTMLInputElement).value = 'develop'
  branch.dispatchEvent(new Event('input'))
  branch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await vi.waitFor(() => expect(calls.shift()?.body).toEqual({ key: 'WEB', guards: { protected: ['main', 'develop'], merge: { protected: 'user', others: 'engine' } } }))
  inSheet('guard-others-user')!.click()
  await vi.waitFor(() => expect(calls.shift()).toEqual({ url: '/api/pm/project-guards', body: { key: 'WEB', guards: { protected: ['main', 'develop'], merge: { protected: 'user', others: 'user' } } } }))

  document.body.querySelector<HTMLElement>('[data-tab="general"]')!.click()
  await vi.waitFor(() => expect(inSheet('pm-from')?.textContent).toContain('Based on: vibe v2'))
  const name = inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name') as HTMLInputElement
  ;(name as HTMLInputElement).value = 'Website'
  name.dispatchEvent(new Event('input'))
  const copy = inSheet('pm-setup-copy')!.querySelector('textarea') ?? inSheet('pm-setup-copy') as HTMLTextAreaElement
  ;(copy as HTMLTextAreaElement).value = '.env\n config/local.json '
  copy.dispatchEvent(new Event('input'))
  inSheet('pm-reach-add')!.click() // a pick saves at once, with what was typed
  await vi.waitFor(() => expect(document.querySelector('[data-testid="pm-reach-pick-DOC"]')).not.toBeNull())
  document.querySelector<HTMLElement>('[data-testid="pm-reach-pick-DOC"]')!.click()
  await vi.waitFor(() => expect(calls[0]).toEqual({ url: '/api/pm/project-update', body: {
    // Only what changed: the agents left alone are not sent (a member's never become its own).
    // Each worktree field and project's reach on its own: another device's change to another one stays.
    key: 'WEB', name: 'Website', reach: { DOC: 'read' }, worktree: { copy: ['.env', 'config/local.json'] },
  } }))

  await vi.waitFor(() => expect(inSheet('pm-general')!.getAttribute('aria-busy')).toBe('false'))
  inSheet('pm-visibility')!.querySelector<HTMLElement>('[data-value="private"]')!.click()
  await vi.waitFor(() => expect(w.find('[data-testid="pm-public"]').exists()).toBe(false))
  expect(calls[1]).toEqual({ url: '/api/pm/project-visibility', body: { key: 'WEB', value: 'private' } })
})

it('Guards keeps a branch added while another saves, and a late re-read of an older save does not bring the form back', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=guards' })
  await vi.waitFor(() => expect(inSheet('guard-chip')?.textContent).toContain('main'))
  const chips = () => [...document.body.querySelectorAll('[data-testid="guard-chip"]')].map(c => c.textContent!.trim())
  const add = (b: string) => {
    const input = (inSheet('guard-add')!.querySelector('input') ?? inSheet('guard-add')) as HTMLInputElement
    input.value = b
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  }
  let release!: () => void
  saveGate = new Promise((r) => { release = r })
  reads = []
  add('release')
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  add('hotfix') // while release saves
  await vi.waitFor(() => expect(chips()).toEqual(['main', 'release', 'hotfix']))
  release()
  saveGate = Promise.resolve()
  // Both saves re-read the workflow: the newer answers first, the older (main, release) last.
  await vi.waitFor(() => expect(reads).toHaveLength(2))
  expect(calls.at(-1)!.body.guards).toMatchObject({ protected: ['main', 'release', 'hotfix'] })
  reads[1]!()
  await new Promise(r => setTimeout(r, 50))
  reads[0]!()
  await new Promise(r => setTimeout(r, 50))
  expect(chips()).toEqual(['main', 'release', 'hotfix'])
})

it('a coordinator\'s proposal: badge on the row and on Workflow, the URL opens its review; answered once, it leaves; an outdated one shows the refusal', async () => {
  for (const old of [false, true]) {
    outdated = old
    state = { ...state, enabled: true, projects: [web()] }
    coordinators = [{ project: 'WEB', name: 'Web', proposal: { diff: '-   "instructions": "a",\n+   "instructions": "b",', at: 1, said: 'Use b' } }]
    const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=workflow&review=1' })
    mounted = w
    await vi.waitFor(() => expect(inSheet('proposal-said')?.textContent).toBe('Use b'))
    expect(w.find('[data-testid="pm-review"]').exists()).toBe(true)
    expect(inSheet('workflow-badge')).not.toBeNull()
    expect([...inSheet('proposal-diff')!.querySelectorAll('.add')].map(x => x.textContent?.trim())).toEqual(['+   "instructions": "b",'])
    inSheet('proposal-accept')!.click()
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/template-proposal', body: { project: 'WEB', accept: true } }))
    await vi.waitFor(() => expect(inSheet('workflow-badge')).toBeNull())
    expect(w.find('[data-testid="pm-review"]').exists()).toBe(false)
    if (old) expect(inSheet('proposal-review')?.textContent).toContain('The template changed since this proposal')
    mounted.unmount()
    mounted = null
  }
  outdated = false
})

// WHR-400: no Save button. A typed field saves after a pause in typing or on
// blur, once, with its latest value; a switch at once; an invalid value is held
// with its message; a refused save shows the server's message and keeps the text.
it('the General tab saves by itself: typed text after a pause or on blur, a switch at once, errors inline', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect(inSheet('pm-setup-copy')).toBeTruthy(), { timeout: 5000 })
  expect(inSheet('pm-save')).toBeNull()
  expect(inSheet('pm-setup-help')!.compareDocumentPosition(inSheet('pm-setup-copy')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const field = (id: string) => (inSheet(id)!.querySelector('input,textarea') ?? inSheet(id)) as HTMLInputElement
  const type = (id: string, v: string) => { field(id).value = v; field(id).dispatchEvent(new Event('input')) }

  type('pm-setup-command', 'npm')
  type('pm-setup-command', 'npm ci')
  expect(calls).toHaveLength(0) // still typing
  await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 2000 })
  expect((calls[0]!.body.worktree as Record<string, string>).command).toBe('npm ci')
  await vi.waitFor(() => expect(inSheet('pm-setup-command')!.closest('.pm-col')!.querySelector('[data-testid="saved-mark"]')?.textContent).toContain('Saved'))

  type('pm-setup-lockfile', 'yarn.lock')
  field('pm-setup-lockfile').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(calls).toHaveLength(2)) // on blur, no wait
  expect((calls[1]!.body.worktree as Record<string, string>).lockfile).toBe('yarn.lock')

  inSheet('pm-setup-no-share')!.click() // a switch: at once
  await vi.waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2]!.body.worktree).toEqual({ share: null }) // null: node_modules again

  type('pm-setup-timeout', '99m') // invalid: shown, not sent
  field('pm-setup-timeout').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(inSheet('pm-general')!.textContent).toContain('Must be a duration up to 10m, like 5m.'))
  expect(calls).toHaveLength(3)
  type('pm-setup-timeout', '5m')

  refuse = 'The branch name template must contain {id}'
  type('pm-branch-name', 'feature/x')
  field('pm-branch-name').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(field('pm-branch-name').closest('.pm-field')!.querySelector('.form-error')?.textContent).toContain(refuse))
  expect(calls.at(-1)!.body.branchName).toBe('feature/x')
  expect((calls.at(-1)!.body.worktree as Record<string, string>).timeout).toBe('5m')
  expect(field('pm-branch-name').value).toBe('feature/x') // kept
  refuse = '' // fixed: saved, nothing left to send on close
  field('pm-branch-name').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(field('pm-branch-name').closest('.pm-field')!.querySelector('.form-error')).toBeNull())
})

it('On state change: Repeat shows with Waits for you, is off by default, and is sent only when ticked', async () => {
  state = { ...state, enabled: true, projects: [{ ...web(), onStateChange: { command: './sync.sh', events: ['done'] } }] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect((inSheet('pm-on-state')!.querySelector('input') ?? inSheet('pm-on-state')) as HTMLInputElement).toHaveProperty('value', './sync.sh'), { timeout: 5000 })
  const box = (id: string) => (inSheet(id)!.matches('input,button') ? inSheet(id) : inSheet(id)!.querySelector('input,button')) as HTMLElement
  expect(inSheet('pm-on-state-repeat')).toBeNull() // no Waits for you ticked
  box('pm-on-state-waits').click()
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]!.body.onStateChange).toEqual({ command: './sync.sh', events: ['waits', 'done'] }) // unchanged shape
  await vi.waitFor(() => expect(inSheet('pm-on-state-repeat')).toBeTruthy())
  box('pm-on-state-repeat').click()
  await vi.waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1]!.body.onStateChange).toEqual({ command: './sync.sh', events: ['waits', 'done'], repeatWaits: true })
  box('pm-on-state-waits').click() // Waits for you unticked: the hidden Repeat is not sent
  await vi.waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2]!.body.onStateChange).toEqual({ command: './sync.sh', events: ['done'] })
})

it('a key saves only on blur, then stays in the field and the badge, and the shared coordinators are read again', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect(inSheet('pm-setup-copy')).toBeTruthy())
  const key = inSheet('pm-key')!.querySelector('input') ?? inSheet('pm-key') as HTMLInputElement
  ;(key as HTMLInputElement).value = 'site'
  key.dispatchEvent(new Event('input'))
  await nextTick()
  await new Promise(r => setTimeout(r, 1200))
  expect(calls).toHaveLength(0) // a pause in a key saves nothing: only blur or Enter renames
  const reads = coordinatorReads
  key.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(calls.at(-1)?.body.newKey).toBe('SITE'))
  await vi.waitFor(() => expect(inSheet('pm-general')!.getAttribute('aria-busy')).toBe('false'))
  expect((key as HTMLInputElement).value).toBe('SITE')
  expect(document.body.querySelector('.pm-key-row .project-badge')?.textContent?.trim()).toBe('SITE')
  expect(coordinatorReads).toBeGreaterThan(reads)
})

// WHR-442: past 8 projects in the filter, a search (name, key, path); nothing found says so.
it('shows a search past 8 projects', async () => {
  state = { ...state, enabled: true, projects: Array.from({ length: 8 }, (_, i) => ({ ...web(), key: `P${i}`, name: `Project ${i}`, path: `~/src/p${i}` })) }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  await vi.waitFor(() => expect(w.findAll('[data-testid="pm-project"]')).toHaveLength(8))
  expect(w.find('[data-testid="pm-search"]').exists()).toBe(false)
  w.unmount()

  state = { ...state, projects: [...state.projects, { ...web(), key: 'DOC', name: 'Docs', path: '~/src/handbook' }] }
  const v = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = v
  await vi.waitFor(() => expect(v.findAll('[data-testid="pm-project"]')).toHaveLength(9))
  await v.get('[data-testid="pm-search"] input').setValue('HANDBOOK')
  expect(v.findAll('[data-testid="pm-project"]').map(r => r.text())).toEqual([expect.stringContaining('Docs')])
  await v.get('[data-testid="pm-search"] input').setValue('zzz')
  expect(v.get('[data-testid="pm-none"]').text()).toContain('No project matches.')
})

// WHR-443: Workspaces first, each with its members under it (folded on a tap,
// kept on the device), then the projects outside any workspace; a search hit
// inside a workspace shows under it, the workspace's row with it.
it('groups members under their workspace, folds it, and shows a search hit inside it', async () => {
  localStorage.removeItem('projectsSettingsFolded')
  const ws: Project = { ...web(), key: 'LED', name: 'Ledger', path: '~/work', kind: 'workspace', visibility: undefined }
  const member = (key: string, name: string): Project => ({ ...web(), key, name, path: `~/work/${name.toLowerCase()}`, workspace: 'LED' })
  const others = Array.from({ length: 6 }, (_, i) => ({ ...web(), key: `P${i}`, name: `Project ${i}`, path: `~/src/p${i}` }))
  state = { ...state, enabled: true, projects: [ws, member('API', 'Api'), member('UI', 'Front'), ...others] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  await vi.waitFor(() => expect(w.findAll('[data-testid="pm-ws"]')).toHaveLength(1))
  const names = (sel: string) => w.findAll(sel).map(r => r.find('.pm-name').text())
  expect(names('[data-testid="pm-ws-members"] [data-testid="pm-project"]')).toEqual(['Api', 'Front'])
  expect(w.findAll('.pm-card').at(1)!.findAll('[data-testid="pm-project"]')).toHaveLength(6) // the projects outside
  expect(w.get('[data-testid="pm-workspace"] .project-badge').text()).toBe('LED')

  await w.get('[data-testid="pm-ws-toggle"]').trigger('click')
  expect(w.get('[data-testid="pm-ws-toggle"]').attributes('aria-expanded')).toBe('false')
  expect(JSON.parse(localStorage.getItem('projectsSettingsFolded')!)).toEqual(['LED'])

  await w.get('[data-testid="pm-search"] input').setValue('front') // folded, opened by the search
  await vi.waitFor(() => expect(names('[data-testid="pm-ws-members"] [data-testid="pm-project"]')).toEqual(['Front']))
  expect(w.get('[data-testid="pm-workspace"]').text()).toContain('Ledger')
  expect(w.get('[data-testid="pm-none"]').text()).toContain('No project matches.')
  await w.get('[data-testid="pm-search"] input').setValue('ledger') // the workspace alone: its members don't match
  await vi.waitFor(() => expect(w.find('[data-testid="pm-ws-members"]').exists()).toBe(false))
  expect(w.findAll('[data-testid="pm-workspace"]')).toHaveLength(1)
  localStorage.removeItem('projectsSettingsFolded')
})

// WHR-479: a member's sheet says, per setting, whether it follows its
// workspace; an edit makes that one field its own, "Use <workspace>'s" gives it back.
it('a member\'s settings follow its workspace one at a time', async () => {
  const ws: Project = { ...web(), key: 'LED', name: 'Ledger', path: '~/work', kind: 'workspace', git: false, shared: { base: 'develop', branchName: 'feat/{id}' }, visibility: undefined }
  const member: Project = { ...web(), key: 'API', name: 'Api', path: '~/work/api', workspace: 'LED', base: 'develop', branchName: 'feat/{id}' } // as the overview gives it: in force
  state = { ...state, enabled: true, projects: [member, ws] }
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=API&tab=general' })
  const field = () => (inSheet('pm-branch-name')!.querySelector('input') ?? inSheet('pm-branch-name')) as HTMLInputElement
  await vi.waitFor(() => expect(inSheet('pm-branch-name') && field().value).toBe('feat/{id}'), { timeout: 5000 }) // filled
  const mark = (f: string) => inSheet(`pm-follow-${f}`)!.textContent!.replace(/\s*·\s*/, ' · ').trim()
  expect(inSheet('pm-follow-intro')!.textContent).toBe('Settings come from Ledger unless you change one here.')
  expect(mark('branchName')).toBe('From Ledger')
  expect(mark('base')).toBe('From Ledger')
  await vi.waitFor(() => expect(inSheet('pm-base-missing')?.textContent).toBe('develop not found in this repository: using main'))

  field().value = 'task/{id}'
  field().dispatchEvent(new Event('input'))
  field().dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await vi.waitFor(() => expect(mark('branchName')).toBe('Own value · Use Ledger\'s'))
  expect(calls.at(-1)!.body).toEqual({ key: 'API', branchName: 'task/{id}' }) // that field alone
  expect(mark('base')).toBe('From Ledger')

  inSheet('pm-follow-use-branchName')!.click()
  await vi.waitFor(() => expect(mark('branchName')).toBe('From Ledger'))
  expect(calls.at(-1)!.body).toEqual({ key: 'API', follow: 'branchName' })
  await vi.waitFor(() => expect(field().value).toBe('feat/{id}')) // the workspace's again
})

it('the General tab\'s release row: 10 minutes unset, saves a pick alone, keeps it after a reload of the record', async () => {
  state = { ...state, enabled: true, projects: [web()] }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  mounted = w
  await vi.waitFor(() => expect((inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name') as HTMLInputElement as HTMLInputElement).value).toBe('Web'), { timeout: 5000 })
  expect(selectValue(w, 'pm-release-idle')).toBe('10')
  expect(selectLabels(w, 'pm-release-idle').at(-1)).toBe('Never')
  await pick(w, 'pm-release-idle', '60')
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/project-update', body: { key: 'WEB', releaseIdleMinutes: 60 } }))
  await pick(w, 'pm-release-idle', 'never')
  await vi.waitFor(() => expect(calls.at(-1)!.body).toEqual({ key: 'WEB', releaseIdleMinutes: 'never' }))
  expect(state.projects[0]!.releaseIdleMinutes).toBe('never')
  w.unmount()

  // Reopened from the stored record.
  mounted = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=general' })
  await vi.waitFor(() => expect((inSheet('pm-name')!.querySelector('input') ?? inSheet('pm-name') as HTMLInputElement as HTMLInputElement).value).toBe('Web'), { timeout: 5000 })
  expect(selectValue(mounted as never, 'pm-release-idle')).toBe('never')
})

it('turns waking stopped coordinators on for every project, off by default, once projects are on', async () => {
  const off = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = off
  await vi.waitFor(() => expect(off.find('[data-testid="pm-switch"]').exists()).toBe(true))
  expect(off.find('[data-testid="pm-stop-woken"]').exists()).toBe(false)
  off.unmount()
  state = { ...state, enabled: true }
  const w = await mountSuspended(ProjectsSettings, { props: { active: true } })
  mounted = w
  // Before the server's settings are applied: a skeleton, never an off switch.
  settingsLoaded.value = false
  await vi.waitFor(() => expect(w.find('[data-testid="skeleton-switch"]').exists()).toBe(true))
  expect(w.find('[data-testid="pm-stop-woken"]').exists()).toBe(false)
  settingsLoaded.value = true
  await vi.waitFor(() => expect(w.get('[data-testid="pm-stop-woken"]').attributes('aria-checked')).toBe('false'))
  await w.get('[data-testid="pm-stop-woken"]').trigger('click')
  expect(stopWokenCoordinators.value).toBe(true)
  stopWokenCoordinators.value = false
})

it('a workspace member chooses whether its wakes start the stopped coordinator; Default names what it follows', async () => {
  const ws: Project = { key: 'WS', name: 'Work', machine: '', path: '/home/u/src/work', kind: 'workspace', addedAt: 1 }
  state = { ...state, enabled: true, projects: [ws, { ...web(), workspace: 'WS' }] }
  coordinators = [{ project: 'WS', name: 'Work', autopilot: { on: false, goal: '', every: null, events: [], perDay: null, atOnce: null, stopWoken: true } }]
  settingsLoaded.value = true
  const w = await mountSuspended(ProjectsSettings, { props: { active: true }, route: '/settings?section=projects&project=WEB&tab=autopilot' })
  mounted = w
  await vi.waitFor(() => expect(inSheet('member-stop-woken')?.textContent).toContain('Default (On)'), { timeout: 5000 })
  expect(inSheet('project-panel')!.textContent).toContain("Work's coordinator handles this project's tasks.")
  expect(inSheet('project-panel')!.textContent).not.toContain('no coordinator yet')
  const pickValue = (v: string) => inSheet('member-stop-woken')!.querySelector<HTMLElement>(`[data-value="${v}"]`)!.click()
  pickValue('off')
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ url: '/api/pm/project-update', body: { key: 'WEB', stopWoken: false } }))
  pickValue('default')
  await vi.waitFor(() => expect(calls.at(-1)!.body).toEqual({ key: 'WEB', stopWoken: null }))
  // The workspace's coordinator has no choice of its own: wherdr's setting, once it is read.
  coordinators = [{ project: 'WS', name: 'Work' }]
  settingsLoaded.value = false
  await loadCoordinators()
  // As long as the first wait: a loaded CI runner re-renders the sheet slowly.
  await vi.waitFor(() => expect(inSheet('member-stop-woken')!.textContent).not.toContain('Default ('), { timeout: 5000 })
  settingsLoaded.value = true
  await vi.waitFor(() => expect(inSheet('member-stop-woken')!.textContent).toContain('Default (Off)'), { timeout: 5000 })
  coordinators = []
})

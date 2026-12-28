import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ProjectSheet from '~/components/ProjectSheet.vue'
import type { Project } from '#shared/pm/project'

const project = { key: 'API', name: 'acme-api', machine: '', path: '~/project', base: 'main', addedAt: 1 } as Project
afterEach(() => { vi.unstubAllGlobals() })

it('closes from the close cross, shown beside the options menu', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ workflow: null, log: [] }), { headers: { 'content-type': 'application/json' } })))
  const w = await mountSuspended(ProjectSheet, { props: { project, tab: 'general' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true } }, attachTo: document.body })
  try {
    const close = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('.hw-sheet-close')
      expect(el).not.toBeNull()
      return el!
    })
    expect(close.previousElementSibling?.querySelector('.space-menu')).not.toBeNull()
    close.click()
    await vi.waitFor(() => expect(w.emitted('close')).toHaveLength(1))
  } finally { w.unmount() }
})

// The instructions files' check holds the save and says why under the field (its group is instrMode).
it('an invalid workspace instructions path says why under the field and sends nothing', async () => {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    urls.push(String(u))
    return new Response(JSON.stringify({ workflow: null, log: [] }), { headers: { 'content-type': 'application/json' } })
  }))
  const ws = { ...project, key: 'WS', kind: 'workspace', shared: { instructionsFiles: ['AGENTS.md'] } } as Project
  const w = await mountSuspended(ProjectSheet, { props: { project: ws, tab: 'general' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true } }, attachTo: document.body })
  try {
    const area = await vi.waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>('[data-testid="pm-ws-files"] textarea, textarea[data-testid="pm-ws-files"]')
      expect(el).not.toBeNull()
      return el!
    })
    area.value = '../outside.md'
    area.dispatchEvent(new Event('input'))
    area.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await vi.waitFor(() => expect(document.querySelector('[data-testid="pm-ws-files-error"]')?.textContent).toContain('Up to 10 paths'))
    expect(urls.some(u => u.includes('project-update'))).toBe(false)
  } finally { w.unmount() }
})

it('a workspace member chooses for its own wakes, and Default clears its choice', async () => {
  const posts: Record<string, unknown>[] = []
  const member = { ...project, workspace: 'CO', stopWoken: true } as Project
  vi.stubGlobal('fetch', vi.fn(async (_: unknown, init?: RequestInit) => {
    if (init?.body) posts.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ project: member, workflow: null, log: [] }), { headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(ProjectSheet, { props: { project: member, tab: 'autopilot' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true } }, attachTo: document.body })
  try {
    const picker = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="member-stop-woken"]')
      expect(el).not.toBeNull()
      return el!
    })
    const choices = [...picker.querySelectorAll<HTMLElement>('button, input')]
    expect(choices).toHaveLength(3)
    choices[2]!.click()
    await vi.waitFor(() => expect(posts.some(x => x.stopWoken === false)).toBe(true), { timeout: 4000 })
    choices[0]!.click()
    await vi.waitFor(() => expect(posts.some(x => x.stopWoken === null)).toBe(true), { timeout: 4000 })
  } finally { w.unmount() }
})

// The shared install out of date on a machine (sharedInstall.ts): a warning in Worktree setup, none with Share no folder.
it('says when the shared install is out of date, and nothing once it shares no folder', async () => {
  const workflow = { id: 'x', taskTypes: { a: { steps: [{ id: 'w' }] } }, worktree: {} }
  const off = { ...project, installs: { '': { ok: false, at: 1, why: 'differs', branch: 'preview', behind: 12, base: 'main', fallbacks: 3 } } } as Project
  vi.stubGlobal('fetch', vi.fn(async (_: unknown, init?: RequestInit) => {
    if (init?.body) Object.assign(workflow.worktree, JSON.parse(String(init.body)).worktree) // saved: read back so
    return new Response(JSON.stringify({ workflow, log: [], project: off }), { headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(ProjectSheet, { props: { project: off, tab: 'general' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true, ProjectFollow: true, ProjectWorkflow: true } }, attachTo: document.body })
  try {
    await vi.waitFor(() => expect(document.querySelector('[data-testid="pm-setup-install"]')?.textContent)
      .toBe('Shared install out of date on this machine: clone on preview, 12 behind main, its package-lock.json differs from the base\'s (last 3 setups). New tasks install their own.'))
    document.querySelector<HTMLElement>('[data-testid="pm-setup-no-share"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="pm-setup-install"]')).toBeNull())
  } finally { w.unmount() }
})

// A failed first read shows no form (a blank one saved would wipe every field): its error and Retry; then only what is typed is sent.
it('after a failed first read, shows Retry instead of the form, then sends only the fields typed', async () => {
  const posts: Record<string, unknown>[] = []
  let reads = 0
  const workflow = { id: 'api', taskTypes: { a: { steps: [{ id: 'w' }] } }, prefs: { reviewModel: 'old-review-model' }, worktree: { command: 'npm ci' } }
  vi.stubGlobal('fetch', vi.fn(async (_: unknown, init?: RequestInit) => {
    if (init?.body) posts.push(JSON.parse(String(init.body)))
    else if (!reads++) return new Response(JSON.stringify({ error: 'Server restarting' }), { status: 503, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({ project, workflow, log: [] }), { headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(ProjectSheet, { props: { project, tab: 'general' }, global: { stubs: { ProjectMachines: true, ProjectShownIn: true, ProjectFollow: true } }, attachTo: document.body })
  try {
    const retry = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="pm-load-retry"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(document.querySelector('[data-testid="pm-general"]')).toBeNull()
    retry.click()
    const name = await vi.waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-testid="pm-name"] input, input[data-testid="pm-name"]')
      expect(el?.value).toBe('acme-api')
      return el!
    })
    name.value = 'acme'
    name.dispatchEvent(new Event('input'))
    name.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await vi.waitFor(() => expect(posts).toEqual([{ key: 'API', name: 'acme' }]))
    // An agent pref: that one only, so the reviewer model another device saved meanwhile stays (merged on the server).
    const model = document.querySelector<HTMLInputElement>('input[aria-label="Worker model"]')!
    model.value = 'computer-model'
    model.dispatchEvent(new Event('input'))
    model.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await vi.waitFor(() => expect(posts[1]).toEqual({ key: 'API', prefs: { model: 'computer-model' } }))
  } finally { w.unmount() }
})

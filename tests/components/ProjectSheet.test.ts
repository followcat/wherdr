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

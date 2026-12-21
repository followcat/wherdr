// Leaving the project sheet's Autopilot tab by its own links (PartHead's Workflow
// link, Pace of every account), not the tab bar, asks once about unsaved changes.
import { afterEach, expect, it, vi } from 'vitest'
import { useRouter } from '#app'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ProjectSheet from '~/components/ProjectSheet.vue'
import { coordinators, loadCoordinators } from '~/composables/useCoordinators'
import { answerConfirm, confirmState } from '~/composables/useUi'
import type { CoordinatorView } from '#shared/pm/coordinator'
import type { Project } from '#shared/pm/project'

const project = { key: 'API', name: 'acme-api', machine: '', path: '~/project', base: 'main', addedAt: 1 } as Project
const view: CoordinatorView = { project: 'API', name: 'acme-api', agent: { program: 'claude' }, autopilot: { on: false, goal: 'Ship', events: [], perDay: null, atOnce: null } }
registerEndpoint('/api/pm/coordinators', () => [view])
registerEndpoint('/api/pm/project', () => ({ workflow: null, log: [] }))
afterEach(() => { coordinators.value = [] })

it('the Workflow link asks before dropping an edited goal: Keep stays, Discard leaves, asked once', async () => {
  const router = useRouter()
  await loadCoordinators()
  const w = await mountSuspended(ProjectSheet, { props: { project, tab: 'autopilot' }, route: '/settings?section=projects&project=API&tab=autopilot', attachTo: document.body })
  try {
    const ap = await vi.waitFor(() => { const c = w.findComponent({ name: 'CoordinatorAutopilot' }); expect(c.exists()).toBe(true); return c })
    await ap.find('textarea[data-testid="autopilot-goal"]').setValue('Fix the board first')
    // The link's own target (the test router does not follow a click on it).
    const to = document.querySelector('[data-testid="part-link"]')!.getAttribute('href')!.replace(/^#/, '')
    const kept = router.push(to)
    await vi.waitFor(() => expect(confirmState.open).toBe(true))
    answerConfirm(false)
    await kept
    expect(router.currentRoute.value.query.tab).toBe('autopilot')
    expect((ap.find('textarea[data-testid="autopilot-goal"]').element as HTMLTextAreaElement).value).toBe('Fix the board first')
    const left = router.push(to)
    await vi.waitFor(() => expect(confirmState.open).toBe(true))
    answerConfirm(true)
    await left
    expect(router.currentRoute.value.query.tab).toBe('workflow')
    expect(confirmState.open).toBe(false)
  } finally { w.unmount() }
})

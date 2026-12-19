// Settings › Project tabs (#1174): the machine tabs' block for projects; a
// project unchecked there only has no tab of its own (WHR-739).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import MachineBarSettings from '~/components/MachineBarSettings.vue'
import { coordinatorOrder, coordinators } from '~/composables/useCoordinators'
import { projectBarHidden, projectBarOn, projectBarOrder, projectBarSaved, projectBarStyle, projectGroups } from '~/composables/useProjectBar'
import { BAR_ALL } from '~/utils/machineBar'
import type { CoordinatorView } from '#shared/pm/coordinator'

mockNuxtImport('navigateTo', () => vi.fn())
const view = (project: string, more: Partial<CoordinatorView> = {}): CoordinatorView => ({ project, name: `${project} app`, agent: { program: 'claude' }, ...more })
let w: Awaited<ReturnType<typeof mountSuspended>> | null = null
const rows = () => w!.findAll('.bar-pref-row')
const box = (id: string) => w!.find(`[data-bar-id="${id}"] input[type="checkbox"]`)

beforeEach(() => {
  coordinators.value = [view('ABC'), view('TV'), view('APPS', { workspace: { members: [], working: 0, waiting: [] } as never })]
  projectBarHidden.value = ['TV']
  coordinatorOrder.value = ['APPS']
})
afterEach(() => {
  w?.unmount(); w = null
  coordinators.value = []; projectBarHidden.value = []; coordinatorOrder.value = []
  projectGroups.value = []; projectBarOrder.value = []; projectBarOn.value = true; projectBarStyle.value = 'auto'; projectBarSaved.value = null
})

it('lists All and the projects in the coordinators’ order, those with no tab unchecked; a checkbox gives or takes its tab', async () => {
  w = await mountSuspended(MachineBarSettings, { props: { projects: true } })
  expect(projectBarOn.value).toBe(true)
  expect(projectBarStyle.value).toBe('auto')
  await w.find('[data-testid="project-bar-style"] [data-value="picker"]').trigger('click')
  expect(projectBarStyle.value).toBe('picker')
  expect(rows().map(r => r.attributes('data-bar-id'))).toEqual([BAR_ALL, 'APPS', 'ABC', 'TV'])
  expect(rows()[1]!.text()).toContain('APPS app')
  expect(w.findAll('[data-bar-id="APPS"] .iconify').length).toBe(1) // the workspace's layers icon
  expect((box('TV').element as HTMLInputElement).checked).toBe(false)
  await box('ABC').setValue(false)
  expect(projectBarHidden.value).toEqual(['TV', 'ABC'])
  await box('TV').setValue(true)
  expect(projectBarHidden.value).toEqual(['ABC'])
  await w.find('.bar-pref-reset').trigger('click')
  expect(projectBarHidden.value).toEqual([])
})

it('creates a group of projects, a tab of its own after All', async () => {
  w = await mountSuspended(MachineBarSettings, { props: { projects: true } })
  await w.find('.new-machine-group').trigger('click')
  await w.find('.machine-group-name input').setValue('Apps')
  await box('TV').setValue(true)
  await box('ABC').setValue(true)
  await w.find('.save-machine-group').trigger('click')
  expect(projectGroups.value).toEqual([{ id: expect.stringMatching(/^\*group:/), name: 'Apps', projects: ['ABC', 'TV'] }])
  await nextTick()
  expect(rows()[1]!.text()).toContain('Apps')
  expect(w.find('.machine-group-list').text()).toContain('ABC app · TV app')
})

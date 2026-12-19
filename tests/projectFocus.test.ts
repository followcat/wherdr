import { describe, expect, it } from 'vitest'
import { projectFocusKeys, taskProject } from '../app/utils/projectTabs'
import { BAR_ALL } from '../app/utils/machineBar'

const coords = [
  { project: 'abc', label: 'ABC' },
  { project: 'apps', label: 'APP', workspace: { members: [{ key: 'tv', label: 'TV' }, { key: 'mob' }] } },
  { project: 'docs' },
]
describe('project focus (#1174)', () => {
  it('All focuses nothing; a project its fixed and shown keys; a workspace its members; a group its projects', () => {
    expect(projectFocusKeys(BAR_ALL, [], coords)).toBeNull()
    expect(projectFocusKeys(null, [], coords)).toBeNull()
    expect([...projectFocusKeys('abc', [], coords)!]).toEqual(['abc', 'ABC'])
    expect([...projectFocusKeys('apps', [], coords)!]).toEqual(['apps', 'APP', 'tv', 'TV', 'mob'])
    expect([...projectFocusKeys('*group:g', [{ id: '*group:g', projects: ['docs', 'abc'] }], coords)!].sort()).toEqual(['ABC', 'abc', 'docs'])
    // Not loaded yet: its key alone.
    expect([...projectFocusKeys('new', [], coords)!]).toEqual(['new'])
  })
  it('reads a task id’s project', () => {
    expect(taskProject('WEB-7')).toBe('WEB')
    expect(taskProject(undefined)).toBeUndefined()
  })
})

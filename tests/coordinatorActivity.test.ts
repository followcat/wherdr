// #1174: Show (All, Active, Working) on the Coordinators header: which coordinators and workspace members each option keeps.
import { expect, it } from 'vitest'
import { coordinatorShown, memberShown, type ActivityState, type CoordinatorShow } from '../shared/pm/coordinatorActivity'
import { workCounts, workspaceView } from '../shared/pm/coordinator'
import type { Project } from '../shared/pm/project'
import type { Task } from '../shared/pm/run'

const OPTIONS: CoordinatorShow[] = ['all', 'active', 'working']
// The options that keep it.
const keeps = (s: ActivityState & { running?: boolean } = {}) => OPTIONS.filter(o => coordinatorShown(o, { running: true, ...s }))
const off = { running: false }

it('a running coordinator that does nothing is active, not working', () => {
  for (const status of ['idle', 'done', undefined]) expect(keeps({ status })).toEqual(['all', 'active'])
  expect(keeps({ working: 0, waiting: 0, chips: 0 })).toEqual(['all', 'active'])
})

it('it is working while it works or waits for the user, or while a task of its project does', () => {
  for (const s of [{ status: 'working' }, { status: 'blocked' }, { working: 1 }, { waiting: 1 }, { chips: 1 }]) expect(keeps(s)).toEqual(OPTIONS)
})

it('a stopped or not started one shows under All only, unless one of its tasks works or waits', () => {
  expect(keeps(off)).toEqual(['all'])
  for (const s of [{ working: 1 }, { waiting: 1 }, { chips: 1 }]) expect(keeps({ ...off, ...s })).toEqual(OPTIONS)
})

it('a workspace member follows the same rule', () => {
  const projects = ['PA', 'WA'].map(key => ({ key, name: key, workspace: 'CO' }) as Project)
  const of = (state: Task['state']) => workspaceView({ key: 'CO' }, projects, [{ id: 'WA-1', project: 'WA', state } as Task], [])
  const members = (ws: ReturnType<typeof of>, live: { running?: boolean, atWork?: Set<string> } = {}) =>
    ws.members.map(m => OPTIONS.filter(o => memberShown(o, m, { running: true, atWork: new Set(), ...live })))
  expect(members(of('working'), off)).toEqual([['all'], OPTIONS])
  expect(members(of('working'))).toEqual([['all', 'active'], OPTIONS])
  // A member's agent just started, before the server's next counts.
  expect(members(of('todo'), { ...off, atWork: new Set(['PA']) })).toEqual([OPTIONS, ['all']])
})

it('a parked task runs no agent: it is not working', () => {
  expect(workCounts([{ id: 'CO-1', state: 'working', parked: { on: 'CO-2' } }, { id: 'CO-2', state: 'working' }] as unknown as Task[], [])).toEqual({ working: 1, waiting: [] })
})

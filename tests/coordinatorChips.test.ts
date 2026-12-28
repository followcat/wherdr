// #1174: the inline chips under an active coordinator row: which show, and what their tooltip says (WHR-739).
import { expect, it } from 'vitest'
import { coordinatorChips, workChips } from '../app/utils/coordinatorChips'
import { coordinatorActive } from '../shared/pm/coordinatorActivity'
import type { TaskAgent } from '../shared/pm/taskAgents'
import type { Pane } from '../shared/types'

const pane = (id: string, task: string | undefined, status: Pane['status'], machine = 'laptop', role = 'worker') =>
  ({ id, coreAddress: id, task, role, status, machine, agent: 'claude', workspace: 'w', tab: 't' }) as Pane
const agents: Record<string, TaskAgent> = {
  a: { task: 'ABC-12', shown: 'ABC-12', title: 'Fix the checkout', role: 'dev', step: 'work' },
  b: { task: 'ABC-12', shown: 'ABC-12', title: 'Fix the checkout', role: 'review', step: 'review' },
  c: { task: 'ABC-14', shown: 'ABC-14', title: 'Faster search', role: 'dev', step: 'work' },
}
const src = (selection: string[] | null) => ({ agentOf: (p: Pane) => agents[p.id], base: (p: Pane) => p.machine ?? '', machineLabel: (p: Pane) => p.machine ?? '', selection })
const panes = [
  pane('a', 'ABC-12', 'working'), pane('b', 'ABC-12', 'blocked', 'laptop', 'reviewer'),
  pane('c', 'ABC-14', 'working', 'build-server'), pane('d', 'ABC-15', 'idle'),
  pane('e', 'MOB-7', 'working', 'mac-mini'), pane('f', undefined, 'working'),
]

it('one chip per task at work or waiting, waiting first, with its board column and machine', () => {
  const chips = workChips(panes, new Set(['ABC']), src(null))
  expect(chips.map(c => [c.shown, c.column, c.where, c.waiting])).toEqual([['ABC-12', 'Your turn', 'laptop', true], ['ABC-14', 'Working', 'build-server', false]])
  // Its reviewer at work: Review.
  expect(workChips([pane('a', 'ABC-12', 'working'), pane('b', 'ABC-12', 'working', 'laptop', 'reviewer')], new Set(['ABC']), src(null))[0]!.column).toBe('Review')
  expect(chips[0]).toMatchObject({ task: 'ABC-12', title: 'Fix the checkout', pane: 'a' })
  // A workspace's row: its members' tasks too.
  expect(workChips(panes, new Set(['ABC', 'MOB']), src(null)).map(c => c.shown)).toEqual(['ABC-12', 'ABC-14', 'MOB-7'])
})

it("a machine tab keeps only its machines' tasks", () => {
  expect(workChips(panes, new Set(['ABC']), src(['build-server'])).map(c => c.shown)).toEqual(['ABC-14'])
})

it('an agent with no task known opens its conversation', () => {
  expect(workChips([pane('z', 'ABC-20', 'working')], new Set(['ABC']), src(null))[0]).toMatchObject({ task: undefined, shown: 'ABC-20', column: 'Working', pane: 'z' })
})

it('active: a running agent (working or waiting for the user), a task at work or waiting for the user', () => {
  expect([{ status: 'working' }, { status: 'blocked' }, { status: 'idle', working: 1 }, { waiting: 2 }, { status: 'idle', working: 0, waiting: 0 }, {}].map(coordinatorActive)).toEqual([true, true, true, true, false, false])
})

it('an idle coordinator with stale counts is active with a live task agent of its project (WHR-860)', () => {
  const idle = { status: 'idle', working: 0, waiting: 0 }
  expect(coordinatorChips(idle, [pane('c', 'ABC-14', 'working')], new Set(['ABC']), src(null)).map(c => c.shown)).toEqual(['ABC-14'])
  expect(coordinatorChips(idle, [pane('d', 'ABC-15', 'idle')], new Set(['ABC']), src(null))).toEqual([])
})

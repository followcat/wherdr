import { describe, expect, it } from 'vitest'
import { markOf } from '../shared/pm/automations'
import { stepDoneEvent } from '../shared/pm/coordinator'
import { goesWhenDone, prState, type Card } from '../shared/pm/board'
import { cleanupOf, mergedByStep } from '../shared/pm/cleanup'
import type { Task } from '../shared/pm/run'
import { CLOSE_PR_OPEN, initialState, landed, onEvent, planSteps, type StepState } from '../shared/pm/steps'
import type { Template } from '../shared/pm/workflow'

const t: Template = { id: 'v', taskTypes: { s: { steps: [
  { id: 'todo' }, { id: 'work', holder: 'worker', ends: 'report' }, { id: 'land', ends: 'user', userLabel: 'Land', action: { kind: 'git.land', target: 'dev' } }, { id: 'done' },
] } } }
const plan = planSteps(t, { type: 's' })
const atLand = () => {
  const s = onEvent(plan, initialState(), { kind: 'start' }, 0).state
  return onEvent(plan, s, { kind: 'report', from: 'worker' }, 1).state
}

describe('Mark done (close)', () => {
  it('finishes a task waiting on a user step without running its action', () => {
    const s = atLand()
    expect(plan[s.at]!.id).toBe('land')
    const r = onEvent(plan, s, { kind: 'close' }, 2)
    expect(r.refused).toBeUndefined()
    expect(r.state).toMatchObject({ done: true, markedDone: true, yourTurn: undefined })
    expect(r.state.abandoned).toBeUndefined()
    expect(r.effects.some(e => e.kind === 'action')).toBe(false)
  })
  it('refuses a task not started, done already, or running a step action', () => {
    expect(onEvent(plan, initialState(), { kind: 'close' }, 0).refused).toBe('Not started')
    const s = onEvent(plan, initialState(), { kind: 'start' }, 0).state
    expect(onEvent(plan, { ...s, acting: true }, { kind: 'close' }, 1).refused).toMatch(/running/)
    expect(onEvent(plan, { ...s, done: true }, { kind: 'close' }, 1).refused).toBe('The task is done')
  })
  it('ends a pipeline watch between two polls, never a merge in flight', () => {
    const w: Template = { id: 'w', taskTypes: { s: { steps: [{ id: 'todo' }, { id: 'merge', ends: 'action', action: { kind: 'github.merge' } }, { id: 'deploy', ends: 'action', action: { kind: 'pipeline.watch', every: '2m', timeout: '3h' } }, { id: 'done' }] } } }
    const wp = planSteps(w, { type: 's' })
    const merging = onEvent(wp, initialState(), { kind: 'start' }, 0).state
    expect(merging).toMatchObject({ acting: true })
    expect(onEvent(wp, merging, { kind: 'close' }, 1).refused).toBe('merge: its github.merge is running: wait for its result on the card, then Mark done')
    const deploying = onEvent(wp, merging, { kind: 'action-result', ok: true }, 1).state
    const polling = onEvent(wp, deploying, { kind: 'action-result', ok: false, later: true }, 2).state
    expect(polling).toMatchObject({ acting: true, watch: { from: 1 } })
    const r = onEvent(wp, polling, { kind: 'close' }, 3)
    expect(r.refused).toBeUndefined()
    expect(r.state).toMatchObject({ done: true, markedDone: true, acting: undefined, watch: undefined })
    expect(r.effects).toContainEqual({ kind: 'log', text: 'deploy: watch ended, closed as done by the user' })
  })
  it('the coordinator closes a polling watch on the user\'s words only', () => {
    const deploy = { id: 'deploy', ends: 'action', action: { kind: 'pipeline.watch' } } as const
    expect(stepDoneEvent(deploy, { userSaid: 'end it' }, 'user', true)).toEqual({ kind: 'close' })
    expect(stepDoneEvent(deploy, { userSaid: 'end it' }, 'wake', true)).toHaveProperty('refused')
    expect(stepDoneEvent(deploy, { userSaid: 'end it' }, 'user', false)).toHaveProperty('refused')
  })
  it('refuses while its PR is open, and ends as merged once GitHub says merged', () => {
    const s = atLand()
    expect(onEvent(plan, s, { kind: 'close', pr: 'open' }, 2).refused).toBe(CLOSE_PR_OPEN)
    expect(onEvent(plan, s, { kind: 'close', pr: 'closed' }, 2).state.markedDone).toBe(true)
    const merged = onEvent(plan, s, { kind: 'close', pr: 'merged' }, 2).state
    expect(merged.done).toBe(true)
    expect(merged.markedDone).toBeUndefined()
  })
})

describe('a task marked done is not merged', () => {
  const step = (s: Partial<StepState>): StepState => ({ ...initialState(), started: true, done: true, ...s })
  const task = (s: StepState): Task => ({ id: 'P-1', project: 'P', title: 'x', description: '', type: 's', state: 'working', links: [{ label: 'PR', url: 'https://github.com/o/r/pull/7' }], step: s } as Task)

  it('fires no merged automation, ticks no plan, keeps its branch', () => {
    expect(markOf(task(step({ markedDone: true }))).merged).toBeUndefined()
    expect(markOf(task(step({}))).merged).toBe(true)
    expect(landed(step({ markedDone: true }))).toBe(false)
    expect(cleanupOf(task(step({ markedDone: true })))).toBe('worktree')
  })
  it('its PR badge says closed, never merged', () => {
    const m: Template = { id: 'm', taskTypes: { s: { steps: [{ id: 'todo' }, { id: 'merge', action: { kind: 'github.merge' } }, { id: 'done' }] } } }
    const mp = planSteps(m, { type: 's' })
    const s = step({ markedDone: true, proofs: { merge: { link: 'https://github.com/o/r/pull/7' } } })
    expect(mergedByStep(mp, s)).toBe(false)
    expect(prState({ plan: mp, state: s })).toBe('closed')
  })
})

describe('goesWhenDone: what Mark done lets go', () => {
  const c = (id: string, x: Partial<Card> = {}) => ({ id, phase: 'todo', ...x }) as Card
  it('names the tasks it was the last wait of, to start or to merge', () => {
    const cards = [
      c('A', { phase: 'working' }),
      c('B', { after: ['A'] }),
      c('C', { after: ['A', 'D'] }), c('D', { phase: 'working' }),
      c('E', { phase: 'working', state: { started: true } as StepState, mergeAfter: ['A'] }),
      c('F', { after: ['A'], stopped: { by: 'user', at: 1 } } as Partial<Card>),
      c('G', { phase: 'done', after: ['A'] }),
    ]
    expect(goesWhenDone('A', cards)).toEqual({ start: ['B'], merge: ['E'] })
    expect(goesWhenDone('D', cards)).toEqual({ start: [], merge: [] })
  })
  it('an abandoned task it also waits on still holds it', () => {
    const cards = [c('A', { phase: 'working' }), c('X', { phase: 'done', state: { done: true, abandoned: true } as StepState }), c('B', { after: ['A', 'X'] })]
    expect(goesWhenDone('A', cards).start).toEqual([])
  })
})

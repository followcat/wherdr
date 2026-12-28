import { describe, expect, it } from 'vitest'
import { EXAMPLES, common, company, github, vibe, wherdr } from '../shared/pm/examples'
import { currentStep, initialState, nextRecheck, type News, onEvent, pauseClock, planSteps, recheckNews, staleStep, stepSeen, waitStep, stepLabels, withBase, type Effect, type StepEvent, type StepState } from '../shared/pm/steps'
import { validateTemplate, type Template } from '../shared/pm/workflow'
import type { Finding } from '../shared/pm/verdict'
import { USERS_MERGE, instructionsText, startBase, taskBase, type Task } from '../shared/pm/run'
import type { Project } from '../shared/pm/project'
import { guardAction } from '../shared/pm/actions'
import { runsNow } from '../shared/pm/advance'
import { coordinatorWake } from '../shared/pm/coordinator'
import { addShot } from '../shared/pm/shots'
import { combineGuards } from '../shared/pm/guards'
import { clockStops } from '../shared/pm/blocked'
import { waitsOnYou } from '../shared/pm/board'

const MIN = 60_000
const bug: Finding = { id: 'bug', severity: 'major', title: 'Crashes on empty input', proof: 'npm test: 1 failed' }

// Plays a stream of [minute, event] and keeps what the board and the server would see.
function play(t: Template, type: string, events: [number, StepEvent][], input: { instructions?: string } = {}) {
  const plan = planSteps(t, { type, ...input })
  let state: StepState = initialState()
  const steps = [plan[0]!.id], effects: Effect[] = [], refused: string[] = []
  for (const [m, ev] of events) {
    const r = onEvent(plan, state, ev, m * MIN)
    state = r.state
    effects.push(...r.effects)
    if (r.refused) refused.push(r.refused)
    const id = currentStep(plan, state)!.id
    if (steps.at(-1) !== id) steps.push(id)
  }
  return { plan, state, steps, effects, refused }
}
const kinds = (effects: Effect[]) => effects.map(e => e.kind === 'done' ? 'done' : `${e.kind}:${e.step}`)

describe('example templates', () => {
  it('are valid templates', () => {
    for (const t of EXAMPLES) expect(validateTemplate(t), t.id).toEqual([])
  })

  it('wherdr: the engine squash-merges into v3 after review; a visual change waits for the user; a study opens no PR', () => {
    const plan = (type: string) => planSteps(wherdr, { type })
    expect(plan('simple').map(s => s.id)).toEqual(['todo', 'work', 'pr', 'review', 'merge', 'done'])
    expect(plan('simple')[4]).toMatchObject({ action: { kind: 'github.merge', method: 'squash', checks: ['smoke'] } })
    expect(plan('simple')[4].guarded).toBeUndefined()
    expect(plan('simple')[3]).toMatchObject({ rounds: 3, sendBack: 'work' })
    expect(plan('visual')[4]).toMatchObject({ ends: 'user', userLabel: 'Merge' })
    expect(plan('visual')[1].evidence).toEqual(['screenshots'])
    expect(plan('study').some(s => s.action)).toBe(false)
    // develop and main stay the user's, whatever the template's merge step.
    const toDevelop = { ...wherdr, steps: { ...wherdr.steps, pr: { ...wherdr.steps!.pr!, action: { kind: 'github.pr' as const, base: 'develop' } } } }
    expect(planSteps(toDevelop, { type: 'simple' })[4].guarded).toBe(true)
  })
})

describe('the user sends a visual merge back', () => {
  it('goes back to the work step with the note as what to fix; refused with no note or off a user step', () => {
    const plan = planSteps(wherdr, { type: 'visual' })
    const merge: StepState = { ...initialState(), started: true, at: 4, yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' }, shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] } }
    const r = onEvent(plan, merge, { kind: 'back', note: 'The button is cut on the phone', redo: ['aaaaaaaaaaaa.png'] }, 0)
    expect(r.state).toMatchObject({ at: 1, yourTurn: undefined, fix: expect.stringContaining('The button is cut on the phone') })
    // The screens stay; the worker is told which to redo in place, and that the others stay.
    expect(r.state.shots?.work).toEqual(merge.shots!.work)
    expect(r.state.lastBack).toEqual({ note: 'The button is cut on the phone', at: 0 })
    expect(r.state.fix).toContain('each uploaded with &replaces=<its file>: aaaaaaaaaaaa.png. Your other screenshots stay shown')
    expect(r.effects).toMatchObject([{ kind: 'instruct', step: 'work', holder: 'worker' }, { kind: 'log' }])
    expect(onEvent(plan, merge, { kind: 'back', note: ' ' }, 0).refused).toBe('Say what to change')
    expect(onEvent(plan, { ...merge, at: 3 }, { kind: 'back', note: 'x' }, 0).refused).toContain('does not wait for you')
  })
})

describe('a stale press acts on nothing the user did not see', () => {
  const plan = planSteps(wherdr, { type: 'visual' })
  const merge: StepState = { ...initialState(), started: true, at: 4, since: 3, yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' } }

  it('a second Accept goes through the merge queue like the first; a failed merge is still tried again', () => {
    const first = onEvent(plan, merge, { kind: 'user' }, 5)
    expect([first.state.approved, first.state.acting, first.effects]).toEqual([{ by: 'user', at: 5 }, undefined, []])
    expect(onEvent(plan, first.state, { kind: 'user' }, 6).refused).toBe('Already approved: it merges in its turn')
    expect(staleStep(plan, first.state, stepSeen(plan, merge))).toBe('Already approved: it merges in its turn')
    const failed = { ...first.state, yourTurn: { reason: 'action' as const, badge: 'Merge failed' } }
    expect(onEvent(plan, failed, { kind: 'user' }, 7).state.acting).toBe(true)
    expect(onEvent(plan, first.state, { kind: 'user', engine: true }, 7).state.acting).toBe(true)
  })

  it('a press on a step that has moved on (two user steps in a row, or the same step entered again) is stale', () => {
    const v = wherdr.taskTypes.visual!.steps
    const two = planSteps({ ...wherdr, taskTypes: { visual: { steps: [...v.slice(0, 4), { id: 'check', column: 'Review', ends: 'user', userLabel: 'It works' }, ...v.slice(4)] } } }, { type: 'visual' })
    const check: StepState = { ...initialState(), started: true, at: 4, since: 3, yourTurn: { reason: 'user', badge: 'It works?' } }
    const seen = stepSeen(two, check)
    const next = onEvent(two, check, { kind: 'user' }, 5).state
    expect(two[next.at]!.id).toBe('merge')
    expect(staleStep(two, next, seen)).toBe('The task moved on since you looked: check it again')
    expect(staleStep(two, { ...check, since: 9 }, seen)).toBe('The task moved on since you looked: check it again')
    expect(staleStep(two, check, seen)).toBeUndefined()
    expect(staleStep(two, next, undefined)).toBeUndefined()
  })

  it('a press from before new screenshots or a send-back never brings back the approval they dropped', () => {
    const seen = stepSeen(plan, merge), moved = 'The task moved on since you looked: check it again'
    const approved = onEvent(plan, merge, { kind: 'user' }, 5).state
    const shot = addShot(plan, approved, { file: 'bbbbbbbbbbbb.png', phase: 'after', at: 6, commit: 'b'.repeat(40) }, 'a'.repeat(40))
    if (!('state' in shot)) throw new Error(shot.refused)
    expect(shot.state).toMatchObject({ approved: undefined, approvalRound: 1, lookAgain: { why: 'new screenshots since your approval' } })
    expect(staleStep(plan, shot.state, seen)).toBe(moved)
    expect(staleStep(plan, shot.state, stepSeen(plan, approved))).toBe(moved)
    expect(staleStep(plan, shot.state, stepSeen(plan, shot.state))).toBeUndefined()
    // The interface changed since the approval: dropped the same way.
    const again = onEvent(plan, shot.state, { kind: 'user' }, 7).state
    const unapproved = onEvent(plan, { ...again, acting: true }, { kind: 'action-result', ok: false, unapproved: { since: 'b'.repeat(40), head: 'c'.repeat(40), files: ['app/a.vue'] } }, 8).state
    expect([unapproved.approved, unapproved.approvalRound]).toEqual([undefined, 2])
    expect(staleStep(plan, unapproved, stepSeen(plan, shot.state))).toBe(moved)
  })
})

describe('a visual merge merged on GitHub before the user looked', () => {
  const plan = planSteps(wherdr, { type: 'visual' })
  const merge: StepState = { ...initialState(), started: true, at: 4, yourTurn: { reason: 'user', badge: 'Look at the screenshots, then merge' } }
  const merged = { kind: 'action-result', ok: true, evidence: { link: 'https://github.com/o/r/pull/1' } } as const
  const card = (state: StepState) => ({ id: 'A-1', plan, state })

  it('is done, and waits in Tasks to review until the user says Seen, written to its log', () => {
    const r = onEvent(plan, { ...merge, acting: true }, merged, 5)
    expect(r.state).toMatchObject({ done: true, unseen: { at: 5 } })
    expect(r.effects).toContainEqual({ kind: 'log', text: 'merge: merged on GitHub before the user looked' })
    expect(waitsOnYou(card(r.state))).toBe(true)
    const seen = onEvent(plan, r.state, { kind: 'seen' }, 6)
    expect(seen.state.unseen).toBeUndefined()
    expect(seen.effects).toEqual([{ kind: 'log', text: 'seen by the user: merged on GitHub before they looked' }])
    expect(waitsOnYou(card(seen.state))).toBe(false)
    expect(onEvent(plan, seen.state, { kind: 'seen' }, 7).refused).toBe('Nothing waits for your look')
  })

  it('its worker is told never to merge it, unlike a merge the engine does', () => {
    const p = { key: 'A', name: 'App', machine: '', path: '/w/app', addedAt: 1 } as Project
    const task = (type: string) => ({ id: 'A-1', project: 'A', title: 'T', description: '', type, state: 'todo', createdAt: 1 }) as Task
    const run = { worktree: '/wt', branch: 'task/A-1' }
    expect(instructionsText(p, wherdr, task('visual'), run)).toContain(USERS_MERGE)
    expect(instructionsText(p, wherdr, task('simple'), run)).not.toContain(USERS_MERGE)
  })

  it('approved, or with nothing to look at, it just ends', () => {
    expect(onEvent(plan, { ...merge, acting: true, approved: { by: 'user', at: 1 } }, merged, 5).state.unseen).toBeUndefined()
    const bare = plan.map(p => (p.id === 'merge' ? { ...p, userLabel: undefined, badge: undefined } : { ...p, evidence: undefined }))
    const r = onEvent(bare, { ...merge, acting: true }, merged, 5)
    expect(r.state).toMatchObject({ done: true })
    expect(r.state.unseen).toBeUndefined()
  })
})

describe('step engine, vibe', () => {
  it('works, lands on dev and is done', () => {
    const r = play(vibe, 'simple', [
      [0, { kind: 'start' }],
      [5, { kind: 'report', from: 'worker' }],
      [6, { kind: 'action-result', ok: true }],
    ])
    expect(r.steps).toEqual(['todo', 'work', 'land', 'done'])
    expect(kinds(r.effects)).toEqual(['instruct:work', 'action:land', 'done'])
    expect(r.effects[1]).toMatchObject({ action: { kind: 'git.land', target: 'dev' } })
    expect(r.state.done).toBe(true)
  })

  it('sends the instructions of every level, broadest first, when a step starts', () => {
    const r = play(vibe, 'simple', [[0, { kind: 'start' }]], { instructions: 'Only touch the footer.' })
    expect(r.effects[0]).toEqual({ kind: 'instruct', step: 'work', holder: 'worker',
      text: 'Commit small, clear commits.\n\nOnly touch the footer.\n\nRun the quick check (npm run lint) before saying done.' })
  })

  it('a failed land puts the task in Your turn; the user tries again', () => {
    const r = play(vibe, 'simple', [
      [0, { kind: 'start' }], [5, { kind: 'report', from: 'worker' }],
      [6, { kind: 'action-result', ok: false, error: 'conflict in app.vue' }],
    ])
    expect(r.state.yourTurn).toEqual({ reason: 'action', badge: 'land: conflict in app.vue', error: 'conflict in app.vue' })
    const again = onEvent(r.plan, r.state, { kind: 'user' }, 7 * MIN)
    expect(again.effects).toEqual([{ kind: 'action', step: 'land', action: { kind: 'git.land', target: 'dev' }, attempt: 2 }])
    expect(again.state.yourTurn).toBeUndefined()
  })
})

describe('step engine, company flow', () => {
  const toMerge: [number, StepEvent][] = [
    [0, { kind: 'start' }],
    [10, { kind: 'report', from: 'worker' }],
    [20, { kind: 'verdict', from: 'reviewer', findings: [bug] }],
    [30, { kind: 'report', from: 'worker' }],
    [40, { kind: 'verdict', from: 'reviewer', findings: [] }],
    [50, { kind: 'report', from: 'worker' }], // no link: refused
    [51, { kind: 'report', from: 'worker', evidence: { link: 'https://git.example/pr/7' } }],
  ]

  it('needs the PR link, then goes straight to Your turn with a badge for the manual merge', () => {
    const r = play(company, 'feature', toMerge)
    expect(r.steps).toEqual(['todo', 'work', 'review', 'work', 'review', 'pr', 'merge'])
    expect(r.refused).toEqual(['Not done yet: step "pr" needs a link.'])
    expect(r.state.proofs.pr).toEqual({ link: 'https://git.example/pr/7' })
    expect(r.state.rounds).toEqual({ review: 1 })
    expect(r.state.yourTurn).toEqual({ reason: 'user', badge: 'Merge the PR on your Git host' })
    expect(kinds(r.effects)).toEqual(['instruct:work', 'instruct:review', 'instruct:work', 'instruct:review', 'instruct:pr', 'instruct:pr'])
    expect(r.effects[5]).toMatchObject({ text: 'Not done yet: step "pr" needs a link.' })
  })

  it('checks "I merged it" in git; not merged keeps the step open, saying what to do with the PR link', () => {
    const error = 'verify-merged: commit abc1234 is not in develop'
    const r = play(company, 'feature', [...toMerge,
      [60, { kind: 'user' }],
      [61, { kind: 'action-result', ok: false, error }],
    ])
    expect(r.effects.at(-1)).toEqual({ kind: 'action', step: 'merge', action: { kind: 'git.verify-merged', target: 'develop' }, attempt: 1 })
    expect(currentStep(r.plan, r.state)!.id).toBe('merge')
    expect(r.state.yourTurn).toEqual({ reason: 'action', error,
      badge: 'The PR is not merged into develop yet: merge it on your Git host (https://git.example/pr/7), then press “I merged it” again' })
    // No PR link given: the same words without it; another failure keeps the badge and the raw error.
    const plan = r.plan, at = { ...r.state, proofs: {}, acting: true as const }
    expect(onEvent(plan, at, { kind: 'action-result', ok: false, error }, 0).state.yourTurn!.badge)
      .toBe('The PR is not merged into develop yet: merge it on your Git host, then press “I merged it” again')
    expect(onEvent(plan, at, { kind: 'action-result', ok: false, error: 'verify-merged: task/A-1 has no commit of its own: nothing was merged' }, 0).state.yourTurn!.badge)
      .toBe('Merge the PR on your Git host: verify-merged: task/A-1 has no commit of its own: nothing was merged')
  })

  it('a step you end with git.verify-merged: the host from the PR link, the workflow\'s own words first', () => {
    const merge = { id: 'merge', ends: 'user', action: { kind: 'git.verify-merged', target: 'develop' } } as const
    expect(stepLabels(merge, 'https://bitbucket.org/example-org/example-repo/pull-requests/7')).toEqual({ badge: 'Merge the PR on Bitbucket', button: 'I merged it' })
    expect(stepLabels(merge, 'https://github.com/example-org/example-repo/pull/7').badge).toBe('Merge the PR on GitHub')
    expect(stepLabels(merge, 'https://gitlab.com/example-org/example-repo/-/merge_requests/7').badge).toBe('Merge the PR on GitLab')
    expect(stepLabels(merge, 'https://dev.azure.com/example-org/example-repo/_git/example-repo/pullrequest/7').badge).toBe('Merge the PR on Azure DevOps')
    expect(stepLabels({ ...merge, userLabel: 'Merged', badge: 'Merge it' })).toEqual({ badge: 'Merge it', button: 'Merged' })
    expect(stepLabels({ id: 'pick', ends: 'user' })).toEqual({ badge: 'pick', button: 'Done' })
  })

  // The deploy step is a pipeline.watch: the engine polls, the coordinator hears only of a failure.
  const toDeploy: [number, StepEvent][] = [...toMerge, [60, { kind: 'user' }], [61, { kind: 'action-result', ok: true }]]
  const later: StepEvent = { kind: 'action-result', ok: false, later: true }

  it('the engine watches the deploy every 2m and ends the step on success, with no coordinator wake', () => {
    const r = play(company, 'feature', [...toDeploy, [62, later]])
    expect(r.steps.at(-1)).toBe('deploy')
    expect(r.state).toMatchObject({ acting: true, watch: { from: 61 * MIN, next: 64 * MIN } })
    expect([runsNow(r.plan.at(-2), r.state, 63 * MIN), runsNow(r.plan.at(-2), r.state, 64 * MIN)]).toEqual([false, true])
    expect(coordinatorWake(r.plan, r.state, 64 * MIN).texts).toEqual([])
    const end = onEvent(r.plan, r.state, { kind: 'action-result', ok: true, evidence: { link: 'https://ci.example/run/1' } }, 64 * MIN)
    expect(end.state).toMatchObject({ done: true, proofs: { deploy: { link: 'https://ci.example/run/1' } } })
  })

  it('a failure is logged and said to the coordinator once; the timeout comes to you', () => {
    const r = play(company, 'feature', [...toDeploy, [62, { kind: 'action-result', ok: false, error: 'pipeline: CI failed (unit): https://ci.example/run/2', detail: 'FAIL a.test.ts' }]])
    const said = 'deploy: pipeline: CI failed (unit): https://ci.example/run/2\nFAIL a.test.ts'
    expect(r.effects.at(-1)).toEqual({ kind: 'log', text: said })
    expect(r.state.yourTurn).toMatchObject({ reason: 'action', error: 'pipeline: CI failed (unit): https://ci.example/run/2' })
    const first = coordinatorWake(r.plan, r.state, 63 * MIN)
    expect(first.texts).toEqual([`Pipeline watch failed at ${said}`])
    expect(coordinatorWake(r.plan, first.state, 64 * MIN).texts).toEqual([])
    const slow = play(company, 'feature', [...toDeploy, [62, later], [150, later], [151, later]])
    expect(slow.state.yourTurn).toMatchObject({ reason: 'action', error: 'pipeline: still running after 90m' })
  })

  it('onFail worker sends a failed watch back to the worker with the output', () => {
    const t: Template = { id: 'w', taskTypes: { s: { steps: [
      { id: 'work', holder: 'worker', ends: 'report' },
      { id: 'ci', ends: 'action', action: { kind: 'pipeline.watch', source: 'command', command: './ci-status', onFail: 'worker' } }, { id: 'done' }] } } }
    expect(validateTemplate(t)).toEqual([])
    const r = play(t, 's', [[0, { kind: 'start' }], [1, { kind: 'report', from: 'worker' }], [2, { kind: 'action-result', ok: false, error: 'pipeline: the command failed', detail: 'job lint: red' }]])
    expect(r.steps.at(-1)).toBe('work')
    expect(r.state.fix).toBe('pipeline: the command failed.\n\njob lint: red\n\nFix it, commit, then say you are done.')
    expect(r.state.notify).toBe('ci: pipeline: the command failed\njob lint: red')
    expect(validateTemplate({ ...t, taskTypes: { s: { steps: [{ id: 'ci', holder: 'coordinator', ends: 'action', action: { kind: 'pipeline.watch', source: 'command' } }] } } }).map(e => e.path))
      .toEqual(['taskTypes.s.steps[0].action.command', 'taskTypes.s.steps[0].holder'])
  })

  it('takes a step\'s end only from its holder', () => {
    const r = play(company, 'feature', [
      [0, { kind: 'start' }],
      [1, { kind: 'verdict', from: 'reviewer', findings: [] }],
      [2, { kind: 'user' }],
      [3, { kind: 'report', from: 'reviewer' }],
    ])
    expect(r.steps).toEqual(['todo', 'work'])
    expect(r.refused).toEqual(['Step "work" does not end with a verdict', 'Step "work" does not wait for you', 'Step "work" is held by the worker'])
  })
})

describe('step engine, GitHub flow', () => {
  it('opens the PR, sends back twice, then the third failure goes to Your turn', () => {
    const fail: StepEvent = { kind: 'verdict', from: 'reviewer', findings: [bug] }
    const back: [number, StepEvent][] = [[0, { kind: 'report', from: 'worker' }], [0, { kind: 'action-result', ok: true }], [0, fail]]
    const r = play(github, 'simple', [[0, { kind: 'start' }], ...back, ...back, ...back])
    expect(r.steps).toEqual(['todo', 'work', 'pr', 'review', 'work', 'pr', 'review', 'work', 'pr', 'review'])
    expect(r.state.rounds).toEqual({ review: 3 })
    expect(r.state.yourTurn).toMatchObject({ reason: 'rounds', badge: 'Decide: review failed 3 times' })
    expect(r.effects.at(-1)).toMatchObject({ kind: 'instruct', step: 'review', holder: 'reviewer', text: expect.stringMatching(/^Code, commits and PR in English\.\nCheck only these findings/) })
  })

  it('merges after a passing review', () => {
    const r = play(github, 'simple', [
      [0, { kind: 'start' }], [1, { kind: 'report', from: 'worker' }], [2, { kind: 'action-result', ok: true }],
      [3, { kind: 'verdict', from: 'reviewer', findings: [] }], [4, { kind: 'action-result', ok: true }],
    ])
    expect(kinds(r.effects)).toEqual(['instruct:work', 'action:pr', 'instruct:review', 'action:merge', 'done'])
    expect(r.state.done).toBe(true)
    expect(onEvent(r.plan, r.state, { kind: 'tick' }, 5 * MIN).refused).toBe('The task is done')
  })
})

describe('working branch', () => {
  it('fills the branch a step leaves out: its own first, then the project\'s, else none', () => {
    expect(withBase({ kind: 'github.pr', base: 'next' }, 'v3')).toEqual({ kind: 'github.pr', base: 'next' })
    expect(withBase({ kind: 'github.pr' }, 'v3')).toEqual({ kind: 'github.pr', base: 'v3' })
    expect(withBase({ kind: 'git.land' }, 'v3')).toEqual({ kind: 'git.land', target: 'v3' })
    expect(withBase({ kind: 'git.push' }, 'v3')).toEqual({ kind: 'git.push' })
    expect(withBase({ kind: 'github.pr' })).toEqual({ kind: 'github.pr' })
    expect(guardAction(combineGuards([]), { kind: 'github.pr' }, { branch: 'task/X-1', by: 'engine' })).toMatch(/has no branch/)
  })

  it('reaches the plan, the merge guard and {base} in the instructions', () => {
    const t: Template = { ...github, instructions: 'Merge origin/{base} first.', taskTypes: { simple: { steps: github.taskTypes.simple!.steps.map(s => (typeof s !== 'string' && s.id === 'pr' ? { ...s, action: { kind: 'github.pr' as const } } : s)) } } }
    const plan = planSteps(t, { type: 'simple' }, 'main')
    expect(plan.find(s => s.id === 'pr')?.action).toEqual({ kind: 'github.pr', base: 'main' })
    expect(plan.find(s => s.id === 'merge')?.guarded).toBe(true) // main is protected
    expect(plan.find(s => s.id === 'work')?.text).toMatch(/^Merge origin\/main first\./)
    expect(planSteps(t, { type: 'simple' }).find(s => s.id === 'work')?.text).toMatch(/^Merge origin\/the base branch first\./)
  })

  it('stays the one a task started with', () => {
    expect(taskBase({}, { base: 'v3' })).toBe('v3')
    expect(taskBase({ base: 'main' }, { base: 'v3' })).toBe('main')
    expect(taskBase({ base: '' }, { base: 'v3' })).toBeUndefined()
  })

  it('with no working branch, starts from and compares to the workflow\'s PR base, else origin\'s default', () => {
    const wf = (action: Record<string, string>) => ({ taskTypes: { task: { steps: [{ id: 'work', holder: 'worker' }, { id: 'pr', ends: 'action', action }] } } }) as unknown as Template
    const pr = wf({ kind: 'github.pr', base: 'v3' })
    expect(startBase(pr, { type: 'task' }, { base: 'develop' })).toEqual({ base: 'develop' })
    expect(startBase(pr, { type: 'task' }, {})).toEqual({ base: 'v3', fromWorkflow: true })
    expect(startBase(wf({ kind: 'git.verify-merged', target: 'next' }), { type: 'task', base: '' }, { base: 'v3' })).toEqual({ base: 'next', fromWorkflow: true })
    expect(startBase(wf({ kind: 'github.pr' }), { type: 'task' }, {})).toEqual({})
    expect(startBase(null, { type: 'task' })).toEqual({})
    // {base} unresolved is never a base: the repository's current branch.
    expect(startBase(wf({ kind: 'github.pr', base: '{base}' }), { type: 'task' }, {})).toEqual({})
    expect(startBase(null, { type: 'task', base: '{base}' }, { base: 'v3' })).toEqual({})
  })
})

describe('step engine, study and feature split', () => {
  it('a study does not pass without its report', () => {
    const r = play(common, 'study', [[0, { kind: 'start' }], [5, { kind: 'report', from: 'worker', evidence: { report: '  ' } }]])
    expect(r.steps).toEqual(['todo', 'work'])
    expect(r.refused).toEqual(['Not done yet: step "work" needs your report.'])
    expect(r.effects[0]).toMatchObject({ text: expect.stringContaining('Before you say you are done, give your report.') })
    const ok = onEvent(r.plan, r.state, { kind: 'report', from: 'worker', evidence: { report: '/reports/1.md' } }, 6 * MIN)
    expect(ok.state.done).toBe(true)
  })

  it('a split starts at once, needs the proposed tasks, then waits for the user', () => {
    const r = play(common, 'feature-split', [
      [0, { kind: 'start' }],
      [5, { kind: 'report', from: 'worker', evidence: { 'proposed-tasks': '3 tasks' } }],
    ])
    expect(r.steps).toEqual(['split', 'pick'])
    expect(r.state.yourTurn).toEqual({ reason: 'user', badge: 'Create these tasks' })
    expect(onEvent(r.plan, r.state, { kind: 'user' }, 6 * MIN).state.done).toBe(true)
  })

  it('a task\'s own timeout sends the step to Your turn once it is due', () => {
    const plan = planSteps(common, { type: 'study', steps: { work: { timeout: '1h' } } })
    const s = onEvent(plan, initialState(), { kind: 'start' }, 0).state
    expect(onEvent(plan, s, { kind: 'tick' }, 59 * MIN).state.yourTurn).toBeUndefined()
    expect(onEvent(plan, s, { kind: 'tick' }, 60 * MIN).state.yourTurn).toEqual({ reason: 'timeout', badge: 'Check work: over 1h' })
  })

  describe('the step\'s clock stops while its holder cannot work', () => {
    const H = 60 * MIN
    const plan = planSteps(common, { type: 'study', steps: { work: { timeout: '3h' } } })
    const start = onEvent(plan, initialState(), { kind: 'start' }, 0).state
    // Ticks every 30 min; stopped(t): whether its holder cannot work at t.
    const run = (until: number, stopped: (t: number) => boolean) => {
      let s = start
      for (let t = 30 * MIN; t <= until; t += 30 * MIN) s = onEvent(plan, pauseClock(s, stopped(t), t), { kind: 'tick' }, t).state
      return s
    }

    it('an outage of 4 h during a 3 h work step does not time it out', () => {
      const offline = (t: number) => t > H && t <= 5 * H
      expect(run(5.5 * H, offline).yourTurn).toBeUndefined()
      expect(run(7.5 * H, offline).yourTurn).toEqual({ reason: 'timeout', badge: 'Check work: over 3h' })
    })

    it('waiting for room does not count, and a timeout already shown goes', () => {
      const late = run(3.5 * H, () => false)
      expect(late.yourTurn?.reason).toBe('timeout')
      const held = pauseClock(late, clockStops({ state: 'working', held: 'No room on its machine' }, false), 4 * H)
      expect(held.yourTurn).toBeUndefined()
      expect(onEvent(plan, held, { kind: 'tick' }, 9 * H).state.yourTurn).toBeUndefined()
      expect(held.since).toBe(0)
    })

    it('a 5 h wait for the user\'s answer does not count, and the clock runs again from the answer', () => {
      const asks = (t: number) => t > H && t <= 6 * H
      const at = (t: number) => clockStops(asks(t) ? { state: 'waiting', waitKind: 'question' } : { state: 'working' }, false)
      expect(run(6 * H, at).yourTurn).toBeUndefined()
      expect(run(7.5 * H, at).yourTurn).toBeUndefined()
      expect(run(8 * H, at).yourTurn).toEqual({ reason: 'timeout', badge: 'Check work: over 3h' })
    })

    it('normal work still times out after 3 h', () => {
      expect(run(2.5 * H, () => false).yourTurn).toBeUndefined()
      expect(run(3 * H, () => false).yourTurn).toEqual({ reason: 'timeout', badge: 'Check work: over 3h' })
    })
  })
})

describe('a coordinator step\'s rechecks', () => {
  const t: Template = { id: 'watch', taskTypes: { deploy: { steps: [{ id: 'deploy', holder: 'coordinator', ends: 'report', recheck: '5m' }] } } }
  const plan = planSteps(t, { type: 'deploy' })
  const start = () => onEvent(plan, initialState(), { kind: 'start' }, 0).state
  // Ticks every minute until `until`, the news unchanged unless `news` says; the minutes a recheck went.
  const run = (s: StepState, from: number, until: number, news: (m: number) => News | number = () => 0) => {
    const at: number[] = []
    for (let m = from; m <= until; m++) {
      const n = news(m)
      s = recheckNews(plan, s, typeof n === 'number' ? { at: n * MIN } : n, m * MIN)
      const r = onEvent(plan, s, { kind: 'tick' }, m * MIN)
      if (r.effects.length) at.push(m)
      s = r.state
    }
    return { s, at }
  }

  it('back off while nothing changes: 5m, 10m, 20m, 40m, then every hour', () => {
    expect(run(start(), 1, 300).at).toEqual([5, 15, 35, 75, 135, 195, 255])
  })

  it('start over from the step\'s own interval on news; a wait for the user ends only on the user\'s own', () => {
    // News at minute 40 (a commit, a tell): the next recheck is 5 minutes after it.
    expect(run(start(), 1, 60, m => (m >= 40 ? 40 : 0)).at).toEqual([5, 15, 35, 45, 55])
    const waiting = waitStep(plan, run(start(), 1, 10).s, { untilUser: true }, 10 * MIN)
    if (!('state' in waiting)) throw new Error(waiting.refused)
    expect(nextRecheck(waiting.state)).toBe('user')
    expect(run(waiting.state, 11, 200).at).toEqual([])
    // The engine's news (a CI run that finished, its log) leaves it waiting.
    expect(run(waiting.state, 11, 200, m => ({ at: (m >= 50 ? 50 : 0) * MIN, ci: m >= 50 ? 'abc:false:false' : 'abc:false:true' })).at).toEqual([])
    expect(run(waiting.state, 11, 200, m => (m >= 100 ? { at: 100 * MIN, user: 100 * MIN } : { at: 0 })).at).toEqual([105, 115, 135, 175])
  })

  it('wait --for sets the next recheck; refused on a step without rechecks', () => {
    const r = waitStep(plan, start(), { ms: 90 * MIN }, 5 * MIN)
    if (!('state' in r)) throw new Error(r.refused)
    expect(nextRecheck(r.state)).toBe(95 * MIN)
    expect(run(r.state, 6, 100).at).toEqual([95])
    const study = planSteps(common, { type: 'study' })
    expect(waitStep(study, onEvent(study, initialState(), { kind: 'start' }, 0).state, { ms: MIN }, 0)).toEqual({ refused: 'Step "work" is not one you hold with a recheck' })
  })
})

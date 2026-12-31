import { expect, it } from 'vitest'
import { common, company, github, vibe, wherdr } from '../shared/pm/examples'
import { instructionsText } from '../shared/pm/run'
import type { Step, StepAction, Template } from '../shared/pm/workflow'

const work: Step = { id: 'work', holder: 'worker', ends: 'report' }
const open: Step = { id: 'open', holder: 'worker', ends: 'report', evidence: ['link'] }
const act = (kind: StepAction['kind'], more: Partial<StepAction> = {}): Step => ({ id: kind, ends: 'action', action: { kind, ...more } })
const flow = (...steps: Step[]): Template => ({ id: 'flow', taskTypes: { simple: { steps: [{ id: 'todo' }, ...steps, { id: 'done' }] } } })
const command = { source: 'command', command: './ci-status.sh' } as const

function checks(t: Template, type = 'simple') {
  const text = instructionsText(
    { key: 'EX', name: 'Example', machine: '', path: '/repo', addedAt: 1 }, t,
    { id: 'EX-1', project: 'EX', title: 'Example task', description: '', type, state: 'working', createdAt: 1 },
    { worktree: '/work', branch: 'task/EX-1' },
  )
  return text.split('## CI checks\n')[1]?.split('\n## ')[0]
}

// What the section means: who gets a failure, whether waiting is ruled out, whether the worker follows the CI itself.
const meaning = (s: string) => ({
  toWorker: /(?<!no )failures? (?:there )?(?:comes )?back to you/.test(s),
  toUser: /failure (?:there )?goes to the user/.test(s),
  noWait: /do not wait/i.test(s),
  itself: /follow its checks once.*time limit.*fix what fails/.test(s),
})
const no = { toWorker: false, toUser: false, noWait: false, itself: false }
const followed = { ...no, toWorker: true, noWait: true }

it.each<[string, Template, string, ReturnType<typeof meaning> | undefined]>([
  ['wherdr opens the PR, then a review and a merge', github, 'simple', followed],
  ['wherdr opens the PR, the user merges', wherdr, 'visual', followed],
  ['the worker links the PR, then github.merge', flow(open, act('github.merge')), 'simple', followed],
  ['wherdr opens the PR, then done', flow(work, act('github.pr')), 'simple', { ...no, noWait: true }],
  ['a watch of the work, failures to the worker', flow(work, act('git.push'), act('pipeline.watch', { onFail: 'worker' })), 'simple', followed],
  ['a watch of the work, failures to the user', flow(work, act('git.push'), act('pipeline.watch', command)), 'simple', { ...no, toUser: true, noWait: true }],
  ['bitbucket.merge', flow(open, act('bitbucket.merge')), 'simple', { ...no, toUser: true, itself: true }],
  ['a merge by the user elsewhere, a watch of the deploy', company, 'feature', { ...no, itself: true }],
  ['the same, the deploy watched by a command', flow(open, act('git.verify-merged'), act('pipeline.watch', command)), 'simple', { ...no, itself: true }],
  ['a merge before the PR is linked', flow(act('github.merge'), open), 'simple', { ...no, itself: true }],
  ['a landing without CI', vibe, 'simple', undefined],
  ['a study', common, 'study', undefined],
  ['a study beside types that open PRs', wherdr, 'study', undefined],
])('the worker is told who follows its CI: %s', (_, t, type, want) => {
  const s = checks(t, type)
  expect(s && meaning(s)).toEqual(want)
  // A step that says "follow the CI" is never overruled.
  if (s) expect(s).toMatch(/instructions above win/)
})

it('a linked PR is followed from the merge step on, and opened only when a step asks', () => {
  const s = checks(flow(open, act('github.merge')))
  expect(s).toMatch(/From step "github\.merge" on/)
  expect(s).toMatch(/Open a PR only when a step asks/)
})

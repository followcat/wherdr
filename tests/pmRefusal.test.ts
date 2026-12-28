import { expect, it } from 'vitest'
import { HOLDS_APPROVAL, actionFix, agentCatchingUp, refusalSaid, thrownReason, turnText, blockSaid, modelRefusal } from '../shared/pm/refusal'
import { CoreError } from '../bin/lib/hc.mjs'
import { initialState } from '../shared/pm/steps'

it('says each merge refusal in plain words, never a command', () => {
  const short = (error: string, told = false) => refusalSaid(`Merge: ${error}`, told).short
  expect(short('merge: the PR conflicts with v3')).toBe('The PR conflicts with v3')
  expect(short('merge: the PR conflicts with v3', 'updating')).toBe('The PR conflicts with v3: the agent is updating it')
  expect(refusalSaid('merge: the PR conflicts with v3', 'updating').waits).toBe(true)
  expect(short('merge: the PR conflicts with v3', 'updated')).toBe('The agent brought the PR up to date with v3')
  expect(short('catch-up: conflict with v3 in app.vue')).toBe('The PR conflicts with v3')
  expect(short('merge: X Pull request #5 is not mergeable: the merge commit cannot be cleanly created')).toBe('The PR conflicts with its target branch')
  expect(short('merge: 2 check(s) failed')).toBe('checks failed')
  expect(short('merge: checks still running')).toBe('checks still running')
  expect(short('merge: waiting for check smoke')).toBe('checks still running')
  expect(short('merge: the PR head is not the task\'s commit')).toBe('The PR is not at the task\'s latest commit')
  expect(short('merge: base branch policy prohibits the merge')).toBe('GitHub\'s branch rules refuse the merge')
  // The branch rules are not a conflict: the approval waits for the user, no update runs.
  const rules = 'merge: GitHub\'s branch rules refuse the merge (base branch policy prohibits the merge)'
  expect(short(rules)).toBe('GitHub\'s branch rules refuse the merge')
  expect(HOLDS_APPROVAL.test(rules)).toBe(false)
  expect(short('checks still failing after 2 fixes by the agent: unit')).toBe('Checks still failing after 2 fixes (unit)')
  expect(short('merge: no open PR for this task')).toBe('no open PR')
  expect(refusalSaid('merge: github.merge was interrupted before its result was known: check by hand, then try again')).toEqual({
    short: 'The merge was interrupted', long: 'The merge was interrupted before wherdr knew its result: check the PR, then Try again.',
  })
  // Each action kind in words, with what to check: no PR to check for a landing or a push.
  const long = (kind: string, more = 'before its result was known') => refusalSaid(`step: ${kind} was interrupted ${more}: check by hand, then try again`).long
  expect(long('git.land')).toBe('Landing the branch was interrupted before wherdr knew its result: check whether the branch is in its target, then Try again.')
  expect(long('git.push')).toBe('The push was interrupted before wherdr knew its result: check whether the branch is on the remote, then Try again.')
  expect(long('github.pr', '3 times')).toBe('Opening the PR was interrupted 3 times: check whether the PR is open, then Try again.')
  expect(long('git.verify-merged')).toBe('The merge check was interrupted before wherdr knew its result: Try again.')
  // An old error that kept GitHub's hint: the command is never shown.
  expect(refusalSaid('Merge: merge: gh pr checkout 505 && git fetch origin v3 && git merge origin/v3')).toEqual({
    short: 'GitHub refused the merge', long: 'GitHub refused the merge. Press again, or ask the coordinator to look at the task.',
  })
  expect(refusalSaid('merge: the task was stopped').short).toBe('the task was stopped')
  expect(refusalSaid('merge: new commits since the review (abc..def)').short).toBe('new commits since the review (abc..def)')
})

it('drops the user\'s turn while the agent fixes the conflict, and gives it back once the PR is clean', () => {
  const error = 'merge: the PR conflicts with v3', badge = `Look at the screenshots, then merge: ${error}`
  const card = { yourTurn: badge, state: { ...initialState(), started: true, since: 10, yourTurn: { reason: 'action' as const, badge, error } }, log: [] as { at: number, by: string, text: string }[] }
  expect(turnText(card)).toBe('Look at the screenshots, then merge: The PR conflicts with v3')
  const told = { ...card, log: [{ at: 20, by: 'engine', text: 'catch-up: sent to the agent' }], prNow: 'conflict with its base' }
  expect(agentCatchingUp(told)).toBe('updating')
  expect(turnText(told)).toBeUndefined()
  expect(turnText({ ...told, prNow: 'behind its base' })).toBeUndefined()
  // The agent pushed its fix: the PR reads clean again, the user presses again.
  for (const prNow of ['waiting for checks (smoke)', 'ready to merge', undefined]) {
    expect(agentCatchingUp({ ...told, prNow })).toBe('updated')
    expect(turnText({ ...told, prNow })).toBe('Look at the screenshots, then merge: The agent brought the PR up to date with v3')
  }
  expect(agentCatchingUp({ ...card, log: [{ at: 5, by: 'engine', text: 'catch-up: sent to the agent' }] })).toBeUndefined() // before this step
  expect(turnText({ yourTurn: 'Look at the screenshots, then merge' })).toBe('Look at the screenshots, then merge')
})

it('tells a failed action its worker can fix from one outside the code', () => {
  // The branch or PR needs work: the agent first.
  for (const e of ['merge: the PR conflicts with v3', 'merge: 2 check(s) failed', 'push: push to task/x refused: non-fast-forward', 'merge: new commits since the review (abc..def)',
    'push: ! [rejected] task/WHR-503 -> task/WHR-503 (fetch first)', 'merge: the PR #504 conflicts with v3'])
    expect(actionFix(e)).toBe('code')
  // herdr-core, a machine, the network, the Git host: Try again only.
  for (const e of ['merge: herdr-core rejected the request (unavailable)', 'box is unreachable', 'merge: timed out', 'merge: HTTP 502 Bad Gateway', 'push: could not resolve host: github.com', 'merge: API rate limit exceeded', 'github.merge was interrupted before its result was known: check by hand, then try again'])
    expect(actionFix(e)).toBe('outside')
  // A setting only the user (or the coordinator) can change: never the worker's to fix.
  expect(actionFix("git.land has no branch: name one in the step, or set the project's working branch in Settings › Projects › A › General")).toBe('outside')
  expect(actionFix('merge: exit code 1')).toBe('unknown')
  expect(actionFix(undefined)).toBe('unknown')
})

it('keeps herdr-core\'s kind and hint in a thrown action\'s reason', () => {
  expect(thrownReason(new CoreError('unavailable', 'herdr-core rejected the request', 'machine box is offline'))).toBe('herdr-core rejected the request (unavailable: machine box is offline)')
  expect(thrownReason(new CoreError('rpc', 'herdr-core rejected the request'))).toBe('herdr-core rejected the request')
  expect(thrownReason(new Error('No worktree'))).toBe('No worktree')
})

it('says each block in one plain sentence, with only the buttons that can end it, the recommended one first', () => {
  const raw = "pr: invalid character 'S' looking for beginning of value"
  // A GitHub hiccup: Try again, then Open the PR; never the agent, even where it could be asked.
  expect(blockSaid({ error: raw, fixable: true, pr: true })).toEqual({ say: 'GitHub did not answer properly: try again in a minute.', detail: raw, acts: ['retry', 'pr'] })
  expect(blockSaid({ error: 'merge: HTTP 502 Bad Gateway', fixable: true, pr: false })?.acts).toEqual(['retry'])
  // The agent's to fix: Ask the agent first; not when it cannot be asked (no worker started).
  expect(blockSaid({ error: 'merge: 2 check(s) failed', fixable: true, pr: true })?.acts).toEqual(['fix', 'retry', 'pr'])
  expect(blockSaid({ error: 'merge: 2 check(s) failed', fixable: false, pr: false })?.acts).toEqual(['retry'])
  // Nobody knows: a plain sentence, the raw text under Details, Try again only (nothing says it is the agent's).
  expect(blockSaid({ error: 'merge: exit code 1', fixable: true, pr: false })).toEqual({ say: expect.stringMatching(/^The step's action failed for a reason wherdr does not recognize: try again\./), detail: 'merge: exit code 1', acts: ['retry'] })
  // A model refusal: Continue with the same model.
  expect(blockSaid({ waiting: modelRefusal('x', 'codex'), fixable: true, pr: true })).toMatchObject({ detail: 'The agent refused model x (codex): start it again with another model.', acts: ['continue'] })
  expect(blockSaid({ waiting: 'Its agent asks a question', fixable: false, pr: false })).toBeUndefined()
})

it('a pipeline watch past its time limit says so and leads with Mark done, never the unknown message', () => {
  const raw = 'pipeline: still running after 3h. status command hit its 60s limit'
  expect(blockSaid({ error: raw, fixable: true, pr: true })).toEqual({
    say: 'The pipeline did not finish within its time limit (3h). Mark the task done to end it without this step, or watch again: wherdr waits up to 3h more.',
    detail: raw, acts: ['done', 'watch'], limit: '3h',
  })
  expect(refusalSaid('pipeline: still running after 90m').short).toBe('The pipeline did not finish within 90m')
  // A merge past its wait for GitHub to show the push: its own words, not the unknown message.
  expect(blockSaid({ error: 'merge: GitHub still shows the PR head at abc1234, origin/task/X-1 is at def5678 after 15 min', fixable: false, pr: true })?.say).toMatch(/^The merge waited 15 min for GitHub/)
  expect(refusalSaid('merge: still waiting after 15 min').short).toBe('GitHub did not show the push within 15 min')
})

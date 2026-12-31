// A landing without a PR (git.land) that meets a conflict, through the board's
// real path: stepAction, runAction and the scripts on a throwaway repository,
// down to the saved step.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { actionsSettled, stepAction, userStep } from '../server/utils/pmBoard'
import { advanceTick } from '../server/utils/pmAdvance'
import { mechanicTick } from '../server/utils/pmMechanic'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import { dueText, runsNow } from '../shared/pm/advance'
import { cardOf, cardStatus } from '../shared/pm/board'
import { agentBack, handFix } from '../shared/pm/release'
import { taskPlan, type Task } from '../shared/pm/run'
import { nextMove } from '../shared/pm/mechanic'
import { taskGuards } from '../shared/pm/actions'
import { escalation, noteFix } from '../shared/pm/selfFix'
import { initialState, onEvent, planSteps, type StepEvent, type StepState } from '../shared/pm/steps'

const ID = 'LA-1'
let dir = '', wt = '', repo = '', store: PmStore, deps: PmLaunchDeps, fake = false
const calls: string[] = []
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim()
const commit = (cwd: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
  fs.writeFileSync(path.join(cwd, file), text)
  git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD')
}
const theirs = (file: string, text: string) => { git(repo, 'pull', '-q', 'origin', 'dev'); commit(repo, file, text); git(repo, 'push', '-q', 'origin', 'HEAD:dev') }
// The worker's resolution: dev merged in, `file` as the task wants it.
const resolve = (file: string, text: string) => {
  git(wt, 'fetch', '-q'); spawnSync('git', ['merge', '-q', 'origin/dev'], { cwd: wt })
  return commit(wt, file, text)
}
const task = async () => (await store.task(ID))!
const planNow = async () => taskPlan((await store.workflow('LA'))!, await task(), (await store.projects())[0]!)
const step = async () => { const s = (await task()).step!; return (await planNow())[s.at]!.id }
const event = async (ev: StepEvent) => {
  const r = onEvent(await planNow(), (await task()).step!, ev, Date.now())
  expect(r.refused).toBeUndefined()
  await store.saveTask({ ...(await task()), step: r.state })
}
const report = (commit: string) => event({ kind: 'report', from: 'worker', evidence: { commit } })
const pass = (head: string) => event({ kind: 'verdict', from: 'reviewer', findings: [], head })
const engineLands = async () => {
  expect(runsNow((await planNow())[(await task()).step!.at], (await task()).step)).toBe(true)
  await stepAction(deps, ID, 'engine')
}
const card = async (t?: Task) => cardStatus(cardOf(t ?? await task(), await planNow(), []))

beforeEach(async () => {
  fake = false; calls.length = 0
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-land-'))
  const origin = path.join(dir, 'origin.git')
  repo = path.join(dir, 'repo'); wt = path.join(dir, 'wt')
  git(dir, 'init', '-q', '--bare', '-b', 'dev', origin); git(dir, 'clone', '-q', origin, repo)
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid']]) git(repo, 'config', k!, v!)
  commit(repo, 'a.txt', 'one\n'); git(repo, 'push', '-q', 'origin', 'HEAD:dev')
  git(repo, 'worktree', 'add', '-q', '-b', 'task/LA-1', wt, 'origin/dev')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

// The task at its landing, its work reviewed. who: the engine lands, the user's step, or a branch only they may land on.
async function atLanding(who: 'engine' | 'user' | 'guarded', file = 'a.txt') {
  store = createPmStore(path.join(dir, 'pm'))
  await store.setEnabled(true)
  await store.saveTemplate({ id: 'la', prefs: { agent: 'claude', model: 'm' }, ...(who === 'guarded' ? { guards: { protected: ['dev'], merge: { protected: 'user' as const } } } : {}), taskTypes: { s: { steps: [
    { id: 'todo' }, { id: 'work', holder: 'worker', ends: 'report' }, { id: 'review', holder: 'reviewer', ends: 'verdict', sendBack: 'work' },
    { id: 'land', ends: who === 'user' ? 'user' : 'action', action: { kind: 'git.land', target: 'dev' } }, { id: 'done' },
  ] } } })
  fs.writeFileSync(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'LA', name: 'LA', machine: '', path: repo, template: 'la', addedAt: 1 }] }))
  const t = await store.addTask({ project: 'LA', title: 'Fix it', type: 's' })
  await store.saveTask({ ...t, state: 'working', step: initialState() })
  await store.saveRun({ id: 'r1', task: ID, role: 'worker', program: 'claude', model: 'm', machine: '', worktree: wt, branch: 'task/LA-1', instructions: path.join(dir, 'i.md'), terminal: 'h/t1', attempt: 1, state: 'running', startedAt: 1 })
  const call = async (method: string, p: { argv: string[] }) => {
    calls.push(method)
    if (method === 'machine.exec' && !fake && p.argv[4] === wt) { // the task's own git scripts only
      const r = spawnSync(p.argv[0]!, p.argv.slice(1), { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } })
      return { code: r.status, stdout: Buffer.from(r.stdout).toString('base64') }
    }
    if (method === 'machine.exec') return { code: 0, stdout: Buffer.from(p.argv[2]!.includes('command -v') ? 'claude' : p.argv[2]!.includes('$HOME') ? '/home/user' : '').toString('base64') }
    if (method === 'terminal.list') return { terminals: fake ? [] : [{ address: 'h/t1', labels: {}, state: 'running', status: { state: 'idle' } }] }
    if (method === 'terminal.run') return { address: 'h/t2' }
    return { state: 'running', status: 'idle' }
  }
  deps = { store, call, machines: () => [{ key: '', label: 'here', local: true }], launchWatchMs: 0 } as unknown as PmLaunchDeps
  await event({ kind: 'start' })
  const head = commit(wt, file, 'mine\n')
  await report(head); await pass(head)
  if (who === 'guarded') {
    await engineLands() // the guard keeps it for the user
    expect((await task()).step!.yourTurn!.error).toContain('only you may merge')
  }
  return head
}

it('a conflict of the engine\'s landing goes to the worker with the files and the branch, is reviewed shortly, then lands', async () => {
  const reviewed = await atLanding('engine')
  theirs('a.txt', 'theirs\n')
  await engineLands()
  const t = await task()
  expect([await step(), t.step!.yourTurn]).toEqual(['work', undefined])
  expect(dueText(await planNow(), t.step)!.text).toContain('land: conflict with origin/dev in a.txt. Merge origin/dev into your branch, resolve the conflicts, commit')
  expect(await card()).toEqual({ text: 'the agent is solving a conflict with dev', tone: 'wait' })
  const head = resolve('a.txt', 'both\n')
  await report(head)
  expect((await task()).step!.rereview).toEqual({ since: reviewed, head })
  expect(dueText(await planNow(), (await task()).step)!.text).toContain('Short re-review')
  await pass(head)
  await engineLands()
  expect((await task()).step).toMatchObject({ done: true })
  expect(git(path.join(dir, 'origin.git'), 'rev-parse', 'dev')).toBe(head)
})

it.each(['user', 'guarded'] as const)('a landing the user pressed (%s) lands by itself once its conflict is solved', async (who) => {
  await atLanding(who)
  theirs('a.txt', 'theirs\n')
  await userStep(deps, ID)
  expect([await step(), (await task()).step!.yourTurn]).toEqual(['work', undefined])
  const head = resolve('a.txt', 'both\n')
  await report(head); await pass(head)
  expect((await task()).step!.yourTurn).toBeUndefined()
  await engineLands()
  expect((await task()).step).toMatchObject({ done: true })
  expect((await task()).log!.at(-1)!.text).toContain('landed by itself, as the user approved')
})

it.each(['user', 'guarded'] as const)('an interface changed by the resolution asks the user (%s) to look again, whose new press lands it', async (who) => {
  await atLanding(who, 'app/components/A.vue')
  theirs('app/components/A.vue', 'theirs\n')
  await userStep(deps, ID)
  const head = resolve('app/components/A.vue', 'both\n')
  await report(head); await pass(head)
  await engineLands()
  const s = (await task()).step!
  expect([await step(), s.yourTurn?.reason]).toEqual(['land', who === 'user' ? 'user' : 'action'])
  expect(s.lookAgain).toMatchObject({ head, files: ['app/components/A.vue'] })
  expect((await userStep(deps, ID)).step).toMatchObject({ done: true })
})

it('an ended worker is started again with the conflict', async () => {
  await atLanding('engine')
  theirs('a.txt', 'theirs\n')
  await engineLands()
  await store.saveRun({ ...(await store.runs())[0]!, state: 'ended', endedBy: 'released' })
  fake = true
  await advanceTick(deps)
  expect(calls).toContain('terminal.run')
  expect((await task()).log!.map(l => l.text).join('\n')).toContain('started the worker again in its worktree')
})

it('a conflict still there after two tries goes to the coordinator and the user, and a press starts the tries over', async () => {
  await atLanding('user')
  theirs('a.txt', 'theirs\n')
  await userStep(deps, ID)
  for (const text of ['a\n', 'b\n']) {
    expect(await step()).toBe('work')
    const head = commit(wt, 'a.txt', text) // dev not merged in
    await report(head); await pass(head)
    await engineLands()
  }
  const t = await task()
  expect([await step(), t.step!.yourTurn?.reason]).toEqual(['land', 'action'])
  expect(await card()).toEqual({ text: 'The branch conflicts with dev', tone: 'bad' })
  expect(escalation({ ...t, selfFix: noteFix(t, 'conflict', 5) }, 5)).toContain('its branch conflicts with the branch it lands on; its agent was asked 2 times')
  await mechanicTick(deps); await actionsSettled()
  expect(await step()).toBe('land') // never sent a third time by the engine
  await userStep(deps, ID)
  expect(await step()).toBe('work')
})

// The failed landing handed to the worker (tell --fix, Ask the agent to fix it), which merges dev and adds a commit; then the engine's retry.
const fixedByHand = async () => {
  const t = await task()
  await store.saveTask({ ...t, step: agentBack(handFix(await planNow(), t.step, 'base', 1)!) })
  resolve('a.txt', 'both\n')
  const head = commit(wt, 'server.ts', 'new\n')
  await stepAction(deps, ID, 'engine')
  return head
}

it('once the tries are spent the user\'s press ends: a later fix never lands on their branch without a new one', async () => {
  await atLanding('guarded')
  theirs('a.txt', 'theirs\n')
  await userStep(deps, ID)
  for (const text of ['a\n', 'b\n']) {
    const head = commit(wt, 'a.txt', text)
    await report(head); await pass(head)
    await engineLands()
  }
  expect((await task()).step!.landYes).toBeUndefined()
  await fixedByHand()
  const s = (await task()).step!
  expect([await step(), s.done, s.yourTurn!.error]).toEqual(['land', undefined, 'dev is protected: only you may merge into it'])
})

it('a landing on a kept press sends commits newer than the review to it first', async () => {
  const reviewed = await atLanding('guarded')
  theirs('a.txt', 'theirs\n')
  const t = await task(), error = 'land: conflict in a.txt' // blocked before the update, fixed by its worker since
  await store.saveTask({ ...t, step: { ...t.step!, acting: undefined, yourTurn: { reason: 'action', badge: error, error } } })
  const head = await fixedByHand()
  expect([await step(), (await task()).step!.rereview]).toEqual(['review', { since: reviewed, head }])
  await pass(head)
  await engineLands()
  expect((await task()).step).toMatchObject({ done: true })
})

it.each(['engine', 'user', 'guarded'] as const)('a task blocked before the update (%s) is picked up by the engine\'s pass', async (who) => {
  await atLanding(who)
  theirs('a.txt', 'theirs\n')
  const t = await task(), error = 'land: conflict in a.txt'
  await store.saveTask({ ...t, step: { ...t.step!, acting: undefined, yourTurn: { reason: 'action', badge: error, error } } })
  await mechanicTick(deps); await actionsSettled()
  const s = (await task()).step!
  expect([await step(), s.yourTurn, s.landYes?.step]).toEqual(['work', undefined, who === 'engine' ? undefined : 'land'])
})

it('a push, a PR or a merge that sends its work back does it twice at most; a push on the way keeps the user\'s landing', () => {
  const work = { id: 'work', holder: 'worker', ends: 'report' } as const
  for (const [kind, error] of [['git.push', 'push: uncommitted changes: commit them'], ['github.pr', 'pr: b already had PR u merged; its later commits conflict with dev in a.ts: put them'], ['github.merge', 'merge: conflict with origin/task/LA-1 in a.ts']] as const) {
    const t = { id: 'x', taskTypes: { s: { steps: [work, { id: 'act', ends: 'action' as const, action: { kind, ...(kind === 'github.pr' ? { base: 'dev' } : {}) } }] } } }
    const plan = planSteps(t, { type: 's' })
    let s = onEvent(plan, initialState(), { kind: 'start' }, 0).state
    const at: number[] = []
    for (let i = 1; i <= 3; i++) {
      s = onEvent(plan, s, { kind: 'report', from: 'worker' }, i).state
      s = onEvent(plan, s, { kind: 'action-result', ok: false, error, toAgent: true }, i).state
      at.push(s.at)
    }
    expect([at, s.yourTurn?.error]).toEqual([[0, 0, 1], error])
    const move = (step: StepState) => nextMove({ task: { id: 'x', state: 'working', step } as Task, plan, guards: taskGuards(t, 's'), branch: 'b', agentBusy: false })?.move.kind
    // Given up on: not run again. Blocked with it before the update: once.
    expect([move(s), move({ ...s, backs: undefined })]).toEqual([undefined, 'retry-action'])
  }
  const plan = planSteps({ id: 'x', taskTypes: { s: { steps: [work, { id: 'push', ends: 'action', action: { kind: 'git.push' } }, { id: 'land', ends: 'user', action: { kind: 'git.land', target: 'dev' } }] } } }, { type: 's' })
  const events: StepEvent[] = [{ kind: 'start' }, { kind: 'report', from: 'worker' }, { kind: 'action-result', ok: true }, { kind: 'user' },
    { kind: 'action-result', ok: false, by: 'user', error: 'land: conflict with dev in a.ts', toAgent: true }, { kind: 'report', from: 'worker' }, { kind: 'action-result', ok: true }]
  expect(events.reduce((s, e, i) => onEvent(plan, s, e, i).state, initialState())).toMatchObject({ at: 2, acting: true, landYes: { step: 'land' } })
})

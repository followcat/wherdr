import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOLD, decisionsOf, decisionsPush, type DecisionsInput } from '../shared/pm/decisions'
import { initialState, onEvent, planSteps, type StepEvent, type StepState } from '../shared/pm/steps'
import { github } from '../shared/pm/examples'
import type { Card } from '../shared/pm/board'
import type { Finding } from '../shared/pm/verdict'
import type { Wake } from '../shared/pm/wakes'
import { createPmStore } from '../server/utils/pmStore'
import { userDecide } from '../server/utils/pmBoard'
import { decisions, decisionsTick, openDecisions, resetDecisionsTold } from '../server/utils/pmDecisions'
import { decisionKey } from '../server/utils/alertsOver'

const card = (id: string, state: Partial<StepState>, more: Partial<Card> = {}): Card => ({
  id, project: 'CO', title: `Task ${id}`, description: '', column: 'Review', phase: 'working', step: 'review', holder: 'none', tags: [], links: [], log: [], plan: [],
  state: { ...initialState(), started: true, at: 3, since: 10, ...state }, ...more,
})
const advice = (outcome: 'round' | 'arbitrate' | 'your-turn', options: ('round' | 'split' | 'worker' | 'reviewer')[]) => ({ reason: 'rounds' as const, badge: 'Decide: review failed 3 times', advice: { outcome, why: 'New finding: crash', options, findings: ['bug'] } })
const wake = (id: string, createdAt: number, more: Partial<Wake> = {}): Wake => ({ id, coordinator: 'CO', reasons: ['CO-1: done'], createdAt, tries: 2, ...more })

const input = (more: Partial<DecisionsInput> = {}): DecisionsInput => ({
  cards: [
    card('CO-1', { yourTurn: { reason: 'timeout', badge: 'Check deploy: over 90m' } }, { terminal: 'h/t1' }),
    card('CO-2', { yourTurn: advice('arbitrate', ['worker', 'reviewer']), since: 5 }),
    card('CO-3', { yourTurn: advice('round', ['round', 'split']), since: 20 }),
    card('CO-4', { yourTurn: { reason: 'user', badge: 'Merge the PR' } }, { userLabel: 'Merged' }),
    card('CO-5', {}, { terminal: 'h/t5' }),
    card('CO-6', { done: true, yourTurn: { reason: 'user', badge: 'old' } }),
  ],
  tasks: [{ id: 'CO-5', state: 'waiting', waitKind: 'permission' }, { id: 'CO-1', state: 'working' }],
  coordinators: [{ project: 'CO', name: 'Company', proposal: { at: 7, said: 'add a deploy step' } }],
  wakes: [wake('aaaaaaa1', 1, { ended: 'unanswered', endedAt: 30 })],
  ...more,
})

it('groups what waits for the user, the recommended answer first', () => {
  const ds = decisionsOf(input())
  expect(ds.map(d => [d.group, d.task ?? d.project])).toEqual([
    ['agent', 'CO-5'], ['arbitrate', 'CO-3'], ['arbitrate', 'CO-2'], ['proposal', 'CO'], ['step', 'CO-4'], ['overdue', 'CO-1'], ['coordinator', 'CO'],
  ])
  const by = (t: string) => ds.find(d => d.task === t)!
  expect(by('CO-5')).toMatchObject({ kind: 'permission', terminal: 'h/t5', text: 'Asks for a permission' })
  // The engine's outcome is among the options: recommended and first.
  expect(by('CO-3')).toMatchObject({ recommend: 'round', options: ['round', 'split'], text: 'Decide: review failed 3 times: New finding: crash' })
  // An arbitration recommends nothing; with no option for the coordinator, every choice is the user's.
  expect(by('CO-2').recommend).toBeUndefined()
  expect(decisionsOf(input({ cards: [card('CO-7', { yourTurn: advice('your-turn', []) })] }))[0]!.options).toHaveLength(7)
  expect(by('CO-4')).toMatchObject({ label: 'Merged', text: 'Merge the PR' })
  expect(ds.find(d => d.group === 'proposal')!.text).toBe('After your message: “add a deploy step”')
})

it('holds back an agent\'s wait until it needs the user', () => {
  const agent = (tasks: DecisionsInput['tasks'], now: number, asks: string[] = []) =>
    decisionsOf(input({ cards: [card('CO-5', {})], tasks, wakes: [], coordinators: [], asks, now })).map(d => d.kind)
  const permission = [{ id: 'CO-5', state: 'waiting' as const, waitKind: 'permission' as const, waitAt: 1000 }]
  // A permission gone within 20 s never shows; one still there after it does.
  expect(agent(permission, 1000 + HOLD.permission - 1)).toEqual([])
  expect(agent(permission, 1000 + HOLD.permission)).toEqual(['permission'])
  // A question its coordinator is woken for shows only once it went unanswered (an answer clears the wait).
  const question = [{ id: 'CO-5', state: 'waiting' as const, waitKind: 'question' as const, waitAt: 1000 }]
  expect(agent(question, 1001, ['CO'])).toEqual([])
  expect(agent(question, 1000 + HOLD.question, ['CO'])).toEqual(['question'])
  expect(agent([{ id: 'CO-5', state: 'working' }], 1000 + HOLD.question, ['CO'])).toEqual([])
  // No coordinator woken for it: at once.
  expect(agent(question, 1001)).toEqual(['question'])
})

it('drops an unanswered wake once the coordinator acked a later one', () => {
  const wakes = [wake('aaaaaaa1', 1, { ended: 'unanswered' }), wake('aaaaaaa2', 2, { ackedAt: 3, ended: 'ack' })]
  expect(decisionsOf(input({ wakes })).some(d => d.group === 'coordinator')).toBe(false)
})

it('pushes once for what is new, the count of all', () => {
  const ds = decisionsOf(input())
  expect(decisionsPush(ds, new Set(ds.map(d => d.id)))).toBeNull()
  const told = new Set(ds.filter(d => d.task !== 'CO-4').map(d => d.id))
  expect(decisionsPush(ds, told)).toEqual({ title: '7 decisions wait for you', titleFr: '7 décisions t’attendent', body: 'CO-4: Merge the PR' })
  expect(decisionsPush(ds, new Set())!.body.split('\n')).toEqual(['CO-5: Asks for a permission', 'CO-3: Decide: review failed 3 times: New finding: crash', 'CO-2: Decide: review failed 3 times: New finding: crash', '+4 more'])
})

let dir = ''
afterEach(() => fs.rm(dir, { recursive: true, force: true }))
const project = { key: 'GH', name: 'GitHub', machine: '', path: '/src/gh', template: 'github', addedAt: 1 }
const bug: Finding = { id: 'bug', severity: 'major', title: 'Crashes', proof: 'npm test: 1 failed' }

it('titles a proposal decision by the coordinator name the user saved', async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-decisions-'))
  const store = createPmStore(dir)
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ ...project, name: 'Website', coordinatorName: 'Pilot' }] }))
  await fs.mkdir(store.files.coordinators, { recursive: true })
  await fs.writeFile(path.join(store.files.coordinators, 'GH.json'), JSON.stringify({ project: 'GH', tokenHash: '', proposal: { template: github, diff: '+ x', at: 5, base: 1 } }))
  expect((await decisions(store)).find(d => d.group === 'proposal')).toMatchObject({ project: 'GH', title: 'Pilot' })
})

it('the user settles a review in one tap, and the grouped push tells only what is new', async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-decisions-'))
  const store = createPmStore(dir)
  await store.setEnabled(true)
  await store.saveTemplate(github)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [project] }))
  // Three failed reviews: the after-N rule hands it to the user.
  const plan = planSteps(github, { type: 'simple' })
  let state = initialState()
  const back: StepEvent[] = [{ kind: 'report', from: 'worker' }, { kind: 'action-result', ok: true }, { kind: 'verdict', from: 'reviewer', findings: [bug] }]
  for (const ev of [{ kind: 'start' } as StepEvent, ...back, ...back, ...back]) state = onEvent(plan, state, ev, 1).state
  const task = await store.saveTask({ ...(await store.addTask({ project: 'GH', title: 'Fix it', type: 'simple' })), state: 'working', step: state })

  resetDecisionsTold()
  const notify = vi.fn(async () => {})
  let muted = false
  const allow = async () => !muted
  expect(await decisionsTick(store, notify, allow)).toBeNull() // the first look only notes
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  expect(await decisionsTick(store, notify, allow)).toEqual({ title: '2 decisions wait for you', titleFr: '2 décisions t’attendent', body: 'GH-1: Which port?' })
  expect(notify).toHaveBeenCalledTimes(1)
  // It tells about every decision it counts, not only the new one.
  expect(notify).toHaveBeenCalledWith(expect.anything(), 2, { at: expect.any(Number), decisions: (await decisions(store)).map(d => decisionKey(d.id)) })
  // Held back again for now, or projects switched off: not settled.
  const waitAt = Date.now()
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'permission', waiting: 'Run it?', waitAt })
  expect((await decisions(store)).map(d => d.group)).not.toContain('agent')
  expect(await openDecisions(store)).toContain(`agent:GH-1:permission:${waitAt}`)
  await store.setEnabled(false)
  expect(await openDecisions(store)).toBeNull()
  await store.setEnabled(true)
  let looks = 0 // switched off, then maybe on again, while it is read: they still wait
  expect(await openDecisions({ ...store, enabled: async () => ++looks !== 2 })).toContain(`agent:GH-1:permission:${waitAt}`)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })
  expect(await decisionsTick(store, notify, allow)).toBeNull()
  // A muted project's new decision is not pushed, nor told once unmuted.
  muted = true
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'permission', waiting: 'Run npm test?' })
  expect(await decisionsTick(store, notify, allow)).toBeNull()
  muted = false
  expect(await decisionsTick(store, notify, allow)).toBeNull()
  expect(notify).toHaveBeenCalledTimes(1)
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?' })

  // Answered, then asked again before this pass, in the same words: a new request, pushed once.
  await store.saveTask({ ...task, state: 'waiting', waitKind: 'question', waiting: 'Which port?', waitAt: waitAt + 1 })
  expect(await decisionsTick(store, notify, allow)).toMatchObject({ body: 'GH-1: Which port?' })
  expect(await decisionsTick(store, notify, allow)).toBeNull()

  await expect(userDecide(store, task.id, 'nope')).rejects.toThrow(/choice: one of/)
  const after = await userDecide(store, task.id, 'pass')
  expect(after.step?.yourTurn).toBeUndefined()
  expect(after.log?.at(-1)).toMatchObject({ by: 'user', text: expect.stringMatching(/^review: user chose pass/) })
  await expect(userDecide(store, task.id, 'pass')).rejects.toThrow('Nothing to decide')
})

describe('Allow / Deny on a permission', () => {
  it('picks the prompt\'s own Yes or No; Deny falls back to Esc; no prompt, nothing', async () => {
    const { permissionKeys } = await import('../server/utils/pmPermission')
    const claude = { question: 'Do you want to proceed?', cursor: 0, options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'Yes, and don\'t ask again for npm test' }, { n: 3, label: 'No, and tell Claude what to do differently (esc)' }] }
    expect(permissionKeys(claude, true)).toEqual(['enter'])
    expect(permissionKeys(claude, false)).toEqual(['down', 'down', 'enter'])
    expect(permissionKeys({ ...claude, options: [{ n: 1, label: 'Run it' }] }, false)).toEqual(['esc'])
    expect(permissionKeys({ ...claude, options: [{ n: 1, label: 'Run it' }] }, true)).toBeNull()
    expect(permissionKeys(null, true)).toBeNull()
  })

  it('reads the agent\'s screen only (herdr-core answers no history read of a Claude terminal), then sends the keys', async () => {
    const { answerPermission } = await import('../server/utils/pmPermission')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-perm-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'CO', machine: '', path: '/src', addedAt: 1 }] }))
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'opus', machine: '', worktree: '/w', branch: 'b', instructions: '', terminal: 'h/t3', attempt: 1, state: 'running', startedAt: 1 })
      await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting: 'approve Bash: touch a', run: 'r1' })
      const calls: [string, Record<string, unknown>][] = []
      const screen = ' Bash command\n   touch a\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don\'t ask again for touch commands\n   3. No, and tell Claude what to do differently (esc)\n\n Esc to cancel'
      const call = async (m: string, p: Record<string, unknown>) => { calls.push([m, p]); return m === 'terminal.read' ? { text: screen } : {} }
      const saved = await answerPermission({ store, call } as unknown as Parameters<typeof answerPermission>[0], t.id, false)
      expect(calls).toEqual([['terminal.read', { terminal: 'h/t3', lines: 0 }], ['terminal.keys', { terminal: 'h/t3', keys: ['down', 'down', 'enter'] }]])
      expect(saved).toMatchObject({ state: 'working', waitKind: undefined })
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a stale Allow allows nothing: the request the card showed went or changed, or the screen asks for another whole command, or one it cannot read', async () => {
    const { answerPermission } = await import('../server/utils/pmPermission')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-perm-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'CO', machine: '', path: '/src', addedAt: 1 }] }))
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'opus', machine: '', worktree: '/w', branch: 'b', instructions: '', terminal: 'h/t3', attempt: 1, state: 'running', startedAt: 1 })
      const keys: unknown[] = []
      let cmd = 'rm -rf ~/project/build ~/project/.env'
      const prompt = (head: string) => `${head}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently (esc)`
      // Claude's own Bash prompt, its command replaced.
      const bash = (await fs.readFile(path.join(__dirname, 'fixtures/claude-approve-bash.txt'), 'utf8'))
      let screen = () => bash.replace('   npm test\n', `   ${cmd}\n`)
      const call = async (m: string, p: Record<string, unknown>) => {
        if (m === 'terminal.keys') keys.push(p.keys)
        return m === 'terminal.read' ? { text: screen() } : {}
      }
      const deps = { store, call } as unknown as Parameters<typeof answerPermission>[0]
      const asked = 'approve Bash: npm test'
      // Answered on the computer: the task works again, the phone's Allow is stale.
      await store.saveTask({ ...t, state: 'working', run: 'r1' })
      await expect(answerPermission(deps, t.id, true, asked)).rejects.toMatchObject({ code: 'stale' })
      // The next request read by the engine: another one than the card showed.
      await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting: 'approve Bash: rm -rf ~/project/build ~/project/.env', run: 'r1' })
      await expect(answerPermission(deps, t.id, true, asked)).rejects.toMatchObject({ code: 'stale' })
      // Not read yet: the task still names npm test, the screen asks for rm -rf.
      await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting: asked, run: 'r1' })
      await expect(answerPermission(deps, t.id, true, asked)).rejects.toMatchObject({ code: 'stale' })
      // The same start is not the same command: the whole one is compared.
      const first = 'approve Bash: echo abcdefghijklmnopqrstuvwxyz first'
      cmd = 'echo abcdefghijklmnopqrstuvwxyz second'
      await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting: first, run: 'r1' })
      await expect(answerPermission(deps, t.id, true, first)).rejects.toMatchObject({ code: 'stale' })
      // A prompt whose command cannot be read is not known to be the one named: refused too.
      screen = () => prompt(' Edit file\n   app/a.ts')
      await expect(answerPermission(deps, t.id, true, first)).rejects.toMatchObject({ code: 'stale' })
      expect(keys).toEqual([])
      cmd = 'npm test'
      screen = () => bash.replace('   npm test\n', `   ${cmd}\n`)
      await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting: asked, run: 'r1' })
      expect(await answerPermission(deps, t.id, true, asked)).toMatchObject({ state: 'working' })
      expect(keys).toEqual([['enter']])
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('Allow on a file prompt (no command): the same file is allowed, another one or a Bash wait is refused', async () => {
    const { answerPermission } = await import('../server/utils/pmPermission')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-perm-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'CO', machine: '', path: '/src', addedAt: 1 }] }))
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
      await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'opus', machine: '', worktree: '/w', branch: 'b', instructions: '', terminal: 'h/t3', attempt: 1, state: 'running', startedAt: 1 })
      const keys: unknown[] = []
      let file = 'app/title.ts'
      const call = async (m: string, p: Record<string, unknown>) => {
        if (m === 'terminal.keys') keys.push(p.keys)
        return m === 'terminal.read'
          ? { text: [`${'─'.repeat(60)}`, ' Edit file', ` ${file}`, '╌'.repeat(60), '  11 - const title = "Old"', '  11 + const title = "New"', '╌'.repeat(60), ' Do you want to make this edit to title.ts?', ' ❯ 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No, and tell Claude what to do differently (esc)'].join('\n') }
          : {}
      }
      const deps = { store, call } as unknown as Parameters<typeof answerPermission>[0]
      const allow = async (waiting: string) => {
        await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting, run: 'r1' })
        return answerPermission(deps, t.id, true, waiting)
      }
      file = 'app/other.ts'
      await expect(allow('approve Edit: app/title.ts')).rejects.toMatchObject({ code: 'stale' })
      await expect(allow('approve Bash')).rejects.toMatchObject({ code: 'stale' })
      expect(keys).toEqual([])
      file = 'app/title.ts'
      expect(await allow('approve Edit: app/title.ts')).toMatchObject({ state: 'working' })
      expect(await allow('approve Edit: /w/app/title.ts')).toMatchObject({ state: 'working' })
      // herdr-core's status names no file: a file tool's wait takes the file prompt.
      expect(await allow('approve Edit')).toMatchObject({ state: 'working' })
      expect(keys).toEqual([['enter'], ['enter'], ['enter']])
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('OpenCode: answers only the request the task shows, and forgets the API once the run ends', async () => {
    const { answerPermission } = await import('../server/utils/pmPermission')
    const { bindOpencodeTerminal, newOpencodeAccess, opencodeAt } = await import('../server/utils/opencodeApi')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-perm-'))
    try {
      const store = createPmStore(dir)
      await store.setEnabled(true)
      await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'CO', machine: '', path: '/src', addedAt: 1 }] }))
      const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
      const run = { id: 'oc1', task: t.id, role: 'worker' as const, program: 'opencode', model: 'm', machine: '', worktree: '/w', branch: 'b', instructions: '', terminal: 'h/oc', attempt: 1, state: 'running' as const, startedAt: 1 }
      await store.saveRun(run)
      // OpenCode now asks B; the board still shows A, answered in the terminal meanwhile.
      const posts: string[] = []
      newOpencodeAccess('oc1')
      bindOpencodeTerminal('oc1', 'h/oc', async (_s, [method, , p]) => {
        if (method === 'POST') posts.push(p!)
        return { code: 0, out: method === 'POST' ? 'true' : JSON.stringify(p === '/permission' ? [{ id: 'per_B', permission: 'bash', patterns: ['rm -rf ~/project'] }] : []) }
      })
      const deps = { store, call: async () => ({}) } as unknown as Parameters<typeof answerPermission>[0]
      await store.saveTask({ ...t, state: 'waiting', waitKind: 'permission', waiting: 'approve bash: npm test', waitAsk: 'per_A', run: 'oc1' })
      await expect(answerPermission(deps, t.id, true)).rejects.toMatchObject({ code: 'stale' })
      expect(posts).toEqual([])
      await store.saveTask({ ...(await store.task(t.id))!, waiting: 'approve bash: rm -rf ~/project', waitAsk: 'per_B' })
      expect(await answerPermission(deps, t.id, false)).toMatchObject({ state: 'working', waitAsk: undefined })
      expect(posts).toEqual(['/permission/per_B/reply'])
      await store.saveRun({ ...run, state: 'ended', endedBy: 'exit' })
      expect(opencodeAt('h/oc')).toBeUndefined()
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })
})

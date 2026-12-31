// A permission request as read on the agent's screen (WHR-1030): what is asked, whole; one Claude
// refuses by itself calls nobody while its countdown runs; Allow answers only what the card shows.
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { answerPermission, readAsk } from '../server/utils/pmPermission'
import { followAsks, syncWaits } from '../server/utils/pmMechanic'
import { createPmStore, type PmStore } from '../server/utils/pmStore'
import { decisionsOf } from '../shared/pm/decisions'
import { cardOf, toHandle } from '../shared/pm/board'
import { taskStatus } from '../shared/pm/autopilot'
import { LAPSE_MS } from '../shared/pm/run'

const fx = (n: string) => readFileSync(path.join(__dirname, 'fixtures', `${n}.txt`), 'utf8')
const countdown = fx('claude-perm-countdown'), dangerous = fx('claude-perm-dangerous-rm'), plain = fx('claude-perm-wide'), cut = fx('claude-perm-short')
const COMMAND = 'ls -la /etc | head -3', PLAIN = 'ls -la /etc /usr /var /opt /srv /home 2>/dev/null | grep -c conf'

it('reads the whole command, the reason and the countdown, wrapped or not, and nothing it is not sure of', () => {
  expect(readAsk(countdown, 'claude')).toMatchObject({ prompt: { tool: 'Bash command', command: COMMAND, description: 'List first lines of /etc directory' }, left: 39_000 })
  expect(readAsk(countdown.replace('block this request in 0:39, to avoid', 'block this\n request in 1:05, to avoid'), 'claude').left).toBe(65_000)
  const long = readAsk(dangerous, 'claude')
  expect(long.prompt!.command!.split('\n')).toHaveLength(12)
  expect(long.prompt!.command).toContain('"$SCRATCH/last"')
  expect(long.prompt!.reason).toBe('Dangerous rm operation on possibly-empty variable path: "$SCRATCH/run-0"')
  expect([long.left, readAsk(plain, 'claude').left, readAsk(plain, 'claude').prompt!.command]).toEqual([undefined, undefined, PLAIN])
  // Scrolled partly away: not read.
  expect(readAsk(cut, 'claude').prompt).toBeUndefined()
  // The countdown's words in the command itself hide nothing.
  expect(readAsk(plain.replaceAll(PLAIN, 'echo "Claude Code will automatically block this request in 9:00, to avoid holding up an unattended session"'), 'claude').left).toBeUndefined()
  // A countdown under a file's diff is no part of the diff.
  const edit = [`${'─'.repeat(60)}`, ' Edit file', ' app/title.ts', '╌'.repeat(60), '  11 + const title = "New"', '╌'.repeat(60), ' ⚠ Claude Code will automatically block this request in 0:20, to avoid holding up an unattended session', '', ' Do you want to make this edit to title.ts?', ' ❯ 1. Yes', '   2. No'].join('\n')
  expect(readAsk(edit, 'claude')).toMatchObject({ prompt: { file: 'app/title.ts', command: '11 + const title = "New"' }, left: 20_000 })
})

let dir = '', store: PmStore, screen = '', keys: unknown[] = []
const deps = () => ({ store, call: async (m: string, p: Record<string, unknown>) => {
  if (m === 'terminal.keys') keys.push(p.keys)
  return m === 'terminal.list' ? { terminals: [{ address: 'h/t3', status: { state: 'blocked', msg: 'permission prompt' } }] } : { text: screen }
} }) as unknown as Parameters<typeof syncWaits>[0]
const task = async () => (await store.task('CO-1'))!
// Whether it calls the user: Tasks to review and every count, the grouped push, the coordinator's wake.
const calls = async () => {
  const t = await task(), c = cardOf(t, [], [], Date.now())
  return [toHandle([c]).length, decisionsOf({ cards: [c], tasks: [t], coordinators: [], wakes: [] }).length, taskStatus(t)]
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-ask-'))
  store = createPmStore(dir)
  keys = []
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [{ key: 'CO', name: 'CO', machine: '', path: '/src', addedAt: 1 }] }))
  const t = await store.addTask({ project: 'CO', title: 'Fix', type: 'feature' })
  await store.saveRun({ id: 'r1', task: t.id, role: 'worker', program: 'claude', model: 'opus', machine: '', worktree: '/w', branch: 'b', instructions: '', terminal: 'h/t3', attempt: 1, state: 'running', startedAt: 1 })
  await store.saveTask({ ...t, state: 'working', run: 'r1' })
})
afterEach(async () => { vi.useRealTimers(); await fs.rm(dir, { recursive: true, force: true }) })
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)

it('a countdown calls nobody, its card still says what is asked; one that outlives it calls', async () => {
  screen = countdown
  await syncWaits(deps())
  expect(await task()).toMatchObject({ state: 'waiting', waitKind: 'permission', waiting: `approve Bash: ${COMMAND}`, perm: { until: Date.now() + 39_000 } })
  expect(cardOf(await task(), [], [], Date.now())).toMatchObject({ yourTurn: `approve Bash: ${COMMAND}`, asks: { prompt: { command: COMMAND }, until: Date.now() + 39_000 } })
  expect(await calls()).toEqual([0, 0, 'working'])
  pass(38_000) // past HOLD.permission
  expect(await calls()).toEqual([0, 0, 'working'])
  // Refused by itself, the agent asks something else at once, with its own countdown: still nobody.
  screen = countdown.replaceAll(COMMAND, 'ls /usr')
  await followAsks(deps())
  pass(38_000)
  expect([(await task()).waiting, ...await calls()]).toEqual(['approve Bash: ls /usr', 0, 0, 'working'])
  // Stuck at 0:00: the end known stays, then it calls.
  screen = screen.replace('0:39', '0:00')
  pass(1000 + LAPSE_MS)
  await followAsks(deps())
  expect(await calls()).toEqual([1, 1, 'waiting'])
})

it('without a countdown it calls after HOLD.permission; Allow answers the request shown, whole, and no other', async () => {
  screen = plain
  await syncWaits(deps())
  pass(21_000)
  expect(await calls()).toEqual([1, 1, 'waiting'])
  const shown = (await task()).perm!.prompt, allow = (p: unknown = shown) => answerPermission(deps() as never, 'CO-1', true, undefined, p)
  // Another command on the screen, or one the engine read since the card was drawn.
  screen = plain.replaceAll('/home', '/root')
  await expect(allow()).rejects.toThrow('permission request changed')
  await syncWaits(deps())
  await expect(allow()).rejects.toThrow('permission request changed')
  screen = plain
  await syncWaits(deps())
  expect(await allow()).toMatchObject({ state: 'working', perm: undefined })
  expect(keys).toEqual([['enter']])
})

it('Allow compares the command to the space, inside quotes too', async () => {
  const quoted = (gap: string) => plain.replaceAll(PLAIN, `rm "old${gap}notes.txt"`)
  screen = quoted(' ')
  await syncWaits(deps())
  const shown = (await task()).perm!.prompt
  screen = quoted('  ')
  await expect(answerPermission(deps() as never, 'CO-1', true, undefined, shown)).rejects.toThrow('permission request changed')
  await syncWaits(deps())
  expect((await task()).perm!.prompt!.command).toBe('rm "old  notes.txt"')
  await expect(answerPermission(deps() as never, 'CO-1', true, undefined, shown)).rejects.toThrow('permission request changed')
  expect(keys).toEqual([])
})

it('a screen that could not be read is unread; a countdown over a command it cannot read calls nobody', async () => {
  screen = ''
  await syncWaits(deps())
  expect((await task()).perm).toEqual({ unread: true })
  await expect(answerPermission(deps() as never, 'CO-1', true)).rejects.toThrow('cannot be read')
  pass(21_000)
  screen = countdown.replace(` ${COMMAND}\n╌`, ' … +12 lines\n╌')
  await followAsks(deps())
  expect((await task()).perm).toEqual({ unread: true, until: Date.now() + 39_000 })
  expect(await calls()).toEqual([0, 0, 'working'])
})

it('a request that cannot be read is said so: it calls, and Allow is refused', async () => {
  screen = cut
  await syncWaits(deps())
  expect(await task()).toMatchObject({ waiting: 'The agent asks for a permission', perm: { unread: true } })
  pass(21_000)
  expect(await calls()).toEqual([1, 1, 'waiting'])
  await expect(answerPermission(deps() as never, 'CO-1', true)).rejects.toThrow('cannot be read')
  expect(keys).toEqual([])
})

// Make Home: the running coordinator paused, its folder copied, the project's Home
// swapped, the coordinator started there; a failed copy or start leaves the old Home
// and lets the old coordinator go on. One move at a time per project.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { PACK, SIGNAL, UNPACK, moveHome } from '../server/utils/pmHomeMove'
import { PROCS_SCRIPT } from '../shared/pm/procs'
import { pmDir } from '../server/utils/pmHome'
import { spawnSync } from 'node:child_process'
import { homeRefusal } from '../shared/pm/homeMove'

const h = vi.hoisted(() => ({ ready: '' as string | undefined, start: vi.fn(), roles: vi.fn(), home: (_on?: string) => '/home/u' }))
vi.mock('../server/utils/coreCreate', async orig => ({ ...(await orig<object>()), homeOf: async (_: unknown, on?: string) => h.home(on) }))
vi.mock('../server/utils/pmReady', async orig => ({ ...(await orig<object>()), lastReadiness: () => h.ready }))
vi.mock('../server/utils/pmCoordinator', async orig => ({ ...(await orig<object>()), startCoordinatorHeld: h.start, writeRoleFiles: h.roles }))

let dir = '', store: ReturnType<typeof createPmStore>
const execs: { on?: string, script: string, input?: string }[] = []
let unpackCode = 0
const b64 = (s: string) => Buffer.from(s).toString('base64')
const machines = [{ key: '', label: 'laptop', local: true, status: 'online' }, { key: 'b', label: 'build-server', status: 'online' }, { key: 'c', label: 'spare', status: 'online' }]
// The coordinator's terminal t1: one process, pid 100, alone in its group.
const PS = 'p100\nP1\ng100\nt00:10\nx0.0\ncclaude'
const deps = () => ({
  store, machines: () => machines, panes: () => [{ coreAddress: 't1' }],
  call: async (method: string, a: { argv: string[], on?: string, input?: string }) => {
    if (method === 'terminal.get') return { pid: 100 }
    const script = a.argv[2]!, input = a.input && Buffer.from(a.input, 'base64').toString()
    execs.push({ on: a.on, script: script === SIGNAL ? a.argv[4]! : script, ...(input ? { input } : {}) })
    if (script === PROCS_SCRIPT) return { code: 0, stdout: b64(PS) }
    if (script === SIGNAL) return { code: 0, stdout: '' }
    return script === PACK ? { code: 0, stdout: b64('PACKED') } : { code: unpackCode, stdout: '', stderr: b64(unpackCode ? 'disk full' : '') }
  },
}) as never
const urls = { local: 'http://127.0.0.1:3000' }

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-home-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
    { key: 'ABC', name: 'ABC Shop', machine: '', path: '~/project', machines: ['', 'b', 'c'], clones: { b: '~/abc', c: '~/abc' }, addedAt: 1 },
  ] }))
  await store.saveCoordinator({ project: 'ABC', tokenHash: '', terminal: 't1', ran: { program: 'codex' } })
  Object.assign(h, { ready: '', home: () => '/home/u' })
  h.start.mockReset().mockResolvedValue({}); h.roles.mockReset()
  execs.length = 0; unpackCode = 0
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('pauses the coordinator, copies the folder, swaps the Home, starts the coordinator there on the same agent', async () => {
  const legacy = await store.addTask({ project: 'ABC', title: 'Old', type: 'simple' })
  await store.saveTask({ ...legacy, run: 'r1' } as never)
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).resolves.toMatchObject({ home: 'build-server', was: 'laptop', started: true })
  // Paused before the copy, ended once the new one started.
  expect(execs.map(e => [e.on, e.script === PACK ? 'PACK' : e.script === UNPACK ? 'UNPACK' : e.script === PROCS_SCRIPT ? 'ps' : e.script, e.input])).toEqual([
    [undefined, 'ps', undefined], [undefined, 'STOP', undefined], [undefined, 'PACK', undefined], ['build-server', 'UNPACK', 'PACKED'], [undefined, 'KILL', undefined]])
  expect(await store.project('ABC')).toMatchObject({ machine: 'b', path: '~/abc', machines: ['b', '', 'c'], clones: { '': '~/project' } })
  expect(h.start).toHaveBeenCalledWith(expect.anything(), 'ABC', { program: 'codex' }, urls)
  // A task started before machines were saved stays on the old Home.
  expect((await store.task(legacy.id))!.machine).toBe('')
  expect((await store.projectLog('ABC')).at(-1)!.text).toBe('Home moved from laptop to build-server: its coordinator started there')
})

it('keeps the old Home when the start or the copy fails', async () => {
  // When it took its terminal, and its earlier one: a move that fails changes neither.
  const was = { project: 'ABC', tokenHash: '', terminal: 't1', since: 2000, past: [{ terminal: 't0', from: 1000, to: 2000 }], ran: { program: 'codex' } }
  await fs.writeFile(path.join(store.files.coordinators, 'ABC.json'), JSON.stringify(was))
  // As startCoordinator does before terminal.run: a new token, the old session dropped from the record.
  h.start.mockImplementation(async () => { await store.saveCoordinator({ project: 'ABC', tokenHash: 'new' }); throw new Error('agent missing') })
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).rejects.toThrow('The coordinator did not start there: agent missing. ABC keeps its Home on laptop')
  expect(await store.project('ABC')).toMatchObject({ machine: '', path: '~/project', clones: { b: '~/abc' } })
  expect(await store.coordinator('ABC')).toEqual(was)
  // The old coordinator goes on.
  expect(execs.map(e => e.script).filter(x => /^[A-Z]+$/.test(x))).toEqual(['STOP', 'CONT'])
  // A start that failed after its new terminal was saved.
  h.start.mockImplementation(async () => { await store.saveCoordinator({ project: 'ABC', tokenHash: 'new', terminal: 't2' }); throw new Error('agent gone') })
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).rejects.toThrow('agent gone')
  expect(await store.coordinator('ABC')).toEqual(was)
  h.start.mockClear()
  unpackCode = 1; execs.length = 0
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).rejects.toThrow('was not copied: disk full')
  expect(await store.coordinator('ABC')).toEqual(was)
  expect(execs.map(e => e.script).filter(x => /^[A-Z]+$/.test(x))).toEqual(['STOP', 'CONT'])
  expect(h.start).not.toHaveBeenCalled()
  expect((await store.project('ABC'))!.machine).toBe('')
})

it('copies what the coordinator wrote until it was paused', async () => {
  // Real folders and shell commands; the coordinator writes memory.md at every step while it runs.
  h.home = on => path.join(dir, on ?? 'a')
  const memory = (m: string) => path.join(dir, m, pmDir(), 'coordinators', 'ABC', 'memory.md')
  await fs.mkdir(path.dirname(memory('a')), { recursive: true })
  let paused = false, n = 0
  const real = {
    ...(deps() as object),
    call: async (method: string, a: { argv: string[], on?: string, input?: string }) => {
      if (!paused) await fs.writeFile(memory('a'), `note ${++n}`)
      if (method === 'terminal.get') return { pid: 100 }
      if (a.argv[2] === PROCS_SCRIPT) return { code: 0, stdout: b64(PS) }
      if (a.argv[2] === SIGNAL) { paused = a.argv[4] === 'STOP' || (paused && a.argv[4] !== 'CONT'); return { code: 0, stdout: '' } }
      const r = spawnSync('sh', a.argv.slice(1), { input: a.input && Buffer.from(a.input, 'base64'), encoding: 'utf8' })
      return { code: r.status, stdout: b64(r.stdout), stderr: b64(r.stderr) }
    },
  } as never
  await moveHome(real, 'ABC', 'b', urls, 'the user')
  expect(await fs.readFile(memory('build-server'), 'utf8')).toBe(await fs.readFile(memory('a'), 'utf8'))
})

it('runs one move at a time: the older one failing later leaves the newer one', async () => {
  let failB!: (e: Error) => void
  h.start.mockImplementationOnce(() => new Promise((_, reject) => { failB = reject }))
  const toB = moveHome(deps(), 'ABC', 'b', urls, 'the user')
  await vi.waitFor(() => expect(failB).toBeDefined())
  const toC = moveHome(deps(), 'ABC', 'c', urls, 'the user')
  failB(new Error('agent missing'))
  await expect(toB).rejects.toThrow('did not start there')
  await expect(toC).resolves.toMatchObject({ home: 'spare', was: 'laptop' })
  expect((await store.project('ABC'))!.machine).toBe('c')
})

it('is refused for a machine not checked, offline, not allowed, or a workspace', async () => {
  h.ready = undefined
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).rejects.toThrow('build-server cannot be the Home: Check it first')
  const p = { machine: '', machines: ['', 'b'] }
  expect(homeRefusal(p, 'b', { status: 'offline' }, '')).toBe('Offline')
  expect(homeRefusal(p, 'b', { status: 'online' }, 'gh: not logged in')).toBe('Not ready')
  expect(homeRefusal(p, 'c', { status: 'online' }, '')).toBe('Not one of the project\'s machines: add it first')
  expect(homeRefusal({ ...p, kind: 'workspace' }, 'b', { status: 'online' }, '')).toBe('A workspace\'s Home cannot move yet')
  expect(homeRefusal(p, 'b', { status: 'online' }, '')).toBe('')
})

it('fails the copy when tar cannot read the folder', async () => {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-tar-'))
  await fs.writeFile(path.join(bin, 'tar'), '#!/bin/sh\necho "cannot read memory.md" >&2\nexit 2\n', { mode: 0o755 })
  const r = spawnSync('sh', ['-c', PACK, 'sh', dir], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
  expect([r.status, r.stdout]).toEqual([2, ''])
  // The real tar: an archive, status 0.
  expect(spawnSync('sh', ['-c', PACK, 'sh', dir], { encoding: 'utf8' })).toMatchObject({ status: 0, stdout: expect.stringMatching(/^H4sI/) })
  await fs.rm(bin, { recursive: true, force: true })
})

it('replaces the target folder on a move back, and keeps it when the extract fails', async () => {
  const sh = (script: string, at: string, input?: string) => spawnSync('sh', ['-c', script, 'sh', at], { input, encoding: 'utf8' })
  const move = (from: string, to: string) => sh(UNPACK, to, sh(PACK, from).stdout)
  const a = path.join(dir, 'home a', 'ABC'), b = path.join(dir, 'home b', 'ABC')
  await fs.mkdir(a, { recursive: true })
  await fs.writeFile(path.join(a, 'memory.md'), 'A'); await fs.writeFile(path.join(a, 'notes-wrong.md'), 'stale')
  expect(move(a, b).status).toBe(0)
  await fs.rm(path.join(b, 'notes-wrong.md')); await fs.writeFile(path.join(b, 'memory.md'), 'B')
  expect(move(b, a).status).toBe(0)
  expect((await fs.readdir(a)).sort()).toEqual(['memory.md'])
  expect(await fs.readFile(path.join(a, 'memory.md'), 'utf8')).toBe('B')
  expect((await fs.readdir(path.dirname(a))).sort()).toEqual(['ABC'])
  // A broken archive: the target and its parent are as they were.
  expect(sh(UNPACK, a, 'not an archive').status).not.toBe(0)
  expect(await fs.readFile(path.join(a, 'memory.md'), 'utf8')).toBe('B')
  expect((await fs.readdir(path.dirname(a))).sort()).toEqual(['ABC'])
})

it('puts the old folder back when the swap fails, and stops on a leftover it cannot remove', async () => {
  const a = path.join(dir, 'home target'), bin = path.join(dir, 'bin')
  await fs.mkdir(a); await fs.mkdir(bin); await fs.writeFile(path.join(a, 'memory.md'), 'A')
  const archive = spawnSync('sh', ['-c', PACK, 'sh', a], { encoding: 'utf8' }).stdout
  // mv fails only when it renames the extracted folder into place.
  await fs.writeFile(path.join(bin, 'mv'), '#!/bin/sh\ncase "$1" in *.new.*) exit 1 ;; esac\nexec /bin/mv "$@"\n', { mode: 0o755 })
  const r = spawnSync('sh', ['-c', UNPACK, 'sh', a], { input: archive, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
  expect(r.status).toBe(1)
  expect((await fs.readdir(dir)).filter(f => f.startsWith('home target'))).toEqual(['home target'])
  expect(await fs.readdir(a)).toEqual(['memory.md'])
  // A leftover temp folder that cannot be removed: nothing extracted into it, the target untouched.
  const stuck = `${a}.new.4242`
  await fs.mkdir(path.join(stuck, 'locked'), { recursive: true }); await fs.writeFile(path.join(stuck, 'locked', 'x'), '')
  await fs.chmod(path.join(stuck, 'locked'), 0o500)
  const script = UNPACK.replace(/\$\$/g, '4242')
  expect(spawnSync('sh', ['-c', script, 'sh', a], { input: archive, encoding: 'utf8' }).status).toBe(1)
  expect(await fs.readdir(stuck)).toEqual(['locked'])
  expect(await fs.readdir(a)).toEqual(['memory.md'])
  await fs.chmod(path.join(stuck, 'locked'), 0o700)
})

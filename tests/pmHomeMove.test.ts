// Make Home: the coordinator's folder copied, the project's Home swapped, the
// coordinator started there; a failed copy or start leaves the old Home.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPmStore } from '../server/utils/pmStore'
import { PACK, moveHome } from '../server/utils/pmHomeMove'
import { spawnSync } from 'node:child_process'
import { homeRefusal } from '../shared/pm/homeMove'

const h = vi.hoisted(() => ({ ready: '' as string | undefined, start: vi.fn(), roles: vi.fn() }))
vi.mock('../server/utils/coreCreate', async orig => ({ ...(await orig<object>()), homeOf: async () => '/home/u' }))
vi.mock('../server/utils/pmReady', async orig => ({ ...(await orig<object>()), lastReadiness: () => h.ready }))
vi.mock('../server/utils/pmCoordinator', async orig => ({ ...(await orig<object>()), startCoordinator: h.start, writeRoleFiles: h.roles }))

let dir = '', store: ReturnType<typeof createPmStore>
const execs: { on?: string, script: string, input?: string }[] = []
let unpackCode = 0
const b64 = (s: string) => Buffer.from(s).toString('base64')
const machines = [{ key: '', label: 'laptop', local: true, status: 'online' }, { key: 'b', label: 'build-server', status: 'online' }]
const deps = () => ({
  store, machines: () => machines, panes: () => [{ coreAddress: 't1' }],
  call: async (_: string, a: { argv: string[], on?: string, input?: string }) => {
    const script = a.argv[2]!, input = a.input && Buffer.from(a.input, 'base64').toString()
    execs.push({ on: a.on, script, ...(input ? { input } : {}) })
    return script.includes('tar -C "$1" -czf') ? { code: 0, stdout: b64('PACKED') } : { code: unpackCode, stdout: '', stderr: b64(unpackCode ? 'disk full' : '') }
  },
}) as never
const urls = { local: 'http://127.0.0.1:3000' }

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-home-'))
  store = createPmStore(dir)
  await store.setEnabled(true)
  await fs.writeFile(store.files.projects, JSON.stringify({ v: 1, projects: [
    { key: 'ABC', name: 'ABC Shop', machine: '', path: '~/project', machines: ['', 'b'], clones: { b: '~/abc' }, addedAt: 1 },
  ] }))
  await store.saveCoordinator({ project: 'ABC', tokenHash: '', terminal: 't1', ran: { program: 'codex' } })
  Object.assign(h, { ready: '' })
  h.start.mockReset().mockResolvedValue({}); h.roles.mockReset()
  execs.length = 0; unpackCode = 0
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('copies the folder, swaps the Home, starts the coordinator there on the same agent', async () => {
  const legacy = await store.addTask({ project: 'ABC', title: 'Old', type: 'simple' })
  await store.saveTask({ ...legacy, run: 'r1' } as never)
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).resolves.toMatchObject({ home: 'build-server', was: 'laptop', started: true })
  expect(execs.map(e => [e.on, e.input])).toEqual([[undefined, undefined], ['build-server', 'PACKED']])
  expect(execs[1]!.script).toContain('tar -C "$1" -xzf')
  expect(await store.project('ABC')).toMatchObject({ machine: 'b', path: '~/abc', machines: ['b', ''], clones: { '': '~/project' } })
  expect(h.start).toHaveBeenCalledWith(expect.anything(), 'ABC', { program: 'codex' }, urls)
  // A task started before machines were saved stays on the old Home.
  expect((await store.task(legacy.id))!.machine).toBe('')
  expect((await store.projectLog('ABC')).at(-1)!.text).toBe('Home moved from laptop to build-server: its coordinator started there')
})

it('keeps the old Home when the start or the copy fails', async () => {
  // As startCoordinator does before terminal.run: a new token, the old session dropped from the record.
  h.start.mockImplementation(async () => { await store.saveCoordinator({ project: 'ABC', tokenHash: 'new' }); throw new Error('agent missing') })
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).rejects.toThrow('The coordinator did not start there: agent missing. ABC keeps its Home on laptop')
  expect(await store.project('ABC')).toMatchObject({ machine: '', path: '~/project', clones: { b: '~/abc' } })
  expect(await store.coordinator('ABC')).toEqual({ project: 'ABC', tokenHash: '', terminal: 't1', ran: { program: 'codex' } })
  unpackCode = 1
  await expect(moveHome(deps(), 'ABC', 'b', urls, 'the user')).rejects.toThrow('was not copied: disk full')
  expect(h.start).toHaveBeenCalledTimes(1)
  expect((await store.project('ABC'))!.machine).toBe('')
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

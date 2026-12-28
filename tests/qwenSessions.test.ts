import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { localFs } from '../server/utils/fsx'
import { qwenArgvIndex, qwenSession } from '../server/utils/qwenSessions'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const birth = Date.parse('2026-01-01T00:10:00Z')
const A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
// Qwen Code 0.32's layout: the pid registry and the chats folder of /work/project.
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'qwen-sessions-'))
  dirs.push(root)
  const chats = path.join(root, 'projects/-work-project/chats')
  mkdirSync(chats, { recursive: true })
  mkdirSync(path.join(root, 'sessions'))
  const registry = (pid: number, sessionId: string, startedAt = birth + 300, projectRoot = '/work/project') =>
    writeFileSync(path.join(root, 'sessions', `${pid}.json`), JSON.stringify({ schemaVersion: 1, pid, procStart: null, sessionId, cwd: '/work/project/sub', projectRoot, name: 'project-ab', startedAt, kind: 'tui' }))
  const runtime = (pid: number, id: string, startedAt = birth + 300) =>
    writeFileSync(path.join(chats, `${id}.runtime.json`), JSON.stringify({ schema_version: 1, pid, session_id: id, work_dir: '/work/project', started_at: startedAt / 1000 }))
  const find = (term: { pid?: number, argv?: string[], startedAt?: number } = {}) =>
    qwenSession(localFs, root, { pid: 42, argvExact: true, cwd: '/work/project', startedAt: birth, ...term })
  return { root, chats, registry, runtime, find }
}

it('finds the script past node, and nothing else', () => {
  expect(qwenArgvIndex(['qwen'])).toBe(0)
  expect(qwenArgvIndex(['node', '/usr/local/bin/qwen', '-r', A])).toBe(1)
  expect(qwenArgvIndex(['node', '/opt/lib/node_modules/@qwen-code/qwen-code/cli-entry.js'])).toBe(1)
  expect(qwenArgvIndex(['node', 'server.js', 'qwen'])).toBe(-1)
})

it('takes the session the process registered, under its project root', async () => {
  const f = fixture()
  f.registry(42, A)
  expect(await f.find()).toBe(path.join(f.chats, `${A}.jsonl`))
  // Another pid, or an older process that had this pid: not this terminal's.
  expect(await f.find({ pid: 43 })).toBeNull()
  f.registry(42, A, birth - 60_000)
  expect(await f.find()).toBeNull()
})

it('else takes the newest runtime.json this pid wrote, else the pinned id', async () => {
  const f = fixture()
  f.runtime(42, A, birth - 60_000)
  f.runtime(7, B)
  // A claim older than the process and another pid's: none, so the pin.
  expect(await f.find()).toBeNull()
  expect(await f.find({ argv: ['node', '/usr/local/bin/qwen', '--session-id', B] })).toBe(path.join(f.chats, `${B}.jsonl`))
  expect(await f.find({ argv: ['qwen', '-r'] })).toBeNull()
  f.runtime(42, B, birth + 5000)
  expect(await f.find({ argv: ['qwen', '-r', A] })).toBe(path.join(f.chats, `${B}.jsonl`))
  // A newer claim naming no valid id: none.
  f.runtime(42, 'a b', birth + 6000)
  expect(await f.find()).toBeNull()
})

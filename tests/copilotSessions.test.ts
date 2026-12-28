import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { localFs } from '../server/utils/fsx'
import { copilotArgs, copilotArgvIndex, copilotRoot, copilotSession, workspaceFields } from '../server/utils/copilotSessions'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

// The terminal started a second before the fixture session (A) was created.
const birth = Date.parse('2026-01-01T00:10:00Z')
const cwd = '/work/project'
const A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const C = '33333333-cccc-4ccc-8ccc-cccccccccccc'

// `<root>/session-state` with the fixture session A, written since `birth`.
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'copilot-sessions-'))
  dirs.push(root)
  const states = path.join(root, 'session-state')
  cpSync(path.join(__dirname, 'fixtures/copilot/session-state'), states, { recursive: true })
  const touch = (id: string, file: string, ms: number) => utimesSync(path.join(states, id, file), ms / 1000, ms / 1000)
  touch(A, 'workspace.yaml', birth + 9800)
  touch(A, 'events.jsonl', birth + 9800)
  // Another session, with its metadata only in workspace.yaml or only in its log.
  const session = (id: string, createdMs: number, { at = cwd, mtimeMs = createdMs, yaml = true } = {}) => {
    mkdirSync(path.join(states, id))
    const created = new Date(createdMs).toISOString()
    if (yaml) writeFileSync(path.join(states, id, 'workspace.yaml'), `id: ${id}\ncwd: "${at}"\ncreated_at: '${created}'\n`)
    writeFileSync(path.join(states, id, 'events.jsonl'), `${JSON.stringify({ type: 'session.start', data: { sessionId: id, startTime: created, context: { cwd: at } } })}\n`)
    if (yaml) touch(id, 'workspace.yaml', mtimeMs)
    touch(id, 'events.jsonl', mtimeMs)
  }
  const find = (argv: string[], opts: { at?: string, reported?: string } = {}) =>
    copilotSession(localFs, root, { argv, argvExact: true, cwd: opts.at ?? cwd, startedAt: birth, reported: opts.reported })
  const log = (id: string) => path.join(states, id, 'events.jsonl')
  return { session, find, log }
}

it('finds copilot as the binary or the npm loader, and reads the pinning flags', () => {
  expect(copilotArgvIndex(['copilot'])).toBe(0)
  expect(copilotArgvIndex(['/opt/node_modules/@github/copilot-darwin-arm64/copilot', '--continue'])).toBe(0)
  expect(copilotArgvIndex(['node', '/usr/local/bin/copilot'])).toBe(1)
  expect(copilotArgvIndex(['node', '--no-warnings', '/usr/lib/node_modules/@github/copilot/npm-loader.js'])).toBe(2)
  expect(copilotArgvIndex(['gh', 'copilot'])).toBe(-1)
  expect(copilotArgvIndex(['node', 'server.js', 'copilot'])).toBe(-1)
  expect(copilotArgs(['copilot', '--session-id', A])).toEqual({ session: A })
  expect(copilotArgs(['copilot', `--resume=${A}`])).toEqual({ resume: A })
  expect(copilotArgs(['copilot', '--resume', '1111'])).toEqual({ resume: '1111' })
  expect(copilotArgs(['copilot', '--resume', '--yolo'])).toEqual({ picked: true })
  expect(copilotArgs(['copilot', '--continue'])).toEqual({ latest: true })
  expect(copilotArgs(['copilot', '--session-id'])).toBeNull()
  expect(copilotArgs(['copilot', '--', '--resume', A])).toBeUndefined()
  expect(copilotArgs(['copilot', '-i', 'hello'])).toBeUndefined()
  expect(copilotRoot({}, '/home/u')).toBe('/home/u/.copilot')
  expect(copilotRoot({ COPILOT_HOME: '/opt/c' }, '/home/u')).toBe('/opt/c')
  expect(workspaceFields('cwd: "/a b"\nname: \'it\'\'s\'\nsummary: |\nbranch: main # here\n')).toEqual({ cwd: '/a b', name: 'it\'s', branch: 'main' })
})

it('takes the session --session-id, --resume <id or prefix> or the reported id names', async () => {
  const { session, find, log } = fixture()
  session(B, birth - 86_400_000)
  session(C, birth - 86_400_000)
  expect(await find(['copilot', '--session-id', B])).toBe(log(B))
  expect(await find(['copilot', '--resume', C.slice(0, 8)])).toBe(log(C))
  expect(await find(['copilot', '--resume', '1'])).toBe(log(A))
  // A prefix of two sessions, or a --session-id that is only a prefix.
  session('22222222-bbbb-4bbb-8bbb-000000000000', birth - 86_400_000)
  expect(await find(['copilot', '--resume', '22222222'])).toBeNull()
  expect(await find(['copilot', '--session-id', '33333333'])).toBeNull()
  expect(await find(['copilot'], { reported: C })).toBe(log(C))
})

it('takes the one session created in the folder at the start, and none when two or none are', async () => {
  const { session, find, log } = fixture()
  session(B, birth - 86_400_000, { mtimeMs: birth + 5000 }) // an older one, written to now
  session(C, birth + 1000, { at: '/work/other' })
  expect(await find(['copilot'])).toBe(log(A))
  expect(await find(['copilot'], { at: '/work/elsewhere' })).toBeNull()
  // A session created well after the start (a /clear, or another Copilot) is not its first.
  session('44444444-dddd-4ddd-8ddd-dddddddddddd', birth + 60_000, { yaml: false })
  expect(await find(['copilot'])).toBe(log(A))
  // Two Copilots started together in one folder.
  session('55555555-eeee-4eee-8eee-eeeeeeeeeeee', birth + 1500)
  expect(await find(['copilot'])).toBeNull()
})

it('follows --continue to the one older session written since the start', async () => {
  const { session, find, log } = fixture()
  session(B, birth - 86_400_000, { mtimeMs: birth + 3000 })
  session(C, birth - 86_400_000, { at: '/work/other', mtimeMs: birth + 3000 })
  expect(await find(['copilot', '--continue'])).toBe(log(B))
  // A bare --resume picks from every folder: two candidates.
  expect(await find(['copilot', '--resume'])).toBeNull()
  // No session written since: none.
  expect(await find(['copilot', '--continue'], { at: '/work/elsewhere' })).toBeNull()
  // The session the pane reported wins over the two candidates.
  session('44444444-dddd-4ddd-8ddd-dddddddddddd', birth - 86_400_000, { mtimeMs: birth + 3000 })
  expect(await find(['copilot', '--continue'])).toBeNull()
  expect(await find(['copilot', '--continue'], { reported: B })).toBe(log(B))
  expect(await find(['copilot', '--resume'], { reported: C })).toBe(log(C))
})

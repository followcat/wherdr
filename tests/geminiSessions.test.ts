import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { localFs } from '../server/utils/fsx'
import { geminiArgs, geminiArgvIndex, geminiRoot, geminiSession } from '../server/utils/geminiSessions'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const birth = Date.parse('2026-01-01T00:10:00Z')
const cwd = '/work/project'
// `<root>/tmp/project/chats` as Gemini lays it out, with session files whose
// first line is the metadata record.
function fixture({ registry = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'gemini-sessions-'))
  dirs.push(root)
  const chats = path.join(root, 'tmp/project/chats')
  mkdirSync(chats, { recursive: true })
  mkdirSync(path.join(root, 'tmp/other'), { recursive: true })
  writeFileSync(path.join(root, 'tmp/other/.project_root'), '/work/other')
  writeFileSync(path.join(root, 'tmp/project/.project_root'), cwd)
  if (registry) writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: { [cwd]: 'project', '/work/other': 'other' } }))
  const session = (id: string, startMs: number, mtimeMs = startMs, kind = 'main') => {
    const minute = new Date(startMs).toISOString().slice(0, 16).replace(/:/g, '-')
    const file = path.join(chats, `session-${minute}-${id.slice(0, 8)}.jsonl`)
    const head = { sessionId: id, projectHash: 'x', startTime: new Date(startMs).toISOString(), lastUpdated: new Date(startMs).toISOString(), kind }
    writeFileSync(file, `${JSON.stringify(head)}\n{"id":"m1","type":"user","content":[{"text":"<session_context>"}]}\n`)
    utimesSync(file, mtimeMs / 1000, mtimeMs / 1000)
    return file
  }
  const find = (argv: string[], startedAt = birth, at = cwd) =>
    geminiSession(localFs, root, { argv, argvExact: true, cwd: at, startedAt })
  return { root, session, find }
}

const A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const C = '33333333-cccc-4ccc-8ccc-cccccccccccc'

it('finds the script past node flags, and reads the pinning flags', () => {
  expect(geminiArgvIndex(['gemini'])).toBe(0)
  expect(geminiArgvIndex(['node', '/usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js'])).toBe(1)
  expect(geminiArgvIndex(['/usr/bin/node', '--max-old-space-size=8192', '/usr/local/bin/gemini', '-r', 'latest'])).toBe(2)
  expect(geminiArgvIndex(['node', 'server.js', 'gemini'])).toBe(-1)
  expect(geminiArgvIndex(['python', 'gemini'])).toBe(-1)
  expect(geminiArgs(['gemini', '--session-id', A])).toEqual({ session: A })
  expect(geminiArgs(['gemini', `--session-id=${A}`])).toEqual({ session: A })
  expect(geminiArgs(['gemini', '-r', A])).toEqual({ resume: A })
  expect(geminiArgs(['gemini', '--resume', '-m', 'x'])).toEqual({ latest: true })
  expect(geminiArgs(['gemini', '--resume'])).toEqual({ latest: true })
  expect(geminiArgs(['gemini', '-r', '3'])).toBeNull()
  expect(geminiArgs(['gemini', '--', '-r', A])).toBeUndefined()
  expect(geminiArgs(['gemini', '-m', 'flash'])).toBeUndefined()
  expect(geminiRoot({}, '/home/u')).toBe('/home/u/.gemini')
  expect(geminiRoot({ GEMINI_CLI_HOME: '/opt/g' }, '/home/u')).toBe('/opt/g/.gemini')
  expect(geminiRoot({ SANDBOX: 'sandbox-exec' }, '/home/u')).toBe('/home/u/.cache/.gemini')
})

it('takes the file --session-id or --resume <id> names, and gives none for an index', async () => {
  const { session, find } = fixture()
  const a = session(A, birth - 86_400_000, birth + 60_000)
  expect(await find(['gemini', '-r', A])).toBe(a)
  expect(await find(['gemini', '-r', C])).toBeNull()
  expect(await find(['gemini', '-r', '1'])).toBeNull()
  const b = session(B, birth + 1000)
  expect(await find(['gemini', '--session-id', B])).toBe(b)
})

it('takes the newest older session for --resume latest, unless two were written since the start', async () => {
  const { session, find } = fixture()
  session(A, birth - 3 * 86_400_000, birth - 2 * 86_400_000)
  const b = session(B, birth - 86_400_000, birth - 3_600_000)
  expect(await find(['gemini', '-r', 'latest'])).toBe(b)
  // Resumed and written to: still the one older session touched since.
  utimesSync(b, (birth + 5000) / 1000, (birth + 5000) / 1000)
  expect(await find(['gemini', '--resume'])).toBe(b)
  session(C, birth - 7200_000, birth + 9000)
  expect(await find(['gemini', '-r', 'latest'])).toBeNull()
})

it('takes the one session made since the start, for the relaunched child too', async () => {
  const { session, find } = fixture()
  session(A, birth - 86_400_000, birth + 30_000) // another Gemini of the folder, still at work
  const b = session(B, birth + 800, birth + 40_000)
  expect(await find(['node', '--max-old-space-size=4096', '/opt/gemini/bin/gemini'])).toBe(b)
  expect(await find(['gemini'], Number.NaN)).toBeNull()
  expect(await find(['gemini'], birth, '/work/elsewhere')).toBeNull()
})

it('follows /clear as a chain, and gives none for two sessions at work since the start', async () => {
  const { session, find } = fixture()
  session(A, birth + 500, birth + 20_000)
  const b = session(B, birth + 25_000, birth + 60_000)
  expect(await find(['gemini'])).toBe(b)
  // A Gemini started later in the folder while the first one still writes.
  session(C, birth + 40_000, birth + 70_000)
  expect(await find(['gemini'])).toBeNull()
})

it('gives none to either of two idle Geminis started together in the folder', async () => {
  const { session, find } = fixture()
  const a = session(A, birth + 300)
  session(B, birth + 1300)
  expect(await find(['gemini'])).toBeNull()
  expect(await find(['gemini'], birth + 1000)).toBeNull()
  expect(await find(['gemini', '--session-id', A])).toBe(a)
})

it('gives none with no session yet, and finds the folder by .project_root without projects.json', async () => {
  const { session, find } = fixture({ registry: false })
  expect(await find(['gemini'])).toBeNull()
  const a = session(A, birth + 1000)
  expect(await find(['gemini'])).toBe(a)
  session(B, birth + 2000, birth + 2000, 'subagent')
  expect(await find(['gemini'])).toBe(a)
})

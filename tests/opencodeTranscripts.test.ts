import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, expect, it } from 'vitest'
import { type MachineFs, type ShellExec, createShellFs, localFs } from '../server/utils/fsx'
import { createOpencodeTranscripts } from '../server/utils/opencodeTranscripts'
import { createTranscripts } from '../server/utils/transcripts'

// The `session`, `message` and `part` tables of OpenCode 1.19.6 (packages/core/src/session/sql.ts).
const DDL = `CREATE TABLE \`session\` (
  \`id\` text PRIMARY KEY, \`project_id\` text NOT NULL, \`workspace_id\` text, \`parent_id\` text,
  \`slug\` text NOT NULL, \`directory\` text NOT NULL, \`path\` text, \`title\` text NOT NULL, \`version\` text NOT NULL,
  \`agent\` text, \`model\` text, \`time_created\` integer NOT NULL, \`time_updated\` integer NOT NULL, \`time_archived\` integer
);
CREATE TABLE \`message\` (
  \`id\` text PRIMARY KEY, \`session_id\` text NOT NULL, \`time_created\` integer NOT NULL, \`time_updated\` integer NOT NULL, \`data\` text NOT NULL
);
CREATE TABLE \`part\` (
  \`id\` text PRIMARY KEY, \`message_id\` text NOT NULL, \`session_id\` text NOT NULL,
  \`time_created\` integer NOT NULL, \`time_updated\` integer NOT NULL, \`data\` text NOT NULL
);
CREATE INDEX \`message_session_time_created_id_idx\` ON \`message\` (\`session_id\`,\`time_created\`,\`id\`);
CREATE INDEX \`part_session_idx\` ON \`part\` (\`session_id\`);`

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-opencode-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const T = 1_800_000_000_000
const MODEL = { modelID: 'big-pickle', providerID: 'opencode' }
type Part = Record<string, unknown>
let seq = 0
function add(db: DatabaseSync, session: string, msg: Record<string, unknown>, parts: Part[]) {
  const at = T + 1000 * ++seq
  const mid = `msg_${String(seq).padStart(6, '0')}`
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(mid, session, at, at, JSON.stringify({ ...msg, time: { created: at } }))
  parts.forEach((p, i) => db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run(`prt_${String(seq).padStart(6, '0')}${i}`, mid, session, at, at, JSON.stringify(p)))
}
const user = (text: string, extra: Part[] = []) => [{ role: 'user', agent: 'build', model: MODEL }, [{ type: 'text', text }, ...extra]] as const
const reply = (parts: Part[], extra = {}) => [{ role: 'assistant', ...MODEL, ...extra }, [{ type: 'step-start' }, ...parts, { type: 'step-finish', reason: 'stop' }]] as const

function fixture() {
  const dir = fs.mkdtempSync(path.join(tmp, 'db-'))
  const file = path.join(dir, 'opencode.db')
  const db = new DatabaseSync(file)
  db.exec(DDL)
  db.exec(`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated)
    VALUES ('ses_a', 'prj_1', 's', '/work/project', 'Read the note', '1.19.6', ${T}, ${T}), ('ses_other', 'prj_1', 's', '/work/project', 'Other', '1.19.6', ${T}, ${T})`)
  add(db, 'ses_other', ...user('Not this session'))
  add(db, 'ses_a', ...user('Read note.txt', [
    { type: 'text', text: 'Called the Read tool', synthetic: true },
    { type: 'file', mime: 'image/png', filename: 'shot.png', url: 'data:image/png;base64,AA==' },
  ]))
  add(db, 'ses_a', ...reply([
    { type: 'reasoning', text: 'Reading the file', time: { start: T, end: T + 1500 } },
    { type: 'tool', tool: 'read', callID: 'call_1', state: { status: 'completed', input: { filePath: '/work/project/note.txt' }, title: 'note.txt', output: '1: hello note' } },
    { type: 'tool', tool: 'bash', callID: 'call_2', state: { status: 'error', input: { command: 'cat missing.txt' }, error: 'No such file' } },
    { type: 'text', text: 'The note says hello.' },
  ]))
  add(db, 'ses_a', ...reply([
    { type: 'tool', tool: 'question', callID: 'call_3', state: { status: 'completed', input: { questions: [{ question: 'Which color do you prefer?', header: 'Color', options: [] }] }, metadata: { answers: [['Green']] } } },
  ], { error: { name: 'APIError', data: { message: 'Rate limited' } } }))
  db.close() // no sidecars left: read with immutable=1
  return { dir, file }
}
const texts = (r: { items?: { role: string, text?: string, out?: string }[] }) => r.items?.map(i => `${i.role}:${i.text}${i.out ? ` → ${i.out}` : ''}`)

it('reads a session, folds reasoning, pairs tool results, and creates no sidecars', async () => {
  const fx = fixture()
  const reader = createOpencodeTranscripts({ sqlite: DatabaseSync as never })
  const loc = { db: fx.file, session: 'ses_a' }
  const r = await reader.chat(loc)
  expect(texts(r)).toEqual([
    'user:Read note.txt', 'thinking:Reading the file', 'tool:note.txt → 1: hello note', 'tool:cat missing.txt → No such file',
    'assistant:The note says hello.', 'tool:Which color do you prefer? → Green', 'notice:Rate limited',
  ])
  expect(r.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'thinking', ms: 1500 }),
    expect.objectContaining({ role: 'tool', name: 'bash', error: true }),
  ]))
  expect(fs.readdirSync(fx.dir)).toEqual(['opencode.db'])
  expect(await reader.chat(loc, { since: r.token })).toMatchObject({ unchanged: true })
  expect(await reader.model(loc)).toEqual({ id: 'opencode/big-pickle', label: expect.any(String) })
  expect(await reader.chat({ ...loc, session: 'ses_none' })).toEqual({ available: false, reason: 'not_found' })
  expect(await reader.chat({ db: path.join(fx.dir, 'none.db'), session: 'ses_a' })).toEqual({ available: false, reason: 'not_found' })
  expect(await createOpencodeTranscripts({ sqlite: null }).chat(loc)).toEqual({ available: false, reason: 'unsupported' })
})

it('reads in place while OpenCode writes, pages a long session, and searches it', async () => {
  const fx = fixture()
  const reader = createOpencodeTranscripts({ sqlite: DatabaseSync as never })
  const loc = { db: fx.file, session: 'ses_a' }
  const first = await reader.chat(loc)
  // OpenCode holds the database open in WAL mode, its changes not checkpointed.
  const oc = new DatabaseSync(fx.file)
  try {
    oc.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
    for (let i = 0; i < 70; i++) {
      add(oc, 'ses_a', ...user(`Question ${i}`))
      add(oc, 'ses_a', ...reply([{ type: 'text', text: `Answer ${i}` }]))
    }
    const names = fs.readdirSync(fx.dir).sort()
    const live = await reader.chat(loc, { since: first.token })
    expect(texts(live)?.at(-1)).toBe('assistant:Answer 69')
    expect(live.start).toBeGreaterThan(0)
    expect(fs.readdirSync(fx.dir).sort()).toEqual(names)

    const older = await reader.chat(loc, { before: live.start, anchor: live.token })
    expect(older).toMatchObject({ older: true, start: 0 })
    expect(texts(older)?.[0]).toBe('user:Read note.txt')
    expect([...texts(older)!, ...texts(live)!]).toHaveLength(7 + 140)

    const found = await reader.search(loc, 'answer 3', Date.now() + 5000)
    expect(found.hits.map(h => h.text)).toEqual(['Answer 39', 'Answer 38', 'Answer 37', 'Answer 36', 'Answer 35', 'Answer 34', 'Answer 33', 'Answer 32'])
    expect(found.limited).toBe(true)
  } finally { oc.close() }
})

// The 2.x tables (OpenCode 2.6.6): sessions in `session_v2`, messages typed in
// `session_message`, parts in `session_part` since 2.4.6 (inline `content` before).
const V2_DDL = `CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL,
  directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer);
CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL,
  call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, PRIMARY KEY (message_id, ordinal));`

function fixtureV2(big = false) {
  const fx = fixture()
  const db = new DatabaseSync(fx.file)
  db.exec(V2_DDL)
  db.exec(`INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
    VALUES ('ses_v2', 'prj_1', 's', '/work/project', NULL, '2.6.6', ${T}, ${T})`)
  let seq = 0
  const msg = (type: string, data: Record<string, unknown>, parts: Part[] = []) => {
    const at = T + 1000 * ++seq
    const id = `msg_v2_${seq}`
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'ses_v2', type, seq, at, at, JSON.stringify({ time: { created: at }, ...data }))
    // Stored out of order: `ordinal` orders them.
    parts.map((p, i) => [i, p] as const).reverse().forEach(([i, p]) =>
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'ses_v2', i, String(p.type), null, at, at, JSON.stringify(p)))
  }
  const model = { id: 'big-pickle', providerID: 'opencode' }
  msg('user', { text: 'Read note.txt', files: [] })
  msg('assistant', { agent: 'build', model, content: [] }, [
    { type: 'reasoning', text: 'Reading the file', time: { created: T, completed: T + 1500 } },
    { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'cat note.txt' }, content: [{ type: 'text', text: 'hello note' }] }, time: { created: T } },
    { type: 'tool', id: 'call_2', name: 'read', state: { status: 'error', input: { path: '/work/project/missing.txt' }, error: { type: 'NotFound', message: 'No such file' } }, time: { created: T } },
    { type: 'text', text: 'The note says hello.' },
  ])
  // Before 2.4.6 the parts stayed inline.
  msg('assistant', { agent: 'build', model, content: [{ type: 'text', text: 'Inline reply' }] })
  msg('idle', { outcome: 'succeeded' })
  msg('compaction', { status: 'completed', reason: 'auto', summary: 'Earlier work' })
  msg('assistant', { agent: 'build', model, content: [], error: { type: 'APIError', message: 'Rate limited' } })
  if (big) {
    const tool = (i: number) => ({ type: 'tool', id: `big_${i}`, name: 'shell', state: { status: 'completed', input: { command: `seq ${i}` }, content: [{ type: 'text', text: `${i}`.repeat(100_000) }] }, time: { created: T } })
    msg('assistant', { agent: 'build', model, content: [] }, Array.from({ length: 24 }, (_, i) => tool(i)))
    msg('assistant', { agent: 'build', model, content: [tool(90), tool(91)] })
  }
  db.close()
  return fx
}

it('reads a 2.x session from the V2 tables, and a 1.x one left in the same database', async () => {
  const fx = fixtureV2()

  const reader = createOpencodeTranscripts({ sqlite: DatabaseSync as never })
  const loc = { db: fx.file, session: 'ses_v2' }
  const r = await reader.chat(loc)
  expect(texts(r)).toEqual([
    'user:Read note.txt', 'thinking:Reading the file', 'tool:cat note.txt → hello note', 'tool:/work/project/missing.txt → No such file',
    'assistant:The note says hello.', 'assistant:Inline reply', 'system:Conversation compacted', 'notice:Rate limited',
  ])
  expect(r.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'thinking', ms: 1500 }),
    expect.objectContaining({ role: 'tool', name: 'read', toolId: 'call_2', error: true }),
  ]))
  expect(await reader.model(loc)).toEqual({ id: 'opencode/big-pickle', label: expect.any(String) })
  expect(await reader.chat(loc, { since: r.token })).toMatchObject({ unchanged: true })
  // A part written later moves the session's stamp.
  const oc = new DatabaseSync(fx.file)
  oc.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('msg_v2_2', 'ses_v2', 4, 'text', null, T + 9000, T + 9000, JSON.stringify({ type: 'text', text: 'One more line' }))
  oc.close()
  expect(texts(await reader.chat(loc, { since: r.token }))).toContain('assistant:One more line')
  expect(texts(await reader.chat({ db: fx.file, session: 'ses_a' }))?.[0]).toBe('user:Read note.txt')
})

it.skipIf(spawnSync('python3', ['-c', 'import sqlite3']).status !== 0)('reads a remote OpenCode 2.x, which has no `opencode db`, with the machine\'s Python', async () => {
  const fx = fixtureV2(true)
  // OpenCode 2.x reads `db` as a folder and refuses --format.
  const bin = fs.mkdtempSync(path.join(tmp, 'bin-'))
  fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\necho "Usage: opencode [<directory>]"\necho "ERROR Unrecognized flag: --format in command opencode" >&2\nexit 1\n', { mode: 0o755 })
  const run: ShellExec = (script, args = []) => new Promise((resolve) => {
    execFile('sh', ['-c', script, 'sh', ...args], { encoding: 'buffer', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, maxBuffer: 1 << 26 },
      (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr: stderr.toString() }))
  })
  const remote = await createOpencodeTranscripts({ fs: createShellFs(run, { statTtlMs: 0 }) }).chat({ db: fx.file, session: 'ses_v2', pid: 42 })
  const local = await createOpencodeTranscripts({ sqlite: DatabaseSync as never }).chat({ db: fx.file, session: 'ses_v2' })
  expect(remote.items).toEqual(local.items)
  expect(texts(remote)).toContain(`tool:seq 23 → ${'23'.repeat(10_000)}…`)
  expect(texts(remote)).toContain(`tool:seq 91 → ${'91'.repeat(10_000)}…`)
  expect(fs.readdirSync(fx.dir)).toEqual(['opencode.db'])
})

it('reads a remote OpenCode through its own `opencode db`, in pages under the exec limit', async () => {
  const fx = fixture()
  const db = new DatabaseSync(fx.file)
  add(db, 'ses_a', ...reply(Array.from({ length: 24 }, (_, i) => ({ type: 'tool', tool: 'bash', callID: `big_${i}`, state: { status: 'completed', input: { command: `seq ${i}` }, output: `${i}`.repeat(100_000) } }))))
  db.close()
  // A fake machine: `opencode db "<SQL>"` runs on the fixture; stat knows nothing.
  const sql: string[] = []
  const replies: number[] = []
  const machine = (hasOpencode: boolean): ShellExec => async (script, args = []) => {
    if (!script.includes('db "$2" --format json')) return { code: 0, stdout: Buffer.alloc(0), stderr: '' }
    sql.push(args[1]!)
    if (!hasOpencode) return { code: 0, stdout: Buffer.from('{"missing":true}\n'), stderr: '' }
    const conn = new DatabaseSync(fx.file, { readOnly: true })
    try {
      const out = Buffer.from(JSON.stringify(conn.prepare(args[1]!).all(), null, 2))
      replies.push(out.length)
      return { code: 0, stdout: out, stderr: '' }
    } finally { conn.close() }
  }
  const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 42, name: 'opencode', argv: ['opencode'], cwd: '/work/project' }] } })
  const pane = { id: 'p1', agent: 'opencode', cwd: '/work/project', title: 'OC | Read the note' }
  const reader = createTranscripts({ home: '/home/user', herdr, fs: createShellFs(machine(true), { statTtlMs: 0 }) })
  const remote = await reader.chat(pane)
  const local = await createOpencodeTranscripts({ sqlite: DatabaseSync as never }).chat({ db: fx.file, session: 'ses_a' })
  expect(remote.items).toEqual(local.items)
  expect(texts(remote)).toContain(`tool:seq 23 → ${'23'.repeat(10_000)}…`)
  expect(sql.filter(q => q.includes('FROM part WHERE session_id = \'ses_a\'')).length).toBeGreaterThan(1)
  expect(Math.max(...replies)).toBeLessThan(4 * 1024 * 1024)

  sql.length = 0
  const without = createTranscripts({ home: '/home/user', herdr, fs: createShellFs(machine(false), { statTtlMs: 0 }) })
  expect(await without.chat(pane)).toEqual({ available: false, reason: 'unsupported' })
  expect(await without.chat(pane)).toEqual({ available: false, reason: 'unsupported' })
  expect(sql).toHaveLength(1)
})

it('trusts an unchanged remote stat only once it has held past its mtime tick', async () => {
  const fx = fixture()
  let runs = 0
  let t = 0
  // Whole-second mtimes: a write in the same second at the same WAL size changes nothing stat shows.
  const remote: MachineFs = {
    ...localFs,
    statMany: async () => [{ size: 4096, mtimeMs: 1_000, isFile: true, isDir: false }, { size: 8192, mtimeMs: 1_000, isFile: true, isDir: false }],
    run: async (_script, args) => {
      runs++
      const conn = new DatabaseSync(fx.file, { readOnly: true })
      try { return Buffer.from(JSON.stringify(conn.prepare(args[1]!).all())) } finally { conn.close() }
    },
  }
  const reader = createOpencodeTranscripts({ fs: remote, now: () => t })
  const loc = { db: fx.file, session: 'ses_a', pid: 42 }
  await reader.chat(loc)
  const db = new DatabaseSync(fx.file)
  add(db, 'ses_a', ...reply([{ type: 'text', text: 'Last reply of the turn' }]))
  db.close()
  t = 500
  expect(texts(await reader.chat(loc))?.at(-1)).toBe('assistant:Last reply of the turn')
  t = 2_000
  await reader.chat(loc)
  runs = 0
  t = 3_000
  expect(texts(await reader.chat(loc))?.at(-1)).toBe('assistant:Last reply of the turn')
  expect(runs).toBe(0)
})


import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { opencodeDbPath, opencodeSelect, opencodeSession, type OpencodeTerminal } from '../server/utils/opencodeSessions'
import { localFs } from '../server/utils/fsx'
import type { DatabaseSyncCtor } from '../server/utils/sqliteDb'

// The `project` and `session` tables of OpenCode 1.19.6 (packages/core/src/session/sql.ts).
const PROJECT_DDL = `CREATE TABLE \`project\` (
  \`id\` text PRIMARY KEY, \`worktree\` text NOT NULL, \`vcs\` text, \`name\` text, \`icon_url\` text,
  \`icon_url_override\` text, \`icon_color\` text, \`time_created\` integer NOT NULL, \`time_updated\` integer NOT NULL,
  \`time_initialized\` integer, \`sandboxes\` text NOT NULL, \`commands\` text
)`
const SESSION_DDL = `CREATE TABLE \`session\` (
  \`id\` text PRIMARY KEY, \`project_id\` text NOT NULL, \`workspace_id\` text, \`parent_id\` text,
  \`slug\` text NOT NULL, \`directory\` text NOT NULL, \`path\` text, \`title\` text NOT NULL,
  \`version\` text NOT NULL, \`share_url\` text, \`summary_additions\` integer, \`summary_deletions\` integer,
  \`summary_files\` integer, \`summary_diffs\` text, \`metadata\` text, \`cost\` real DEFAULT 0 NOT NULL,
  \`tokens_input\` integer DEFAULT 0 NOT NULL, \`tokens_output\` integer DEFAULT 0 NOT NULL,
  \`tokens_reasoning\` integer DEFAULT 0 NOT NULL, \`tokens_cache_read\` integer DEFAULT 0 NOT NULL,
  \`tokens_cache_write\` integer DEFAULT 0 NOT NULL, \`revert\` text, \`permission\` text, \`agent\` text,
  \`model\` text, \`time_created\` integer NOT NULL, \`time_updated\` integer NOT NULL,
  \`time_compacting\` integer, \`time_archived\` integer,
  CONSTRAINT \`fk_session_project_id_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\`(\`id\`) ON DELETE CASCADE
)`

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-opencode-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const CWD = '/work/project'
const START = 1_800_000_000_000
type Row = { id: string, title: string, created: number, updated?: number, dir?: string, parent?: string, archived?: number }
let n = 0
function fixture(rows: Row[]) {
  const file = path.join(tmp, `opencode-${n++}.db`)
  const db = new DatabaseSync(file)
  db.exec(PROJECT_DDL)
  db.exec(SESSION_DDL)
  db.exec(`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('prj_1', '/work', 0, 0, '[]')`)
  const insert = db.prepare(`INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, time_archived)
    VALUES (?, 'prj_1', ?, 'slug', ?, ?, '1.19.6', ?, ?, ?)`)
  // One transaction: a thousand rows each committed to disk on their own took over 5 s on CI.
  db.exec('BEGIN')
  for (const r of rows) insert.run(r.id, r.parent ?? null, r.dir ?? CWD, r.title, r.created, r.updated ?? r.created, r.archived ?? null)
  db.exec('COMMIT')
  db.close() // no sidecars left: read with immutable=1
  return opencodeSelect(localFs, file, undefined, DatabaseSync as unknown as DatabaseSyncCtor)
}
const term = (o: Partial<OpencodeTerminal> = {}): OpencodeTerminal =>
  ({ argv: ['opencode'], argvExact: true, cwd: CWD, startedAt: START, title: 'OpenCode', ...o })

// Sessions every case shares: older, elsewhere, a sub-agent and an archived one.
const NOISE: Row[] = [
  { id: 'ses_old', title: 'Older work', created: START - 86_400_000, updated: START - 3_600_000 },
  { id: 'ses_elsewhere', title: 'Fix the parser', created: START + 5000, dir: '/work/other' },
  { id: 'ses_child', title: 'Child session - 2027-01-15T08:00:10.000Z', created: START + 9000, parent: 'ses_a' },
  { id: 'ses_archived', title: 'Archived', created: START + 6000, archived: START + 7000 },
]

describe('opencodeSession', () => {
  it('takes the session that -s names', async () => {
    const select = fixture([...NOISE, { id: 'ses_a', title: 'Fix the parser', created: START + 5000 }])
    expect(await opencodeSession(term({ argv: ['opencode', '-s', 'ses_old'], title: 'OC | Older work' }), select)).toBe('ses_old')
    expect(await opencodeSession(term({ argv: ['opencode', '--session=ses_old'], title: undefined }), select)).toBe('ses_old')
  })

  it('takes the newest root session of the folder with -c, older than the terminal', async () => {
    const select = fixture(NOISE)
    expect(await opencodeSession(term({ argv: ['opencode', '-c'], title: 'OC | Older work' }), select)).toBe('ses_old')
  })

  it('takes the one session created since the start', async () => {
    const select = fixture([...NOISE, { id: 'ses_a', title: 'Print the note', created: START + 4000 }])
    expect(await opencodeSession(term({ title: 'OC | Print the note' }), select)).toBe('ses_a')
    expect(await opencodeSession(term({ title: undefined }), select)).toBe('ses_a')
    // The screen shows another session: never this one.
    expect(await opencodeSession(term({ title: 'OpenCode' }), select)).toBeNull()
  })

  it('tells two sessions apart by the terminal title, cut as the TUI cuts it', async () => {
    const long = 'Explain the build pipeline of this repository in detail'
    const select = fixture([...NOISE,
      { id: 'ses_a', title: long, created: START + 4000 },
      { id: 'ses_b', title: 'New session - 2027-01-15T08:00:05.000Z', created: START + 5000 },
    ])
    expect(await opencodeSession(term({ title: `OC | ${long.slice(0, 37)}…` }), select)).toBe('ses_a')
    expect(await opencodeSession(term({ title: 'OpenCode' }), select)).toBe('ses_b')
  })

  it('does not guess between two sessions the title cannot tell apart', async () => {
    const select = fixture([...NOISE,
      { id: 'ses_a', title: 'New session - 2027-01-15T08:00:04.000Z', created: START + 4000 },
      { id: 'ses_b', title: 'New session - 2027-01-15T08:00:05.000Z', created: START + 5000 },
    ])
    expect(await opencodeSession(term({ title: 'OpenCode' }), select)).toBeNull()
    expect(await opencodeSession(term({ title: undefined }), select)).toBeNull()
  })

  it('checks every candidate, however many, before taking one', async () => {
    const many = (count: number, at: (i: number) => number) => Array.from({ length: count }, (_, i) =>
      ({ id: `ses_${i}`, title: i === 0 || i === count - 1 ? 'Same title' : `Other ${i}`, created: at(i), updated: at(i) }))
    // 51 fresh sessions, the first and the last showing the same title.
    expect(await opencodeSession(term({ title: 'OC | Same title' }), fixture(many(51, i => START + 1000 * (i + 1))))).toBeNull()
    // 1001 older sessions (a switch through /sessions), the newest and the oldest alike.
    expect(await opencodeSession(term({ title: 'OC | Same title' }), fixture(many(1001, i => START - 60_000 - 1000 * i)))).toBeNull()
  })

  it('finds nothing before the first message', async () => {
    const select = fixture(NOISE)
    expect(await opencodeSession(term(), select)).toBeNull()
    expect(await opencodeSession(term(), fixture([]))).toBeNull()
  })
})

// OpenCode 2.x keeps sessions in `session_v2` (2.6.6, columns read here), an untitled one with a NULL title.
it('picks a 2.x session from session_v2, and a 1.x one left from an upgrade', async () => {
  const file = path.join(tmp, `opencode-${n++}.db`)
  const db = new DatabaseSync(file)
  db.exec(PROJECT_DDL)
  db.exec(SESSION_DDL)
  db.exec(`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('prj_1', '/work', 0, 0, '[]')`)
  db.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL,
    directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer)`)
  db.exec(`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated)
    VALUES ('ses_old', 'prj_1', 's', '${CWD}', 'Older work', '1.19.6', ${START - 60_000}, ${START - 60_000})`)
  db.exec(`INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
    VALUES ('ses_new', 'prj_1', 's', '${CWD}', NULL, '2.6.6', ${START + 4000}, ${START + 4000})`)
  db.close()
  const select = opencodeSelect(localFs, file, undefined, DatabaseSync as unknown as DatabaseSyncCtor)
  expect(await opencodeSession(term({ title: 'OpenCode' }), select)).toBe('ses_new')
  expect(await opencodeSession(term({ argv: ['opencode', '-s', 'ses_old'], title: 'OC | Older work' }), select)).toBe('ses_old')
})

it('resolves the database path as OpenCode does', () => {
  expect(opencodeDbPath({}, '/home/user')).toBe('/home/user/.local/share/opencode/opencode.db')
  expect(opencodeDbPath({ XDG_DATA_HOME: '/data' }, '/home/user')).toBe('/data/opencode/opencode.db')
  expect(opencodeDbPath({ OPENCODE_DB: '/db/x.db' }, '/home/user')).toBe('/db/x.db')
  expect(opencodeDbPath({ OPENCODE_DB: 'x.db' }, '/home/user')).toBe('/home/user/.local/share/opencode/x.db')
  // Kilo 7.11.3 (packages/core/src/database/database.ts): its own folder, file and variable.
  expect(opencodeDbPath({ OPENCODE_DB: '/db/x.db' }, '/home/user', 'kilo')).toBe('/home/user/.local/share/kilo/kilo.db')
  expect(opencodeDbPath({ KILO_DB: 'x.db' }, '/home/user', 'kilo')).toBe('/home/user/.local/share/kilo/x.db')
})

// Kilo's terminal title (terminal-title.ts): `Kilo CLI | <title>`, cut to 37 plus "...", maybe after a status icon.
it('reads a Kilo terminal title as OpenCode\'s', async () => {
  const long = 'Explain the build pipeline of this repository in detail'
  const select = fixture([...NOISE,
    { id: 'ses_a', title: long, created: START + 4000 },
    { id: 'ses_b', title: 'New session - 2027-01-15T08:00:05.000Z', created: START + 5000 },
  ])
  const kilo = (title: string) => term({ argv: ['.kilo'], title })
  expect(await opencodeSession(kilo(`Kilo CLI | ${long.slice(0, 37)}...`), select)).toBe('ses_a')
  expect(await opencodeSession(kilo(`◔ Kilo CLI | ${long.slice(0, 37)}...`), select)).toBe('ses_a')
  expect(await opencodeSession(kilo('✅ Kilo CLI'), select)).toBe('ses_b')
  expect(await opencodeSession(kilo('Kilo CLI | Something else'), select)).toBeNull()
})

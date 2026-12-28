import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { type MachineFs, READ_CHUNK, localFs } from './fsx'
import { databaseSyncCtor, SQLITE_UNSUPPORTED, type DatabaseSyncCtor } from './sqliteDb'

// OpenCode (sst/opencode, 1.19.6 to 2.6.6): pane → session identity, read-only.
// Every OpenCode keeps every session of the user in one SQLite file and no
// file names the session of a process, so the session is picked from the
// launch arguments, the folder, the start time and the terminal title.
// Every rule returns null on empty, ambiguous or unknown input: never a guess.
// Kilo Code (7.11.3) is an OpenCode fork with the same 1.x tables and flags,
// renamed: `kilo`, ~/.local/share/kilo/kilo.db, KILO_DB, `kilo db`.

export type OpencodeEnv = Record<string, string | undefined>

export type OpencodeKind = 'opencode' | 'kilo'

/** packages/core/src/database/database.ts path(), release channel. */
export function opencodeDbPath(env: OpencodeEnv, home: string, kind: OpencodeKind = 'opencode'): string | null {
  const xdg = env.XDG_DATA_HOME?.trim()
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.isAbsolute(home) ? path.join(home, '.local/share') : null
  const override = env[kind === 'kilo' ? 'KILO_DB' : 'OPENCODE_DB']?.trim()
  if (override === ':memory:') return null
  if (override && path.isAbsolute(override)) return override
  return base && path.join(base, kind, override || `${kind}.db`)
}

/** `-s/--session <id>` and `-c/--continue` (packages/opencode/src/cli/cmd/tui.ts). */
export function opencodeArgs(argv: string[]): { session: string | null, continue: boolean } {
  let session: string | null = null
  let cont = false
  for (let i = 1; i < argv.length && argv[i] !== '--'; i++) {
    const arg = argv[i]!
    const id = arg === '-s' || arg === '--session' ? argv[i + 1] : arg.startsWith('--session=') ? arg.slice(10) : undefined
    if (id !== undefined) session = id && /^ses_[A-Za-z0-9]+$/.test(id) ? id : null
    else if (arg === '-c' || arg === '--continue') cont = true
  }
  return { session, continue: cont }
}

// The TUI's terminal title (packages/tui/src/app.tsx): `OC | <title>`, cut
// past 40 characters to 37 plus "…", or `OpenCode` on the home screen and
// while the session keeps its default title. A string: the shown title; '':
// untitled or home; undefined: not an OpenCode title (turned off, or unknown).
// Kilo's (packages/opencode/src/kilocode/cli/cmd/tui/terminal-title.ts): `Kilo CLI`
// or `Kilo CLI | <title>`, cut past 40 to 37 plus "...", after a status icon
// when title_icon is set; a cut one reads as OpenCode's cut (a title of exactly
// 40 ending in "..." then matches none: no session, never a wrong one).
export function opencodeScreenTitle(title: string | null | undefined): string | undefined {
  if (title == null) return undefined
  if (title === 'OpenCode') return ''
  const kilo = /^(?:(?:[◔⚠✓]|💭|🔶|✅) )?Kilo CLI(?: \| (.+))?$/u.exec(title)
  if (kilo) return !kilo[1] ? '' : kilo[1].length === 40 && kilo[1].endsWith('...') ? kilo[1].slice(0, 37) + '…' : kilo[1]
  return title.startsWith('OC | ') && title.length > 5 ? title.slice(5) : undefined
}
const DEFAULT_TITLE = /^(New session - |Child session - )\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
// 2.x leaves an untitled session's title NULL.
const shownTitle = (title: string | null) => !title || DEFAULT_TITLE.test(title) ? '' : title.length > 40 ? title.slice(0, 37) + '…' : title

export interface OpencodeSessionRow { id: string, title: string | null, time_created: number, time_updated: number }
export type OpencodeSelect = (sql: string, params: (string | number)[]) => Promise<OpencodeSessionRow[]>

export interface OpencodeTerminal {
  argv?: string[]
  // argv as launched (not cut by the process table).
  argvExact?: boolean
  cwd?: string | null
  // Upper bound on process birth (ms).
  startedAt?: number
  // The pane's terminal title.
  title?: string | null
}

// The session row is created on the first message, seconds after the start;
// the slack absorbs the clock tick added to the birth upper bound.
const SLACK_MS = 2000
const COLUMNS = 'id, title, time_created, time_updated'
const ROOTS = `FROM session WHERE parent_id IS NULL AND time_archived IS NULL AND directory = ?`
// More matching rows than this: the set cannot be checked whole, so no session.
const MAX_ROWS = 200

// A SQL filter that keeps every row whose shown title can be `shown` (a
// superset: LIKE ignores ASCII case); fits() then decides exactly.
function titleFilter(shown: string | undefined): [string, string[]] {
  const like = (s: string) => s.replace(/[\\%_]/g, c => '\\' + c)
  if (shown === undefined) return ['', []]
  if (shown === '') return [` AND (title IS NULL OR title LIKE 'New session - %' OR title LIKE 'Child session - %')`, []]
  // A cut title: its first 37 UTF-16 units, without a half surrogate pair.
  const prefix = shown.length === 38 && shown.endsWith('…') ? shown.slice(0, 37).replace(/[\uD800-\uDBFF]$/, '') : null
  return prefix === null ? [' AND title = ?', [shown]] : [` AND (title = ? OR title LIKE ? ESCAPE '\\')`, [shown, like(prefix) + '%']]
}

export async function opencodeSession(term: OpencodeTerminal, select: OpencodeSelect): Promise<string | null> {
  const cwd = term.cwd
  if (!cwd || !path.isAbsolute(cwd)) return null
  const shown = opencodeScreenTitle(term.title)
  const fits = (r: OpencodeSessionRow) => shown === undefined || shownTitle(r.title) === shown
  const args = term.argvExact === true ? opencodeArgs(term.argv || []) : { session: null, continue: false }
  const [byTitle, titleParams] = titleFilter(shown)
  // The one row that fits among every candidate, or null.
  const only = async (where: string, params: (string | number)[]) => {
    const rows = await select(`SELECT ${COLUMNS} ${ROOTS}${where}${byTitle} LIMIT ${MAX_ROWS + 1}`, [cwd, ...params, ...titleParams])
    const hits = rows.length > MAX_ROWS ? [] : rows.filter(fits)
    return hits.length === 1 ? hits[0]!.id : null
  }

  let pinned: OpencodeSessionRow | undefined
  if (args.session) pinned = (await select(`SELECT ${COLUMNS} FROM session WHERE id = ? AND parent_id IS NULL`, [args.session]))[0]
  else if (args.continue) pinned = (await select(`SELECT ${COLUMNS} ${ROOTS} ORDER BY time_updated DESC LIMIT 1`, [cwd]))[0]
  if (pinned && fits(pinned)) return pinned.id

  // `-c` with nothing to continue starts a new session, as a plain launch does.
  if (!pinned && !args.session && Number.isFinite(term.startedAt)) {
    const id = await only(' AND time_created >= ?', [term.startedAt! - SLACK_MS])
    if (id) return id
  }
  // Switched in place (/new, /sessions): only a shown title can follow it.
  return shown ? await only('', []) : null
}

/**
 * Local read-only queries on opencode.db: in place while OpenCode holds the
 * `-wal` and `-shm` sidecars, otherwise with `immutable=1` (never a copy:
 * the file holds every session the user ever had). No database: no rows.
 */
export function localOpencodeQuery(db: string, sqlite?: DatabaseSyncCtor | null) {
  return async <T = Record<string, unknown>>(sql: string, params: (string | number)[]): Promise<T[]> => {
    if (sqlite === null) throw Object.assign(new Error('node:sqlite is not available'), { code: SQLITE_UNSUPPORTED })
    const Db = sqlite ?? await databaseSyncCtor()
    const live = () => existsSync(`${db}-wal`) && existsSync(`${db}-shm`)
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!existsSync(db)) return []
      const held = live()
      const conn = new Db(held ? db : `${pathToFileURL(db).href}?mode=ro&immutable=1`, { readOnly: true })
      let rows: T[]
      try { rows = conn.prepare(sql).all(...params) as T[] } finally { conn.close() }
      // An OpenCode started during an immutable read may have changed pages under it.
      if (held || !live()) return rows
    }
    throw new Error('OpenCode database moved during the read')
  }
}

// `opencode db` binds no parameters: each `?` outside a quoted literal takes
// the next value as a SQL literal.
export function inlineSql(sql: string, params: (string | number)[]): string {
  let i = 0
  let quoted = false
  let out = ''
  for (const c of sql) {
    if (c === "'") quoted = !quoted
    if (c !== '?' || quoted) { out += c; continue }
    const v = params[i++]
    if (typeof v === 'number' && Number.isFinite(v)) out += String(v)
    else if (typeof v === 'string' && !v.includes('\0')) out += `'${v.replace(/'/g, "''")}'`
    else throw new Error('Unbindable SQL value')
  }
  if (i !== params.length) throw new Error('SQL parameter count mismatch')
  return out
}

// Remote reads run OpenCode's own binary over the machine's shell, so the
// machine needs no sqlite3: the pane's executable when /proc names it, else
// the one on PATH ($5: opencode or kilo) or in ~/.opencode/bin. `opencode db` opens the database as
// every OpenCode start does (migrations, a passive WAL checkpoint). OpenCode
// 2.x has no `opencode db` (it reads `db` as a folder and refuses --format):
// there the machine's python3 reads the database ($3) read-only, as
// localOpencodeQuery does (in place while OpenCode holds its sidecars, else
// immutable, again if an OpenCode started during an immutable read).
const REMOTE_PY = `import json, os, sqlite3, sys, urllib.parse
db, sql = sys.argv[1], sys.argv[2]
live = lambda: os.path.exists(db + '-wal') and os.path.exists(db + '-shm')
for attempt in range(2):
    if not os.path.isfile(db):
        print('[]'); sys.exit(0)
    held = live()
    conn = sqlite3.connect('file:' + urllib.parse.quote(db) + ('?mode=ro' if held else '?mode=ro&immutable=1'), uri=True)
    conn.row_factory = sqlite3.Row
    try: rows = [dict(r) for r in conn.execute(sql)]
    finally: conn.close()
    if held or not live():
        print(json.dumps(rows)); sys.exit(0)
sys.exit('OpenCode database moved during the read')`
const REMOTE_SH = `oc=$(readlink "/proc/$1/exe" 2>/dev/null)
[ -n "$oc" ] && [ -x "$oc" ] || oc=$(command -v "$5" 2>/dev/null) || oc="$HOME/.$5/bin/$5"
[ -x "$oc" ] || { echo '{"missing":true}'; exit 0; }
t=$(mktemp -d) || exit 1
trap 'rm -rf "$t"' EXIT
OPENCODE_DISABLE_AUTOUPDATE=1 KILO_DISABLE_AUTOUPDATE=1 "$oc" db "$2" --format json </dev/null >"$t/out" 2>"$t/err" && { cat "$t/out"; exit 0; }
grep -q 'Unrecognized flag: --format' "$t/err" || { cat "$t/err" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo '{"missing":true}'; exit 0; }
python3 -I -c "$4" "$3" "$2" </dev/null`

/** Remote queries through `opencode db`, else (2.x) python3; neither: SQLITE_UNSUPPORTED. Each reply stays under READ_CHUNK. */
export function remoteOpencodeQuery(fs: MachineFs, db: string, pid?: number, kind: OpencodeKind = 'opencode') {
  return async <T = Record<string, unknown>>(sql: string, params: (string | number)[]): Promise<T[]> => {
    const unsupported = () => Object.assign(new Error('opencode is not available'), { code: SQLITE_UNSUPPORTED })
    if (!fs.run) throw unsupported()
    const out = await fs.run(REMOTE_SH, [pid && Number.isSafeInteger(pid) && pid > 0 ? String(pid) : '', inlineSql(sql, params), db, REMOTE_PY, kind], { timeoutMs: 20000, maxBytes: READ_CHUNK })
    const r = JSON.parse(out.toString('utf8')) as unknown
    if ((r as { missing?: unknown } | null)?.missing === true) throw unsupported()
    if (!Array.isArray(r)) throw new Error('Unexpected OpenCode reply')
    return r as T[]
  }
}

export const opencodeQuery = (fs: MachineFs, db: string, pid?: number, sqlite?: DatabaseSyncCtor | null, kind?: OpencodeKind) =>
  fs === localFs ? localOpencodeQuery(db, sqlite) : remoteOpencodeQuery(fs, db, pid, kind)

// OpenCode 2.x keeps sessions in `session_v2`, their messages in
// `session_message` and, since 2.4.6, their parts in `session_part`; 1.x in
// `session`, `message` and `part`. A database upgraded from 1.x may hold both.
export async function opencodeTables(query: ReturnType<typeof opencodeQuery>): Promise<Set<string>> {
  const rows = await query<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('session', 'message', 'part', 'session_v2', 'session_message', 'session_part')`, [])
  return new Set(rows.map(r => r.name))
}

// Every query of opencodeSession reads `session`: with 2.x tables, a `session`
// CTE over both stores (a session in `session_v2` read from there).
const SESSION_COLS = 'id, title, parent_id, time_archived, directory, time_created, time_updated'
function opencodeSessionsCte(tables: Set<string>): string {
  if (!tables.has('session_v2')) return ''
  const v1 = tables.has('session') ? ` UNION ALL SELECT ${SESSION_COLS} FROM main.session WHERE id NOT IN (SELECT id FROM session_v2)` : ''
  return `WITH session AS (SELECT ${SESSION_COLS} FROM session_v2${v1}) `
}

export const opencodeSelect = (fs: MachineFs, db: string, pid?: number, sqlite?: DatabaseSyncCtor | null, kind?: OpencodeKind): OpencodeSelect => {
  const query = opencodeQuery(fs, db, pid, sqlite, kind)
  let tables: Promise<Set<string>> | undefined
  return async (sql, params) => {
    const t = await (tables ??= opencodeTables(query))
    // Neither store (no database yet): no rows.
    return t.has('session') || t.has('session_v2') ? query<OpencodeSessionRow>(opencodeSessionsCte(t) + sql, params) : []
  }
}

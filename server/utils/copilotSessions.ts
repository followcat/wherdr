import path from 'node:path'
import type { MachineFs } from './fsx'
import { isMissing } from './transcriptReader'
import { copilotArgvIndex } from '../../shared/agentKind'

// GitHub Copilot CLI (`copilot`): pane → session, read-only. Each session is
// one folder, `<root>/session-state/<id>/`, holding `workspace.yaml` (its
// `cwd` and `created_at`, among others) and the event log `events.jsonl`,
// whose first record is `session.start` with `data.sessionId`,
// `data.startTime` and `data.context.cwd` (SDK session-events.d.ts). Copilot
// keeps an in-use lock per session, but its name and content are not
// documented, so the folder is picked from the launch arguments, the session
// herdr was told about, the folder and the start time. Every rule returns
// null on empty, ambiguous or unknown input: never a guess.

export type CopilotEnv = Record<string, string | undefined>

/** `$COPILOT_HOME` replaces `~/.copilot` whole (CLI config directory reference). */
export function copilotRoot(env: CopilotEnv, home: string): string | null {
  const base = env.COPILOT_HOME || path.posix.join(home, '.copilot')
  return path.posix.isAbsolute(base) ? base : null
}

export { copilotArgvIndex }

// `--session-id <id>`, `--resume[=<id or unique prefix>]` (a bare one opens a
// picker) and `--continue` (the most recent session of the folder).
export type CopilotPin = { session: string } | { resume: string } | { picked: true } | { latest: true } | null
const SESSION_ID = /^[A-Za-z0-9_-]+$/
export function copilotArgs(argv: readonly string[]): CopilotPin | undefined {
  const at = copilotArgvIndex(argv)
  if (at < 0) return undefined
  let pin: CopilotPin | undefined
  for (let i = at + 1; i < argv.length && argv[i] !== '--'; i++) {
    const arg = argv[i]!
    const eq = arg.indexOf('=')
    const flag = eq > 0 && arg.startsWith('--') ? arg.slice(0, eq) : arg
    if (flag === '--continue') { pin = { latest: true }; continue }
    if (flag !== '--session-id' && flag !== '--resume') continue
    let value = flag !== arg ? arg.slice(eq + 1) : argv[i + 1]
    if (flag === arg && value !== undefined && !value.startsWith('-')) i++
    else if (flag === arg) value = undefined
    value = value?.trim()
    if (flag === '--resume' && !value) pin = { picked: true }
    else if (!value || !SESSION_ID.test(value)) pin = null
    else pin = flag === '--session-id' ? { session: value } : { resume: value }
  }
  return pin
}

export interface CopilotTerminal {
  argv?: string[]
  // argv as launched (not cut by the process table).
  argvExact?: boolean
  cwd?: string | null
  // Upper bound on process birth (ms).
  startedAt?: number
  // The session id the pane reported to herdr, if any.
  reported?: string | null
}

// The birth bound is rounded up to a clock tick.
const SLACK_MS = 2000
// A session created this long after the terminal started is not its first
// one: the native binary starts, then creates its session before the prompt.
const NEAR_MS = 15_000
// More folders than this to open: the set cannot be checked whole, so no session.
const MAX_READS = 200
const HEAD_BYTES = 16 * 1024

const missingAs = <T>(value: T) => (e: unknown) => { if (isMissing(e)) return value; throw e }

// Top-level `key: value` scalars of workspace.yaml (plain, single or double quoted).
export function workspaceFields(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z_][\w-]*):[ \t]+(.+?)[ \t]*$/.exec(line)
    if (!m) continue
    let v = m[2]!
    if (v.startsWith('"')) { try { v = JSON.parse(v) } catch { continue } }
    else if (v.startsWith('\'')) { if (!v.endsWith('\'') || v.length < 2) continue; v = v.slice(1, -1).replace(/''/g, '\'') }
    else if (/^[|>&*!]/.test(v)) continue
    else v = v.replace(/[ \t]+#.*$/, '')
    out[m[1]!] = v
  }
  return out
}

interface Session { id: string, dir: string, cwd: string | null, startMs: number }

/** A session folder's id, folder and start, from workspace.yaml, else the log's `session.start`. */
async function readSession(fs: MachineFs, dir: string): Promise<Session | null> {
  const id = path.posix.basename(dir)
  const ws = await fs.readFile(path.posix.join(dir, 'workspace.yaml')).then(workspaceFields, missingAs(null))
  let cwd = ws?.cwd || null
  let startMs = ws ? Date.parse(ws.created_at || '') : Number.NaN
  if (!cwd || !Number.isFinite(startMs)) {
    const buf = await fs.read(path.posix.join(dir, 'events.jsonl'), 0, HEAD_BYTES).catch(missingAs(null))
    const nl = buf ? buf.indexOf(10) : -1
    try {
      const head = nl > 0 ? JSON.parse(buf!.subarray(0, nl).toString('utf8')) : null
      if (head?.type === 'session.start' && head.data?.sessionId === id) {
        cwd ||= typeof head.data.context?.cwd === 'string' ? head.data.context.cwd : null
        if (!Number.isFinite(startMs)) startMs = Date.parse(head.data.startTime)
      }
    } catch { /* not a session log */ }
  }
  cwd = cwd && path.posix.isAbsolute(cwd) ? path.posix.resolve(cwd) : null
  return Number.isFinite(startMs) ? { id, dir, cwd, startMs } : null
}

const logOf = (dir: string) => path.posix.join(dir, 'events.jsonl')

/** The event log (`<root>/session-state/<id>/events.jsonl`) a Copilot terminal writes to, or null. */
export async function copilotSession(fs: MachineFs, root: string, term: CopilotTerminal): Promise<string | null> {
  const cwd = term.cwd && path.posix.isAbsolute(term.cwd) ? path.posix.resolve(term.cwd) : null
  const pin = term.argvExact === true ? copilotArgs(term.argv || []) : undefined
  if (pin === null) return null
  const states = path.posix.join(root, 'session-state')
  const names = (await fs.readdir(states).catch(missingAs([] as string[]))).filter(n => SESSION_ID.test(n))
  const isDir = async (name: string) => (await fs.statMany([path.posix.join(states, name)]))[0]?.isDir === true

  // A named session: the folder of that id, or the one that id begins. Else
  // the session the pane reported, over what --continue or the picker took up.
  const named = pin && ('session' in pin || 'resume' in pin) ? ('session' in pin ? pin.session : pin.resume) : null
  if (named) {
    const hits = names.includes(named) ? [named] : 'resume' in pin! ? names.filter(n => n.startsWith(named)) : []
    return hits.length === 1 && await isDir(hits[0]!) ? logOf(path.posix.join(states, hits[0]!)) : null
  }
  if (term.reported && SESSION_ID.test(term.reported) && names.includes(term.reported) && await isDir(term.reported))
    return logOf(path.posix.join(states, term.reported))

  if (!Number.isFinite(term.startedAt) || !cwd) return null
  const start = term.startedAt! - SLACK_MS
  // Folders touched since the terminal started: a session created then has
  // its workspace.yaml written, one resumed then has its log appended to.
  const dirs = names.map(n => path.posix.join(states, n))
  const marks = await fs.statMany(dirs.map(d => pin ? logOf(d) : path.posix.join(d, 'workspace.yaml')))
  const touched = dirs.filter((_, i) => marks[i]?.isFile && marks[i]!.mtimeMs >= start)
  if (touched.length > MAX_READS) return null
  const sessions: Session[] = []
  for (const dir of touched) {
    const s = await readSession(fs, dir)
    if (s) sessions.push(s)
  }
  // `--continue` resumes the folder's latest session; a bare `--resume` the
  // one picked, from any folder: either way one session older than the
  // terminal, written to since it started.
  const hits = pin
    ? sessions.filter(s => s.startMs < start && ('picked' in pin || s.cwd === cwd))
    : sessions.filter(s => s.cwd === cwd && s.startMs >= start && s.startMs <= term.startedAt! + NEAR_MS)
  return hits.length === 1 ? logOf(hits[0]!.dir) : null
}

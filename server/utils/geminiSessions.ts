import path from 'node:path'
import type { MachineFs } from './fsx'
import { isMissing } from './transcriptReader'

// Gemini CLI (google-gemini/gemini-cli): pane → session file, read-only.
// Each session is one JSONL file, `<root>/tmp/<slug>/chats/session-<UTC
// minute>-<first 8 of its id>.jsonl`, written from the TUI's start; its first
// line holds `{sessionId, startTime, kind}`. No file names the process that
// writes it, so the file is picked from the launch arguments, the folder and
// the start time. Every rule returns null on empty, ambiguous or unknown
// input: never a guess.

export type GeminiEnv = Record<string, string | undefined>

/** The runtime folder: packages/core/src/utils/paths.ts homedir() and config/storage.ts getGlobalRuntimeDir(). */
export function geminiRoot(env: GeminiEnv, home: string): string | null {
  const base = env.GEMINI_CLI_HOME || home
  if (!path.posix.isAbsolute(base)) return null
  return env.SANDBOX === 'sandbox-exec' ? path.posix.join(base, '.cache/.gemini') : path.posix.join(base, '.gemini')
}

// Gemini is a node script that relaunches itself with node flags of its own
// (`node --max-old-space-size=N …/bin/gemini <args>`, cli/src/utils/relaunch.ts),
// or one executable. The index of its `gemini` entry in argv, or -1.
const NODE = /^(?:node|nodejs)(?:\d+)?(?:\.exe)?$/
const GEMINI = new Set(['gemini', 'gemini.js'])
/** The index in argv of a node script named one of `names`, past node's flags, or -1. */
export function scriptArgvIndex(argv: readonly string[] | undefined, names: ReadonlySet<string>): number {
  const base = (s: string | undefined) => (s || '').split('/').pop() || ''
  if (!argv?.length) return -1
  if (names.has(base(argv[0]))) return 0
  if (!NODE.test(base(argv[0]))) return -1
  let i = 1
  while (i < argv.length && argv[i]!.startsWith('-')) i++
  return names.has(base(argv[i])) ? i : -1
}
export const geminiArgvIndex = (argv: readonly string[] | undefined) => scriptArgvIndex(argv, GEMINI)

// `--session-id <id>` and `-r/--resume [latest|<n>|<id>]` (cli/src/config/config.ts).
// A bare `--resume` means latest; `<n>` is a list index, not matched here.
export type GeminiPin = { session: string } | { resume: string } | { latest: true } | null
const SESSION_ID = /^[A-Za-z0-9_-]+$/
export const geminiArgs = (argv: readonly string[]) => sessionArgs(argv, geminiArgvIndex(argv))
/** The same two flags after argv[at] (Qwen Code has them too). */
export function sessionArgs(argv: readonly string[], at: number): GeminiPin | undefined {
  if (at < 0) return undefined
  let pin: GeminiPin | undefined
  for (let i = at + 1; i < argv.length && argv[i] !== '--'; i++) {
    const arg = argv[i]!
    const eq = arg.indexOf('=')
    const flag = eq > 0 && arg.startsWith('--') ? arg.slice(0, eq) : arg
    if (flag !== '--session-id' && flag !== '--resume' && flag !== '-r') continue
    let value = eq > 0 && flag !== arg ? arg.slice(eq + 1) : argv[i + 1]
    if (flag === arg && value !== undefined && !value.startsWith('-')) i++
    else if (flag === arg) value = ''
    value = (value || '').trim()
    if (flag === '--session-id') pin = SESSION_ID.test(value) ? { session: value } : null
    else if (value === '' || value === 'latest') pin = { latest: true }
    else pin = /^\d+$/.test(value) || !SESSION_ID.test(value) ? null : { resume: value }
  }
  return pin
}

export interface GeminiTerminal {
  argv?: string[]
  // argv as launched (not cut by the process table).
  argvExact?: boolean
  cwd?: string | null
  // Upper bound on process birth (ms).
  startedAt?: number
}

interface SessionFile { file: string, id: string, startMs: number, mtimeMs: number }

// The birth bound is rounded up to a clock tick, and the file is written
// within a second or two of the start.
const SLACK_MS = 2000
// More files than this to open: the set cannot be checked whole, so no session.
const MAX_FILES = 200
const HEAD_BYTES = 16 * 1024

const missingAs = <T>(value: T) => (e: unknown) => { if (isMissing(e)) return value; throw e }

/**
 * The project folder of `cwd` under `<root>/tmp` (core/src/config/projectRegistry.ts):
 * its entry in projects.json, unless that folder's `.project_root` names
 * another owner, else the one folder whose `.project_root` names it.
 */
export async function geminiSlug(fs: MachineFs, root: string, cwd: string): Promise<string | null> {
  const tmp = path.posix.join(root, 'tmp')
  const owner = (slug: string) => fs.readFile(path.posix.join(tmp, slug, '.project_root')).then(s => s.trim(), missingAs(null))
  const registry = await fs.readFile(path.posix.join(root, 'projects.json')).then(s => {
    try { return JSON.parse(s) as { projects?: Record<string, unknown> } } catch { return null }
  }, missingAs(null))
  const slug = registry?.projects?.[cwd]
  const valid = (s: unknown): s is string => typeof s === 'string' && /^[^/\\\0]+$/.test(s) && s !== '.' && s !== '..'
  if (valid(slug) && [null, cwd].includes(await owner(slug))) return slug
  const names = (await fs.readdir(tmp).catch(missingAs([] as string[]))).filter(valid)
  if (names.length > MAX_FILES) return null
  const owned = []
  for (const name of names) if (await owner(name) === cwd) owned.push(name)
  return owned.length === 1 ? owned[0]! : null
}

async function readHead(fs: MachineFs, file: string, mtimeMs: number): Promise<SessionFile | null> {
  const buf = await fs.read(file, 0, HEAD_BYTES).catch(missingAs(null))
  const nl = buf ? buf.indexOf(10) : -1
  if (nl < 0) return null
  try {
    const head = JSON.parse(buf!.subarray(0, nl).toString('utf8'))
    const startMs = Date.parse(head.startTime)
    if (typeof head.sessionId !== 'string' || !Number.isFinite(startMs) || (head.kind !== undefined && head.kind !== 'main')) return null
    return { file, id: head.sessionId, startMs, mtimeMs }
  } catch { return null }
}

/** The session file a Gemini terminal writes to, or null. */
export async function geminiSession(fs: MachineFs, root: string, term: GeminiTerminal): Promise<string | null> {
  const cwd = term.cwd
  if (!cwd || !path.posix.isAbsolute(cwd)) return null
  const pin = term.argvExact === true ? geminiArgs(term.argv || []) : undefined
  // `--resume <n>` or an invalid value: Gemini's own order is not matched.
  if (pin === null) return null
  const slug = await geminiSlug(fs, root, path.posix.resolve(cwd))
  if (!slug) return null
  const chats = path.posix.join(root, 'tmp', slug, 'chats')
  const names = (await fs.readdir(chats).catch(missingAs([] as string[]))).filter(n => n.startsWith('session-') && n.endsWith('.jsonl'))
  const stats = await fs.statMany(names.map(n => path.posix.join(chats, n)))
  const files = names.map((n, i) => ({ name: n, file: path.posix.join(chats, n), st: stats[i] })).filter(f => f.st?.isFile)
  const heads = async (list: typeof files) => {
    if (list.length > MAX_FILES) return null
    const out: SessionFile[] = []
    for (const f of list) {
      const h = await readHead(fs, f.file, f.st!.mtimeMs)
      if (h) out.push(h)
    }
    return out
  }
  const start = Number.isFinite(term.startedAt) ? term.startedAt! - SLACK_MS : null
  // The files written since the terminal started.
  const touched = start === null ? [] : await heads(files.filter(f => f.st!.mtimeMs >= start))
  if (!touched) return null

  let base: SessionFile | null = null
  if (pin && ('session' in pin || 'resume' in pin)) {
    const id = 'session' in pin ? pin.session : pin.resume
    const hits = (await heads(files.filter(f => f.name.endsWith(`-${id.slice(0, 8)}.jsonl`))))?.filter(h => h.id === id) || []
    if (hits.length !== 1) return null
    base = hits[0]!
  } else if (start === null) {
    return null
  } else if (pin) {
    // `--resume latest` took the newest older session at launch: the one older
    // session written since, or with none written, the newest one.
    const old = touched.filter(h => h.startMs < start)
    if (old.length > 1) return null
    if (old.length === 1) base = old[0]!
    else {
      const rest = files.filter(f => f.st!.mtimeMs < start).sort((a, b) => b.st!.mtimeMs - a.st!.mtimeMs)
      if (rest.length > 1 && rest[0]!.st!.mtimeMs === rest[1]!.st!.mtimeMs) return null
      base = rest[0] ? await readHead(fs, rest[0].file, rest[0].st!.mtimeMs) : null
      if (!base || base.startMs >= start) return null
    }
  }

  if (start === null) return base!.file
  // Files made since the terminal started: its own (at start, then one per
  // `/clear`) and those of Geminis started later in the folder. They are
  // followed only as one chain, each file left before the next one began.
  // No `/clear` comes within the start slack: a file born there is this
  // terminal's own, or another Gemini started with it. Two such files and no
  // pinned one cannot be told apart; with a pinned one the other is not ours.
  const early = (h: SessionFile) => h.startMs <= term.startedAt! + SLACK_MS
  const chain = touched.filter(h => h.startMs >= start && h.file !== base?.file && !(base && early(h))).sort((a, b) => a.startMs - b.startMs)
  if (!base && chain.filter(early).length > 1) return null
  if (base) chain.unshift(base)
  if (!chain.length) return null
  for (let i = 1; i < chain.length; i++) if (chain[i - 1]!.mtimeMs > chain[i]!.startMs + SLACK_MS) return null
  return chain.at(-1)!.file
}

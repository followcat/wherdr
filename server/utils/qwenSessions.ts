import path from 'node:path'
import type { MachineFs } from './fsx'
import { scriptArgvIndex, sessionArgs } from './geminiSessions'
import { isMissing } from './transcriptReader'

// Qwen Code (QwenLM/qwen-code 0.32): pane → session file, read-only. A
// session is `<root>/projects/<cwd, each non-alphanumeric as ->/chats/<id>.jsonl`
// (core/src/config/storage.ts getProjectDir). The process names its session
// in two files it rewrites on `/clear` and `/resume`: `<root>/sessions/<pid>.json`
// (`{pid, sessionId, cwd, projectRoot, startedAt ms}`, services/session-registry.ts)
// and `<id>.runtime.json` beside the chat (`{pid, session_id, started_at s}`,
// utils/runtimeStatus.ts, never deleted when the process ends). Failing both,
// `--session-id <id>` or `-r <id>` names it. Every rule returns null on
// empty, ambiguous or unknown input: never a guess.

/** The folder of both files (QWEN_HOME; QWEN_RUNTIME_DIR is not read from the process yet). */
export function qwenRoot(env: Record<string, string | undefined>, home: string): string | null {
  const base = env.QWEN_HOME || path.posix.join(home, '.qwen')
  return path.posix.isAbsolute(base) ? base : null
}

// `qwen` is a node script (`node …/bin/qwen`), or the package's entry run by hand.
const QWEN = new Set(['qwen', 'cli-entry.js'])
export const qwenArgvIndex = (argv: readonly string[] | undefined) => scriptArgvIndex(argv, QWEN)

export interface QwenTerminal {
  pid?: number
  argv?: string[]
  argvExact?: boolean
  cwd?: string | null
  // Upper bound on process birth (ms): an older claim by the same pid is another process's.
  startedAt?: number
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/
const SLACK_MS = 2000
const MAX_FILES = 200
const missingAs = <T>(value: T) => (e: unknown) => { if (isMissing(e)) return value; throw e }
const readJson = (fs: MachineFs, file: string) => fs.readFile(file).then(s => {
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v as Record<string, unknown> : null } catch { return null }
}, missingAs(null))

export const qwenChats = (root: string, cwd: string) => path.posix.join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'chats')

/** The session file a Qwen terminal writes to (it may not exist before the first message), or null. */
export async function qwenSession(fs: MachineFs, root: string, term: QwenTerminal): Promise<string | null> {
  const cwd = term.cwd && path.posix.isAbsolute(term.cwd) ? path.posix.resolve(term.cwd) : null
  const pid = Number.isSafeInteger(term.pid) && term.pid! > 0 ? term.pid! : null
  const since = Number.isFinite(term.startedAt) ? term.startedAt! - SLACK_MS : -Infinity
  const file = (dir: string, id: unknown) => typeof id === 'string' && SESSION_ID.test(id) ? path.posix.join(dir, `${id}.jsonl`) : null
  if (pid) {
    const r = await readJson(fs, path.posix.join(root, 'sessions', `${pid}.json`))
    const anchor = r && (typeof r.projectRoot === 'string' && r.projectRoot ? r.projectRoot : r.cwd)
    if (r && r.pid === pid && typeof r.startedAt === 'number' && r.startedAt >= since && typeof anchor === 'string' && path.posix.isAbsolute(anchor)) {
      return file(qwenChats(root, anchor), r.sessionId)
    }
  }
  if (!cwd) return null
  const chats = qwenChats(root, cwd)
  if (pid) {
    const names = (await fs.readdir(chats).catch(missingAs([] as string[]))).filter(n => n.endsWith('.runtime.json'))
    const stats = await fs.statMany(names.map(n => path.posix.join(chats, n)))
    const recent = names.filter((_, i) => stats[i]?.isFile && stats[i]!.mtimeMs >= since)
    if (recent.length > MAX_FILES) return null
    // The newest claim by this pid: a live process's is newer than a dead one's.
    let best: { id: unknown, at: number } | null = null
    for (const n of recent) {
      const r = await readJson(fs, path.posix.join(chats, n))
      const at = typeof r?.started_at === 'number' ? r.started_at * 1000 : NaN
      if (r?.pid === pid && at >= since && (!best || at > best.at)) best = { id: r.session_id, at }
    }
    if (best) return file(chats, best.id)
  }
  const pin = term.argvExact === true ? sessionArgs(term.argv || [], qwenArgvIndex(term.argv)) : undefined
  return pin && !('latest' in pin) ? file(chats, 'session' in pin ? pin.session : pin.resume) : null
}

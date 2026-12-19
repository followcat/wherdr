// Pi session locator and incremental tree transcript reader (.jsonl files only;
// never reads models.json, auth.json, settings.json, prompts/, blobs/, or secrets).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { ChatItem, ChatResponse, ConversationHit, ModelInfo } from '../../shared/types'
import { excerpt, matchAt } from '../../shared/searchText'
import { SEARCH_DEADLINE_MS } from './conversationSearch'
import { type MachineFs, localFs } from './fsx'
import { parseEnviron } from './hermesSessions'
import { machinePath } from './machinePath'
import { lastModel } from './models'
import type { PendingCall } from './promptDetail'
import { type PageOptions, type PageStep, hash12, pageSteps } from './stepPages'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
export const MAX_PI_FILES = 64, MAX_PI_SESSION_BYTES = 24 * 1024 * 1024
const PI_MISS_MS = 1000, PI_LOC_MS = 8000, PI_STALE_SLACK = 2000, CHUNK_BYTES = 4 * 1024 * 1024, MAX_PENDING_BODY = 20000
const PI_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/, LEAF_SUFFIX_RE = /\/\d+\.[0-9a-f]{12}~r(\d+)~l([A-Za-z0-9_-]*)(?=[~#]|$)/, VAL_FLAG_RE = /^--?(?:provider|model|api-key|system-prompt|append-system-prompt|name|n|fork|models|tools|t|exclude-tools|xt|thinking|mode|export|extension|e|skill|prompt-template|theme|use-theme)$/
const FLAG_FIELD: Record<string, 'agentDir' | 'sessionDir' | 'session' | 'sessionId'> = { '--agent-dir': 'agentDir', '--session-dir': 'sessionDir', '--session': 'session', '--session-id': 'sessionId' }
const ENV_KEYS = new Set(['PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR']), TURN_START = new Set(['user', 'bash', 'system', 'notice', 'job'])

export interface PiPane { id: string, agent: string | null, cwd: string | null, agentSession?: string | null, bornAt?: number }
export interface PiLoc { file: string, session: string, guessed?: boolean }
export interface PiProcessEntry { pid?: number, name?: string, argv?: string[], command?: string, argvExact?: boolean }
export interface PiProcessInfo extends PiProcessEntry { foreground?: PiProcessEntry | null, foreground_processes?: PiProcessEntry[] }
export interface PiLocateSource { proc?: PiProcessInfo | null, pid?: number, argv?: string[], foreground?: PiProcessEntry | null }
export interface PiCliArgs { noSession: boolean, continues: boolean, agentDir?: string, sessionDir?: string, session?: string, sessionId?: string }
export interface PiEnv { PI_CODING_AGENT_DIR?: string, PI_CODING_AGENT_SESSION_DIR?: string }
export type PiLines = string[] & { refs?: string[] }
export type PiParser = (lines: PiLines, home: string, sessionCwd: string) => ChatItem[]
type HerdrRpc = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>
export interface LocatePiDeps extends PiLocateSource { fs: MachineFs, home: string, herdr?: HerdrRpc, usedFiles?: Set<string> }
export interface PiTranscriptsDeps { fs?: MachineFs, home: string, herdr?: HerdrRpc, parse: PiParser }
// Replace embedded newlines in values with spaces and split NUL records so only allowlisted pi vars leave the host.
export const PI_ENVIRON_SH = `case "$1" in ''|*[!0-9]*) exit 0 ;; esac
[ -r "/proc/$1/environ" ] || exit 0
head -c 262144 "/proc/$1/environ" 2>/dev/null | tr '\\n\\0' ' \\n' | grep -E '^PI_CODING_AGENT_(DIR|SESSION_DIR)=' || true`

const baseOf = (s: string) => s.split(/[/\\]/).pop() || '', isPiBin = (s: string) => /^(?:pi(?:\.js|-rpc)?)$/.test(baseOf(s))
const isPiArgv = (a: readonly string[] | undefined) => Boolean(a?.length && (isPiBin(a[0]!) || (/^(?:node(?:js)?|bun|tsx|npx)$/.test(baseOf(a[0]!)) && a[1] && isPiBin(a[1]))))
const hasFlags = (a: readonly string[] | undefined) => Boolean(a?.some(x => /^(?:--no-session|-c|--continue|-r|--resume|(?:--agent-dir|--session-dir|--session|--session-id)(?:=|$))/.test(x)))
const isJsonl = (f: string) => Boolean(f) && !f.includes('\0') && f.endsWith('.jsonl')
const isMissing = (e: unknown) => { const x = e as { code?: string, message?: string } | null; return Boolean(x && (x.code === 'ENOENT' || x.code === 'ENOTDIR' || (x.code === 'remote' && /no such file|not a directory|introuvable/i.test(x.message || '')))) }
const stripBlobs = (s: string) => (s.length > 50000 ? s.replace(/"data"\s*:\s*"[A-Za-z0-9+/=]{500,}"/g, '"data":""').replace(/"data:image\/[^"]{500,}"/g, '""') : s)

/** Validate a pi `--session-id` token (traversal-safe). */
export const isValidPiSessionId = (id: string | null | undefined): id is string => typeof id === 'string' && id.length > 0 && !id.includes('..') && PI_ID_RE.test(id)
/** Encode a working directory using pi's `--<cwd-slug>--` rule. */
export const piCwdSlug = (cwd: string) => `--${(String(cwd || '').replace(/[/\\]+$/, '') || '/').replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`

/** Parse newline- or NUL-delimited environ output into allowlisted pi directory vars. */
export function parsePiEnviron(raw: string): PiEnv {
  const parsed = parseEnviron(String(raw || '').split(/[\0\r\n]+/).filter(Boolean).join('\0')), out: PiEnv = {}
  for (const k of ENV_KEYS) if (parsed[k]) out[k as keyof PiEnv] = parsed[k]
  return out
}

/** Probe `/proc/<pid>/environ` on Linux hosts with strict on-host allowlist filtering. */
export async function probePiEnviron(fs: MachineFs, pid: number): Promise<PiEnv> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return {}
  const raw = fs.run ? (await fs.run(PI_ENVIRON_SH, [String(pid)], { timeoutMs: 4000, maxBytes: 8192 }).catch(() => null))?.toString('utf8') || ''
    : fs === localFs && process.platform === 'linux' ? await new Promise<string>(r => execFile('sh', ['-c', PI_ENVIRON_SH, 'sh', String(pid)], { timeout: 4000, maxBuffer: 8192 }, (_e, o) => r(String(o || '')))) : ''
  return parsePiEnviron(raw)
}

/** Parse session-relevant CLI flags from a pi argv vector, stopping at `--`. */
export function parsePiArgs(argv: readonly string[]): PiCliArgs {
  const res: PiCliArgs = { noSession: false, continues: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] ?? ''); if (arg === '--') break
    if (arg === '--no-session') res.noSession = true
    else if (arg === '-c' || arg === '--continue' || arg === '-r' || arg === '--resume') res.continues = true
    else if (arg.includes('=')) { const f = FLAG_FIELD[arg.slice(0, arg.indexOf('='))]; if (f) res[f] = arg.slice(arg.indexOf('=') + 1) }
    else if (FLAG_FIELD[arg]) res[FLAG_FIELD[arg]!] = i + 1 < argv.length ? String(argv[++i]) : ''
    else if (VAL_FLAG_RE.test(arg) && i + 1 < argv.length) i++
  }
  return res
}

type ShellWrap = { ok: true, argv: string[], inlineEnv: PiEnv } | { ok: false }
// Conservative sh -c parser: literal tokens only; fails closed on expansions or shell metacharacters.
function parseShellPiArgv(argv: readonly string[] | undefined): ShellWrap | null {
  if (!argv || argv.length < 3 || !/^(?:sh|bash|dash|ash|zsh|ksh|mksh)$/.test(baseOf(argv[0]!))) return null
  const ci = argv.findIndex((a, i) => i > 0 && /^-[A-Za-z]*c$/.test(a))
  if (ci < 0 || ci + 1 >= argv.length || argv.slice(1, ci).some(a => !a.startsWith('-') || a === '--')) return null
  let s = String(argv[ci + 1]).trim(); const toks: string[] = []
  while (s) {
    let tok = ''
    while (s && !/^\s/.test(s)) {
      const m = /^(?:'([^']*)'|"([^"\\$`]*(?:\\.[^"\\$`]*)*)"|([^\s'"\\;$`&|<>()]+))/.exec(s); if (!m) return { ok: false }
      tok += m[1] ?? (m[2] !== undefined ? m[2].replace(/\\([\\"$`])/g, '$1') : m[3]!); s = s.slice(m[0].length)
    }
    toks.push(tok); s = s.replace(/^\s+/, '')
  }
  let i = toks[0] === 'exec' ? 1 : 0; if (toks[i] === 'env' && toks[i + 1] && !toks[i + 1]!.startsWith('-')) i++
  const inlineEnv: PiEnv = {}
  for (let eq: RegExpExecArray | null; i < toks.length && (eq = /^([A-Za-z_]\w*)=(.*)$/.exec(toks[i]!)); i++) if (ENV_KEYS.has(eq[1]!) && eq[2]) inlineEnv[eq[1] as keyof PiEnv] = eq[2]
  if (toks[i] === 'exec') i++
  const cmd = toks.slice(i); return isPiArgv(cmd) ? { ok: true, argv: cmd, inlineEnv } : { ok: false }
}

/** Select effective pid and launch argv, ignoring child shell processes while failing closed on unparseable ancestor wrappers unless exact flagged pi argv is present. */
export function collectPiProc(info: PiProcessInfo | null | undefined): { pid: number | null, argv: string[], inlineEnv?: PiEnv, failClosed?: boolean } {
  if (!info) return { pid: null, argv: [] }
  const isPi = (e: { name?: string, argv?: readonly string[] }) => e.name === 'pi' || (e.name === 'MainThread' && !e.argv?.length) || isPiArgv(e.argv)
  const rootArgv = Array.isArray(info.argv) ? info.argv.map(String) : []
  const fgs = [...(info.foreground ? [info.foreground] : []), ...(info.foreground_processes || [])]
  const chain: Array<{ pid?: number, name?: string, argv?: readonly string[] }> = [...fgs, ...(rootArgv.length ? [{ pid: info.pid, argv: rootArgv }] : [])]
  let piIdx = -1; for (let i = 0; i < chain.length; i++) if (isPi(chain[i]!)) piIdx = i
  const piFg = fgs.find(isPi), fg = piFg || fgs.find(p => parseShellPiArgv(p.argv)?.ok) || fgs[0]
  const rawPid = piFg?.pid ?? (isPiArgv(rootArgv) ? info.pid : undefined) ?? fg?.pid ?? info.pid
  const pid = typeof rawPid === 'number' && Number.isSafeInteger(rawPid) && rawPid > 0 ? rawPid : null
  const wrap = (r: ShellWrap) => (r.ok ? { pid, argv: r.argv, ...(Object.keys(r.inlineEnv).length ? { inlineEnv: r.inlineEnv } : {}) } : { pid, argv: [] as string[], failClosed: true as const })
  const exactPi = (isPiArgv(rootArgv) && hasFlags(rootArgv) ? { argv: rootArgv } : undefined) ?? chain.find(p => isPiArgv(p.argv) && hasFlags(p.argv))
  let shellWrap: ShellWrap | null = null
  for (let i = chain.length - 1; i > piIdx; i--) { const r = parseShellPiArgv(chain[i]!.argv); if (r) { shellWrap = r; break } }
  if (shellWrap) return !shellWrap.ok && exactPi?.argv?.length ? { pid, argv: exactPi.argv.map(String) } : wrap(shellWrap)
  if (exactPi?.argv?.length) return { pid, argv: exactPi.argv.map(String) }
  if (isPiArgv(rootArgv) && rootArgv.length > 1) return { pid, argv: rootArgv }
  const richFg = fgs.find(p => isPi(p) && (hasFlags(p.argv) || (p.argv?.length ?? 0) > 1))
  const pick = richFg?.argv?.length ? richFg.argv : isPiArgv(rootArgv) ? rootArgv : fg?.argv?.length ? fg.argv : rootArgv
  return { pid, argv: pick.map(String) }
}

function resolvePath(raw: string, home: string, cwd: string | null): string | null {
  const p = machinePath(home), s = String(raw || '').trim(); if (!s || s.includes('\0')) return null
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return p.normalize(s === '~' ? home : p.join(home, s.slice(2).replace(/\\/g, '/')))
  return p.isAbsolute(s) ? p.normalize(s) : cwd ? p.resolve(cwd, s) : null
}
async function listJsonl(fs: MachineFs, dir: string, home: string) {
  const files = (await fs.readdir(dir).catch(e => { if (isMissing(e)) return []; throw e })).filter(n => n.endsWith('.jsonl')).sort().reverse()
  if (!files.length) return []
  const p = machinePath(home), paths = files.map(n => p.join(dir, n)), stats = await fs.statMany(paths)
  return files.flatMap((name, i) => (stats[i]?.isFile ? [{ name, file: paths[i]!, mtimeMs: stats[i]!.mtimeMs }] : []))
}
async function readHeaderId(fs: MachineFs, file: string): Promise<string | undefined> {
  if (!isJsonl(file)) return undefined
  const raw = await fs.read(file, 0, 65536).catch(e => { if (isMissing(e)) return null; throw e }); if (!raw) return undefined
  const buf = Buffer.from(raw), nl = buf.indexOf(0x0a), line = (nl < 0 ? buf : buf.subarray(0, nl)).toString('utf8').replace(/\r$/, '').trim(); if (!line) return undefined
  try { const d = JSON.parse(line) as Json; return d?.type === 'session' && typeof d.id === 'string' && d.id ? d.id : undefined } catch { return undefined }
}
async function matchDir(fs: MachineFs, dir: string, home: string, token: string, exactOnly: boolean) {
  const entries = await listJsonl(fs, dir, home), suffix = `_${token}.jsonl`, exact = `${token}.jsonl`
  const fast = exactOnly ? entries.find(e => e.name.endsWith(suffix) || e.name === exact) : undefined; if (fast) return { file: fast.file, id: token, mtimeMs: fast.mtimeMs }
  const hits: Array<{ file: string, id: string, mtimeMs: number, exact: boolean }> = []
  for (const e of entries) {
    const id = (await readHeaderId(fs, e.file)) || ''
    if (exactOnly) { if (id === token) return { file: e.file, id: token, mtimeMs: e.mtimeMs } }
    else if (e.name.endsWith(suffix) || e.name === exact || id === token) hits.push({ file: e.file, id: id || token, mtimeMs: e.mtimeMs, exact: true })
    else if (id.startsWith(token) || e.name.includes(`_${token}`)) hits.push({ file: e.file, id: id || token, mtimeMs: e.mtimeMs, exact: false })
  }
  return hits.sort((a, b) => Number(b.exact) - Number(a.exact) || b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file))[0] ?? null
}
/** Deterministically locate a pi pane's `.jsonl` transcript file or return `null`. */
export async function locatePiSession(deps: LocatePiDeps, pane: PiPane): Promise<PiLoc | null> {
  const { fs, home, herdr, usedFiles } = deps, p = machinePath(home), cwd = pane.cwd || null
  const norm = deps.proc !== undefined ? (deps.proc ? { argv: deps.argv, pid: deps.pid, foreground: deps.foreground, ...deps.proc } : null) : (deps.pid !== undefined || deps.argv !== undefined || deps.foreground !== undefined ? { pid: deps.pid, argv: deps.argv, foreground: deps.foreground } : undefined)
  const procInfo = norm !== undefined ? norm : (herdr ? ((await herdr('pane.process_info', { pane_id: pane.id }, 4000).catch(() => null))?.process_info as PiProcessInfo | undefined) ?? null : null)
  const { pid, argv, inlineEnv, failClosed } = collectPiProc(procInfo), args = parsePiArgs(argv)
  if (failClosed || args.noSession || (args.sessionId !== undefined && !isValidPiSessionId(args.sessionId)) || args.session === '' || args.agentDir === '' || args.sessionDir === '') return null
  const env: PiEnv = { ...(((!args.agentDir && !inlineEnv?.PI_CODING_AGENT_DIR) || (!args.sessionDir && !inlineEnv?.PI_CODING_AGENT_SESSION_DIR)) && pid ? await probePiEnviron(fs, pid) : {}), ...inlineEnv }
  const explicitAgentDir = args.agentDir ?? env.PI_CODING_AGENT_DIR
  const agentDir = explicitAgentDir !== undefined ? resolvePath(explicitAgentDir, home, cwd) : p.join(home, '.pi', 'agent')
  if (!agentDir) return null
  const explicitSessionDir = args.sessionDir ?? env.PI_CODING_AGENT_SESSION_DIR
  const sessionDir = explicitSessionDir !== undefined ? resolvePath(explicitSessionDir, home, cwd) : (cwd ? p.join(agentDir, 'sessions', piCwdSlug(cwd)) : null)
  if (explicitSessionDir !== undefined && !sessionDir) return null
  const existingJsonl = async (raw: string) => {
    const f = resolvePath(raw, home, cwd); if (!f || !isJsonl(f)) return null
    try {
      if (fs.lstat) {
        const ls = await fs.lstat(f)
        return ls.isFile && (!ls.isSymbolicLink || (Boolean(ls.target) && isJsonl(ls.target!))) ? f : null
      }
      return (await fs.stat(f)).isFile ? f : null
    } catch (e) { if (isMissing(e)) return null; throw e }
  }
  if (args.sessionId !== undefined) { const h = sessionDir ? await matchDir(fs, sessionDir, home, args.sessionId, true) : null; return h ? { file: h.file, session: args.sessionId, guessed: false } : null }
  if (args.session !== undefined) {
    const val = args.session.trim(); if (!val || val.includes('\0')) return null
    if (val.includes('/') || val.includes('\\') || val.endsWith('.jsonl')) { const f = (await existingJsonl(val)) || (sessionDir && !val.includes('/') && !val.includes('\\') && !val.includes('..') ? await existingJsonl(p.join(sessionDir, val)) : null); return f ? { file: f, session: (await readHeaderId(fs, f)) || p.basename(f, '.jsonl'), guessed: false } : null }
    if (!isValidPiSessionId(val)) return null
    let hit = sessionDir ? await matchDir(fs, sessionDir, home, val, false) : null
    if (!hit) for (const d of (await fs.readdir(p.join(agentDir, 'sessions')).catch(e => { if (isMissing(e)) return []; throw e })).filter(n => !n.startsWith('.')).sort().reverse()) { const full = p.join(agentDir, 'sessions', d), h = full === sessionDir ? null : await matchDir(fs, full, home, val, false); if (h && (!hit || ((h.id === val) !== (hit.id === val) ? h.id === val : h.mtimeMs !== hit.mtimeMs ? h.mtimeMs > hit.mtimeMs : h.file > hit.file))) hit = h }
    return hit ? { file: hit.file, session: hit.id, guessed: false } : null
  }
  if (pane.agentSession) {
    const s = String(pane.agentSession).trim()
    if (isJsonl(s)) { const f = await existingJsonl(s); return f ? { file: f, session: f, guessed: false } : null }
    if (sessionDir && isValidPiSessionId(s)) { const h = await matchDir(fs, sessionDir, home, s, true); if (h) return { file: h.file, session: s, guessed: false } }
  }
  if (!sessionDir) return null
  const cands = (await listJsonl(fs, sessionDir, home)).filter(e => (args.continues || !pane.bornAt || e.mtimeMs >= pane.bornAt - PI_STALE_SLACK) && !usedFiles?.has(e.file)).sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
  for (const c of cands) if (await existingJsonl(c.file)) return { file: c.file, session: c.file, guessed: true }
  return null
}

/** Extract unresolved pi `toolCall` prompts along an active-branch line list. */
export function pendingPiCalls(lines: readonly string[]): PendingCall[] {
  const calls = new Map<string, { name: string, args: Json, intent?: string }>()
  for (const line of lines) {
    if (!line?.includes('"type"')) continue; let d: Json; try { d = JSON.parse(line) } catch { continue }
    if (d.type === 'compaction' || d.type === 'branch_summary') { calls.clear(); continue }
    const m = d.type === 'message' && d.message; if (!m) continue
    if (m.role === 'user' || m.role === 'bashExecution' || (m.role === 'assistant' && (m.stopReason === 'error' || m.stopReason === 'aborted'))) calls.clear()
    else if (m.role === 'assistant' && Array.isArray(m.content)) { for (const p of m.content) if (p?.type === 'toolCall' && p.id) calls.set(String(p.id), { name: String(p.name || ''), args: p.arguments, intent: typeof p.intent === 'string' ? p.intent : undefined }) }
    else if (m.role === 'toolResult' && m.toolCallId) calls.delete(String(m.toolCallId))
  }
  return [...calls.entries()].map(([call, c]) => {
    const a = c.args && typeof c.args === 'object' ? c.args : {} as Json, raw = typeof a.command === 'string' ? a.command : typeof a.code === 'string' ? a.code : typeof a.path === 'string' ? a.path : Object.keys(a).length ? JSON.stringify(a, null, 2) : '', text = raw.replace(/\s+$/, '')
    return { call, detail: { tool: c.name || 'tool', ...(c.intent ? { description: c.intent } : {}), ...(text ? { command: text.slice(0, MAX_PENDING_BODY), ...(text.length > MAX_PENDING_BODY ? { truncated: true } : {}) } : {}) } }
  })
}

type PiNode = { id: string, parentId: string | null, off: number, len: number, role: string | null, line: string }
type BranchCache = { key: string, activeIds: Set<string>, leafId: string | null, lines: string[], steps: PageStep[], model: ModelInfo | null, gen: string }
type PiIndex = { file: string, ino?: number, mtimeMs: number, size: number, complete: boolean, indexedBytes: number, headDigest: string, headLen: number, rewriteEpoch: number, headerCwd: string, order: string[], nodes: Map<string, PiNode>, branch?: BranchCache }

function stepsOf(items: ChatItem[]): PageStep[] {
  const steps: PageStep[] = []; let cur: ChatItem[] = []
  for (const item of items) { if (cur.length && (TURN_START.has(item.role) || cur.at(-1)!.role === 'assistant')) { steps.push({ idx: steps.length, fp: hash12(JSON.stringify(cur)), items: cur }); cur = [] } cur.push(item) }
  if (cur.length) steps.push({ idx: steps.length, fp: hash12(JSON.stringify(cur)), items: cur })
  return steps
}

/** Create a bounded 64-file LRU reader and incremental tree indexer for pi transcripts. */
export function createPiTranscripts(deps: PiTranscriptsDeps) {
  const fs = deps.fs || localFs, home = deps.home, fileLru = new Map<string, PiIndex>(), locCache = new Map<string, { sig: string, loc: PiLoc, at: number }>(), missCache = new Map<string, { sig: string, at: number }>(), modelCache = new Map<string, ModelInfo | null>(), tokenCache = new Map<string, string>()
  const drop = (file: string) => { fileLru.delete(file); modelCache.delete(file); tokenCache.delete(file) }, forget = (paneId: string) => { locCache.delete(paneId); missCache.delete(paneId) }
  const headDigest = async (f: string, n: number) => (n > 0 ? createHash('sha1').update(Buffer.from(await fs.read(f, 0, n))).digest('hex').slice(0, 12) : '')
  const touch = (file: string, idx: PiIndex) => { if (fileLru.has(file)) fileLru.delete(file); else if (fileLru.size >= MAX_PI_FILES) drop(fileLru.keys().next().value!); fileLru.set(file, idx) }

  async function loadIndex(file: string): Promise<PiIndex> {
    if (!isJsonl(file)) throw Object.assign(new Error('invalid pi transcript path'), { code: 'ENOENT' })
    const st = await fs.stat(file); if (!st.isFile) throw Object.assign(new Error('not a regular file'), { code: 'ENOENT' })
    const limitSize = Math.min(st.size, MAX_PI_SESSION_BYTES), idx = fileLru.get(file)
    const inoChanged = Boolean(idx && idx.ino !== undefined && st.ino !== undefined && idx.ino !== st.ino), shrunk = Boolean(idx && (st.size < idx.size || limitSize < idx.indexedBytes))
    const sameSizeTouch = Boolean(idx && !inoChanged && !shrunk && st.size === idx.size && st.mtimeMs !== idx.mtimeMs)
    if (idx && !inoChanged && !shrunk && !sameSizeTouch && st.size === idx.size && idx.complete) { touch(file, idx); return idx }
    const headChanged = Boolean(idx && !inoChanged && !shrunk && idx.headLen > 0 && limitSize >= idx.headLen && await headDigest(file, idx.headLen) !== idx.headDigest)
    const reset = !idx || inoChanged || shrunk || headChanged || sameSizeTouch
    const target: PiIndex = reset
      ? { file, ino: st.ino, mtimeMs: 0, size: 0, complete: false, indexedBytes: 0, headDigest: '', headLen: 0, rewriteEpoch: idx ? idx.rewriteEpoch + (inoChanged || shrunk || headChanged ? 1 : 0) : 0, headerCwd: '', order: [], nodes: new Map() }
      : idx
    target.complete = false
    const beforeBytes = target.indexedBytes
    let cursor = target.indexedBytes, shortRead = false
    try {
      for (let carry = Buffer.alloc(0), carryStart = cursor; cursor < limitSize;) {
        const chunk = Buffer.from(await fs.read(file, cursor, Math.min(CHUNK_BYTES, limitSize - cursor))); if (!chunk.length) { shortRead = true; break }
        cursor += chunk.length; const endsFile = cursor >= limitSize, buf = carry.length ? Buffer.concat([carry, chunk]) : chunk, bufStart = carryStart; carry = Buffer.alloc(0)
        for (let pos = 0; pos < buf.length;) {
          const nl = buf.indexOf(0x0a, pos), end = nl >= 0 ? nl : endsFile ? buf.length : -1
          if (end < 0) { carry = Buffer.from(buf.subarray(pos)); carryStart = bufStart + pos; break }
          const rawEnd = end > pos && buf[end - 1] === 0x0d ? end - 1 : end, raw = buf.subarray(pos, rawEnd).toString('utf8')
          let d: Json = null; if (raw.trim()) try { d = JSON.parse(raw) } catch { /* skip malformed */ }
          if (nl < 0 && (!d || typeof d !== 'object' || Array.isArray(d))) break
          if (d && typeof d === 'object' && !Array.isArray(d)) {
            if (d.type === 'session' && typeof d.cwd === 'string') target.headerCwd = d.cwd.replace(/\/+$/, '')
            else if (typeof d.id === 'string' && d.id) { if (!target.nodes.has(d.id)) target.order.push(d.id); target.nodes.set(d.id, { id: d.id, parentId: typeof d.parentId === 'string' && d.parentId ? d.parentId : null, off: bufStart + pos, len: rawEnd - pos, role: d.type === 'message' && typeof d.message?.role === 'string' ? String(d.message.role) : null, line: stripBlobs(raw) }) }
          }
          pos = end + 1; target.indexedBytes = bufStart + Math.min(pos, buf.length)
        }
        if (!carry.length) carryStart = target.indexedBytes
      }
      if (!shortRead && cursor >= limitSize) {
        if (target.indexedBytes > 0 && !target.headDigest) { const len = Math.min(target.indexedBytes, 4096); target.headDigest = await headDigest(file, len); target.headLen = len }
        target.size = st.size; target.mtimeMs = st.mtimeMs; target.complete = true
      }
    } finally {
      if (target.indexedBytes !== beforeBytes) target.branch = undefined
    }
    if (!shortRead || !idx || !reset) touch(file, target)
    return target
  }
  async function buildBranch(loc: PiLoc): Promise<{ idx: PiIndex } & BranchCache> {
    const idx = await loadIndex(loc.file), leafId = idx.order.at(-1) ?? null, key = `${idx.rewriteEpoch}:${idx.indexedBytes}:${leafId ?? ''}`
    if (idx.branch?.key === key) return { idx, ...idx.branch }
    const active: PiNode[] = [], seen = new Set<string>()
    for (let cur = leafId; cur && !seen.has(cur);) { seen.add(cur); const n = idx.nodes.get(cur); if (!n) break; active.push(n); cur = n.parentId }
    active.reverse()
    const visible = active.filter(n => n.role !== 'system'), lines: PiLines = visible.map(n => n.line); lines.refs = visible.map(n => `${n.off}:${n.len}`)
    const steps = stepsOf(deps.parse(lines, home, idx.headerCwd)), model = lastModel(lines, 'pi')
    modelCache.set(loc.file, model)
    idx.branch = { key, activeIds: new Set(active.map(n => n.id)), leafId, lines, steps, model, gen: hash12(steps.map(s => s.fp).join('|')) }
    return { idx, ...idx.branch }
  }
  async function locate(pane: PiPane, fresh = false, opts: PiLocateSource & { usedFiles?: Set<string> } = {}): Promise<PiLoc | null> {
    const fgSig = [...(opts.foreground ? [opts.foreground] : []), ...(opts.proc?.foreground ? [opts.proc.foreground] : []), ...(opts.proc?.foreground_processes ?? [])].map(p => `${p.pid ?? ''}:${p.name ?? ''}:${(p.argv ?? []).join('\0')}`).join('\x02')
    const sig = `${pane.cwd ?? ''}|${pane.agentSession ?? ''}|${pane.bornAt ?? ''}|${opts.pid ?? opts.proc?.pid ?? ''}\x01${(opts.argv ?? opts.proc?.argv ?? []).join('\0')}\x01${fgSig}`
    if (!fresh) { const miss = missCache.get(pane.id); if (miss && miss.sig === sig && Date.now() - miss.at < PI_MISS_MS) return null; const cached = locCache.get(pane.id); if (cached && cached.sig === sig && Date.now() - cached.at < PI_LOC_MS) return cached.loc }
    const loc = await locatePiSession({ fs, home, herdr: deps.herdr, ...opts }, pane)
    if (loc) { missCache.delete(pane.id); locCache.set(pane.id, { sig, loc, at: Date.now() }) } else { locCache.delete(pane.id); missCache.set(pane.id, { sig, at: Date.now() }) }
    return loc
  }
  async function readTarget(t: PiLoc | PiPane, opts?: PiLocateSource) {
    const loc = 'file' in t ? t : await locate(t, false, opts); if (!loc) return { miss: true as const }
    try { return { loc, b: await buildBranch(loc) } } catch (e) { if (isMissing(e)) { drop(loc.file); if ('id' in t) forget(t.id); return { miss: true as const } } return { loc, err: e } }
  }
  async function chat(target: PiLoc | PiPane, opts: PageOptions & PiLocateSource & { limit?: number } = {}): Promise<ChatResponse> {
    const fileName = (f: string) => machinePath(home).basename(f)
    const r = await readTarget(target, opts); if ('miss' in r) return { available: false, reason: 'not_found' }
    if ('err' in r) { if (opts.before == null && opts.since && tokenCache.get(r.loc.file) === opts.since) return { available: true, file: fileName(r.loc.file), session: r.loc.session, token: opts.since, unchanged: true }; throw r.err }
    const { loc, b } = r, sent = opts.anchor ?? opts.since, lm = LEAF_SUFFIX_RE.exec(String(sent || '')), leafId = lm?.[2] ? Buffer.from(lm[2], 'base64url').toString('utf8') : null
    const switched = Boolean(lm && (Number(lm[1]) !== b.idx.rewriteEpoch || (leafId && !b.activeIds.has(leafId))))
    if (switched && opts.before != null) return { available: true, file: fileName(loc.file), older: true, items: [], start: 0, rewritten: true }
    const res = pageSteps(b.steps, { file: loc.file, size: b.idx.indexedBytes, gen: b.gen }, switched ? { ...opts, since: undefined, anchor: undefined, from: null } : opts, opts.limit)
    const file = fileName(loc.file)
    if (res.unchanged || opts.before != null) return res.unchanged ? { ...res, file, session: loc.session, ...(loc.guessed ? { guessed: true } : {}) } : { ...res, file }
    const token = res.token ? `${res.token}~r${b.idx.rewriteEpoch}~l${b.leafId ? Buffer.from(b.leafId).toString('base64url') : ''}` : res.token
    if (token) tokenCache.set(loc.file, token)
    return { ...res, file, ...(token ? { token } : {}), ...(switched ? { rewritten: true } : {}), session: loc.session, model: b.model, ...(loc.guessed ? { guessed: true } : {}) }
  }
  async function model(target: PiLoc | PiPane, opts?: PiLocateSource): Promise<ModelInfo | null> { const r = await readTarget(target, opts); if ('miss' in r) return null; if ('err' in r) { if (modelCache.has(r.loc.file)) return modelCache.get(r.loc.file)!; throw r.err } return r.b.model }
  async function pendingTool(target: PiLoc | PiPane, opts?: PiLocateSource): Promise<PendingCall[]> { const r = await readTarget(target, opts); if ('miss' in r) return []; if ('err' in r) throw r.err; return pendingPiCalls(r.b.lines) }
  async function search(target: PiLoc | PiPane, query: string, deadline = Date.now() + SEARCH_DEADLINE_MS, opts?: PiLocateSource): Promise<{ hits: Omit<ConversationHit, 'pane' | 'agent' | 'title'>[], limited: boolean, kind: string }> {
    if (Date.now() >= deadline) return { hits: [], limited: true, kind: 'pi' }
    const r = await readTarget(target, opts); if ('miss' in r) return { hits: [], limited: false, kind: 'pi' }; if ('err' in r) throw r.err
    const hits: Omit<ConversationHit, 'pane' | 'agent' | 'title'>[] = []
    for (let i = r.b.steps.length - 1; i >= 0; i--) {
      if (Date.now() >= deadline) return { hits, limited: true, kind: 'pi' }
      for (const item of r.b.steps[i]!.items) { if (item.role !== 'user' && item.role !== 'assistant') continue; const at = matchAt(item.text || '', query); if (at < 0) continue; hits.push({ role: item.role, text: item.text!.slice(0, 180), excerpt: excerpt(item.text!, at, 120, query), ts: item.ts ?? null, offset: r.b.steps[i]!.idx }); if (hits.length === 8) return { hits, limited: i > 0, kind: 'pi' } }
    }
    return { hits, limited: false, kind: 'pi' }
  }
  return { locate, chat, model, pendingTool, search, forget }
}

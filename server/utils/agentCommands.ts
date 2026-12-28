// The slash commands and skills an omp, Claude Code, OpenCode, pi, Gemini or Copilot terminal really has,
// asked of the agent itself (Gemini: read from its files): which skills it loaded (user and project folders, imported Claude folders,
// plugins), which commands, prompt templates, MCP prompts and built-ins it offers is only known
// to the agent that runs.
//  - omp: `omp --mode rpc` answers the `get_available_commands` request;
//  - Claude Code: `claude -p --input-format stream-json` answers the `initialize` control
//    request (the listing its SDK reads);
//  - OpenCode: `opencode serve` started for a moment answers `GET /command` (its commands, MCP
//    prompts and skills; a TUI without --port listens on nothing, so the running one cannot be asked);
//  - pi: `pi --mode rpc --no-session --no-extensions --no-mcp` answers the `get_commands` request;
//  - Gemini CLI has no listing to ask: its custom commands are TOML files (~/.gemini/commands and
//    the folder's .gemini/commands), printed by a shell loop and read here, never run;
//  - Copilot CLI: `copilot skill list --json` (every skill is a slash command, /<name>).
// None is a model call: no turn, no cost, no conversation file. All six run on the terminal's
// machine (machine.exec, so a remote machine answers for itself), in the terminal's folder
// (its project skills and commands count), with the PATH the machine's terminals have.
// What the agent keeps to its own screen (omp's /new, /resume, /settings…, Claude's /resume,
// /permissions, /help…, OpenCode's /models, /sessions, /undo…, pi's /tree, /reload…) is in no listing: a short hand-kept list (agentBuiltins.ts) follows
// the agent's own, which wins on a clash. Not covered: a project's file-based commands when
// the folder is gone.
import type { Pane } from '../../shared/types'
import type { SlashAgent, SlashCommand, SlashKind, SlashList } from '../../shared/slashCommands'
import { hasSlashList } from '../../shared/slashCommands'
import { USER_PATH_SETUP } from './agentAvailability'
import { coreShell, machineOfAddress, agentDescendants, processInfo } from './coreTranscripts'
import { collectPiProc, isPiArgv, parsePiArgs, parsePiEnviron, PI_ENVIRON_SH } from './piTranscripts'
import { withBuiltins } from './agentBuiltins'
import { parse as parseToml } from 'smol-toml'
import { HerdrError } from './herdr'
import type { ShellExec } from './fsx'

type Call = <T>(method: string, params: object, timeout: number) => Promise<T>
export interface AgentCommandsDeps {
  call: Call
  pane: (id: string) => Pane | undefined
  now?: () => number
}

type Agent = SlashAgent

// These agents start slowly on a cold machine (settings sync, extensions): well beyond the ~1 s of a warm one.
const TIMEOUT_MS = 25_000
const MAX_BYTES = 4 * 1024 * 1024
// A listing is kept this long per machine, agent and folder; a failure for less, so a missing
// install or a sleeping machine is tried again soon.
const OK_TTL_MS = 60_000
const DIR_TTL_MS = 15_000
const FAIL_TTL_MS = 10_000
const MAX_ENTRIES = 100
const MAX_DESC = 240

const REQUEST_ID = 'cmds'
const REQUEST: Record<Agent, string> = {
  omp: `{"id":"${REQUEST_ID}","type":"get_available_commands"}\n`,
  claude: `{"type":"control_request","request_id":"${REQUEST_ID}","request":{"subtype":"initialize"}}\n`,
  opencode: '',
  pi: `{"id":"${REQUEST_ID}","type":"get_commands"}\n`,
  gemini: '',
  copilot: '',
}

// The terminal's PATH (the one its agent was found on), mise's shims after it. The terminal's
// identity stays out: an agent's integration hooks would report this run as the terminal's
// session. $1 is the terminal's folder (the home folder when it is gone).
const HEAD = `${USER_PATH_SETUP}
PATH="$PATH:$HOME/.local/share/mise/shims"; export PATH
for v in $(env | cut -d= -f1 | grep -E '^(HERDR|HC)_[A-Za-z0-9_]*$'); do unset "$v"; done
unset CLAUDECODE
[ -n "$1" ] && cd "$1" 2>/dev/null || cd "$HOME" || exit 3
`
// Only the answer line is kept (the rest is the agent's startup chatter: tens of KB).
// Claude: no hooks of the user's settings (the integration of a terminal manager among them),
// no MCP servers, no self-update, no conversation kept.
// omp: --no-extensions keeps the user's hooks and extensions out (project and user command files,
// skills and rules still load). omp has no switch for its MCP servers, so those start and their
// prompts are listed: the one thing here that Claude's --strict-mcp-config does not match.
const SCRIPT: Record<Agent, string> = {
  omp: `${HEAD}command -v omp >/dev/null 2>&1 || exit 127
DISABLE_AUTOUPDATER=1 omp --mode rpc --no-session --no-extensions 2>/dev/null | grep -a '"type":"response"'`,
  claude: `${HEAD}command -v claude >/dev/null 2>&1 || exit 127
DISABLE_AUTOUPDATER=1 claude -p --input-format stream-json --output-format stream-json --verbose --no-session-persistence --settings '{"disableAllHooks":true}' --strict-mcp-config 2>/dev/null | grep -a '"type":"control_response"'`,
  opencode: `${HEAD}command -v opencode >/dev/null 2>&1 || exit 127
command -v curl >/dev/null 2>&1 || exit 4
pw=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \\n')
out=$(mktemp) || exit 3
OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_SERVER_PASSWORD="$pw" opencode serve --pure --port 0 </dev/null >"$out" 2>/dev/null &
pid=$!
url=; i=0
while [ $i -lt 200 ]; do
  # Alive read before its output: a server that printed its address, then exited, is still read.
  alive=1; kill -0 $pid 2>/dev/null || alive=
  url=$(grep -o 'http://[0-9.:]*' "$out" | head -n 1); [ -n "$url" ] && break
  [ -n "$alive" ] || break
  sleep 0.1; i=$((i+1))
done
[ -n "$url" ] && curl -s --max-time 15 -u "opencode:$pw" "$url/command"; echo
kill $pid 2>/dev/null; rm -f "$out"`,
  // Each file (under 64 KB, links followed as Gemini does) after a RS line naming its scope and
  // path; the folder's own only outside the home folder (Gemini skips it there). RS "end" closes.
  gemini: `${HEAD}command -v gemini >/dev/null 2>&1 || exit 127
home=$(cd "$HOME" && pwd -P)
for scope in user project; do
  if [ $scope = user ]; then d="$home/.gemini/commands"; else [ "$(pwd -P)" = "$home" ] && continue; d="$(pwd -P)/.gemini/commands"; fi
  [ -d "$d" ] || continue
  (cd "$d" && find -L . -type f -name '*.toml' -size -64k 2>/dev/null | LC_ALL=C sort | head -n 500) | while IFS= read -r f; do
    printf '\\036%s %s\\n' "$scope" "\${f#./}"; cat "$d/$f"; echo
  done
done
printf '\\036end\\n'`,
  // Its skills only (1.0.129): the project's, the user's, the plugins' and its own built-in ones.
  copilot: `${HEAD}command -v copilot >/dev/null 2>&1 || exit 127
COPILOT_AUTO_UPDATE=false COPILOT_TELEMETRY_DISABLED=true copilot skill list --json </dev/null 2>/dev/null`,
  // pi stays alive if its stdin stays open across machine.exec, so stop it once the "cmds" line arrives.
  pi: `${HEAD}command -v pi >/dev/null 2>&1 || exit 127
d=$(mktemp -d "\${TMPDIR:-/tmp}/pi-cmds.XXXXXX") || exit 1
fifo="$d/out"
mkfifo "$fifo" || { rm -rf "$d"; exit 1; }
pid=
cleanup() {
  rc=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [ -n "$pid" ]; then
    if kill -TERM "$pid" 2>/dev/null; then
      for delay in 0.01 0.04 0.05 0.1 0.1 0.1 0.1; do
        kill -0 "$pid" 2>/dev/null || break
        sleep "$delay" || break
      done
      kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null
    fi
    wait "$pid" 2>/dev/null || :
  fi
  rm -rf "$d"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
ad="$2"
case "$ad" in "~") ad="$HOME" ;; "~/"*) ad="$HOME/\${ad#??}" ;; esac
if [ -n "$ad" ]; then set -- --agent-dir "$ad"; else set --; fi
exec 3<&0
( export PI_OFFLINE=1 DISABLE_AUTOUPDATER=1; exec pi --mode rpc --no-session --no-extensions --no-mcp "$@" ) <&3 3<&- >"$fifo" 2>/dev/null &
pid=$!
exec 3<&-
grep -a -m 1 -E '"type":"response".*"id":"${REQUEST_ID}"|"id":"${REQUEST_ID}".*"type":"response"' <"$fifo"`,
}

const objects = (stdout: string): Record<string, unknown>[] => stdout.split('\n').flatMap((line) => {
  if (!line.startsWith('{')) return []
  try { return [JSON.parse(line) as Record<string, unknown>] } catch { return [] }
})
const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)
// What follows the "/": one word (a path starts with "/").
const validName = (v: unknown): v is string => typeof v === 'string' && /^[^\s/]+$/.test(v)
// One line of plain text: no markdown emphasis, bounded.
function text(v: unknown, max = MAX_DESC): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
  if (!s) return undefined
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}

function finish(list: SlashCommand[]): SlashCommand[] {
  const seen = new Set<string>()
  return list.filter(c => !seen.has(c.name) && Boolean(seen.add(c.name)))
}

function aliasesOf(v: unknown, name: string): string[] | undefined {
  const names = Array.isArray(v) ? v.filter(validName).filter(a => a !== name).slice(0, 8) : []
  return names.length ? names : undefined
}

// omp: `{"type":"response","command":"get_available_commands","data":{"commands":[{name,
// description,input:{hint},aliases,source}]}}`. pi: `get_commands` returns the same envelope with
// `source` in `"extension" | "prompt" | "skill"`. Skills are listed as "skill:<name>" (what is
// typed), MCP prompts / pi prompt templates as prompt entries.
function parseRpcCommands(stdout: string, includeMeta: boolean): SlashCommand[] | null {
  for (const m of objects(stdout)) {
    if (m.type !== 'response' || m.id !== REQUEST_ID) continue
    const list = asRecord(m.data)?.commands
    if (m.success !== true || !Array.isArray(list)) return null
    return finish(list.flatMap((entry): SlashCommand[] => {
      const c = asRecord(entry)
      if (!c || !validName(c.name)) return []
      const source = c.source
      const kind: SlashKind = source === 'skill' ? 'skill' : source === 'mcp_prompt' || source === 'prompt' ? 'prompt' : 'command'
      // Custom commands all say "arguments": nothing to learn from it.
      const hint = includeMeta ? text(asRecord(c.input)?.hint, 60) : undefined
      return [{ name: c.name, kind, aliases: includeMeta ? aliasesOf(c.aliases, c.name) : undefined, desc: text(c.description), hint: hint === 'arguments' ? undefined : hint }]
    }))
  }
  return null
}

export const parseOmpCommands = (stdout: string): SlashCommand[] | null => parseRpcCommands(stdout, true)
export const parsePiCommands = (stdout: string): SlashCommand[] | null => parseRpcCommands(stdout, false)

// A Claude description starts with the plugin ("(figma) …") or ends with where the command
// lives ("… (user)", "… (project)", "… (claude.ai sync)"): that is not what it does.
function claudeDescription(name: string, raw: string): string | undefined {
  const plugin = name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
  let d = raw
  if (plugin && d.startsWith(`(${plugin}) `)) d = d.slice(plugin.length + 3)
  return text(d.replace(/ \((?:user|project|local|managed|claude\.ai sync)\)$/, ''))
}

// Claude Code: `{"type":"control_response","response":{"subtype":"success","request_id":…,
// "response":{"commands":[{name,description,argumentHint,builtin,aliases}]}}}`. Skills and
// custom commands are one list there; the built-ins say so.
export function parseClaudeCommands(stdout: string): SlashCommand[] | null {
  for (const m of objects(stdout)) {
    const r = m.type === 'control_response' ? asRecord(m.response) : null
    if (!r || r.request_id !== REQUEST_ID) continue
    const list = asRecord(r.response)?.commands
    if (r.subtype !== 'success' || !Array.isArray(list)) return null
    return finish(list.flatMap((entry): SlashCommand[] => {
      const c = asRecord(entry)
      if (!c || !validName(c.name) || c.name.startsWith('_')) return []
      const raw = typeof c.description === 'string' ? c.description : ''
      // Commands of the agent's own machinery (a removed one, those only a managed session runs).
      if (raw.startsWith('(removed)') || /sessions only\)$/.test(raw)) return []
      return [{
        name: c.name, kind: c.builtin === true ? 'command' : 'skill', aliases: aliasesOf(c.aliases, c.name),
        desc: claudeDescription(c.name, raw), hint: text(c.argumentHint, 60),
      }]
    }))
  }
  return null
}

// OpenCode: `GET /command` answers `[{name,description,source:"command"|"mcp"|"skill",hints,
// template…}]`, one line. A hint of a template that takes all that is typed ("$ARGUMENTS") says
// nothing; positional ones ("$1", "$2") are shown.
export function parseOpencodeCommands(stdout: string): SlashCommand[] | null {
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('[')) continue
    let list: unknown
    try { list = JSON.parse(line) } catch { return null }
    if (!Array.isArray(list)) return null
    return finish(list.flatMap((entry): SlashCommand[] => {
      const c = asRecord(entry)
      if (!c || !validName(c.name)) return []
      const kind: SlashKind = c.source === 'skill' ? 'skill' : c.source === 'mcp' ? 'prompt' : 'command'
      const hints = Array.isArray(c.hints) ? c.hints.filter((h): h is string => typeof h === 'string' && h !== '$ARGUMENTS') : []
      return [{ name: c.name, kind, aliases: undefined, desc: text(c.description), hint: text(hints.join(' '), 60) }]
    }))
  }
  return null
}

// Gemini CLI 0.74.1's top-level built-ins (BuiltinCommandLoader), less those of a nightly or
// development build, of a setting off by default (voice) and of an IDE (ide: none outside one):
// a command file of one of these names does not take it (see parseGeminiCommands). upgrade is
// built in for a Google sign-in, the most common. A guess: agents, hooks, permissions and plan
// are built in only when their setting is on, and counted as built in.
const GEMINI_BUILTIN_NAMES = ['about', 'agents', 'auth', 'bug', 'bug-memory', 'chat', 'clear', 'commands', 'compress', 'copy', 'corgi',
  'docs', 'export-session', 'directory', 'editor', 'extensions', 'help', 'footer', 'shortcuts', 'hooks', 'rewind', 'init', 'mcp',
  'memory', 'model', 'permissions', 'plan', 'policies', 'privacy', 'quit', 'restore', 'resume', 'stats', 'theme', 'tools', 'skills',
  'settings', 'gemma', 'tasks', 'vim', 'setup-github', 'terminal-setup', 'upgrade']

// A command file as Gemini 0.74.1 accepts it (a TOML document with a string `prompt` and, if any,
// a string `description`), or null.
function geminiFile(body: string): { description?: string } | null {
  let d: Record<string, unknown>
  try { d = parseToml(body) } catch { return null }
  if (typeof d.prompt !== 'string' || (d.description !== undefined && typeof d.description !== 'string')) return null
  return d as { description?: string }
}

interface GeminiFile { name: string, scope: 'user' | 'workspace', desc?: string }

// Gemini 0.74.1's SlashCommandResolver: the built-ins come first and keep their names; a command
// file whose name is taken becomes "user.<name>" / "workspace.<name>" ("1", "2"… after it if that
// is taken too), and a command file that held the name is renamed the same way.
function resolveGemini(files: GeminiFile[]): GeminiFile[] {
  const BUILTIN = null
  const held = new Map<string, GeminiFile | typeof BUILTIN>(GEMINI_BUILTIN_NAMES.map(n => [n, BUILTIN]))
  const seen = new Set(GEMINI_BUILTIN_NAMES)
  const renamed = (f: GeminiFile) => {
    const base = `${f.scope}.${f.name}`
    let name = base
    for (let i = 1; held.has(name); i++) name = `${base}${i}`
    return name
  }
  for (const f of files) {
    // A file named like one renamed before ("user.clear") does not take its place.
    if (!seen.has(f.name) && !held.has(f.name)) {
      seen.add(f.name)
      held.set(f.name, f)
      continue
    }
    const name = renamed(f)
    // Only a file that kept its own name is renamed; one renamed already stays.
    const owner = seen.has(f.name) ? held.get(f.name) : null
    if (owner) {
      const to = renamed(owner)
      held.delete(f.name)
      held.set(to, { ...owner, name: to })
    }
    held.set(name, { ...f, name })
  }
  return [...held.values()].filter((f): f is GeminiFile => f !== BUILTIN)
}

// Gemini CLI 0.74.1: a file's path under its commands folder, without ".toml", is its name, folders
// joined by ":" ("git/commit.toml" is /git:commit), each part sanitized as Gemini does; the user's
// files come before the folder's. A file Gemini would refuse is skipped. Extensions' commands are
// not read (which extensions are active is Gemini's).
export function parseGeminiCommands(stdout: string): SlashCommand[] | null {
  const parts = stdout.split('\x1E')
  if (!parts.some(p => /^end\r?\n?$/.test(p))) return null
  const files: GeminiFile[] = []
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n')
    const head = /^(user|project) (.+)\.toml$/.exec(nl < 0 ? part : part.slice(0, nl))
    const file = head ? geminiFile(part.slice(nl + 1)) : null
    if (!head || !file) continue
    const name = head[2]!.split('/').map((s) => {
      const c = s.replace(/[^\w\-.]/g, '_')
      return c.length > 50 ? `${c.slice(0, 47)}...` : c
    }).join(':')
    const desc = text(file.description || `Custom command from ${head[2]!.split('/').pop()}.toml`)
    files.push({ name, scope: head[1] === 'user' ? 'user' : 'workspace', desc })
  }
  return finish(resolveGemini(files).map(f => ({ name: f.name, kind: 'command', aliases: undefined, desc: f.desc, hint: undefined })))
}

// Copilot CLI 1.0.129: `[{name,description,source,path,enabled}]`, pretty-printed; a turned-off skill is left out.
export function parseCopilotCommands(stdout: string): SlashCommand[] | null {
  let list: unknown
  try { list = JSON.parse(stdout.slice(stdout.indexOf('['))) } catch { return null }
  if (!Array.isArray(list)) return null
  return finish(list.flatMap((entry): SlashCommand[] => {
    const c = asRecord(entry)
    return c && validName(c.name) && c.enabled !== false ? [{ name: c.name, kind: 'skill', aliases: undefined, desc: text(c.description), hint: undefined }] : []
  }))
}

const PARSE: Record<Agent, (stdout: string) => SlashCommand[] | null> = { omp: parseOmpCommands, claude: parseClaudeCommands, opencode: parseOpencodeCommands, pi: parsePiCommands, gemini: parseGeminiCommands, copilot: parseCopilotCommands }

async function ask(exec: ShellExec, agent: Agent, cwd: string, agentDir = ''): Promise<SlashList> {
  const args = agent === 'pi' && agentDir ? [cwd, agentDir] : [cwd]
  const r = await exec(SCRIPT[agent], args, { input: Buffer.from(REQUEST[agent]), timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES })
  const commands = r.code === 127 ? null : PARSE[agent](r.stdout.toString('utf8'))
  if (commands) return { agent, commands: withBuiltins(agent, commands) }
  // 127: not on the machine's PATH; 255: the machine (or herdr-core) did not answer (see coreShell).
  return { agent, commands: [], error: r.code === 127 ? 'not_installed' : r.code === 255 ? 'unreachable' : 'unavailable' }
}

export interface AgentCommands {
  list: (paneId: string) => Promise<SlashList>
}

type CoreDetail = Parameters<typeof processInfo>[0] & { created_ms?: number }
const isPiProc = (e: { name?: string, argv?: readonly string[] }) => (e.argv?.length ? isPiArgv(e.argv) : e.name === 'pi')

export function createAgentCommands(deps: AgentCommandsDeps): AgentCommands {
  const now = deps.now ?? Date.now
  // Settled answers by machine, agent, folder (and pi agentDir when forwarded); `ttl` is
  // unbounded while one is being asked (a second request waits for it instead of starting the
  // agent again).
  const entries = new Map<string, { at: number, ttl: number, list: Promise<SlashList> }>()
  // Short per-pane cache of resolved pi agentDir so repeated "/" lookups skip terminal.get / ps.
  const paneDirs = new Map<string, { at: number, ttl: number, dir: Promise<string | null> }>()
  const procDirs = new Map<string, { at: number, dir: string }>()

  async function resolvePiAgentDir(shell: ShellExec, machine: string, address: string): Promise<string | null> {
    const d = await deps.call<CoreDetail>('terminal.get', { terminal: address }, 4000).catch(() => null)
    if (!d) return null
    const info = processInfo(d).process_info
    const procs = info.foreground_processes
    let proc = collectPiProc(info)
    if (!procs.some(isPiProc) && !isPiProc({ argv: proc.argv }) && !proc.inlineEnv?.PI_CODING_AGENT_DIR && typeof d.pid === 'number') {
      const psR = await shell('ps -e -o pid=,ppid=,args=', [], { timeoutMs: 4000, maxBytes: 131_072 }).catch(() => null)
      if (psR?.code !== 0) return null
      const ps = psR.stdout.toString('utf8')
      const desc = agentDescendants(ps, d.pid).filter(isPiProc)
      if (desc.length) {
        const fgPid = d.foreground && typeof d.foreground.pid === 'number' && d.foreground.pid !== d.pid ? d.foreground.pid : null
        const underFg = fgPid ? new Set(agentDescendants(ps, fgPid).map(p => p.pid)) : null
        const beforeFg = underFg ? desc.filter(p => underFg.has(p.pid)) : desc
        const afterFg = underFg ? desc.filter(p => !underFg.has(p.pid)) : []
        procs.splice(0, 0, ...beforeFg)
        if (afterFg.length) procs.splice(beforeFg.length + 1, 0, ...afterFg)
        proc = collectPiProc(info)
      }
    }
    if (proc.failClosed) return null
    const parsed = parsePiArgs(proc.argv)
    if (parsed.agentDir) return parsed.agentDir
    if (proc.inlineEnv?.PI_CODING_AGENT_DIR) return proc.inlineEnv.PI_CODING_AGENT_DIR
    if (!proc.pid) return ''
    const pKey = [machine, address, proc.pid, d.created_ms ?? ''].join('\0')
    const pHit = procDirs.get(pKey)
    if (pHit && now() - pHit.at < OK_TTL_MS) return pHit.dir
    const envR = await shell(PI_ENVIRON_SH, [String(proc.pid)], { timeoutMs: 4000, maxBytes: 8192 }).catch(() => null)
    if (envR?.code !== 0) return null
    const dir = parsePiEnviron(envR.stdout.toString('utf8')).PI_CODING_AGENT_DIR || ''
    procDirs.delete(pKey)
    procDirs.set(pKey, { at: now(), dir })
    if (procDirs.size > MAX_ENTRIES) procDirs.delete(procDirs.keys().next().value!)
    return dir
  }

  async function piAgentDir(shell: ShellExec, machine: string, address: string, bornAt?: number): Promise<string> {
    const key = [machine, address, bornAt ?? ''].join('\0')
    const hit = paneDirs.get(key)
    if (hit && now() - hit.at < hit.ttl) return (await hit.dir) ?? ''
    const asked = resolvePiAgentDir(shell, machine, address).catch(() => null)
    const entry = { at: now(), ttl: Infinity, dir: asked }
    void asked.then((dir) => {
      if (dir === null) {
        if (paneDirs.get(key) === entry) paneDirs.delete(key)
      } else {
        entry.at = now()
        entry.ttl = DIR_TTL_MS
      }
    })
    paneDirs.delete(key)
    paneDirs.set(key, entry)
    if (paneDirs.size > MAX_ENTRIES) paneDirs.delete(paneDirs.keys().next().value!)
    return (await entry.dir) ?? ''
  }

  async function list(paneId: string): Promise<SlashList> {
    const p = deps.pane(paneId)
    if (!p?.coreAddress) throw new HerdrError('bad_pane', 'Pane not found')
    if (!hasSlashList(p.agent)) return { agent: null, commands: [] }
    const agent = p.agent
    const machine = machineOfAddress(p.coreAddress)
    const cwd = p.cwd || ''
    // A local terminal (no machine in its address) runs on the machine of herdr-core itself.
    const shell = coreShell(deps.call, machine || null)
    const agentDir = agent === 'pi' ? await piAgentDir(shell, machine, p.coreAddress, p.bornAt) : ''
    const key = agent === 'pi' && agentDir ? [machine, agent, cwd, agentDir].join('\0') : [machine, agent, cwd].join('\0')
    const hit = entries.get(key)
    if (hit && now() - hit.at < hit.ttl) return hit.list
    const asked = ask(shell, agent, cwd, agentDir).catch((): SlashList => ({ agent, commands: [], error: 'unavailable' }))
    const entry = { at: now(), ttl: Infinity, list: asked }
    void entry.list.then((l) => { entry.at = now(); entry.ttl = l.error ? FAIL_TTL_MS : OK_TTL_MS })
    entries.delete(key)
    entries.set(key, entry)
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!)
    return entry.list
  }
  return { list }
}

// New terminal / agent, folders and machines on herdr-core. Creation goes through
// terminal.run (no inherited parent, a correlation label, never replayed blindly);
// folders, home and installed agents of any machine through machine.exec.
import crypto from 'node:crypto'
import { posix as px } from 'node:path'
import { CoreError } from './core'
import { asksTrust } from './coreScreen'
import { HerdrError } from './herdr'
import { programRuns } from '../../shared/coreInventory'
import { failure } from './coreInput'
import { AGENT_KINDS, RESUME_ARGS } from './env'
import { HERDR_AGENT_KINDS, agentBinary, availableAgentKinds, binaryKind } from '../../shared/launchableAgents'
import { KIND_PROBE_SCRIPT, USER_PATH_SETUP } from './agentAvailability'
import { LIST_DIRS_SCRIPT, dirDeniedFromCode, parseDirList } from './fsx'
import { toAgentName } from '../../shared/ids'
import { cleanLabel } from '../../shared/spaceActions'
import { fmt } from '../../shared/message'
import { placementLabels, splitLabels } from '../../shared/coreLayout'
import { machineKey } from '../../shared/coreState'
import { codexInstalling, codexLine, EXIT_OR_BASH, quote } from '../../shared/codexLaunch'
import { coreCapabilities, hasPort, type CoreCapabilities } from '../../shared/coreCapabilities'
import { lingerOff } from '../../shared/coreState'
import type { ChatItem, DirEntry, DirListing, MachineConfig, MachineInfo, Pane, QueuedMessage, Workspace } from '../../shared/types'
import { uniqueBaseMachines } from './uniqueBaseMachines'

export interface CoreAdminDeps {
  call: <T>(method: string, params: object, timeout: number) => Promise<T>
  callFor?: (machineKey: string) => <T>(method: string, params: object, timeout: number) => Promise<T>
  machines: () => MachineInfo[]
  panes: () => Pane[]
  workspaces: () => Workspace[]
  settle: () => Promise<unknown> // fresh inventory, published
  recent: (m: MachineInfo) => Promise<string[]>
  remember: (dir: string, m: MachineInfo) => Promise<unknown>
  chat?: (pane: Pane, since?: number) => Promise<ChatItem[] | null> // the end of an agent's conversation, on any machine (pmRead.ts), read back to `since` when given; null: not known
  openJobs?: (pane: Pane, since: number) => Promise<number | null> // its background jobs started since then and still open; null: not known (pmCoordinatorRest.ts)
  ompSession?: (pane: Pane) => Promise<{ file: string | null } | null> // the session its omp is in now, on any machine (file null: cannot be kept); null: not known (pmSession.ts)
  launchWatchMs?: number // how long a new agent is watched for an immediate failure (default 2 s)
  queueWatchMs?: number // how long a first message waits for a dialog to be answered (default 10 min)
  onQueued?: (watch: Promise<unknown>) => void // test hook: the background wait of a queued first message
  readyWatchMs?: number // how long the first message waits for the program to be ready (default 15 s)
  pollMs?: number // readiness polling step (default 500 ms)
  // The saved proxies (server/utils/proxies.ts): env of a launch on a machine
  // (choice = the picked id, '' = none, undefined = the machine's remembered
  // choice); rememberProxy records a choice the picker sent. Absent: no proxy.
  proxyEnv?: (machineKey: string, choice?: unknown) => Promise<Record<string, string>>
  rememberProxy?: (machineKey: string, choice: string) => Promise<unknown>
  // A first message to Codex: held like any message (coreHeld.ts), so that it comes back into
  // the field if Codex exits first. `byHolder`: behind a dialog, typed here until handOver.
  hold?: (pane: Pane, text: string, byHolder?: boolean) => QueuedMessage
  handOver?: (address: string, id: string, typed: boolean | 'unseen') => void
}

const REQUEST_LABEL = 'wherdr-request'
// The launch line's PATH is the probe's (agentAvailability.ts): a program the
// "New" sheet lists can always be started, nvm installs included.
export const PATH_SETUP = USER_PATH_SETUP
const TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@:%[\]-]{0,199}$/
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const NAME_RE = /^[a-z0-9_][a-z0-9_.-]{0,31}$/

// Machine of a request (key '' = this one): its `on` name, or undefined for the local core.
export function machineOn(deps: Pick<CoreAdminDeps, 'machines'>, key: unknown): { m: MachineInfo, on?: string } {
  const m = deps.machines().find(x => x.key === String(key || ''))
  if (!m) throw new HerdrError('bad_machine', 'unknown machine')
  if (!m.local && m.status !== 'online') throw new HerdrError('unreachable', fmt('{machine} is unreachable', { machine: m.label }))
  return { m, on: m.local ? undefined : m.label }
}

async function exec(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, script: string, args: string[] = [], callFn = deps.call) {
  try {
    const r = await callFn<{ code: number | null, stdout: string, timed_out?: boolean }>('machine.exec',
      { argv: ['sh', '-c', script, 'sh', ...args], ...(on ? { on } : {}), timeout: 10 }, 15000)
    if (r.timed_out) throw new CoreError('timeout', 'timeout')
    return { code: r.code, stdout: Buffer.from(r.stdout || '', 'base64').toString('utf8') }
  } catch (e) { return failure(e) }
}

// Each machine's home, read once (a sweep asks it for every done task, at the same
// time); a failed or empty read is asked again next time.
const homes = new Map<string, Promise<string>>()
export function homeOf(deps: Pick<CoreAdminDeps, 'call'>, on?: string, callFn?: typeof deps.call): Promise<string> {
  if (callFn && callFn !== deps.call) {
    return exec(deps, on, 'printf %s "$HOME"', [], callFn).then(r => (r.code === 0 ? r.stdout.trim() : ''))
  }
  const key = on || ''
  let home = homes.get(key)
  if (!home) {
    home = exec(deps, on, 'printf %s "$HOME"').then(r => (r.code === 0 ? r.stdout.trim() : ''))
    homes.set(key, home)
    void home.then((h) => { if (!h && homes.get(key) === home) homes.delete(key) }, () => homes.delete(key))
  }
  return home
}
// Tests: a fake home per test.
export const forgetHomes = () => homes.clear()

const kindsCache = new Map<string, { at: number, kinds: string[] }>()
export async function kindsOf(deps: CoreAdminDeps, on?: string, callFn = deps.call, cacheKey = on || '') {
  const old = kindsCache.get(cacheKey)
  if (old && Date.now() - old.at < 30_000) return old.kinds
  const candidates = HERDR_AGENT_KINDS.filter(k => AGENT_KINDS.includes(k))
  const r = await exec(deps, on, KIND_PROBE_SCRIPT, candidates.map(agentBinary), callFn)
  const found = r.code === 0 ? r.stdout.split('\n').filter(Boolean).map(binaryKind) : []
  const kinds = availableAgentKinds(found, AGENT_KINDS)
  kindsCache.set(cacheKey, { at: Date.now(), kinds })
  return kinds
}

// Folder under the machine's home (the same rule as v2).
function underHome(p: unknown, home: string): string | null {
  const r = px.resolve(home, String(p || '').replace(/^~(?=$|\/)/, home))
  return r === home || r.startsWith(home + '/') ? r : null
}

export async function coreListDirs(deps: CoreAdminDeps, path: string | null, machine: unknown): Promise<DirListing> {
  const { on } = machineOn(deps, machine)
  const home = await homeOf(deps, on)
  const dir = home && underHome(path || home, home)
  if (!dir) throw new HerdrError('bad_path', fmt('Outside {home}', { home }))
  const parent = dir === home ? null : px.dirname(dir)
  const r = await exec(deps, on, LIST_DIRS_SCRIPT, [dir])
  const denied = dirDeniedFromCode(r.code)
  if (r.code !== 0 && !denied) throw new HerdrError('bad_path', fmt('Folder unreadable: {path}', { path: dir }))
  if (denied) return { path: dir, parent, home, dirs: [], denied, ...(on ? { remote: true } : {}) }
  const dirs: DirEntry[] = parseDirList(r.stdout).map(e => ({ name: e.name, path: px.join(dir, e.name), git: e.git }))
  dirs.sort((a, b) => (Number(b.git) - Number(a.git)) || a.name.localeCompare(b.name))
  return { path: dir, parent, home, dirs }
}

export async function coreIsGit(deps: CoreAdminDeps, path: string | null, machine: unknown) {
  const { on } = machineOn(deps, machine)
  const home = await homeOf(deps, on)
  const dir = home && underHome(path || home, home)
  if (!dir) return { git: false }
  return { git: (await exec(deps, on, 'test -e "$1/.git"', [dir])).code === 0 }
}

// Machines of the "New" sheet (only with several physical machines).
export async function coreMachineConfigs(deps: CoreAdminDeps): Promise<MachineConfig[] | undefined> {
  const ms = uniqueBaseMachines(deps.machines())
  if (ms.length < 2) return undefined
  return Promise.all(ms.map(async (m) => {
    const online = m.local || m.status === 'online'
    const on = m.local ? undefined : m.label
    const callFn = deps.callFor?.(m.key) ?? deps.call
    const [home, kinds] = online ? await Promise.all([homeOf(deps, on, callFn).catch(() => ''), kindsOf(deps, on, callFn, m.local ? '' : m.key).catch(() => [])]) : ['', []]
    return { key: m.key, label: m.label, local: m.local, home, kinds, dirs: await deps.recent(m), online: online && Boolean(home) }
  }))
}

interface CoreFacts { state?: string, exit_code?: number | null, signal?: string | null, reason?: string, title?: string }

// An agent that ends with a failure within a couple of seconds did not start: say so with
// the exit code and the last lines it printed, rather than leaving a dead entry to find.
// killed: a signal ended it (or its shell says so, 128 + the signal), it did not exit by itself.
export async function launchFailure(deps: CoreAdminDeps, address: string, ms: number): Promise<{ code: string, lines: string, killed: boolean } | null> {
  const end = Date.now() + ms
  do {
    const t = await deps.call<CoreFacts>('terminal.get', { terminal: address }, 3000).catch(() => null)
    if (t?.state === 'finished') {
      if (t.exit_code === 0) return null
      const out = await deps.call<{ text?: string }>('terminal.read', { terminal: address, lines: 20 }, 3000).catch(() => null)
      const lines = String(out?.text || '').split('\n').map(l => l.trimEnd()).filter(Boolean).slice(-8).join('\n')
      return { code: t.exit_code == null ? String(t.signal || t.reason || '?') : String(t.exit_code), lines, killed: t.exit_code == null || (t.exit_code > 128 && t.exit_code < 160) }
    }
    if (Date.now() < end) await new Promise(r => setTimeout(r, 250))
  } while (Date.now() < end)
  return null
}

const MAX_FIRST = 64 * 1024
// A dialog the program waits on (trust a folder, confirm, a numbered menu): nothing is typed into it.
const DIALOG_RE = /Enter to confirm|Esc to cancel|\(y\/n\)|\[y\/N\]|enter continue|esc back|trust (this|the) folder|MCP Server Approval|Run this command\?|^\s*[›>❯]\s*1\.\s/im
// A program that reports no status at all is trusted once its screen has been still this long.
const STILL_POLLS = 6
// A terminal.get that fails (core or the machine briefly unreachable) proves nothing:
// read again, up to this many times in a row, before giving up.
const READ_MISSES = 5

// Sends the first message once, when the program is ready: core says it is idle and its
// screen is still, else (no status reported) the screen has been still for a few seconds.
// Codex shows its composer for ~2 s before the folder trust dialog, and core reports no
// state until the dialog is answered: a still screen alone is not enough when a status exists.
// Never retried or replayed: a program that ends or stays busy past the deadline gets
// nothing ('skipped'); one that shows a dialog or blocks is 'dialog' (see sendAfterDialog).
// Codex installing or updating itself (its title or status says so): 'installing'.
// A send that timed out or lost core may have been typed: 'uncertain', never sent again.
// `seen.held`, on 'dialog': a real question waits for the user (core says blocked, or
// Claude's live trust box), not just a screen that looks like a dialog.
export async function sendFirstMessage(deps: CoreAdminDeps, address: string, text: string, seen?: { held?: boolean }): Promise<'sent' | 'skipped' | 'dialog' | 'installing' | 'uncertain'> {
  const step = deps.pollMs ?? 500
  const end = Date.now() + (deps.readyWatchMs ?? 15000)
  let last = '', stable = 0, sawStatus = false, misses = 0
  while (Date.now() < end) {
    const t = await deps.call<CoreFacts & { status?: string | { state?: string, msg?: string } | null }>('terminal.get', { terminal: address }, 3000).catch(() => null)
    const state = typeof t?.status === 'string' ? t.status : t?.status?.state
    if (!t && ++misses < READ_MISSES) { await new Promise(r => setTimeout(r, step)); continue }
    // A shell herdr-core kept across its restart runs no agent: never typed into.
    if (!t || !programRuns(t)) return 'skipped'
    misses = 0
    if (codexInstalling(t.title, typeof t.status === 'object' ? t.status?.msg : null)) return 'installing'
    if (state === 'blocked') { if (seen) seen.held = true; return 'dialog' }
    if (state) sawStatus = true
    const screen = String((await deps.call<{ text?: string }>('terminal.read', { terminal: address, lines: 40 }, 3000).catch(() => null))?.text || '')
    if (DIALOG_RE.test(screen)) { if (seen) seen.held = asksTrust(screen); return 'dialog' }
    stable = screen.trim() && screen === last ? stable + 1 : 0
    last = screen
    // done is a rest state too (Devin, Antigravity): at rest it accepts input.
    if (state === 'idle' || state === 'done' ? stable >= 2 : !sawStatus && stable >= STILL_POLLS) {
      try { await deps.call('terminal.send', { terminal: address, text }, 30000); return 'sent' } catch (e) { return mayHaveBeenSent(e) ? 'uncertain' : 'skipped' }
    }
    await new Promise(r => setTimeout(r, step))
  }
  return 'skipped'
}

const mayHaveBeenSent = (e: unknown) => e instanceof CoreError && (e.kind === 'timeout' || e.kind === 'disconnected')

// The first message of a program that opened on a dialog (trust this folder): waits in the
// background until the person has answered it, then sends it once. Gives up after queueWatchMs.
// `stopOnInstall`: returns 'installing' when Codex starts installing (the held queue takes it).
export async function sendAfterDialog(deps: CoreAdminDeps, address: string, text: string, stopOnInstall = false): Promise<'sent' | 'skipped' | 'installing' | 'uncertain'> {
  const end = Date.now() + (deps.queueWatchMs ?? 600_000)
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, (deps.pollMs ?? 500) * 2))
    const r = await sendFirstMessage(deps, address, text).catch(() => 'skipped' as const)
    if (r === 'installing' && stopOnInstall) return r
    if (r !== 'dialog' && r !== 'installing') return r
  }
  return 'skipped'
}

// Codex runs in a line that keeps its terminal when an update ends it (shared/codexLaunch.ts).
// The other interactive agents share its exit tail: a failure in the first
// seconds still ends the terminal (launchFailure reports it); on exit the pane
// returns to an interactive shell instead of closing.
const launchLine = (kind: string, args: string[]) => (kind === 'codex' ? codexLine(args)
  : `t0=$(date +%s 2>/dev/null || echo 0); ${[agentBinary(kind), ...args].map(quote).join(' ')}; s=$?; ${EXIT_OR_BASH}`)

export interface CreateBody { kind?: unknown, machine?: unknown, cwd?: unknown, name?: unknown, workspace?: unknown, prompt?: unknown, resume?: unknown, proxy?: unknown, beside?: unknown, run?: unknown, size?: unknown }

// The requesting viewer's grid (the browser's fitted terminal), within the bounds an
// attach takes (server/utils/coreTerm.ts); anything else is ignored, never refused.
export function viewerSize(size: unknown) {
  const s = size as { cols?: unknown, rows?: unknown } | null | undefined
  const ok = (n: unknown, lo: number, hi: number) => Number.isInteger(n) && (n as number) >= lo && (n as number) <= hi
  return s && ok(s.cols, 10, 400) && ok(s.rows, 5, 200) ? { cols: s.cols as number, rows: s.rows as number } : null
}

const newId = (prefix: string) => prefix + crypto.randomBytes(16).toString('hex')
// herdr-app placement: a new tab of the given space, else of the space holding the
// folder, else of a new space. A folder-grouped workspace ("workspace" without a herdr-app
// space) keeps its terminal unlabelled so that it stays beside the others.
export function creationLabels(deps: CoreAdminDeps, m: MachineInfo, cwd: string, workspace: unknown) {
  const mine = deps.workspaces().filter(w => (w.machine || '') === m.key)
  const target = workspace ? mine.find(w => w.id === String(workspace)) : undefined
  if (workspace && !target?.coreSpace) return {}
  return placementLabels(mine.filter(w => w.coreSpace).map(w => ({ id: w.coreSpace!, folder: w.path })), cwd, newId, target?.coreSpace)
}

// Split down: labels that put the new terminal in the tab of pane `beside` (same
// machine). A tab of its own folder terminal first labels that terminal too.
async function besideLabels(deps: CoreAdminDeps, m: MachineInfo, paneId: string) {
  const pane = deps.panes().find(p => p.id === paneId)
  if (!pane?.coreAddress || (pane.machine || '') !== m.key) throw new HerdrError('not_found', 'Pane not found')
  const ws = deps.workspaces().find(w => w.id === pane.workspace)
  const split = splitLabels(pane, ws?.coreSpace, () => newId('wt'), ws?.path)
  if (!split) throw new HerdrError('not_found', 'Tab not found')
  if (split.relabel) await deps.call('terminal.label', { terminal: pane.coreAddress, labels: split.relabel }, 8000)
  return split.labels
}

// The live terminal that carries all these labels, or undefined (none, or the list failed).
export async function labelled(call: CoreAdminDeps['call'], labels: Record<string, string>) {
  const r = await call<{ terminals: { address: string, state?: string, labels?: Record<string, string> }[] }>('terminal.list', { labels }, 8000).catch(() => null)
  return r?.terminals.find(t => t.state !== 'finished' && Object.entries(labels).every(([k, v]) => t.labels?.[k] === v))?.address
}

// terminal.run, its address. herdr-core 0.1.22+ answers `unavailable` while the program
// already runs when it could not save its registry (a full disk): the terminal is looked
// up by its labels before that answer is taken as a refusal, so it is never started twice.
export async function runTerminal(call: CoreAdminDeps['call'], params: { labels: Record<string, string>, [k: string]: unknown }, ms = 30000) {
  try {
    return (await call<{ address: string }>('terminal.run', params, ms)).address
  } catch (e) {
    const found = e instanceof CoreError && e.kind === 'unavailable' ? await labelled(call, params.labels) : undefined
    if (!found) throw e
    return found
  }
}

// Creates a terminal ('shell') or an agent CLI in a folder. The result is only
// "uncertain" (never a blind second launch) when core did not answer in time and the
// correlation label finds nothing in the inventory.
export async function coreCreate(deps: CoreAdminDeps, body: CreateBody) {
  const kind = String(body.kind || '')
  if (kind !== 'shell' && !AGENT_KINDS.includes(kind)) throw new HerdrError('bad_kind', fmt('Unknown agent: {kind}', { kind }))
  const { m, on } = machineOn(deps, body.machine)
  if (kind !== 'shell' && !(await kindsOf(deps, on)).includes(kind)) throw new HerdrError('not_installed', fmt('{kind} is not installed on {machine}', { kind, machine: m.label }))
  const home = await homeOf(deps, on)
  const cwd = home && underHome(body.cwd || home, home)
  if (!cwd) throw new HerdrError('bad_cwd', fmt('The folder must be under {home}', { home }))
  if ((await exec(deps, on, 'test -d "$1"', [cwd])).code !== 0) throw new HerdrError('bad_cwd', fmt('Folder not found: {path}', { path: cwd }))
  const first = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (first.length > MAX_FIRST) throw new HerdrError('too_large', 'Message too large')
  const typed = cleanLabel(body.name)
  const name = toAgentName(typed)
  if (name && !NAME_RE.test(name)) throw new HerdrError('bad_name', 'Invalid name')
  // A shell that first runs a command (a split from a command's menu), then stays open.
  const run = kind === 'shell' && typeof body.run === 'string' ? body.run.trim() : ''
  if (run.length > 4096 || /[\0\n\r]/.test(run)) throw new HerdrError('bad_command', 'Invalid command')
  const request = crypto.randomBytes(8).toString('hex')
  // The proxy goes as env (HTTP(S)_PROXY…), never in the line: it stays out of
  // titles and argv, credentials included.
  const env = (await deps.proxyEnv?.(m.key, body.proxy)) || {}
  // OpenCode and Kilo submit their first message themselves (--prompt): nothing to type once up.
  const onLine = (kind === 'opencode' || kind === 'kilo') && first !== ''
  const placement = body.beside ? await besideLabels(deps, m, String(body.beside)) : creationLabels(deps, m, cwd, body.workspace)
  // Started at the viewer's size when core takes one (0.1.18+): the first paint is at the
  // right width, not 200×120 then a resize. Not asked when no size came.
  const asked = viewerSize(body.size)
  const size = asked && (await coreCaps(deps))?.runSize ? asked : null
  const params = {
    cwd, ...(size ? { size } : {}), ...(on ? { on } : {}), ...(name ? { name } : {}), no_parent: true, wait: false,
    ...(Object.keys(env).length ? { env } : {}),
    labels: { [REQUEST_LABEL]: request, ...placement }, ...(kind === 'shell' ? (run ? { line: `${PATH_SETUP}; "\${SHELL:-/bin/sh}" -lc ${shq(run)}; exec "\${SHELL:-/bin/sh}" -l` } : { rm: true }) : { line: `${PATH_SETUP}; ${launchLine(kind, [...(body.resume === true ? RESUME_ARGS[kind] || [] : []), ...(onLine ? ['--prompt', shq(first)] : [])])}` }),
  }
  let address: string
  try {
    address = await runTerminal(deps.call, params)
  } catch (e) {
    const kindOf = e instanceof CoreError ? e.kind : ''
    if (!['timeout', 'disconnected', 'protocol'].includes(kindOf)) return failure(e)
    // The program may exist: look for the request's label before saying anything.
    const found = await labelled(deps.call, { [REQUEST_LABEL]: request })
    if (!found) throw new HerdrError('uncertain', 'herdr-core did not confirm: check the list before creating it again')
    address = found
  }
  await deps.remember(cwd, m).catch(() => {})
  // A proxy the picker sent (id, or '' for None) becomes the machine's choice;
  // a path without one (quick tab, restarts) leaves the remembered one.
  if (body.proxy !== undefined) deps.rememberProxy?.(m.key, String(body.proxy || '')).catch(() => {})
  const [failed] = await Promise.all([kind === 'shell' ? null : launchFailure(deps, address, deps.launchWatchMs ?? 2000), deps.settle()])
  if (failed) {
    // No dead `finished` entry left in herdr-core for a launch that never started.
    await deps.call('terminal.rm', { terminal: address }, 5000).catch(() => {})
    throw new HerdrError('launch_failed', fmt('{kind} stopped right after starting (exit code {code}). Last output:\n{lines}', { kind, code: failed.code, lines: failed.lines || '(none)' }))
  }
  const pane = deps.panes().find(p => p.coreAddress === address)
  if (!pane) throw new HerdrError('uncertain', 'Created, but not in the list yet: check the list before creating it again')
  // The program needs time to start: wait for it so that the sheet can say when nothing was
  // typed. A failure here must not undo the creation.
  let sent: 'sent' | 'skipped' | 'queued' | 'uncertain' | null = null
  let queued: QueuedMessage | undefined
  if (onLine) sent = 'sent'
  else if (first) {
    const r = await sendFirstMessage(deps, address, first).catch(() => 'skipped' as const)
    sent = r === 'dialog' || r === 'installing' ? 'queued' : r
    // Codex installing: held on the server, listed in the conversation, back into the field if Codex exits.
    const held = kind === 'codex' && deps.hold && deps.handOver
    if (r === 'installing' && held) queued = deps.hold!(pane, first)
    else if (sent === 'queued') {
      // Codex behind a dialog: held too (it may install next, or exit), typed here once answered.
      const q = held ? deps.hold!(pane, first, true) : undefined
      const watch = sendAfterDialog(deps, address, first, Boolean(q))
        .then((res) => { if (q) deps.handOver!(address, q.id, res === 'uncertain' ? 'unseen' : res === 'sent'); return res })
      queued = q
      deps.onQueued?.(watch)
    }
  }
  return { pane_id: pane.id, workspace_id: pane.workspace, tab_id: pane.tab, address, name: kind === 'shell' ? null : name || kind, first_message: sent, ...(queued ? { queued } : {}) }
}

// Adds a machine over SSH (like `hc machine add <target>`): no command (`via`) and no
// installation from here; the target is checked so that it can never be read as an ssh option.
export async function coreAddMachine(deps: CoreAdminDeps, body: { target?: unknown, name?: unknown }) {
  const target = typeof body.target === 'string' ? body.target.trim() : ''
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!TARGET_RE.test(target)) throw new HerdrError('bad_target', 'Invalid SSH target')
  if (name && !NAME_RE.test(name)) throw new HerdrError('bad_name', 'The name uses a-z, 0-9, - _ . (32 at most)')
  // A core that takes no port says so here instead of a vague SSH failure. Unknown
  // (discover failed): machine.add answers for itself.
  if (hasPort(target) && (await coreCaps(deps))?.hostPort === false) throw new HerdrError('port_unsupported', PORT_UNSUPPORTED)
  try {
    await deps.call('machine.add', { target, ...(name ? { name } : {}) }, 60000)
  } catch (e) {
    const kind = e instanceof CoreError ? e.kind : ''
    const text: Record<string, string> = {
      name_taken: 'A machine with this name already exists', already_added: 'This machine is already added',
      unreachable: 'The machine cannot be reached over SSH', hc_missing: 'herdr-core is not installed on that machine',
      incompatible: 'The herdr-core version of that machine is incompatible', invalid_params: 'Invalid machine',
    }
    if (text[kind]) throw new HerdrError(kind, text[kind]!)
    return failure(e)
  }
  await deps.settle()
  return { ok: true }
}

export const PORT_UNSUPPORTED = 'This herdr-core takes no port: update it, or use a Host from ~/.ssh/config'

// What this core accepts (rpc.discover), or null when it cannot be read.
export async function coreCaps(deps: CoreAdminDeps): Promise<CoreCapabilities | null> {
  const discover = await deps.call<Parameters<typeof coreCapabilities>[0]>('rpc.discover', {}, 8000).catch(() => null)
  return discover && Array.isArray(discover.methods) ? coreCapabilities(discover) : null
}

function remoteMachine(deps: CoreAdminDeps, key: unknown) {
  const m = deps.machines().find(x => x.key === String(key || '') && !x.local)
  if (!m) throw new HerdrError('bad_machine', 'unknown remote machine')
  return m
}

// Renames a machine here only (addresses with the old name stop working). Its key
// comes from its name: `moveKey` then moves what was kept under the old key.
export async function coreRenameMachine(deps: CoreAdminDeps, body: { key?: unknown, name?: unknown }, moveKey?: (from: string, to: string) => Promise<unknown>) {
  const m = remoteMachine(deps, body.key)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!NAME_RE.test(name)) throw new HerdrError('bad_name', 'The name uses a-z, 0-9, - _ . (32 at most)')
  try { await deps.call('machine.rename', { machine: m.label, new_name: name }, 15000) } catch (e) {
    if (e instanceof CoreError && e.kind === 'name_taken') throw new HerdrError('name_taken', 'A machine with this name already exists')
    return failure(e)
  }
  const moved = await moveKey?.(m.key, machineKey(name)).then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)))
  await deps.settle()
  if (moved) throw new HerdrError('rename_partial', fmt('Renamed, but its projects and settings still use the old name: {why}', { why: moved }))
  return { ok: true }
}

// Forgets a machine: only this core's entry goes, its terminals keep running there.
export async function coreForgetMachine(deps: CoreAdminDeps, key: unknown) {
  const m = remoteMachine(deps, key)
  try { await deps.call('machine.rm', { machine: m.label }, 15000) } catch (e) { return failure(e) }
  await deps.settle()
  return { ok: true }
}

export async function coreStatus(deps: CoreAdminDeps) {
  try {
    const [s, caps] = await Promise.all([
      deps.call<{ version: string, pid: number, uptime_ms: number, live: number, finished: number, core?: { name?: string }, keeps_running_after_logout?: boolean, logout_linger_user?: string }>('server.status', {}, 8000),
      coreCaps(deps),
    ])
    // hostPort: null when unknown (Add machine then lets the core answer).
    return { version: s.version, pid: s.pid, uptimeMs: s.uptime_ms, live: s.live, finished: s.finished, name: s.core?.name ?? null, hostPort: caps?.hostPort ?? null, ...lingerOff(s) }
  } catch (e) { return failure(e) }
}

export async function coreConnectMachine(deps: CoreAdminDeps, key: unknown) {
  const m = deps.machines().find(x => x.key === String(key || '') && !x.local)
  if (!m) throw new HerdrError('bad_machine', 'unknown remote machine')
  try { await deps.call('machine.connect', { machine: m.label }, 60000) } catch (e) { return failure(e) }
  await deps.settle()
  return { ok: true }
}

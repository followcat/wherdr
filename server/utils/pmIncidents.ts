// Agents gone: the facts read on herdr-core (its machines, the terminals'
// exit, the local core's start time) and the account's limit data, then the
// incidents shared/pm/incident.ts decides, recorded once per run.
import { BACK_MS, diagnose, isOpen, limitText, powerEvents, reachStep, slept, stillThere, type GoneAgent, type Reach, type Incident, type LimitAt, type MachineFacts, type TerminalFacts } from '../../shared/pm/incident'
import { accountQuota } from '../../shared/pm/pace'
import { LABEL, type LabelledTerminal, type Run } from '../../shared/pm/run'
import type { Quotas } from '../../shared/types'
import { CoreError } from './core'
import type { PmLaunchDeps } from './pmLaunch'

export type CoreTerminal = LabelledTerminal & TerminalFacts
export interface CoreList { terminals: CoreTerminal[], machines?: { name: string, state: string, since_ms?: number | null, why?: string | null }[] }
// quotas: the account readings (tests give their own); graceMs: the wait before each re-read.
export type IncidentDeps = PmLaunchDeps & { quotas?: () => Promise<Quotas>, graceMs?: number }

// herdr-core's reachability of each remote machine (by name), read each tick and
// with the app's state (reachStep). sleptAt: when a time away its power log showed sleep in ended (24 h).
const reach = new Map<string, Reach>()
const sleptAt = new Map<string, number>()
export const REACH = reach
const GAP_KEEP_MS = 3_600_000, SLEPT_KEEP_MS = 86_400_000, POWER_EVERY_MS = 60_000
export function noteReach(list: Pick<CoreList, 'machines'>, now: number) {
  for (const v of list.machines ?? []) {
    const r = reachStep(reach.get(v.name) ?? {}, v.state === 'connected', v.since_ms, now)
    if (r.gap && now - r.gap.to > GAP_KEEP_MS) delete r.gap
    if (r.gap && !reach.get(v.name)?.gap && slept(r.gap.power)) sleptAt.set(v.name, r.gap.to)
    reach.set(v.name, r)
  }
}
// Not back yet (away, or answering for less than BACK_MS): the machine reads as connecting, so nothing starts or resumes there.
export const notBack = (name: string) => reach.get(name)?.away != null
export const sleptRecently = (name: string, now = Date.now()) => {
  const at = sleptAt.get(name)
  return at && now - at < SLEPT_KEEP_MS ? at : undefined
}

const sh = (deps: Pick<IncidentDeps, 'call'>, on: string | undefined, script: string, args: string[], timeout: number) =>
  deps.call<{ code: number | null, stdout?: string }>('machine.exec', { argv: ['sh', '-c', script, 'sh', ...args], ...(on ? { on } : {}), timeout }, (timeout + 5) * 1000)
    .then(r => (r.code === 0 ? Buffer.from(r.stdout || '', 'base64').toString('utf8') : ''), () => '')
// The newest file of a conversation (Claude's or Codex's), its last write in seconds.
const WROTE_SCRIPT = 'f=$(ls -t "$HOME"/.claude/projects/*/"$1".jsonl "$HOME"/.codex/sessions/*/*/*/*"$1".jsonl 2>/dev/null | head -n 1); [ -n "$f" ] || exit 0; stat -c %Y "$f" 2>/dev/null || stat -f %m "$f"'
// macOS's power log (nothing elsewhere), its last sleep and wake lines.
const SLEEP_SCRIPT = 'command -v pmset >/dev/null 2>&1 || exit 0; pmset -g log 2>/dev/null | grep -E \'^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]{8} [+-][0-9]{4} (Sleep|Wake|DarkWake) \' | tail -n 300'
const onOf = (deps: IncidentDeps, key: string) => { const m = deps.machines().find(x => x.key === key); return m && !m.local ? m.label : undefined }
const GRACE_TRIES = 2, GRACE_MS = 3000
// A remote core's start, from its own `hc server status`.
const CORE_UP_SCRIPT = 'PATH="$HOME/.local/bin:$PATH"; hc server status --json 2>/dev/null'

// A machine answering again but not back yet: its power log, read at once, each minute, and once its minute ran
// (only that read lets reachStep count it back: a DarkWake or Sleep after an older read holds it away).
export async function readPower(deps: IncidentDeps, now = Date.now()) {
  await Promise.all([...reach].filter(([, r]) => r.away != null && r.back != null && (r.powerAt == null || r.powerAt < r.back || now - r.powerAt > POWER_EVERY_MS || (now - r.back >= BACK_MS && r.powerAt < r.back + BACK_MS))).map(async ([name, r]) => {
    const power = powerEvents(await sh(deps, name, SLEEP_SCRIPT, [], 20), r.away!)
    const cur = reach.get(name)
    if (cur?.away === r.away) reach.set(name, { ...cur, power, powerAt: Date.now() })
  }))
}

// The terminals of a run as its machine's own herdr-core lists them, asked there
// (`connect`, as the link does); undefined: no answer. The core that answers must
// be the machine's (its permanent id): `connect` starts an empty one when none runs.
const OWN_LIST_SCRIPT = 'p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; q=$1; shift; printf "%s\\n" "$q" | "$p" connect "$@"'
async function ownList(deps: Pick<PmLaunchDeps, 'call'>, on: string | undefined, run: string): Promise<CoreTerminal[] | undefined> {
  const params = { all: true, labels: { [LABEL.run]: run } }
  if (!on) return deps.call<CoreList>('terminal.list', params, 8000).then(l => l.terminals, () => undefined)
  const m = (await deps.call<{ machines?: { name: string, id?: string, session?: string | null }[] }>('machine.list', {}, 8000).catch(() => null))?.machines?.find(x => x.name === on)
  if (!m?.id) return
  const ask = [{ method: 'hello', params: { generation: 1, framed: false } }, { method: 'terminal.list', params }].map((x, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...x })).join('\n')
  try {
    const [hello, list] = (await sh(deps, on, OWN_LIST_SCRIPT, [ask, ...(m.session ? ['--session', m.session] : [])], 10)).trim().split('\n').map(l => JSON.parse(l).result)
    if (hello?.core?.id === m.id && Array.isArray(list?.terminals)) return list.terminals.map((t: CoreTerminal) => ({ ...t, address: `${on}/${t.address}` }))
  } catch {}
}

// Whether a run's agent is there. herdr-core gives a machine that does not
// answer its list within 3 s as `connected` with no terminal and no error
// (measured on 0.1.19), so a list proves an agent is there, never that it is
// gone. That takes its machine's own answer for this very terminal: finished,
// or `not_found`; a timeout or `unavailable` is 'unread'. No address yet (an
// unconfirmed start): its machine's own list, whatever else is listed here.
export async function askRun(deps: Pick<PmLaunchDeps, 'call' | 'machines'>, r: Pick<Run, 'id' | 'terminal' | 'machine'>): Promise<{ is: 'there' | 'gone' | 'unread', terminal?: CoreTerminal }> {
  if (!r.terminal) {
    const m = deps.machines().find(x => x.key === r.machine)
    if (!m) return { is: 'gone' } // a machine wherdr no longer has: nothing is killed or started there
    const own = await ownList(deps, m.local ? undefined : m.label, r.id)
    const t = own?.find(x => x.labels?.[LABEL.run] === r.id)
    return { is: !own ? 'unread' : t && t.state !== 'finished' ? 'there' : 'gone', ...(t ? { terminal: t } : {}) }
  }
  try {
    const t = await deps.call<CoreTerminal>('terminal.get', { terminal: r.terminal }, 8000)
    if (!t?.state) return { is: 'unread' }
    const own = t.labels?.[LABEL.run]
    if (own && own !== r.id) return { is: 'gone' } // the address given again since
    return { is: t.state === 'finished' ? 'gone' : 'there', terminal: { ...t, address: r.terminal } }
  } catch (e) { return { is: e instanceof CoreError && e.kind === 'not_found' ? 'gone' : 'unread' } }
}

// Runs whose terminal herdr-core did not list, still there after all (WHR-863):
// just started, listed again after a short grace, or their conversation written
// in the last minute; or not known to be gone (askRun). They get no incident
// and keep their run this tick. One found finished joins the list, with its exit.
const noted = new Set<string>()
export async function heldRuns(deps: IncidentDeps, runs: Run[], list: CoreList): Promise<Set<string>> {
  const held = new Set<string>()
  const listed = (l: CoreList, r: Run) => l.terminals.some(x => x.labels?.[LABEL.run] === r.id || (!!r.terminal && x.address === r.terminal))
  const hold = (r: Run, facts: Partial<GoneAgent>) => {
    const why = stillThere({ run: r, ...facts }, Date.now())
    if (!why) return
    held.add(r.id)
    if (!noted.has(r.id)) { noted.add(r.id); void deps.store.task(r.task).then(t => t && deps.store.logTask(t, 'engine', `${r.role}: terminal not listed by herdr-core, ${why}: no incident`)).catch(() => {}) }
  }
  const missing = () => runs.filter(r => !held.has(r.id) && !listed(list, r))
  const away = (r: Run) => { const on = onOf(deps, r.machine); return on ? reach.get(on)?.away : undefined }
  for (const r of missing()) hold(r, { away: away(r) })
  for (let i = 0; i < GRACE_TRIES && missing().length; i++) {
    const ms = deps.graceMs ?? GRACE_MS
    if (ms > 0) await new Promise(res => setTimeout(res, ms))
    const again = await deps.call<CoreList>('terminal.list', { all: true, labels: { [LABEL.install]: await deps.store.install() } }, 8000).catch(() => null)
    if (!again) continue
    noteReach(again, Date.now())
    for (const r of missing()) if (listed(again, r)) hold(r, { seen: Date.now() })
  }
  await Promise.all(missing().map(async (r) => {
    const { is, terminal } = await askRun(deps, r)
    if (is === 'there') hold(r, { seen: Date.now() })
    else if (is === 'gone') { if (terminal) list.terminals.push(terminal) }
    // A machine wherdr no longer has answers for nothing: its incident says so.
    else if (deps.machines().some(m => m.key === r.machine)) hold(r, { away: away(r), unread: true })
  }))
  await Promise.all(missing().filter(r => r.session).map(async (r) => {
    const secs = Number((await sh(deps, onOf(deps, r.machine), WROTE_SCRIPT, [r.session!], 10)).trim())
    if (secs > 0) hold(r, { wrote: secs * 1000 })
  }))
  return held
}

export async function machineFacts(deps: IncidentDeps, list: CoreList, now: number): Promise<MachineFacts[]> {
  const status = await deps.call<{ uptime_ms?: number }>('server.status', {}, 8000).catch(() => null)
  // wherdr's agents still running on a machine: its terminals are `name/t7`, the local ones `t7`.
  const live = (local: boolean, name: string) => list.terminals.filter(t => t.state !== 'finished' && (local ? !t.address.includes('/') : t.address.startsWith(`${name}/`))).length
  return Promise.all(deps.machines().map(async (m): Promise<MachineFacts> => {
    if (m.local) return { key: m.key, label: m.label, state: 'connected', live: live(true, ''), ...(typeof status?.uptime_ms === 'number' ? { coreStartedAt: now - status.uptime_ms } : {}) }
    const v = list.machines?.find(x => x.name === m.label)
    if (!v) return { key: m.key, label: m.label, state: m.status === 'online' ? 'connected' : m.status, why: m.error }
    const r = reach.get(m.label)
    // wherdr's own check already failed (ssh): offline now, even while herdr-core's list still says connected.
    if (m.status === 'offline' && v.state === 'connected') return { key: m.key, label: m.label, state: 'offline', why: m.error, live: live(false, m.label) }
    return { key: m.key, label: m.label, state: v.state, since: v.since_ms, why: v.why, live: live(false, m.label), ...(r ? { reach: r } : {}), ...(await coreStart(deps, m.label, v.state, now)) }
  }))
}
// A connected remote's core start, when its `hc server status` gives its uptime: a restart's own fact.
async function coreStart(deps: IncidentDeps, name: string, state: string, now: number) {
  if (state !== 'connected' || reach.get(name)?.away != null) return {}
  const out = await sh(deps, name, CORE_UP_SCRIPT, [], 10)
  let v: { uptime_ms?: unknown } | null = null
  try { v = JSON.parse(out) } catch {}
  return typeof v?.uptime_ms === 'number' ? { coreStartedAt: now - v.uptime_ms } : {}
}

export const readAccounts = (deps: IncidentDeps) => (deps.quotas ?? (async () => (await import('./quotas')).readQuotas()))().catch(() => null)
export const limitOf = (q: Quotas | null): LimitAt => (program, machine, at) => {
  if (!q) return null
  const account = q.accounts?.find(a => a.program === program && a.machines.includes(machine))
  const quota = account ? accountQuota(q, account) : program === 'claude' || program === 'codex' ? q[program] : null
  return limitText(quota, at)
}

// The incidents of these runs, whose agents are not running (none already recorded).
export async function recordGone(deps: IncidentDeps, runs: Run[], list: CoreList, now = Date.now()): Promise<Map<string, Incident>> {
  const byRun = new Map<string, Incident>()
  // A run already in an incident keeps it (seen while wherdr ran, then a restart), unless its agent was there after all.
  for (const i of await deps.store.incidents()) for (const id of i.runs) if (!i.back?.includes(id)) byRun.set(id, i)
  const fresh = runs.filter(r => !byRun.has(r.id))
  if (!fresh.length) return byRun
  const gone: GoneAgent[] = await Promise.all(fresh.map(async (run) => {
    const t = list.terminals.find(x => x.labels?.[LABEL.run] === run.id)
    if (!t || t.state !== 'finished') return { run }
    // An agent that ended on its own: the last lines it printed say why, when they do.
    const out = await deps.call<{ text?: string }>('terminal.read', { terminal: t.address, lines: 20 }, 3000).catch(() => null)
    return { run, terminal: { ...t, lastLines: String(out?.text ?? '') } }
  }))
  const ended = gone.some(g => g.terminal)
  const quotas = ended ? await readAccounts(deps) : null
  const found = diagnose(gone, await machineFacts(deps, list, now), limitOf(quotas), now)
  // A machine out of reach again while its incident is open: it joins that one (one incident, one wake per time away).
  const away = (i: Pick<Incident, 'cause'>) => i.cause === 'offline' || i.cause === 'unreachable'
  const tasks = await deps.store.tasks()
  const open = (await deps.store.incidents()).filter(i => away(i) && isOpen(i, tasks))
  const alone: typeof found = []
  for (const i of found) {
    const to = away(i) ? open.find(o => o.machine === i.machine) : undefined
    if (!to) { alone.push(i); continue }
    for (const id of i.runs) { await deps.store.linkIncident(to.id, gone.find(g => g.run.id === id)!.run.task, id); byRun.set(id, to) }
  }
  const added = await deps.store.addIncidents(alone)
  for (const i of added) for (const id of i.runs) byRun.set(id, i)
  for (const i of added) for (const id of i.tasks) {
    const task = await deps.store.task(id)
    const facts = i.evidence.filter(e => e.startsWith(`${id} `))
    if (task) await deps.store.logTask(task, 'engine', `incident ${i.id} on ${i.label}: ${i.cause} (${(facts.length ? facts : i.evidence).join('; ')})`)
  }
  return byRun
}

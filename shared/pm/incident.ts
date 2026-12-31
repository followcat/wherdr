// Why agents are gone (WHR-185): the engine decides the cause from facts it
// read (herdr-core's machines and terminals, the account's limit data), never
// a guess, and records it as an incident per machine. No fact that decides:
// 'unknown', said as such.
import { programName, type Run, type Task } from './run'
import type { Quota } from '../types'
import { RESTART_REASONS } from '../coreInventory'
import { limitState } from '../quotaLimit'

export type Cause = 'offline' | 'unreachable' | 'restart' | 'killed' | 'out-of-memory' | 'limit' | 'login' | 'unknown'

// A terminal as herdr-core gives it (terminal.list), and the last lines it printed when read.
export interface TerminalFacts { state?: string, exit_code?: number | null, signal?: number | null, reason?: string | null, finished_ms?: number | null, lastLines?: string }
// A machine as herdr-core sees it: state from terminal.list's machines (the
// local one is always 'connected'), coreStartedAt only when known (the local core).
// live: wherdr's agents still running there (terminal.list), when known.
// reach: herdr-core's reachability of it as the engine read it (WHR-863).
export interface MachineFacts { key: string, label: string, state: string, since?: number | null, why?: string | null, coreStartedAt?: number, live?: number, reach?: Reach }
// An unended run whose agent is not running: terminal undefined = not found.
// Not found, still there after all: seen = listed again on a re-read after a
// short grace or when asked for, wrote = its conversation file's last write,
// away = its machine out of reach since then (not back yet), unread = its
// machine did not answer when asked for this very terminal.
export interface GoneAgent { run: Pick<Run, 'id' | 'task' | 'role' | 'program' | 'machine' | 'startedAt'>, terminal?: TerminalFacts, seen?: number, wrote?: number, away?: number, unread?: true }
// The account's limit data at a time: what it says when the account was at its limit, else null.
export type LimitAt = (program: string, machine: string, at: number) => string | null

export interface Incident {
  id: string
  at: number
  machine: string // machine key, '' = the wherdr host
  label: string
  cause: Cause
  evidence: string[] // the facts it used
  tasks: string[]
  runs: string[]
  back?: string[] // its runs whose agents were there after all (foundAgain): it is closed for them
  told?: number // its Incident wake queued (incidentWake.ts)
  program?: string // login: the account's program
  renewed?: number // login: when the credentials file changed, or the user said they logged in
}

// A task whose agent an incident took (recovery.ts): waits (the engine resumes
// it once the cause is gone) while `run` is still its run; n: times in a row
// for this cause; resumedAt: the engine's last resume.
export interface Recovery { incident: string, cause: Cause, machine: string, label: string, run?: string, at: number, n: number, waits?: true, resumedAt?: number, say?: true }
// say: a reviewer restarted after a login incident, not yet told to go on (loginRestartText).
// Waiting for the engine to resume it, not for the user.
export const recovering = (t: Pick<Task, 'state' | 'run' | 'recovery' | 'stopped' | 'waitKind'>) =>
  t.state === 'waiting' && !t.waitKind && !t.stopped && !!t.recovery?.waits && t.recovery.run === t.run

// Stopped again right after the engine resumed it: the engine wakes the coordinator itself, once.
export const escalated = (t: Pick<Task, 'state' | 'run' | 'recovery'>) =>
  t.state === 'waiting' && !!t.recovery && !t.recovery.waits && t.recovery.n > 1 && t.recovery.run === t.run
// Escalated on a login failure: waits for the user (Start again in its review card, or I logged in).
export const loginStopped = (t: Pick<Task, 'state' | 'run' | 'recovery'>) => escalated(t) && t.recovery!.cause === 'login'

export const CAUSE_TEXT: Record<Cause, string> = {
  'offline': 'the machine is offline or unreachable (its herdr-core does not answer)',
  'unreachable': 'the machine was out of reach for a while (herdr-core could not read its terminals)',
  'restart': 'herdr-core or wherdr restarted (or the machine rebooted)',
  'killed': 'the agent was killed or crashed',
  'out-of-memory': 'the agent was killed: out of memory',
  'limit': 'the account reached its limit',
  'login': 'the account\'s login expired (/login once on that machine renews it)',
  'unknown': 'unknown: the facts read do not decide',
}

// A terminal herdr-core does not list yet in an agent's first seconds is not lost.
export const STARTING_MS = 30_000
// A conversation written this recently: its agent still works.
export const WROTE_MS = 60_000
// A machine back counts only once it stayed reachable this long in a row; away
// longer than AWAY_LONG_MS, its agents not found make one incident.
export const BACK_MS = 60_000, AWAY_LONG_MS = 30 * 60_000

// Why an agent whose terminal was not found is still there, or null: it is then no incident.
export function stillThere(g: GoneAgent, now: number): string | null {
  if (g.terminal) return null
  if (g.seen) return `terminal listed again at ${iso(g.seen)}`
  if (now - g.run.startedAt < STARTING_MS) return `started ${Math.round((now - g.run.startedAt) / 1000)} s ago, not listed yet`
  if (g.wrote && now - g.wrote < WROTE_MS) return `its conversation was written at ${iso(g.wrote)}`
  if (g.away != null && now - g.away < AWAY_LONG_MS) return `its machine is out of reach since ${iso(g.away)}, not back yet`
  // Not known is not gone, however long its machine stays connected without an answer.
  if (g.unread && g.away == null) return 'its machine did not answer for it: not known to be gone'
  return null
}

// macOS's power log (`pmset -g log`): Sleep, Wake (a full wake) or DarkWake
// (no display: maintenance, Power Nap), which never counts as back.
export interface Power { at: number, kind: 'Sleep' | 'Wake' | 'DarkWake', text: string }
const PMSET_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2}) (Sleep|Wake|DarkWake)\s+(.*)$/
// Its events since a time (a minute's margin), in order.
export const powerEvents = (log: string, from: number): Power[] => log.split('\n').flatMap((line) => {
  const m = PMSET_RE.exec(line.trim())
  const at = m ? Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : NaN
  return m && at >= from - 60_000 ? [{ at, kind: m[5] as Power['kind'], text: m[6]!.replace(/\s+/g, ' ').slice(0, 100) }] : []
})
// Each DarkWake's length, until the Sleep after it.
export const darkWakes = (ev: Power[]) => ev.flatMap((e, i) => {
  const end = e.kind === 'DarkWake' ? ev.slice(i + 1).find(x => x.kind === 'Sleep') : undefined
  return end ? [end.at - e.at] : []
})

// A machine's reachability as the engine reads it: ok = its last read answering;
// away = since when it is out of reach (its last read answering before), through
// brief wakes (counted), until back = answering since, BACK_MS in a row, with its
// power log read again once that minute ran (powerAt: an older read may miss a
// DarkWake or Sleep after it) and no DarkWake or Sleep last. gap: its last
// time away, once back.
export interface Reach { ok?: number, away?: number, back?: number, brief?: number, power?: Power[], powerAt?: number, gap?: Gap }
export interface Gap { from: number, to: number, brief: number, power: Power[] }
export function reachStep(r: Reach, connected: boolean, since: number | null | undefined, now: number): Reach {
  if (!connected) return { ...r, away: r.away ?? r.ok ?? now, back: undefined, brief: (r.brief ?? 0) + (r.back != null ? 1 : 0) }
  const at = typeof since === 'number' && since <= now ? since : now
  // Connected again between two reads (its connection time, when herdr-core gives one, after the last read): away from that read.
  const away = r.away ?? (typeof since === 'number' && r.ok != null && at > r.ok ? r.ok : undefined)
  if (away == null) return { ...r, ok: now }
  const last = r.power?.at(-1)
  const back = Math.max(r.back ?? at, last?.kind === 'Wake' ? last.at : 0)
  if (now - back < BACK_MS || r.powerAt == null || r.powerAt < back + BACK_MS || (last && last.kind !== 'Wake')) return { ...r, ok: now, away, back }
  return { ok: now, gap: { from: away, to: back, brief: r.brief ?? 0, power: r.power ?? [] } }
}

const dur = (ms: number) => ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`
// What the power log shows, only when it shows sleep; else nothing is guessed.
export const slept = (power: Power[]) => power.some(p => p.kind === 'Sleep')
function powerText(power: Power[], brief: number) {
  const dark = darkWakes(power)
  return [
    ...(brief ? [`${brief} brief wake${brief > 1 ? 's' : ''} ignored`] : []),
    slept(power)
      ? `its power log: ${power.slice(-6).map(p => `${p.kind} at ${iso(p.at)}`).join(', ')}${dark.length ? `; DarkWakes ignored (${dark.map(dur).join(', ')})` : ''}`
      : 'nothing read shows the machine slept',
  ].join('; ')
}
// A machine's time away said with its facts.
export const gapText = (label: string, g: Gap) =>
  `herdr-core on ${label} could not read it from ${iso(g.from)} to ${iso(g.to)} (${dur(g.to - g.from)}); ${powerText(g.power, g.brief)}`
export const awayText = (label: string, r: Reach, now: number) =>
  `herdr-core on ${label} out of reach since ${iso(r.away!)} (${dur(now - r.away!)})${r.back != null ? `, answering since ${iso(r.back)} but not back yet` : ''}; ${powerText(r.power ?? [], r.brief ?? 0)}`

const OOM_RE = /out of memory|heap out of memory|oom[- ]?kill|cannot allocate memory/i
const iso = (t: number) => new Date(t).toISOString()

function one(g: GoneAgent, m: MachineFacts, allGone: boolean, limitAt: LimitAt): { cause: Cause, fact: string } {
  const t = g.terminal, who = `${g.run.task} ${g.run.role}`
  if (!t) {
    if (m.coreStartedAt && m.coreStartedAt > g.run.startedAt)
      return { cause: 'restart', fact: `${who}: terminal not found; herdr-core on ${m.label} started at ${iso(m.coreStartedAt)}, after the agent (${iso(g.run.startedAt)})` }
    // Out of reach after the agent started: said with the gap, sleep only when its power log shows it.
    const gap = m.reach?.gap
    if (gap && gap.to >= g.run.startedAt) return { cause: 'unreachable', fact: `${who}: terminal not found; ${gapText(m.label, gap)}` }
    // A restart only with its own fact (a newer core start), never from terminals missing together.
    if (allGone) return { cause: 'unknown', fact: `${who}: terminal not found, like every other agent's on ${m.label} (none listed there now; no newer herdr-core start read)` }
    return { cause: 'unknown', fact: `${who}: terminal not found${m.coreStartedAt ? `, herdr-core on ${m.label} running since before the agent started` : ''}` }
  }
  const end = t.finished_ms ?? Date.now()
  if (t.reason && RESTART_REASONS.includes(t.reason)) return { cause: 'restart', fact: `${who}: herdr-core ended its terminal (${t.reason}) at ${iso(end)}` }
  const limit = limitAt(g.run.program, g.run.machine, end)
  if (limit) return { cause: 'limit', fact: `${who}: ended at ${iso(end)}; ${limit}` }
  const how = t.signal != null ? `signal ${t.signal}` : t.exit_code != null ? `exit code ${t.exit_code}` : t.reason ? `reason ${t.reason}` : ''
  if (t.lastLines && OOM_RE.test(t.lastLines)) return { cause: 'out-of-memory', fact: `${who}: ended (${how || 'no code'}) at ${iso(end)}, its last output says out of memory` }
  if (t.signal != null || (t.exit_code != null && t.exit_code !== 0) || t.reason === 'killed' || t.reason === 'signaled')
    return { cause: 'killed', fact: `${who}: ended with ${how} at ${iso(end)}` }
  return { cause: 'unknown', fact: `${who}: ended${how ? ` with ${how}` : ''} at ${iso(end)}, nothing says why` }
}

// The incidents of these gone agents: one per machine and cause.
// An agent still there after all (stillThere) is none.
export function diagnose(all: GoneAgent[], machines: MachineFacts[], limitAt: LimitAt, now: number): Omit<Incident, 'id'>[] {
  const out: Omit<Incident, 'id'>[] = []
  const gone = all.filter(g => !stillThere(g, now))
  for (const key of [...new Set(gone.map(g => g.run.machine))]) {
    const mine = gone.filter(g => g.run.machine === key)
    const m = machines.find(x => x.key === key) ?? { key, label: key || 'this machine', state: 'unknown' }
    const add = (cause: Cause, list: GoneAgent[], evidence: string[]) =>
      out.push({ at: now, machine: key, label: m.label, cause, evidence, tasks: [...new Set(list.map(g => g.run.task))], runs: list.map(g => g.run.id) })
    if (m.state !== 'connected') {
      add('offline', mine, [`herdr-core on ${m.label} does not answer: ${m.state}${m.since ? ` since ${iso(m.since)}` : ''}${m.why ? ` (${m.why})` : ''}`])
      continue
    }
    if (m.reach?.away != null) { add('unreachable', mine, [awayText(m.label, m.reach, now)]); continue }
    // Every agent's terminal of the machine gone at once: none missing found, and none still running there.
    const allGone = mine.length > 1 && mine.every(g => !g.terminal) && m.live === 0
    const each = mine.map(g => ({ g, ...one(g, m, allGone, limitAt) }))
    for (const cause of [...new Set(each.map(e => e.cause))]) {
      const these = each.filter(e => e.cause === cause)
      add(cause, these.map(e => e.g), these.map(e => e.fact))
    }
  }
  return out
}

// The limit data of an account's quota reading at a time: limited, or a window at 100 %.
export function limitText(q: { at: number, limited?: { resetsAt: number | null }, credits?: Quota['credits'], five: { used: number, resetsAt: number | null } | null, week: { used: number, resetsAt: number | null } | null } | null, at: number, maxAge = 15 * 60_000): string | null {
  if (!q || Math.abs(q.at - at) > maxAge) return null
  const after = (r: number | null) => r == null || r > at
  const until = (r: number | null) => (r == null ? '' : `, it resets at ${iso(r)}`)
  if (limitState(q, at) === 'reached') return `the account's reading at ${iso(q.at)} says it hit its limit${until(q.limited!.resetsAt)}`
  for (const [w, name] of [[q.five, '5-hour'], [q.week, 'weekly']] as const)
    if (w && w.used >= 100 && after(w.resetsAt)) return `the account's reading at ${iso(q.at)} has its ${name} window at ${Math.round(w.used)} %${until(w.resetsAt)}`
  return null
}

// Open: some task it hit is still on the board, not done, and still on a run the incident took
// (once started again it has a new run: closed for good, whatever it waits for later), its agent not there after all.
type TaskState = Pick<Task, 'id' | 'state' | 'step' | 'run'>
export const isOpen = (i: Incident, tasks: TaskState[]) =>
  i.tasks.some((id) => { const t = tasks.find(x => x.id === id); return !!t && !t.step?.done && !!t.run && i.runs.includes(t.run) && !i.back?.includes(t.run) })

// The line a task waits with.
export const incidentLine = (i: Pick<Incident, 'cause' | 'label'> & { program?: string }) =>
  i.cause === 'login' ? `Waiting for login: ${programName(i.program ?? 'claude')} login expired on ${i.label}` : `The agent's terminal is gone: ${CAUSE_TEXT[i.cause]} (${i.label})`

// The login incidents still holding tasks, for the home's one notice per machine and account.
export const openLogins = (incidents: Incident[], tasks: TaskState[]) =>
  incidents.filter(i => i.cause === 'login' && isOpen(i, tasks)).map(i => ({ id: i.id, program: programName(i.program ?? 'claude'), machine: i.label, tasks: i.tasks.length, ...(i.renewed ? { renewed: i.renewed } : {}) }))

// What the coordinator reads.
export const incidentView = (i: Incident, tasks: TaskState[]) =>
  ({ id: i.id, at: iso(i.at), machine: i.label, cause: i.cause, why: CAUSE_TEXT[i.cause], evidence: i.evidence, tasks: i.tasks, agents: i.runs, ...(i.back ? { stillThere: i.back } : {}), open: isOpen(i, tasks) })

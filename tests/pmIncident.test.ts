import { describe, expect, it } from 'vitest'
import { diagnose, incidentLine, isOpen, limitText, openLogins, powerEvents, reachStep, type GoneAgent, type MachineFacts } from '../shared/pm/incident'
import { parseCommand } from '../shared/pm/coordinator'

const NOW = Date.parse('2026-01-10T12:00:00Z')
const agent = (id: string, over: Partial<GoneAgent['run']> = {}, terminal?: GoneAgent['terminal']): GoneAgent =>
  ({ run: { id, task: `WEB-${id}`, role: 'worker', program: 'claude', machine: '', startedAt: NOW - 3_600_000, ...over }, ...(terminal ? { terminal } : {}) })
const host: MachineFacts = { key: '', label: 'host-a', state: 'connected', coreStartedAt: NOW - 7_200_000 }
const remote: MachineFacts = { key: 'b', label: 'host-b', state: 'connected', live: 0 }
const noLimit = () => null
const causes = (gone: GoneAgent[], machines = [host, remote], limit = noLimit) => diagnose(gone, machines, limit, NOW).map(i => [i.machine, i.cause, i.tasks])

describe('diagnose: why agents are gone', () => {
  it('machine offline: its herdr-core does not answer', () => {
    const [i] = diagnose([agent('1', { machine: 'b' }), agent('2', { machine: 'b' })], [host, { ...remote, state: 'unreachable', since: NOW - 60_000, why: 'ssh timeout' }], noLimit, NOW)
    expect(i).toMatchObject({ cause: 'offline', label: 'host-b', tasks: ['WEB-1', 'WEB-2'], runs: ['1', '2'] })
    expect(i!.evidence[0]).toMatch(/unreachable since .*ssh timeout/)
  })

  it('restart only with its own fact: a core started after the runs, or a restart reason; never every terminal missing at once', () => {
    expect(causes([agent('1')], [{ ...host, coreStartedAt: NOW - 60_000 }])).toEqual([['', 'restart', ['WEB-1']]])
    expect(causes([agent('1', { machine: 'b' }), agent('2', { machine: 'b' })], [host, { ...remote, coreStartedAt: NOW - 60_000 }])).toEqual([['b', 'restart', ['WEB-1', 'WEB-2']]])
    expect(causes([agent('1', { machine: 'b' }), agent('2', { machine: 'b' })])).toEqual([['b', 'unknown', ['WEB-1', 'WEB-2']]])
    expect(causes([agent('1', {}, { state: 'finished', reason: 'host_shutdown', exit_code: null })])).toEqual([['', 'restart', ['WEB-1']]])
  })

  it('two agents lost while others still run on the machine, or nothing known of the others: no restart', () => {
    const two = [agent('1', { machine: 'b' }), agent('2', { machine: 'b' })]
    expect(causes(two, [host, { ...remote, live: 1 }])).toEqual([['b', 'unknown', ['WEB-1', 'WEB-2']]])
    expect(causes(two, [host, { ...remote, live: undefined }])).toEqual([['b', 'unknown', ['WEB-1', 'WEB-2']]])
  })

  it('killed or crashed: an exit code or a signal; out of memory only when its output says so', () => {
    expect(causes([agent('1', {}, { state: 'finished', reason: 'exited', exit_code: 1 })])).toEqual([['', 'killed', ['WEB-1']]])
    expect(causes([agent('1', {}, { state: 'finished', reason: 'killed', signal: 9 })])).toEqual([['', 'killed', ['WEB-1']]])
    expect(causes([agent('1', {}, { state: 'finished', exit_code: 134, lastLines: 'FATAL ERROR: JavaScript heap out of memory' })])).toEqual([['', 'out-of-memory', ['WEB-1']]])
  })

  it('account limit only when the account\'s reading at that time says so', () => {
    const q = { at: NOW, five: { used: 100, resetsAt: NOW + 3_600_000 }, week: null }
    const limit = (_p: string, _m: string, at: number) => limitText(q, at)
    expect(causes([agent('1', {}, { state: 'finished', exit_code: 1, finished_ms: NOW })], [host], limit)).toEqual([['', 'limit', ['WEB-1']]])
    // A reading from hours before does not decide: the crash stays a crash.
    expect(causes([agent('1', {}, { state: 'finished', exit_code: 1, finished_ms: NOW + 5 * 3_600_000 })], [host], limit)).toEqual([['', 'killed', ['WEB-1']]])
    expect(limitText({ ...q, five: { used: 80, resetsAt: null } }, NOW)).toBeNull()
  })

  it('unknown when the facts do not decide: one terminal missing on a core older than it, an exit 0', () => {
    expect(causes([agent('1')])).toEqual([['', 'unknown', ['WEB-1']]])
    expect(causes([agent('1', {}, { state: 'finished', reason: 'exited', exit_code: 0 })])).toEqual([['', 'unknown', ['WEB-1']]])
  })

  it('one incident per machine and cause; open until a task it hit runs again', () => {
    const list = diagnose([agent('1', {}, { state: 'finished', exit_code: 2 }), agent('2'), agent('3', { machine: 'b' })], [host, { ...remote, state: 'needs_login' }], noLimit, NOW)
    expect(list.map(i => i.cause)).toEqual(['killed', 'unknown', 'offline'])
    const i = { ...list[0]!, id: 'x' }
    expect(isOpen(i, [{ id: 'WEB-1', state: 'waiting', run: '1' }])).toBe(true)
    // Started again (a new run), then waiting for a merge: closed.
    expect(isOpen(i, [{ id: 'WEB-1', state: 'waiting', run: '9' }])).toBe(false)
  })

  it('wherdr pm incidents [--since]', () => {
    expect(parseCommand(['incidents'])).toEqual({ name: 'incidents' })
    expect(parseCommand(['incidents', '--since', '2026-01-01'])).toEqual({ name: 'incidents', since: Date.parse('2026-01-01') })
    expect(parseCommand(['incidents', '--since', 'yesterday'])).toMatchObject({ error: expect.stringContaining('--since') })
  })
})

describe('a login incident names the program', () => {
  it('Claude, Codex, and any other program by its name (an unknown one never reads as Claude)', () => {
    const line = (program?: string) => incidentLine({ cause: 'login', label: 'host-a', ...(program ? { program } : {}) })
    expect(line('codex')).toBe('Waiting for login: Codex login expired on host-a')
    expect(line('claude')).toBe('Waiting for login: Claude login expired on host-a')
    expect(line()).toBe('Waiting for login: Claude login expired on host-a')
    expect(line('omp')).toBe('Waiting for login: OMP login expired on host-a')
    const login = { id: 'i1', cause: 'login' as const, label: 'host-a', program: 'omp', tasks: ['WEB-1'], runs: ['1'], at: NOW }
    expect(openLogins([login as never], [{ id: 'WEB-1', run: '1', step: {} } as never])).toMatchObject([{ id: 'i1', program: 'OMP', machine: 'host-a' }])
  })
})

describe('diagnose: an agent not found but still there, a machine out of reach (WHR-863)', () => {
  it('no incident for a terminal listed again, a recent conversation write, an agent just started, or its machine not back yet', () => {
    expect(causes([{ ...agent('1'), seen: NOW - 1000 }])).toEqual([])
    expect(causes([{ ...agent('1'), wrote: NOW - 2000 }])).toEqual([])
    expect(causes([agent('1', { startedAt: NOW - 5000 })])).toEqual([])
    expect(causes([{ ...agent('1'), away: NOW - 600_000 }])).toEqual([])
    // A conversation idle for longer, a machine away for long: they decide nothing more.
    expect(causes([{ ...agent('1'), wrote: NOW - 300_000 }])).toEqual([['', 'unknown', ['WEB-1']]])
    expect(causes([{ ...agent('1'), away: NOW - 3_600_000 }])).toEqual([['', 'unknown', ['WEB-1']]])
  })

  it('back only after a full wake and a minute in a row; DarkWakes and brief wakes ignored; the time away is the cause, with its facts', () => {
    const at = (min: number, s = 0) => NOW - 3_600_000 + min * 60_000 + s * 1000
    const pm = (t: number, kind: string, text: string) => `${new Date(t).toISOString().replace('T', ' ').slice(0, 19)} +0000 ${kind}   \t${text}`
    let r = reachStep({}, true, null, at(0))
    expect(reachStep(r, true, null, at(0, 30)).away).toBeUndefined() // read again, no connection time: still there
    r = reachStep(r, false, null, at(1)) // away from its last read answering
    r = reachStep(r, true, at(2), at(2, 30)) // a brief wake: 30 s, then away again
    r = reachStep(r, false, null, at(2, 40))
    r = reachStep(r, true, at(5), at(5)) // answers in a DarkWake: still away, whatever its length
    const log = [pm(at(0, 30), 'Sleep', 'Entering Sleep state due to Idle Sleep'), pm(at(5), 'DarkWake', 'DarkWake from Deep Idle due to RTC'), pm(at(5, 45), 'Sleep', 'Entering Sleep state'), pm(at(9), 'DarkWake', 'DarkWake due to Maintenance')].join('\n')
    r = { ...r, power: powerEvents(log, r.away!), powerAt: at(9, 5) }
    expect(reachStep(r, true, at(5), at(12)).away).toBe(at(0))
    r = { ...r, power: powerEvents(`${log}\n${pm(at(12), 'Wake', 'Wake from Deep Idle due to UserActivity')}`, r.away!), powerAt: at(12, 5) }
    expect(reachStep(r, true, at(5), at(12, 50)).away).toBe(at(0)) // 50 s after the full wake: not back yet
    // A minute after the full wake, its power log read before that minute ran: not back (a DarkWake may have come since).
    expect(reachStep(r, true, at(5), at(13, 1)).away).toBe(at(0))
    const dark = { ...r, power: powerEvents(`${log}\n${pm(at(12), 'Wake', 'Wake')}\n${pm(at(12, 50), 'DarkWake', 'DarkWake due to Maintenance')}`, r.away!), powerAt: at(13, 1) }
    expect(reachStep(dark, true, at(5), at(13, 2)).away).toBe(at(0))
    r = reachStep({ ...r, powerAt: at(13, 1) }, true, at(5), at(13, 2))
    expect(r.away).toBeUndefined()
    expect(r.gap).toMatchObject({ from: at(0), to: at(12), brief: 1 })
    const [i] = diagnose([agent('1', { machine: 'b', startedAt: at(-5) })], [host, { ...remote, live: 1, reach: r }], noLimit, NOW)
    expect(i).toMatchObject({ cause: 'unreachable', label: 'host-b' })
    expect(i!.evidence[0]).toContain('(12 min); 1 brief wake ignored; its power log: Sleep at')
    expect(i!.evidence[0]).toContain('DarkWakes ignored (45 s)')
    // Nothing read shows sleep: out of reach, said with the gap, never sleep.
    const [u] = diagnose([agent('1', { machine: 'b', startedAt: at(-5) })], [host, { ...remote, live: 1, reach: { gap: { ...r.gap!, brief: 0, power: [] } } }], noLimit, NOW)
    expect(u!.evidence[0]).toMatch(/\(12 min\); nothing read shows the machine slept$/)
  })
})

import { describe, expect, it } from 'vitest'
import { armRefusal, decide, endPush, LATE_MS, RESUME_DELAY_MS, wakeHeld, type Identity, type Now, type ResumeArm } from '../shared/resumeAtReset'
import { enqueue, tickWakes } from '../shared/pm/wakes'
import { createResumeAtReset, type ResumeEnd } from '../server/utils/resumeAtReset'
import type { Pane, Quotas } from '../shared/types'

const H = 3_600_000
const RESET = 10 * H
const limit = (extra = {}) => ({ program: 'codex' as const, resetsAt: RESET, automatic: false, source: 'screen' as const, ...extra })
const pane = (extra: Partial<Pane> = {}) => ({ id: 'p1', coreAddress: 't1', agent: 'codex', status: 'idle', title: null, cwd: '/w', agentSession: null, machine: '', usageLimit: limit(), ...extra }) as Pane
// The conversation as core identifies it (terminal.get): creation time, program's process.
const ID = { born: 5, pid: 42 }
const arm = (extra: Partial<ResumeArm> = {}): ResumeArm => ({ terminal: 't1', mode: 'resume', text: 'Go on.', program: 'codex', resetsAt: RESET, account: 'a', armedAt: H, ...ID, ...extra })
const at = (extra: Partial<Now> = {}): Now => ({ pane: pane(), identity: ID, account: 'a', readings: [], now: RESET + RESUME_DELAY_MS, ...extra })

describe('arming at a limit\'s reset', () => {
  it.each([
    ['no limit on screen', { usageLimit: undefined }, 'snooze', 'no-limit'],
    ['no reset time', { usageLimit: limit({ resetsAt: null }) }, 'snooze', 'no-reset'],
    ['a reset already passed', { usageLimit: limit({ resetsAt: 0 }) }, 'snooze', 'passed'],
    ['the agent working', { status: 'working' as const }, 'snooze', 'busy'],
    ['Claude continuing by itself: no second resume', { usageLimit: limit({ automatic: true }) }, 'resume', 'automatic'],
    ['Claude continuing by itself: snooze is fine', { usageLimit: limit({ automatic: true }) }, 'snooze', null],
    ['a resume with nothing to send', {}, 'resume', 'empty'],
  ] as const)('%s', (_name, extra, mode, refusal) => {
    expect(armRefusal(pane(extra), mode, mode === 'resume' && refusal !== 'empty' ? 'Go on.' : undefined, H, ID)).toBe(refusal)
  })
  it('a resume on a conversation core can not identify: refused; a snooze is fine', () => {
    expect(armRefusal(pane(), 'resume', 'Go on.', H, null)).toBe('unknown')
    expect(armRefusal(pane(), 'resume', 'Go on.', H, { born: 5 })).toBe('unknown')
    expect(armRefusal(pane(), 'snooze', undefined, H, null)).toBeNull()
  })
})

describe('the tick\'s decision', () => {
  it.each<[string, Partial<ResumeArm>, Partial<Now>, ReturnType<typeof decide>]>([
    ['before the reset + 1 min: waits', {}, { now: RESET + RESUME_DELAY_MS - 1 }, { do: 'wait' }],
    ['at the reset + 1 min: fires', {}, {}, { do: 'fire' }],
    ['its limit gone from the screen (plainly ready): fires', {}, { pane: pane({ usageLimit: undefined }) }, { do: 'fire' }],
    ['terminal gone', {}, { pane: undefined }, { do: 'cancel', reason: 'gone' }],
    ['agent exited (a shell now)', {}, { pane: pane({ agent: null as never }) }, { do: 'cancel', reason: 'gone' }],
    ['the same conversation moved to another space or tab (another pane id): fires', {}, { pane: pane({ id: 's7332:p1' }) }, { do: 'fire' }],
    ['another terminal took the address (created later)', {}, { identity: { ...ID, born: 9 } }, { do: 'cancel', reason: 'gone' }],
    ['the program started again in the same terminal', {}, { identity: { ...ID, pid: 43 } }, { do: 'cancel', reason: 'gone' }],
    ['identity unread at the reset: a resume waits', {}, { identity: null }, { do: 'wait' }],
    ['identity unread at the reset: a snooze still ends', { mode: 'snooze', text: undefined }, { identity: null }, { do: 'fire' }],
    ['a resume set before identities were kept: never typed', { born: undefined, pid: undefined }, {}, { do: 'cancel', reason: 'gone' }],
    ['the agent started working', {}, { pane: pane({ status: 'working' }) }, { do: 'cancel', reason: 'working' }],
    ['another account', {}, { account: 'b' }, { do: 'cancel', reason: 'account' }],
    ['account unknown now: not a change', {}, { account: null }, { do: 'fire' }],
    ['screen reset moved by over 5 min', {}, { pane: pane({ usageLimit: limit({ resetsAt: RESET + 6 * 60_000 }) }), now: H * 2 }, { do: 'cancel', reason: 'moved' }],
    ['screen reset within 5 min: kept', {}, { pane: pane({ usageLimit: limit({ resetsAt: RESET + 4 * 60_000 }) }), now: H * 2 }, { do: 'wait' }],
    ['a newer account reading still limited past it', {}, { readings: [{ at: 2 * H, limited: { resetsAt: RESET + H } }] }, { do: 'cancel', reason: 'moved' }],
    ['an account reading from before the arm does not count', {}, { readings: [{ at: 0, limited: { resetsAt: RESET + H } }] }, { do: 'fire' }],
    ['a question on screen: waits', {}, { pane: pane({ status: 'blocked' }) }, { do: 'wait' }],
    ['past 6 h after the reset (wherdr was down): expires', {}, { now: RESET + RESUME_DELAY_MS + LATE_MS + 1 }, { do: 'cancel', reason: 'late' }],
    ['past the reset, the screen re-read a day later: fires', {}, { pane: pane({ usageLimit: limit({ resetsAt: RESET + 24 * H }) }) }, { do: 'fire' }],
    ['being typed: waits for its send', { sending: true }, {}, { do: 'wait' }],
  ])('%s', (_name, a, n, d) => {
    expect(decide(arm(a), at(n))).toEqual(d)
  })
})

describe('the store', () => {
  const quotas = { claude: null, codex: null, accounts: [{ key: 'a', program: 'codex', machines: [''] }] } as Quotas
  function setup(clock: { t: number }, disk: { arms: unknown }, send = async (_p: Pane, _t: string, _id: string) => {}, identity: { id: Identity | null } = { id: ID }) {
    const sent: string[] = []
    const ended: ResumeEnd[] = []
    const r = createResumeAtReset({
      send: async (p, t, id) => { sent.push(`${t}|${id}`); await send(p, t, id) },
      quotas: () => quotas,
      identity: async () => identity.id,
      now: () => clock.t,
      store: { load: () => disk.arms, save: (a) => { disk.arms = JSON.parse(JSON.stringify(a)) } },
      ended: e => ended.push(e),
    })
    return { r, sent, ended }
  }

  it('types the confirmed text once at the reset, never twice', async () => {
    const clock = { t: H }, disk = { arms: null as unknown }
    const { r, sent, ended } = setup(clock, disk)
    const a = await r.arm(pane(), 'resume', 'Go on.')
    expect(a).toMatchObject({ account: 'a', resetsAt: RESET, text: 'Go on.', ...ID })
    const panes = [pane()]
    r.apply(panes)
    expect(panes[0]!.resumeAt).toEqual({ mode: 'resume', resetsAt: RESET, armedAt: H, text: 'Go on.' })
    await r.tick({ panes: [pane()] })
    expect(sent).toEqual([])
    clock.t = RESET + RESUME_DELAY_MS
    await Promise.all([r.tick({ panes: [pane()] }), r.tick({ panes: [pane()] })])
    await r.tick({ panes: [pane()] })
    expect(sent).toEqual([`Go on.|w-r${H.toString(36)}`])
    expect(ended.map(e => e.outcome)).toEqual(['fired'])
    expect(disk.arms).toEqual([])
  })

  it('a snooze sends nothing and ends when the limit lifts', async () => {
    const clock = { t: H }, disk = { arms: null as unknown }
    const { r, sent, ended } = setup(clock, disk)
    await r.arm(pane(), 'snooze')
    clock.t = RESET + RESUME_DELAY_MS
    await r.tick({ panes: [pane()] })
    expect(sent).toEqual([])
    expect(ended.map(e => [e.arm.mode, e.outcome])).toEqual([['snooze', 'fired']])
  })

  it('a failed send is never retried', async () => {
    const clock = { t: H }, disk = { arms: null as unknown }
    const { r, sent, ended } = setup(clock, disk, async () => { throw new Error('timeout') })
    await r.arm(pane(), 'resume', 'Go on.')
    clock.t = RESET + RESUME_DELAY_MS
    await r.tick({ panes: [pane()] })
    await r.tick({ panes: [pane()] })
    expect(sent).toHaveLength(1)
    expect(ended.map(e => e.outcome)).toEqual(['failed'])
  })

  it('after a restart: an arm before its reset waits, one past it fires on return', async () => {
    const disk = { arms: null as unknown }
    await setup({ t: H }, disk).r.arm(pane(), 'resume', 'Go on.')
    const before = setup({ t: 2 * H }, disk)
    await before.r.tick({ panes: [pane()] })
    expect(before.sent).toEqual([])
    expect(disk.arms).toHaveLength(1)
    const after = setup({ t: RESET + 2 * H }, disk)
    await after.r.tick({ panes: [pane()] })
    expect(after.sent).toHaveLength(1)
  })

  it('herdr-core unreadable (no panes yet after a restart): arms are kept', async () => {
    const disk = { arms: null as unknown }
    await setup({ t: H }, disk).r.arm(pane(), 'resume', 'Go on.')
    const after = setup({ t: RESET + 2 * H }, disk)
    await after.r.tick({ ok: false, panes: [] })
    expect(after.ended).toEqual([])
    expect(disk.arms).toHaveLength(1)
    await after.r.tick({ panes: [pane({ usageLimit: limit({ resetsAt: RESET + 24 * H }) })] })
    expect(after.sent).toHaveLength(1)
  })

  it('after a restart: a send it cut is never typed again', async () => {
    const disk = { arms: [{ ...arm(), sending: true }] as unknown }
    const { r, sent, ended } = setup({ t: RESET + 2 * H }, disk)
    await r.tick({ panes: [pane()] })
    expect(sent).toEqual([])
    expect(ended.map(e => e.outcome)).toEqual(['unseen'])
    expect(disk.arms).toEqual([])
  })

  it('never types into another conversation that took the address', async () => {
    const clock = { t: H }, disk = { arms: null as unknown }, identity = { id: ID as Identity | null }
    const { r, sent, ended } = setup(clock, disk, undefined, identity)
    await r.arm(pane(), 'resume', 'Go on.')
    clock.t = RESET + RESUME_DELAY_MS
    identity.id = { born: 9, pid: 77 } // another terminal at 't1', idle, no limit shown
    await r.tick({ panes: [pane({ id: 'p2', usageLimit: undefined })] })
    expect(sent).toEqual([])
    expect(ended.map(e => e.outcome)).toEqual(['gone'])
  })

  it('the person writing cancels at once, and a restart does not bring the arm back', async () => {
    const disk = { arms: null as unknown }
    const { r, ended } = setup({ t: H }, disk)
    await r.arm(pane(), 'resume', 'Go on.')
    expect(r.cancel('t1', 'wrote')).toBe(true)
    expect(ended.map(e => e.outcome)).toEqual(['wrote'])
    const after = setup({ t: RESET + RESUME_DELAY_MS }, disk)
    await after.r.tick({ panes: [pane()] })
    expect(after.sent).toEqual([])
  })

  it('Cancel removes the arm; a new arm replaces the old one', async () => {
    const disk = { arms: null as unknown }
    const { r, ended } = setup({ t: H }, disk)
    await r.arm(pane(), 'snooze')
    await r.arm(pane(), 'resume', 'Go on.')
    expect(r.get('t1')?.mode).toBe('resume')
    expect(r.cancel('t1')).toBe(true)
    expect(r.cancel('t1')).toBe(false)
    expect(ended.map(e => e.outcome)).toEqual(['user'])
    await expect(r.arm(pane({ usageLimit: undefined }), 'snooze')).rejects.toThrow('no usage limit')
  })
})

describe('pushes and coordinator wakes', () => {
  it('pushes the limit lifted, resumed, a cancel to know of and a failed send; nothing for a silent cancel', () => {
    const ev = (mode: 'snooze' | 'resume', o: Parameters<typeof endPush>[1]) => endPush({ mode, text: 'Go on.' }, o)?.event ?? null
    expect([ev('snooze', 'fired'), ev('resume', 'fired'), ev('resume', 'moved'), ev('snooze', 'account'), ev('resume', 'late'), ev('resume', 'unseen'), ev('resume', 'failed')])
      .toEqual(['needs-you', 'finished', 'needs-you', 'needs-you', 'needs-you', 'needs-you', 'needs-you'])
    expect([ev('resume', 'user'), ev('resume', 'wrote'), ev('resume', 'working'), ev('snooze', 'gone')]).toEqual([null, null, null, null])
    expect(endPush({ mode: 'resume', text: 'Go on.' }, 'fired')?.body).toBe('Sent: Go on.')
  })

  it('a coordinator\'s wake is held while it is on the limit, never cancels the arm, and is delivered after the resume', async () => {
    const clock = { t: H }, sent: string[] = []
    const r = createResumeAtReset({ send: async (_p, t) => { sent.push(t) }, quotas: () => null, identity: async () => ID, now: () => clock.t })
    await r.arm(pane(), 'resume', 'Go on.')
    let q = [enqueue([], 'CO', ['Step check'], H, 'w1')]
    const wakeTick = () => {
      const res = tickWakes(q, 'CO', { status: 'idle', now: clock.t, held: wakeHeld(pane(), !!r.get('t1'), clock.t) })
      q = [...q.filter(w => !res.changed.some(c => c.id === w.id)), ...res.changed]
      return res.deliver?.id
    }
    clock.t = 2 * H
    expect(wakeTick()).toBeUndefined()
    await r.tick({ panes: [pane()] })
    expect(r.get('t1')).toBeDefined()
    clock.t = RESET + RESUME_DELAY_MS
    expect(wakeTick()).toBeUndefined()
    await r.tick({ panes: [pane()] })
    expect(sent).toEqual(['Go on.'])
    expect(wakeTick()).toBe('w1')
    // An unknown reset holds nothing.
    expect(wakeHeld(pane({ usageLimit: limit({ resetsAt: null }) }), false, H)).toBe(false)
  })

  it('a limit screen re-read after its reset (a bare time rolled to the next day) holds no wake', () => {
    const rolled = pane({ usageLimit: limit({ resetsAt: RESET + 24 * H }) }), now = RESET + H
    expect(wakeHeld(rolled, false, now)).toBe(true) // what the screen alone says
    expect(wakeHeld(rolled, false, now, RESET)).toBe(false) // the reset first seen has passed
    // After a restart: the account reading's own reset passed a day before the screen's.
    const codex = { limited: { resetsAt: RESET }, at: RESET - 2 * H, five: null, week: null }
    expect(wakeHeld(rolled, false, now, undefined, [codex])).toBe(false)
    expect(wakeHeld(pane(), false, RESET - H, RESET, [codex])).toBe(true)
    // Claude: no `limited`, its 5-hour window's reset passed a day before the screen's (first seen already rolled).
    const claude = { at: RESET - 2 * H, five: { used: 100, resetsAt: RESET, minutes: 300 }, week: null }
    expect(wakeHeld(rolled, false, now, RESET + 24 * H, [claude])).toBe(false)
  })
})

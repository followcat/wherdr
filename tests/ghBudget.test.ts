// GitHub calls under load (WHR-796): one shared block per machine and quota
// bucket, a cap on scripts at once with a slot kept for the user, joined
// reads, and the pace of a task's PR reads.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GH_SLOTS, SPEND_MS, buckets, budgeted, ghSpend, limited, resetGhBudget, spendLine } from '../server/utils/ghBudget'
import { LIMIT_LOG, SCRIPT, limitNote, limitUntil, prBatchQuery, readPrBatch, type ShellResult } from '../shared/pm/actions'
import { IDLE_MAX_MS, MERGED_MS, QUIET_MS, prPace } from '../shared/pm/mechanic'

const LIMIT = { code: 1, out: 'GraphQL: API rate limit already exceeded for user ID 1.' }
// A shell that records each script it runs and answers from `answer`, or waits for `hold`.
function shell(answer: (script: string) => ShellResult = () => ({ code: 0, out: 'ok' })) {
  const ran: string[] = [], held: (() => void)[] = []
  let hold = false
  const sh = async (script: string) => {
    if (script === SCRIPT.rateUsed) return { code: 1, out: '' } // the spend's account reading, apart
    ran.push(script)
    if (hold && script !== SCRIPT.rateReset) await new Promise<void>(r => held.push(r))
    return answer(script)
  }
  return { sh, ran, held, holdAll: () => { hold = true }, free: () => { hold = false; held.splice(0).forEach(r => r()) } }
}
const flush = () => new Promise(r => setTimeout(r, 0))

describe('GitHub budget', () => {
  beforeEach(resetGhBudget)

  it('sorts gh calls into quota buckets', () => {
    expect(buckets(SCRIPT.prInfo)).toEqual(['graphql'])
    expect(buckets(SCRIPT.pr)).toEqual(['core', 'graphql'])
    expect(buckets(SCRIPT.ghRuns)).toEqual(['core'])
    expect(buckets(SCRIPT.rateReset)).toEqual([]) // costs no quota, never blocked
    expect(buckets(SCRIPT.push)).toEqual([])
    expect(limited('You have exceeded a secondary rate limit.', ['core'])).toEqual(['core', 'graphql', 'search'])
    expect(limited("invalid character 'S' looking for beginning of value", ['core'])).toEqual(['core', 'graphql', 'search'])
    expect(limited('HTTP 403: API rate limit exceeded', ['core', 'graphql'])).toEqual(['core'])
  })

  it('blocks the bucket until the quota resets, for every task of the machine, with one probe', async () => {
    const reset = Math.floor(Date.now() / 1000) + 600
    const s = shell(sc => (sc === SCRIPT.rateReset ? { code: 0, out: String(reset) } : sc === SCRIPT.prInfo ? LIMIT : { code: 0, out: 'ok' }))
    const a = budgeted(s.sh, 'm1')
    const first = await a(SCRIPT.prInfo, ['wt1', 'b1'])
    expect(first.err).toMatch(/retry after (59\d|60\d) s/) // the reset, for pmActions' wait
    // Another task's GraphQL read: refused at once, gh not run.
    const second = await budgeted(s.sh, 'm1')(SCRIPT.prClosed, ['wt2', 'b2'])
    expect(second).toMatchObject({ code: 1, out: expect.stringMatching(/^GitHub rate limit: gh not run, retry after \d+ s$/) })
    expect(s.ran.filter(x => x === SCRIPT.rateReset)).toHaveLength(1)
    expect(s.ran).not.toContain(SCRIPT.prClosed)
    // REST and another machine still run.
    expect((await a(SCRIPT.ghRuns, ['wt1', '', ''])).code).toBe(0)
    expect((await budgeted(s.sh, 'm2')(SCRIPT.prClosed, ['wt2', 'b2'])).code).toBe(0)
  })

  it('waits Retry-After when GitHub states it, without asking the quota', async () => {
    const s = shell(() => ({ code: 1, out: 'You have exceeded a secondary rate limit. Retry-After: 90' }))
    expect((await budgeted(s.sh, undefined)(SCRIPT.prInfo, ['wt', 'b'])).err).toBe('retry after 90 s')
    expect(s.ran).not.toContain(SCRIPT.rateReset)
    expect((await budgeted(s.sh, undefined)(SCRIPT.ghRuns, ['wt', '', ''])).out).toBe('GitHub rate limit: gh not run, retry after 90 s')
  })

  it('runs at most GH_SLOTS scripts at once, the last slot kept for the user', async () => {
    const s = shell()
    s.holdAll()
    const bg = budgeted(s.sh, undefined), user = budgeted(s.sh, undefined, 'user')
    const all = Array.from({ length: GH_SLOTS + 1 }, (_, i) => bg(SCRIPT.merge, [`wt${i}`]))
    await flush()
    expect(s.ran).toHaveLength(GH_SLOTS - 1)
    const mine = user(SCRIPT.merge, ['mine'])
    await flush()
    expect(s.ran).toHaveLength(GH_SLOTS) // the user's merge goes through while the others wait
    s.free()
    await Promise.all([...all, mine])
    expect(s.ran).toHaveLength(GH_SLOTS + 2)
  })

  it('joins a read already running with the same arguments', async () => {
    const s = shell()
    s.holdAll()
    const sh = budgeted(s.sh, undefined)
    const reads = [sh(SCRIPT.prInfo, ['wt', 'b']), sh(SCRIPT.prInfo, ['wt', 'b']), sh(SCRIPT.prInfo, ['wt', 'c'])]
    await flush()
    s.free()
    await Promise.all(reads)
    expect(s.ran).toHaveLength(2)
  })

  it('paces a PR read by its state', () => {
    const pr = { url: 'u', baseRefName: 'main', headRefOid: 'h', mergeStateStatus: 'CLEAN' }
    expect(prPace(undefined, 'h', 0.5)).toBe(0)
    expect(prPace({ ...pr, statusCheckRollup: [{ name: 'ci', status: 'IN_PROGRESS' }] }, 'h', 0.5)).toBe(0)
    expect(prPace({ ...pr, mergeStateStatus: 'UNKNOWN' }, 'h', 0.5)).toBe(0)
    expect(prPace(pr, 'other', 0.5)).toBe(0) // not pushed yet
    expect(prPace(pr, 'h', 0.5)).toBe(QUIET_MS)
    expect(prPace({ ...pr, merged: true }, 'h', 0.5)).toBe(MERGED_MS)
    expect(prPace(pr, 'h', 0)).toBe(QUIET_MS * 0.75) // ±25%
  })

  // WHR-854: only the queue's first in line (and a PR whose checks run) is read
  // each tick; one that waits its turn, or did not change, backs off to 10 min.
  it('reads the merge queue\'s first each tick and backs off on the others while they do not change', () => {
    const pr = { url: 'u', baseRefName: 'main', headRefOid: 'h', mergeStateStatus: 'CLEAN' }
    expect(prPace(pr, 'h', 0.5, { queue: 1 })).toBe(0)
    expect(prPace(pr, 'h', 0.5, { queue: 1, queueOut: 'blocked by the branch rules', same: 1 })).toBe(QUIET_MS * 2)
    expect(prPace({ ...pr, statusCheckRollup: [{ name: 'ci', status: 'IN_PROGRESS' }] }, 'h', 0.5, { queue: 4, same: 9 })).toBe(0)
    expect([0, 1, 2, 3, 9].map(same => prPace(pr, 'h', 0.5, { queue: 3, same }) / 60_000)).toEqual([2, 4, 8, 10, 10])
    expect(IDLE_MAX_MS).toBe(10 * 60_000)
  })

  it('reads every queued branch\'s open PR in one GraphQL answer', () => {
    const q = prBatchQuery(2)
    expect(q).toContain('$b0:String!,$b1:String!')
    expect(q).toContain('p1:pullRequests(headRefName:$b1,states:OPEN,first:1')
    const pr = (n: number, rollup: unknown) => ({ url: `u${n}`, baseRefName: 'v3', headRefOid: `h${n}`, mergeStateStatus: 'BEHIND', additions: 3, deletions: 1,
      baseRef: { target: { oid: 'tip' } }, files: { nodes: [{ path: 'a.ts' }] }, commits: { nodes: [{ commit: { oid: 'c1' } }, { commit: { oid: 'c2' } }] },
      tip: { nodes: [{ commit: { statusCheckRollup: rollup } }] } })
    const out = JSON.stringify({ data: { repository: {
      p0: { nodes: [pr(0, { contexts: { nodes: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }, { context: 'deploy', state: 'PENDING' }] } })] },
      p1: { nodes: [] },
      p2: { nodes: [pr(2, null)] },
    } } })
    expect(readPrBatch(out, 3)).toEqual([
      { url: 'u0', baseRefName: 'v3', headRefOid: 'h0', mergeStateStatus: 'BEHIND', additions: 3, deletions: 1, baseTip: 'tip', files: [{ path: 'a.ts' }], commits: [{ oid: 'c1' }, { oid: 'c2' }],
        statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }, { context: 'deploy', state: 'PENDING' }] },
      null, // no open PR: prInfo looks for a merged one
      expect.objectContaining({ url: 'u2', statusCheckRollup: [] }),
    ])
    expect(readPrBatch(out, 4)).toBeUndefined() // a branch missing from the answer
    expect(readPrBatch(JSON.stringify({ data: null, errors: [{ type: 'RATE_LIMITED' }] }), 1)).toBeUndefined()
    expect(readPrBatch('GraphQL: API rate limit already exceeded', 1)).toBeUndefined()
  })

  it('says a GitHub limit on the PR read once when it starts and once when it ends', () => {
    const now = 1_000_000
    const until = limitUntil({ code: 1, out: 'GitHub rate limit: gh not run, retry after 600 s' }, now)!
    expect(until).toBe(now + 600_000)
    expect(limitUntil({ code: 1, out: 'GraphQL: API rate limit already exceeded' }, now)).toBe(now + 60_000) // no stated wait: a minute
    expect(limitUntil({ code: 1, out: 'not found' }, now)).toBeUndefined()
    expect(limitNote(undefined, until)).toEqual({ limited: until, log: LIMIT_LOG.on })
    expect(limitNote(until, until)).toBeUndefined() // each minute after: no line
    expect(limitNote(until, until + 5_000)).toEqual({ limited: until + 5_000 })
    expect(limitNote(until, undefined)).toEqual({ log: LIMIT_LOG.off })
    expect(limitNote(undefined, undefined)).toBeUndefined()
  })

  it('counts the engine\'s gh calls by bucket, purpose and task, beside the account\'s GraphQL points', async () => {
    const s = shell()
    const sh = budgeted(s.sh, 'm1')
    await sh(SCRIPT.prBatch, ['/home/user/project/worktrees/WH-1', 'q', 'b'])
    await sh(SCRIPT.ghRuns, ['/home/user/project/worktrees/WH-2', 'b', ''])
    await sh(SCRIPT.push, ['/home/user/project/worktrees/WH-2', 'b']) // no gh: not counted
    const w = ghSpend('m1')!
    expect(w).toMatchObject({ calls: { graphql: 1, core: 1 }, by: { prBatch: 1, ghRuns: 1 }, tasks: { 'WH-1': 1, 'WH-2': 1 }, blocked: 0 })
    const line = (start: { used: number, reset: number } | undefined, end?: { used: number, reset: number }) => spendLine('m1', { ...w, start }, w.since + SPEND_MS, end)
    expect(line({ used: 400, reset: 50 }, { used: 900, reset: 50 })).toBe('[gh] engine on m1, last 10 min: graphql 1, core 1; by purpose prBatch 1, ghRuns 1; by task WH-1 1, WH-2 1; 0 held by a limit; account GraphQL: 500 points meanwhile (900 this hour)')
    expect(line({ used: 400, reset: 50 }, { used: 30, reset: 99 })).toContain('account GraphQL: 30 points since its hourly reset, within the window')
    // Never a negative spend: a reading from another of GitHub's counters is said as such.
    expect(line({ used: 100, reset: 50 }, { used: 10, reset: 50 })).toContain('readings disagree (100 then 10 this hour')
    expect(line(undefined, { used: 10, reset: 50 })).toContain('10 points this hour (no reading when the window opened)')
    expect(buckets(SCRIPT.rateUsed)).toEqual([])
  })

  // Review of WHR-854: two machines (two gh accounts) never share a window nor a reading.
  it('keeps each machine\'s calls and account readings apart, each window starting from the reading that closed the last', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const machine = (readings: number[]) => async (script: string) =>
        (script === SCRIPT.rateUsed ? { code: 0, out: `${readings.shift()} 50` } : { code: 0, out: 'ok' })
      const a = budgeted(machine([100, 160]), 'm1'), b = budgeted(machine([10, 12]), 'm2')
      const later = async () => { vi.setSystemTime(Date.now() + SPEND_MS); await flush() }
      await a(SCRIPT.prInfo, ['/w/WH-1', 'b'])
      await b(SCRIPT.prInfo, ['/w/WH-2', 'b'])
      await later()
      await a(SCRIPT.ghRuns, ['/w/WH-1', 'b', '']) // closes m1's first window (read: 100), counted in its next
      await b(SCRIPT.ghRuns, ['/w/WH-2', 'b', ''])
      await b(SCRIPT.prInfo, ['/w/WH-3', 'b'])
      await flush()
      await later()
      await a(SCRIPT.prInfo, ['/w/WH-1', 'b'])
      await b(SCRIPT.prInfo, ['/w/WH-2', 'b'])
      await flush()
      expect(info.mock.calls.map(c => String(c[0]))).toEqual([
        '[gh] engine on m1, last 10 min: graphql 1; by purpose prInfo 1; by task WH-1 1; 0 held by a limit; account GraphQL: 100 points this hour (no reading when the window opened)',
        '[gh] engine on m2, last 10 min: graphql 1; by purpose prInfo 1; by task WH-2 1; 0 held by a limit; account GraphQL: 10 points this hour (no reading when the window opened)',
        '[gh] engine on m1, last 10 min: core 1; by purpose ghRuns 1; by task WH-1 1; 0 held by a limit; account GraphQL: 60 points meanwhile (160 this hour)',
        '[gh] engine on m2, last 10 min: core 1, graphql 1; by purpose ghRuns 1, prInfo 1; by task WH-2 1, WH-3 1; 0 held by a limit; account GraphQL: 2 points meanwhile (12 this hour)',
      ])
    } finally { info.mockRestore(); vi.useRealTimers() }
  })
})

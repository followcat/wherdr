import { describe, expect, it, vi } from 'vitest'
import { createAgyQuotaReader, parseAgyUsage, type AgyUsageRunResult } from '../server/utils/agyQuotas'
import { quotaRows, tabQuotaRows } from '../app/utils/quotas'
import type { Quotas } from '../shared/types'

const SAMPLE = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.66, reset_time: '2026-12-20T03:23:23Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 0.87, reset_time: '2026-12-14T21:46:31Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.46, reset_time: '2026-12-16T16:28:26Z' },
            { id: '3p-5h', window: '5h', remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
})

const AT = Date.parse('2026-12-14T17:25:00Z')

describe('parseAgyUsage', () => {
  it('parses Gemini and Claude/GPT 5h and weekly quota windows', () => {
    const groups = parseAgyUsage(SAMPLE, AT)!
    expect(groups).toHaveLength(2)

    expect(groups[0]).toMatchObject({
      id: 'gemini',
      label: 'Gemini',
      name: 'Gemini Models',
      at: AT,
      five: { resetsAt: Date.parse('2026-12-14T21:46:31Z'), minutes: 300 },
      week: { resetsAt: Date.parse('2026-12-20T03:23:23Z'), minutes: 10080 },
    })
    expect(groups[0]!.five!.used).toBeCloseTo(13, 5)
    expect(groups[0]!.week!.used).toBeCloseTo(34, 5)

    expect(groups[1]).toMatchObject({
      id: '3p',
      label: 'Cl/GPT',
      name: 'Claude and GPT models',
      at: AT,
      five: { used: 0, resetsAt: null, minutes: 300, fresh: true },
      week: { resetsAt: Date.parse('2026-12-16T16:28:26Z'), minutes: 10080 },
    })
    expect(groups[1]!.week!.used).toBeCloseTo(54, 5)
  })

  it('tolerates leading non-JSON output and rejects failures or impossible reset times', () => {
    expect(parseAgyUsage(`spinner...\n${SAMPLE}`, AT)).toHaveLength(2)
    expect(parseAgyUsage(JSON.stringify({ status: 'ERROR' }), AT)).toBeNull()
    expect(parseAgyUsage('not json', AT)).toBeNull()

    const farFuture = JSON.stringify({
      status: 'SUCCESS',
      command: {
        data: {
          groups: [{
            name: 'Gemini Models',
            buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.5, reset_time: '2027-01-01T00:00:00Z' }],
          }],
        },
      },
    })
    const parsed = parseAgyUsage(farFuture, AT)!
    expect(parsed[0]!.five!.resetsAt).toBeNull()
  })
})

describe('createAgyQuotaReader', () => {
  it('waits on cold start, serves cached values within TTL, and refreshes stale values in the background', async () => {
    let clock = AT
    let call = 0
    const onUpdate = vi.fn()
    let finishSecond!: (r: AgyUsageRunResult) => void
    const run = vi.fn(async (): Promise<AgyUsageRunResult> => {
      call++
      if (call === 1) return { status: 'ok', groups: parseAgyUsage(SAMPLE, clock)! }
      return new Promise<AgyUsageRunResult>((resolve) => { finishSecond = resolve })
    })
    const reader = createAgyQuotaReader({ run, now: () => clock, onUpdate, refreshMs: 300_000, coldWaitMs: 1000 })

    // Cold read waits and returns both groups.
    const first = await reader.read([])
    expect(first?.map(g => g.id)).toEqual(['gemini', '3p'])
    expect(run).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledTimes(1)

    // Within TTL: instant cache hit.
    clock += 60_000
    expect(await reader.read([])).toBe(first)
    expect(run).toHaveBeenCalledTimes(1)

    // Past TTL: returns previous groups immediately while refreshing in background.
    clock += 300_000
    const stale = await reader.read([])
    expect(stale).toBe(first)
    expect(run).toHaveBeenCalledTimes(2)

    const updated = parseAgyUsage(SAMPLE.replace('0.87', '0.5'), clock)!
    finishSecond({ status: 'ok', groups: updated })
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2))
    expect((await reader.read([]))![0]!.five!.used).toBeCloseTo(50, 5)
  })

  it('keeps the last good reading when a refresh fails and backs off retries', async () => {
    let clock = AT
    let fail = false
    const run = vi.fn(async (): Promise<AgyUsageRunResult> => (fail
      ? { status: 'error' }
      : { status: 'ok', groups: parseAgyUsage(SAMPLE, clock)! }))
    const reader = createAgyQuotaReader({ run, now: () => clock, refreshMs: 60_000, errorRetryMs: 120_000, coldWaitMs: 1000 })

    const good = await reader.read([])
    expect(good).toHaveLength(2)

    fail = true
    clock += 61_000
    expect(await reader.read([])).toBe(good)
    expect(run).toHaveBeenCalledTimes(2)

    // Backoff prevents immediate re-runs after an error.
    clock += 30_000
    expect(await reader.read([])).toBe(good)
    expect(run).toHaveBeenCalledTimes(2)
  })
})

describe('agy rows in quotaRows and tabQuotaRows', () => {
  it('places agy groups after Claude and Codex, includes them on machine tabs, and respects hiddenAgents', () => {
    const agy = parseAgyUsage(SAMPLE, AT)!
    const q: Quotas = {
      claude: null,
      codex: { five: { used: 32, resetsAt: AT + 3600_000, minutes: 300 }, week: null, at: AT },
      agy,
    }
    const rows = quotaRows(q)
    expect(rows.map(r => [r.key, r.agent, r.groupLabel])).toEqual([
      ['codex', 'codex', undefined],
      ['agy:gemini', 'agy', 'Gemini'],
      ['agy:3p', 'agy', 'Cl/GPT'],
    ])
    expect(quotaRows(q, ['agy']).map(r => r.key)).toEqual(['codex'])
    expect(tabQuotaRows(rows, []).map(r => r.key)).toEqual(['codex', 'agy:gemini', 'agy:3p'])
  })
})

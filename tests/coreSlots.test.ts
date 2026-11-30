import { afterEach, describe, expect, it, vi } from 'vitest'
import { coreShell } from '../server/utils/coreTranscripts'
import { BACKGROUND_EXECS } from '../server/utils/coreSlots'

afterEach(() => { vi.useRealTimers() })

describe('background execs per machine', () => {
  it('keeps herdr-core slots free: reads wait their turn, and a read waiting too long is skipped', async () => {
    vi.useFakeTimers()
    const running: { on?: string, end: () => void }[] = []
    const call = <T>(_method: string, params: object) => new Promise<T>((resolve) => {
      running.push({ on: (params as { on?: string }).on, end: () => resolve({ code: 0 } as T) })
    })
    const slow = coreShell(call, 'machine-a')
    const reads = Array.from({ length: BACKGROUND_EXECS + 2 }, (_, i) => slow('true', [], { timeoutMs: i > BACKGROUND_EXECS ? 2000 : 60_000 }))
    void coreShell(call, 'machine-b')('true')
    await vi.advanceTimersByTimeAsync(0)
    const at = (on: string) => running.filter(r => r.on === on).length
    // herdr-core refuses past 16; another machine has its own slots.
    expect(BACKGROUND_EXECS).toBeLessThan(16)
    expect([at('machine-a'), at('machine-b')]).toEqual([BACKGROUND_EXECS, 1])

    await vi.advanceTimersByTimeAsync(2000)
    expect(await reads.at(-1)).toMatchObject({ code: 255, stderr: 'herdr-core: busy' })
    expect(at('machine-a')).toBe(BACKGROUND_EXECS)

    running[0]!.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(at('machine-a')).toBe(BACKGROUND_EXECS + 1)
    for (const r of running) r.end()
    expect((await Promise.all(reads.slice(0, -1))).every(r => r.code === 0)).toBe(true)
  })
})

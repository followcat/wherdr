import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coreRouteAllowed } from '../shared/coreRoutes'
import { coreState } from '../shared/coreState'
import { localFs } from '../server/utils/fsx'
import type { ExecResult, ShellExec } from '../server/utils/fsx'
import { forgetQuotas, readQuotas } from '../server/utils/quotas'
import type { QuotaMachine } from '../server/utils/quotas'
import { codexTranscript } from './codexTranscript'
import type { TranscriptOptions } from './codexTranscript'

const fixture = vi.hoisted(() => ({ machines: [] as QuotaMachine[], local: false, reads: 0, spawn: vi.fn() }))
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(), spawn: fixture.spawn,
}))
vi.mock('../server/utils/env', async (original) => ({
  ...await original<typeof import('../server/utils/env')>(), get HOME() { return home },
}))
vi.mock('../server/utils/coreQuotaMachines', async (original) => {
  const { coreQuotaMachines } = await original<typeof import('../server/utils/coreQuotaMachines')>()
  return {
    coreQuotaMachines: async (deps: Parameters<typeof coreQuotaMachines>[0]) => {
      fixture.reads++
      return fixture.local ? coreQuotaMachines(deps) : fixture.machines
    },
    coreQuotaMachineKeys: (deps: Parameters<typeof coreQuotaMachines>[0]) =>
      (fixture.local ? deps.machines() : fixture.machines).map(m => m.key),
  }
})
vi.mock('../server/utils/coreAdminDeps', () => ({
  coreAdminDeps: () => ({ machines: () => coreState([], [], {}, 'Local').machines }),
}))

const now = Date.UTC(2026, 11, 2, 12)
const hour = 3600_000
const observed = now - 2 * hour
const exec = vi.fn<ShellExec>()
const hex = (name: string) => Buffer.from(name).toString('hex')
let home: string
let machine: string
let account: string
let n = 0

function rollout({ id = account as string | null, used = 77, reset = now - hour,
  limited = false, empty = false, desktop = false, at = observed, name = 'original' } = {}) {
  const timestamp = new Date(at).toISOString()
  const dir = path.join(home, '.codex/sessions/2026/12/02')
  fs.mkdirSync(dir, { recursive: true })
  const lines = [JSON.stringify({
    type: 'session_meta', timestamp, payload: id ? { creator_account_id: id } : {},
  })]
  if (desktop) lines.push(JSON.stringify({ timestamp, payload: { type: 'token_count', info: null, rate_limits: null } }))
  else if (!empty) lines.push(JSON.stringify({
    timestamp, payload: { rate_limits: {
      primary: { used_percent: used, resets_at: reset / 1000, window_minutes: 300 },
      rate_limit_reached_type: limited ? 'rate_limit_reached' : null,
    } },
  }))
  fs.writeFileSync(path.join(dir, `rollout-${name}.jsonl`), lines.join('\n'))
}

// The app-server's answer for the signed-in workspace (`account`), as the
// script prints it. `o` overrides any part of it.
function reply(o: Partial<TranscriptOptions> = {}): ExecResult {
  return { code: 0, stdout: Buffer.from(codexTranscript({
    codexHome: path.join(home, '.codex'), before: { id: account }, resetsAt: (now + hour) / 1000, ...o,
  })) }
}

async function refreshBody(body: unknown) {
  const route = (await import('../server/api/quotas/refresh.post')).default as unknown as
    (event: undefined, body: unknown) => Promise<unknown>
  return route(undefined, body)
}

function refresh(key = machine) {
  return refreshBody({ machine: key })
}

function pendingRead() {
  let answer!: (value: ExecResult) => void
  let started!: () => void
  const startedRead = new Promise<void>(resolve => { started = resolve })
  exec.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; started() }))
  return { startedRead, finish: (r = reply()) => answer(r) }
}

// Follows the machine's file reads, to wait for the scan that ends a held read.
function trackScans() {
  const open = new Set<Promise<unknown>>()
  let calls = 0
  const spies = (['readdir', 'statMany', 'read', 'stat'] as const).map((method) => {
    const original = localFs[method] as (...args: unknown[]) => Promise<unknown>
    return vi.spyOn(localFs, method as never).mockImplementation(((...args: unknown[]) => {
      calls++
      const result = original.apply(localFs, args)
      const done = () => open.delete(result)
      open.add(result)
      result.then(done, done)
      return result
    }) as never)
  })
  return {
    // The held read has entered its scan, and no read of it is still pending.
    async idle() {
      await vi.waitFor(() => expect(calls).toBeGreaterThan(0))
      // Yield after the reads settle: their continuations start the next ones.
      do {
        await Promise.allSettled([...open])
        await new Promise(resolve => setImmediate(resolve))
      } while (open.size)
    },
    stop: () => spies.forEach(spy => spy.mockRestore()),
  }
}

beforeEach(() => {
  vi.stubGlobal('defineApi', (handler: unknown) => handler)
  vi.stubGlobal('readQuotas', readQuotas)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-refresh-'))
  machine = hex(`fixture-machine-${++n}`)
  fixture.reads = 0
  account = `synthetic-account-${n}`
  exec.mockReset().mockResolvedValue(reply())
  fixture.machines = [{ key: machine, label: 'Fixture', home, local: false, status: 'online', fs: localFs, exec }]
})

afterEach(() => {
  fixture.machines = []
  fixture.local = false
  fixture.spawn.mockReset()
  forgetQuotas()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  fs.rmSync(home, { recursive: true, force: true })
})

it('refreshes the local machine using its empty inventory key', async () => {
  fixture.local = true
  rollout()
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  })
  child.stdin.resume()
  child.stdin.once('finish', () => {
    child.stdout.end(reply().stdout)
    child.emit('close', 0)
  })
  fixture.spawn.mockReturnValueOnce(child)

  const result = { outcome: 'refreshed', observation: {
    at: now, five: { used: 3, resetsAt: now + hour, minutes: 300 }, week: null,
  } }
  expect(await refresh('')).toEqual(result)
  const get = (await import('../server/api/quotas.get')).default
  expect(await get(undefined as never)).toMatchObject({
    codex: result.observation, accounts: [{ program: 'codex', machines: [''] }],
  })
  expect(fixture.spawn).toHaveBeenCalledTimes(1)
})

it.each([undefined, null, {}, { machine: null }, { machine: 0 }])(
  'rejects a missing or non-string machine key in %j', async (body) => {
    await expect(refreshBody(body)).rejects.toMatchObject({ code: 'bad_machine' })
    expect(exec).not.toHaveBeenCalled()
    expect(fixture.spawn).not.toHaveBeenCalled()
  },
)

it.each(['not-hex', 'ab'.repeat(256), hex('unknown-machine')])(
  'refuses the machine key %s before any read or cache entry', async (key) => {
    rollout()
    await expect(refresh(key)).rejects.toMatchObject({ code: 'bad_machine' })
    expect(fixture.reads).toBe(0)
    expect(exec).not.toHaveBeenCalled()
  },
)

it('does not replay a refusal once the machine is known', async () => {
  rollout()
  await expect(refresh(hex('added-machine'))).rejects.toMatchObject({ code: 'bad_machine' })
  fixture.machines[0]!.key = hex('added-machine')
  expect(await refresh(hex('added-machine'))).toMatchObject({ outcome: 'refreshed' })
})

it.each([
  ['stale percentage', { reset: now + hour }],
  ['expired limit', { used: 100, limited: true }],
  ['expired percentage window', { at: now - 30 * 60_000 }],
  ['missing quota with an identified rollout', { empty: true }],
] as const)('refreshes a %s through the registered route', async (_label, input) => {
  rollout(input)
  expect(coreRouteAllowed('/api/quotas/refresh', 'POST')).toBe(true)
  const get = (await import('../server/api/quotas.get')).default
  await get(undefined as never) // prime the 30-second response cache
  expect(exec).not.toHaveBeenCalled()

  const result = { outcome: 'refreshed', observation: {
    at: now, five: { used: 3, resetsAt: now + hour, minutes: 300 }, week: null,
  } }
  expect(await refresh()).toEqual(result)
  expect((await get(undefined as never)).codex).toEqual(result.observation)
  expect(exec).toHaveBeenCalledTimes(1)
  expect(exec.mock.calls[0]?.[2]?.input?.toString()).toContain(
    '"method":"account/rateLimits/read","id":3,"params":{"excludeResetCreditDetails":true}',
  )
  vi.setSystemTime(now + 30_000)
  expect(await refresh()).toEqual({ outcome: 'current' })
  expect(exec).toHaveBeenCalledTimes(1)
})

it('replays the last answer within 30 seconds without reading the machine again', async () => {
  rollout()
  expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
  const scans = vi.spyOn(localFs, 'statMany')
  try {
    vi.setSystemTime(now + 30_000 - 1)
    expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
    expect(scans).not.toHaveBeenCalled()
    vi.setSystemTime(now + 30_000)
    expect(await refresh()).toEqual({ outcome: 'current' })
    expect(scans).toHaveBeenCalled()
    expect(exec).toHaveBeenCalledTimes(1)
  } finally {
    scans.mockRestore()
  }
})

it('keeps the account binding when a rollout vanishes before its stat', async () => {
  rollout()
  rollout({ name: 'vanished' })
  const vanished = path.join(home, '.codex/sessions/2026/12/02/rollout-vanished.jsonl')
  const statMany = localFs.statMany
  const scans = vi.spyOn(localFs, 'statMany').mockImplementation(async (ps) => {
    fs.rmSync(vanished, { force: true })
    return statMany(ps)
  })
  try {
    expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
  } finally {
    scans.mockRestore()
  }
})

it('preserves the old event time after a failed read and throttles retries for the account', async () => {
  rollout()
  exec.mockResolvedValueOnce({ code: 1, stdout: Buffer.alloc(0) })
  expect(await refresh()).toEqual({ outcome: 'failed' })
  expect((await readQuotas()).codex).toMatchObject({ at: observed, five: { used: 77 } })
  // An explicit answer is replayed for 30 seconds, so ask just before that.
  vi.setSystemTime(now + 15 * 60_000 - 30_000)
  expect(await refresh()).toEqual({ outcome: 'throttled' })
  expect(exec).toHaveBeenCalledTimes(1)
  vi.setSystemTime(now + 15 * 60_000)
  expect(await refresh()).toMatchObject({ outcome: 'refreshed', observation: { at: Date.now() } })
  expect(exec).toHaveBeenCalledTimes(2)
})

it('shares the passive refresh throttle with explicit requests on another machine', async () => {
  rollout({ reset: now + hour, used: 100, limited: true })
  const pending = pendingRead()
  expect((await readQuotas()).codex).toMatchObject({ at: observed, limited: { resetsAt: now + hour } })
  await pending.startedRead
  const second = hex('second-machine')
  fixture.machines.push({ key: second, label: 'Second', home, local: false, status: 'online', fs: localFs, exec })
  expect(await refresh(second)).toEqual({ outcome: 'throttled' })
  pending.finish()
  await vi.waitFor(async () => expect((await readQuotas()).codex).toMatchObject({ five: { used: 3 } }))
  expect(exec).toHaveBeenCalledTimes(1)
})

it('returns failure at the explicit deadline and ignores a late provider reply', async () => {
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(now)
  rollout()
  const pending = pendingRead()
  const request = refresh()
  await pending.startedRead
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await request).toEqual({ outcome: 'failed' })
  pending.finish()
  expect(await refresh()).toEqual({ outcome: 'throttled' })
  expect((await readQuotas()).codex).toMatchObject({ at: observed, five: { used: 77 } })
})

it('discards a reply when a different workspace starts a rollout while the RPC is in flight', async () => {
  rollout()
  const pending = pendingRead()
  expect((await readQuotas()).codex?.at).toBe(observed) // cache the old workspace
  const request = refresh()
  await pending.startedRead
  rollout({ id: 'switched-workspace', at: now, empty: true, name: 'new' })
  pending.finish()
  expect(await request).toEqual({ outcome: 'unbound' })
  expect((await readQuotas()).codex).toBeNull()
})

it('coalesces concurrent explicit requests for the same machine and account', async () => {
  rollout()
  const read = vi.spyOn(localFs, 'read')
  try {
    const pending = pendingRead()
    const first = refresh()
    await pending.startedRead
    const second = refresh()
    pending.finish()
    const results = await Promise.all([first, second])
    expect(results[0]).toMatchObject({ outcome: 'refreshed' })
    expect(results[1]).toEqual(results[0])
    expect(exec).toHaveBeenCalledTimes(1)
    // The second request joins the first without scanning the machine:
    // one head and one tail read of the rollout, then the post-reply check.
    expect(read).toHaveBeenCalledTimes(4)
  } finally {
    read.mockRestore()
  }
})

it.each([
  ['no workspace in the limits reply', { quota: null }],
  ['a quota of another workspace', { quota: 'some-other-workspace' }],
] as const)('does not publish a reply with %s', async (_label, input) => {
  rollout()
  exec.mockResolvedValueOnce(reply(input))
  expect(await refresh()).toEqual({ outcome: 'unbound' })
  expect((await readQuotas()).codex).toMatchObject({ at: observed, five: { used: 77 } })
})

const observation = { at: now, five: { used: 3, resetsAt: now + hour, minutes: 300 }, week: null }

it.each([
  ['an older rollout of this account and a newer Desktop one with no account', true],
  ['an older rollout of another account', false],
] as const)('refreshes beside %s, and never shows the older quota', async (_label, desktop) => {
  rollout({ used: 77 })
  if (desktop) {
    rollout({ id: null, desktop: true, at: now - 60_000, name: 'desktop' })
    expect((await readQuotas()).codex).toBeNull() // passive: the newest conversation has no identity
  } else exec.mockResolvedValueOnce(reply({ before: { id: 'workspace-b' } }))
  expect(await refresh()).toEqual({ outcome: 'refreshed', observation })
  expect((await readQuotas()).codex).toMatchObject({ five: { used: 3 } })
  expect(exec).toHaveBeenCalledTimes(1)
})

it('refreshes a machine with no Codex history at all', async () => {
  expect(await refresh()).toEqual({ outcome: 'refreshed', observation })
  expect((await readQuotas()).codex).toMatchObject({ five: { used: 3 } })
})

it.each([
  ['a conversation of another account', { id: 'later-workspace', used: 21 }, { five: { used: 21 } }],
  ['a new conversation that names no account', { id: null, desktop: true }, null],
] as const)('retires an observation when %s begins, for good', async (_label, input, shown) => {
  const eio = () => vi.spyOn(localFs, 'readdir').mockRejectedValue(Object.assign(new Error('synthetic'), { code: 'EIO' }))
  rollout({ used: 77 }) // an older reading of another account, cached by the passive scan
  expect((await readQuotas()).codex).toMatchObject({ five: { used: 77 } })
  exec.mockResolvedValueOnce(reply({ before: { id: 'workspace-b' }, used: 100, reached: 'rate_limit_reached', resetsAt: (now + 10 * hour) / 1000 }))
  expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
  vi.setSystemTime(now + 2 * hour) // the observation is stale: a background read starts, held
  const pending = pendingRead()
  await readQuotas(true)
  await pending.startedRead
  rollout({ ...input, reset: now + 4 * hour, at: Date.now(), name: 'later' })
  const read = (await readQuotas(true)).codex
  if (shown) expect(read).toMatchObject(shown)
  else expect(read).toBeNull()
  fs.rmSync(path.join(home, '.codex/sessions/2026/12/02/rollout-later.jsonl'))
  const scans = trackScans()
  try {
    pending.finish() // the answer of the older read, last: it applies to nothing
    await scans.idle() // it has ended, through its scan
  } finally {
    scans.stop()
  }
  // A failed scan shows nothing: not the observation, not the older 77 % reading.
  const scan = eio()
  try {
    expect((await readQuotas(true)).codex).toBeNull()
  } finally {
    scan.mockRestore()
  }
  // And once the scan works again, only the conversation's own reading is left.
  expect((await readQuotas(true)).codex).toMatchObject({ five: { used: 77 } })
  expect(exec).toHaveBeenCalledTimes(2)
})

it.each([
  ['its reading', undefined],
  ['a sign-out', { before: { type: null, id: null } }],
] as const)('rejects the late completion of an older read, %s, whatever the throttle key it ran under', async (_label, late) => {
  // A background read for workspace A is held; the machine then reads as B
  // through an explicit refresh (no rollout names A any more: the machine key).
  rollout({ reset: now + hour, used: 100, limited: true })
  const pending = pendingRead()
  expect((await readQuotas()).codex).toMatchObject({ limited: { resetsAt: now + hour } })
  await pending.startedRead
  fs.rmSync(path.join(home, '.codex/sessions/2026/12/02/rollout-original.jsonl'))
  exec.mockResolvedValueOnce(reply({ before: { id: 'workspace-b' }, used: 23 }))
  expect(await refresh()).toMatchObject({ outcome: 'refreshed', observation: { five: { used: 23 } } })
  pending.finish(late && reply(late)) // A's answer, last
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  expect((await readQuotas(true)).codex).toMatchObject({ five: { used: 23 } })
})

it('lets a confirmed sign-out win over a failed limits request, or a failed scan after it', async () => {
  expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
  expect((await readQuotas(true)).codex).toMatchObject({ five: { used: 3 } })
  vi.setSystemTime(now + 61 * 60_000)
  exec.mockResolvedValueOnce(reply({ before: { type: null, id: null }, limitsError: true }))
  expect(await refresh()).toEqual({ outcome: 'unbound' })
  expect((await readQuotas(true)).codex).toBeNull()
  // The same with the scan after the read failing too: still unbound, and the observation is gone.
  vi.setSystemTime(now + 2 * 61 * 60_000)
  expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
  vi.setSystemTime(now + 4 * 61 * 60_000)
  const scan = vi.spyOn(localFs, 'readdir')
  exec.mockImplementationOnce(async () => {
    scan.mockRejectedValue(Object.assign(new Error('synthetic'), { code: 'EIO' }))
    return reply({ before: { type: null, id: null }, limitsError: true })
  })
  try {
    expect(await refresh()).toEqual({ outcome: 'unbound' })
    expect((await readQuotas(true)).codex).toBeNull()
  } finally {
    scan.mockRestore()
  }
})

it('does not turn malformed numeric quota into a zero-used observation', async () => {
  rollout({ empty: true })
  exec.mockResolvedValueOnce(reply({ used: null }))
  expect(await refresh()).toEqual({ outcome: 'failed' })
  expect((await readQuotas()).codex).toBeNull()
})

it('never reattributes a published observation to a newer workspace', async () => {
  rollout()
  expect(await refresh()).toMatchObject({ outcome: 'refreshed' })
  rollout({ id: 'later-workspace', used: 21, at: now - 1, name: 'new' })
  expect((await readQuotas(true)).codex).toMatchObject({ at: now - 1, five: { used: 21 } })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreTerminal } from '../shared/coreInventory'
import { coreState } from '../shared/coreState'
import type { Pane, QueuedMessage } from '../shared/types'

// Set DATA_DIR before importing coreInput/pastes/delivered so module-level paths use an isolated temp dir.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-pi-held-'))
process.env.DATA_DIR = dataDir

vi.mock('../server/utils/pmTalk', () => ({ userWrote: vi.fn() }))
vi.mock('../server/utils/pmCoordinator', () => ({ userMessageTo: vi.fn(async () => {}) }))
vi.mock('../server/utils/pmStore', () => ({ pmStore: vi.fn(() => ({})) }))

const { createHeld, heldFile, PI_TURN_GRACE_MS, RETURNED_LEASE_MS } = await import('../server/utils/coreHeld')
const { coreInterrupt, coreSend, deliveryOutcome, suppliedClientId } = await import('../server/utils/coreInput')
const { CoreError } = await import('../server/utils/core')
const { createDelivered } = await import('../server/utils/delivered')
const { HerdrError } = await import('../server/utils/herdr')

type CoreInputDeps = Parameters<typeof coreSend>[0]

function piPane(extra: Partial<Pane> = {}): Pane {
  return {
    id: 'host-a:pi-1',
    coreAddress: 'host-a:%1',
    machine: 'host-a',
    workspace: '/home/user/acme-shop',
    tab: 't1',
    tabLabel: 'acme-shop',
    agent: 'pi',
    name: 'pi',
    label: 'pi',
    status: 'working',
    title: null,
    cwd: '/home/user/acme-shop',
    agentSession: 'session-1',
    agentPid: 100,
    ...extra,
  }
}

function mockCall(onSend: (terminal: string, text: string) => void): CoreInputDeps['call'] {
  return async <T>(method: string, params: object, _timeout: number): Promise<T> => {
    const rec = params as { terminal?: unknown, text?: unknown }
    if (method === 'terminal.send') {
      onSend(String(rec.terminal ?? ''), String(rec.text ?? ''))
    }
    return { started: null } as unknown as T
  }
}

function makeDeps(initialPane: Pane, opts: { now?: () => number, store?: ReturnType<typeof heldFile>, call?: CoreInputDeps['call'], identify?: (p: Pane) => Promise<number | undefined> } = {}) {
  let pane: Pane | undefined = initialPane
  const sent: Array<{ terminal: string, text: string }> = []
  const refresh = vi.fn()
  const delivered = createDelivered()
  let heldRef!: ReturnType<typeof createHeld>

  let deps!: CoreInputDeps
  heldRef = createHeld(
    (p: Pane, q: QueuedMessage, hooks) =>
      coreSend(deps, { pane_id: p.id, text: q.text, client_id: q.id, force: true }, { held: q, beforeType: hooks?.beforeType, onPaste: hooks?.onPaste }),
    opts.now ?? Date.now,
    opts.store,
    opts.identify,
  )

  deps = {
    pane: (id: string) => (pane && pane.id === id ? pane : undefined),
    panes: () => (pane ? [pane] : []),
    call: opts.call ?? mockCall((terminal, text) => sent.push({ terminal, text })),
    delivered,
    held: heldRef,
    refresh,
    turnSettleMs: 0,
  }

  return {
    deps,
    held: heldRef,
    delivered,
    refresh,
    sent,
    setPane(next: Pane | undefined) {
      pane = next
    },
  }
}

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true })
})

describe('pi held follow-up queue (coreInput + coreHeld)', () => {
  it('holds follow_up messages when pi is working and gates consecutive follow-ups one per turn', async () => {
    let clock = 10_000
    const p = piPane({ status: 'working', stateSeq: 1 })
    const env = makeDeps(p, { now: () => clock })

    const r1 = await coreSend(
      env.deps,
      { pane_id: p.id, text: 'first follow-up', client_id: 'w-c1111111' },
      { holdWhileWorking: true },
    )
    const r2 = await coreSend(
      env.deps,
      { pane_id: p.id, text: 'second follow-up', client_id: 'w-c2222222' },
      { holdWhileWorking: true },
    )

    expect(r1).toMatchObject({ ok: true, queued: { id: 'w-c1111111', text: 'first follow-up', state: 'held' } })
    expect(r2).toMatchObject({ ok: true, queued: { id: 'w-c2222222', text: 'second follow-up', state: 'held' } })
    expect(env.sent).toEqual([])
    expect(env.refresh).toHaveBeenCalledTimes(2)
    expect(deliveryOutcome(env.deps, p.id, 'w-c1111111')).toMatchObject({ delivery: 'queued' })
    expect(deliveryOutcome(env.deps, p.id, 'w-c2222222')).toMatchObject({ delivery: 'queued' })

    // Still working: nothing drains.
    const workingSnap = { ...p, status: 'working' as const, stateSeq: 1 }
    env.setPane(workingSnap)
    env.held.apply([workingSnap])
    expect(workingSnap.queued?.map(q => q.text)).toEqual(['first follow-up', 'second follow-up'])
    expect(env.sent).toEqual([])

    // Turn finishes (done): F1 drains immediately.
    const doneSnap = { ...p, status: 'done' as const, stateSeq: 2 }
    env.setPane(doneSnap)
    env.held.apply([doneSnap])
    await vi.waitFor(() => expect(env.held.find('w-c1111111')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([{ terminal: 'host-a:%1', text: 'first follow-up' }])

    // Immediately polling idle with the SAME stateSeq must NOT drain F2 back-to-back before F1 starts its turn.
    const sameSeqIdle = { ...p, status: 'idle' as const, stateSeq: 2 }
    env.setPane(sameSeqIdle)
    env.held.apply([sameSeqIdle])
    await new Promise(r => setTimeout(r, 20))
    expect(env.sent).toEqual([{ terminal: 'host-a:%1', text: 'first follow-up' }])
    expect(env.held.find('w-c2222222')).toBeDefined()

    // Once Pi enters working for F1 and then becomes idle, F2 drains cleanly.
    const f1Working = { ...p, status: 'working' as const, stateSeq: 3 }
    env.setPane(f1Working)
    env.held.apply([f1Working])
    expect(env.sent).toEqual([{ terminal: 'host-a:%1', text: 'first follow-up' }])

    const f1Done = { ...p, status: 'idle' as const, stateSeq: 4 }
    env.setPane(f1Done)
    env.held.apply([f1Done])
    await vi.waitFor(() => expect(env.held.find('w-c2222222')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([
      { terminal: 'host-a:%1', text: 'first follow-up' },
      { terminal: 'host-a:%1', text: 'second follow-up' },
    ])

    // Bounded grace period releases F3 if a message never flips Pi to working.
    const busyAgain = { ...p, status: 'working' as const, stateSeq: 5 }
    env.setPane(busyAgain)
    await coreSend(env.deps, { pane_id: p.id, text: 'third', client_id: 'w-c3333333' }, { holdWhileWorking: true })
    await coreSend(env.deps, { pane_id: p.id, text: 'fourth', client_id: 'w-c4444444' }, { holdWhileWorking: true })
    const idle5 = { ...p, status: 'idle' as const, stateSeq: 6 }
    env.setPane(idle5)
    env.held.apply([idle5])
    await vi.waitFor(() => expect(env.held.find('w-c3333333')).toBeUndefined(), { timeout: 3000 })
    clock += PI_TURN_GRACE_MS
    env.held.apply([idle5])
    await vi.waitFor(() => expect(env.held.find('w-c4444444')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent.map(s => s.text)).toEqual(['first follow-up', 'second follow-up', 'third', 'fourth'])
  })

  it('sends plain messages immediately to steer a working pi pane', async () => {
    const p = piPane({ status: 'working' })
    const env = makeDeps(p)

    const r = await coreSend(env.deps, { pane_id: p.id, text: 'steer now', client_id: 'w-steer001' })
    expect(r).toMatchObject({ ok: true })
    expect('queued' in r).toBe(false)
    expect(env.sent).toEqual([{ terminal: 'host-a:%1', text: 'steer now' }])
    expect(env.held.find('w-steer001')).toBeUndefined()
  })

  it('never drains into lostToRestart, unknown status, screen blockers, or replacement agents', async () => {
    const p = piPane({ status: 'working' })
    const env = makeDeps(p)

    await coreSend(env.deps, { pane_id: p.id, text: 'guard me', client_id: 'w-guard001' }, { holdWhileWorking: true })

    // Unknown status or screen blockers must wait, not drain.
    for (const blocked of [
      { ...p, status: 'unknown' as const },
      { ...p, status: 'idle' as const, menuLeftOpen: true },
      { ...p, status: 'idle' as const, prompt: { question: 'Allow?', cursor: 0, options: [] } },
      { ...p, status: 'idle' as const, sending: true },
    ]) {
      env.setPane(blocked)
      env.held.apply([blocked])
      await new Promise(r => setTimeout(r, 15))
      expect(env.sent).toEqual([])
      expect(env.held.find('w-guard001')).toBeDefined()
    }

    // Replaced by Codex at the same address: drops instead of typing a Pi follow-up into Codex.
    const replaced = { ...p, agent: 'codex', status: 'idle' as const }
    env.setPane(replaced)
    env.held.apply([replaced])
    expect(env.sent).toEqual([])
    expect(env.held.find('w-guard001')).toBeUndefined()

    // Lost to a restart: drops instead of draining.
    const p2 = piPane({ id: 'host-a:pi-2', coreAddress: 'host-a:%2', status: 'working' })
    env.setPane(p2)
    await coreSend(env.deps, { pane_id: p2.id, text: 'lost one', client_id: 'w-guard002' }, { holdWhileWorking: true })
    const lost = { ...p2, status: 'idle' as const, lostToRestart: true }
    env.setPane(lost)
    env.held.apply([lost])
    expect(env.sent).toEqual([])
    expect(env.held.find('w-guard002')).toBeUndefined()
  })

  it('aborts a queued Pi follow-up waiting in inTurn() when Stop runs before paste', async () => {
    const p = piPane({ status: 'working' })
    const sent: Array<{ terminal: string, text: string }> = []
    let releaseBlocker!: () => void
    const blockerDone = new Promise<void>((res) => { releaseBlocker = res })
    let blockerStarted!: () => void
    const onBlockerStarted = new Promise<void>((res) => { blockerStarted = res })

    const call: CoreInputDeps['call'] = async <T>(method: string, params: object): Promise<T> => {
      const rec = params as { terminal?: unknown, text?: unknown }
      if (method === 'terminal.send') {
        const text = String(rec.text ?? '')
        if (text === 'slow-steer') {
          blockerStarted()
          await blockerDone
        }
        sent.push({ terminal: String(rec.terminal ?? ''), text })
      }
      if (method === 'terminal.interrupt') return { outcome: 'stopped' } as unknown as T
      return { started: null } as unknown as T
    }

    const env = makeDeps(p, { call })
    await coreSend(env.deps, { pane_id: p.id, text: 'must-not-send-after-stop', client_id: 'w-race0001' }, { holdWhileWorking: true })

    // Start a slow steer that holds the terminal's inTurn() mutex.
    const steerRun = coreSend(env.deps, { pane_id: p.id, text: 'slow-steer', client_id: 'w-race0000' })
    await onBlockerStarted

    // Flip pane to idle so coreHeld schedules F1 behind slow-steer in inTurn().
    const idleSnap = { ...p, status: 'idle' as const }
    env.setPane(idleSnap)
    env.held.apply([idleSnap])
    await new Promise(r => setTimeout(r, 15))

    // User hits Stop while F1 is still waiting for slow-steer (not pasted yet).
    const stopRes = await coreInterrupt(env.deps, { pane_id: p.id })
    expect(stopRes).toMatchObject({ ok: true, stopped: true, returned: 1 })
    expect(env.held.returned([])).toMatchObject([{ id: 'w-race0001', text: 'must-not-send-after-stop', why: 'stop' }])

    // Release slow-steer: F1 must abort inside beforeType and NEVER reach terminal.send.
    releaseBlocker()
    await steerRun
    await new Promise(r => setTimeout(r, 30))
    expect(sent).toEqual([{ terminal: 'host-a:%1', text: 'slow-steer' }])

    // A delayed network retry with the Stop-cleared client_id is rejected as cancelled.
    await expect(
      coreSend(env.deps, { pane_id: p.id, text: 'must-not-send-after-stop', client_id: 'w-race0001' }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('sees a repeat in the live held queue, even before the pane lists it', async () => {
    const p = piPane()
    const env = makeDeps(p)
    const text = 'Please inspect this log. '.repeat(12)
    await coreSend(env.deps, { pane_id: p.id, text, client_id: 'w-dup00001' }, { holdWhileWorking: true })
    await expect(
      coreSend(env.deps, { pane_id: p.id, text, client_id: 'w-dup00002' }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'already_sent' })
  })

  it('conservatively gates F2 after restart when F1 was in-flight and marked unseen', async () => {
    let clock = 50_000
    const file = path.join(dataDir, 'held-restart-pi.json')
    const store = heldFile(file)
    store.save({
      held: {
        'host-a:%9': [
          { id: 'w-rst00001', text: 'in flight before crash', at: 40_000, state: 'held' },
          { id: 'w-rst00002', text: 'queued behind it', at: 40_100, state: 'held' },
        ],
      },
      typing: ['w-rst00001'],
      owners: { 'host-a:%9': { agent: 'pi', pid: 100 } },
    })

    const p = piPane({ id: 'host-a:pi-9', coreAddress: 'host-a:%9', status: 'idle' })
    const env = makeDeps(p, { now: () => clock, store })
    env.held.apply([p])
    await new Promise(r => setTimeout(r, 20))
    // F1 may have been typed: given back; F2 is gated rather than immediately draining on the first poll after restart.
    expect(env.held.returned([])).toMatchObject([{ id: 'w-rst00001', why: 'unsure', text: 'in flight before crash' }])
    expect(env.sent).toEqual([])

    // After grace passes while idle, F2 drains safely.
    clock += PI_TURN_GRACE_MS
    env.held.apply([p])
    await vi.waitFor(() => expect(env.held.find('w-rst00002')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([{ terminal: 'host-a:%9', text: 'queued behind it' }])
  })
})

describe('a pi follow-up that will not be typed goes back to one device', () => {
  const follow = (env: ReturnType<typeof makeDeps>, text: string, id: string, extra = {}) =>
    coreSend(env.deps, { pane_id: 'host-a:pi-1', text, client_id: id, ...extra }, { holdWhileWorking: true })
  const idle = (env: ReturnType<typeof makeDeps>, extra: Partial<Pane> = {}) => {
    const p = piPane({ status: 'idle', ...extra })
    env.setPane(p)
    env.held.apply([p])
    return new Promise(r => setTimeout(r, 20))
  }

  it('Stop with no confirmed outcome keeps the text, its pasted block included, until one device has it', async () => {
    let clock = 1000
    const paste = Array.from({ length: 14 }, (_, i) => `log line ${i + 1}`).join('\n')
    const env = makeDeps(piPane(), { now: () => clock, call: async () => { throw new CoreError('timeout', 'timed out') } })
    await follow(env, `See:\n${paste}`, 'w-stop1', { pastes: [[5, paste.length]] })
    await expect(coreInterrupt(env.deps, { pane_id: 'host-a:pi-1', device: 'phone' })).rejects.toMatchObject({ code: 'timeout' })
    await idle(env)
    expect(env.sent).toEqual([])
    expect(env.held.returned([])).toEqual([{ id: 'w-stop1', pane: 'host-a:pi-1', why: 'stop', text: `See:\n${paste}`, pasted: [paste] }])
    // Kept a moment for the device that pressed Stop; it went away, so another may take it.
    expect(env.held.take('w-stop1', 'laptop')).toBe(false)
    clock += RETURNED_LEASE_MS
    expect(env.held.take('w-stop1', 'laptop')).toBe(true)
    // It may be in its field: with its answer or its "done" lost, however long, no other device gets it.
    clock += RETURNED_LEASE_MS + 1
    expect(env.held.take('w-stop1', 'phone')).toBe(false)
    expect(env.held.returned([])).toMatchObject([{ by: 'laptop' }])
    expect(env.held.take('w-stop1', 'laptop')).toBe(true)
    expect(env.held.take('w-stop1', 'laptop', true)).toBe(true)
    expect(env.held.take('w-stop1', 'phone')).toBe(false)
    expect(env.held.returned([])).toEqual([{ id: 'w-stop1', pane: 'host-a:pi-1', why: 'stop' }])
  })

  it('Pi gone with every device away: the server still has the text, also after a restart', async () => {
    const store = heldFile(path.join(dataDir, 'held-gone.json'))
    const env = makeDeps(piPane(), { store })
    await follow(env, 'for later', 'w-gone1')
    env.held.apply([])
    expect(makeDeps(piPane(), { store }).held.returned([])).toMatchObject([{ id: 'w-gone1', pane: 'host-a:pi-1', why: 'gone', text: 'for later' }])
  })

  it('is never typed into another Pi of the same terminal, seen in the state or only just before typing', async () => {
    const pane = (pid: number, state: string) => {
      const t: CoreTerminal = { address: 't1', cwd: '/home/user/acme-shop', state: 'live', agent: 'pi', status: { state }, foreground: { pid, argv: ['pi'] } }
      return coreState([t], []).panes[0]!
    }
    const hold = async (identify?: () => Promise<number | undefined>) => {
      const env = makeDeps(pane(100, 'working'), { identify })
      await coreSend(env.deps, { pane_id: pane(100, 'working').id, text: 'for the first Pi', client_id: 'w-own1' }, { holdWhileWorking: true })
      return env
    }
    const settle = async (env: ReturnType<typeof makeDeps>, next: Pane) => {
      env.setPane(next)
      env.held.apply([next])
      await new Promise(r => setTimeout(r, 20))
      return env.sent.map(s => s.text)
    }
    expect(await settle(await hold(), pane(200, 'idle'))).toEqual([])
    for (const now of [async () => 200, async () => undefined, async () => { throw new Error('unreachable') }]) {
      const env = await hold(now)
      expect(await settle(env, pane(100, 'idle'))).toEqual([])
      expect(env.held.returned([])).toMatchObject([{ id: 'w-own1', why: 'gone', text: 'for the first Pi' }])
    }
    expect(await settle(await hold(async () => 100), pane(100, 'idle'))).toEqual(['for the first Pi'])
  })

  it('a stopped message retried after a restart is still refused', async () => {
    const store = heldFile(path.join(dataDir, 'held-cancelled.json'))
    const env = makeDeps(piPane(), { store })
    await follow(env, 'stopped', 'w-cancel1')
    await coreInterrupt(env.deps, { pane_id: 'host-a:pi-1' })
    const after = makeDeps(piPane({ status: 'idle' }), { store })
    await expect(follow(after, 'stopped', 'w-cancel1')).rejects.toMatchObject({ code: 'cancelled' })
    expect(after.sent).toEqual([])
  })

  it('one follow-up per turn, also when the first waited behind another writer longer than the grace', async () => {
    let clock = 1000
    let release!: () => void
    const blocked = new Promise<void>((res) => { release = res })
    const sent: string[] = []
    const env = makeDeps(piPane(), { now: () => clock, call: async <T>(_m: string, params: object) => {
      const { text } = params as { text: string }
      if (text === 'slow') await blocked
      sent.push(text)
      return { started: null } as T
    } })
    await follow(env, 'one', 'w-turn1')
    await follow(env, 'two', 'w-turn2')
    const slow = coreSend(env.deps, { pane_id: 'host-a:pi-1', text: 'slow' })
    await idle(env)
    clock += PI_TURN_GRACE_MS + 1000
    await idle(env)
    release()
    await slow
    await vi.waitFor(() => expect(sent).toEqual(['slow', 'one']))
    await idle(env)
    expect(sent).toEqual(['slow', 'one'])
    clock += PI_TURN_GRACE_MS
    await idle(env)
    expect(sent).toEqual(['slow', 'one', 'two'])
  })

  it('one that arrives while Stop runs is given back, not typed once Pi is idle', async () => {
    let stopped!: () => void
    const sent: string[] = []
    const env = makeDeps(piPane(), { call: async <T>(method: string, params: object) => {
      if (method === 'terminal.interrupt') await new Promise<void>((res) => { stopped = res })
      else sent.push((params as { text: string }).text)
      return { outcome: 'stopped' } as T
    } })
    const stop = coreInterrupt(env.deps, { pane_id: 'host-a:pi-1' })
    const late = follow(env, 'too late', 'w-late1').catch(e => e.code)
    await new Promise(r => setTimeout(r, 0))
    // Pi goes idle before the Stop answers; a device that still shows it busy sends one more.
    await idle(env)
    const later = follow(env, 'later still', 'w-late3').catch(e => e.code)
    await new Promise(r => setTimeout(r, 20))
    stopped()
    await stop
    await idle(env)
    expect(sent).toEqual([])
    expect([await late, await later]).toEqual(['cancelled', 'cancelled'])
    expect(env.held.returned([])).toMatchObject([{ id: 'w-late1', text: 'too late' }, { id: 'w-late3', text: 'later still' }])
    // After it, a follow-up waits again.
    env.setPane(piPane())
    expect(await follow(env, 'next', 'w-late2')).toMatchObject({ queued: { state: 'held' } })
  })
})

describe('POST /api/prompt and POST /api/interrupt wiring for pi follow-ups', () => {
  const coreSendSpy = vi.fn()
  let currentPane: Pane | undefined
  let handler!: (event: unknown, body: Record<string, unknown>) => Promise<unknown>

  beforeEach(async () => {
    vi.resetModules()
    coreSendSpy.mockReset()
    coreSendSpy.mockResolvedValue({ ok: true })
    currentPane = piPane({ status: 'working' })

    vi.stubGlobal('defineApi', (fn: typeof handler) => fn)
    vi.stubGlobal('HerdrError', HerdrError)
    vi.stubGlobal('suppliedClientId', suppliedClientId)
    vi.stubGlobal('heldMessages', {})
    vi.stubGlobal('coreInputDeps', () => ({ pane: () => currentPane }))
    vi.stubGlobal('coreSend', coreSendSpy)

    const mod = await import('../server/api/prompt.post')
    handler = mod.default as unknown as typeof handler
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('validates follow_up strictly and enables holdWhileWorking only for pi panes', async () => {
    await handler({}, { pane_id: 'host-a:pi-1', text: 'queued', follow_up: true, client_id: 'w-api00001' })
    expect(coreSendSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ pane_id: 'host-a:pi-1', text: 'queued', follow_up: true }),
      expect.objectContaining({ holdWhileInstalling: true, holdWhileWorking: true }),
    )

    for (const followUp of [undefined, false] as const) {
      const body: Record<string, unknown> = { pane_id: 'host-a:pi-1', text: 'steer', client_id: 'w-api00002' }
      if (followUp !== undefined) body.follow_up = followUp
      await handler({}, body)
      expect(coreSendSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ text: 'steer' }),
        expect.objectContaining({ holdWhileInstalling: true, holdWhileWorking: false }),
      )
    }

    // Non-boolean follow_up is refused instead of silently steering.
    for (const bad of ['true', 'false', 1, null]) {
      await expect(
        handler({}, { pane_id: 'host-a:pi-1', text: 'bad', follow_up: bad, client_id: 'w-api00003' }),
      ).rejects.toMatchObject({ code: 'bad_request' })
    }

    for (const [idx, agent] of (['codex', 'claude', 'omp'] as const).entries()) {
      currentPane = piPane({ id: `host-a:${agent}-1`, coreAddress: `host-a:%${idx + 8}`, agent, status: 'working' })
      await handler({}, { pane_id: currentPane.id, text: `${agent} text`, follow_up: true, client_id: `w-api0002${idx}` })
      expect(coreSendSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ text: `${agent} text` }),
        expect.objectContaining({ holdWhileInstalling: true, holdWhileWorking: false }),
      )
    }

    await expect(
      handler({}, { pane_id: 'host-a:pi-1', text: 'bad', follow_up: true, client_id: 'invalid-cid' }),
    ).rejects.toMatchObject({ code: 'bad_delivery' })
  })

  it('preserves Codex stopped copy while using agent-neutral copy for pi', async () => {
    currentPane = piPane({ stopped: { reason: 'update' } })
    await expect(handler({}, { pane_id: 'host-a:pi-1', text: 'hello' })).rejects.toMatchObject({
      code: 'agent_stopped',
      message: 'The agent stopped: restart it, then send again.',
    })

    currentPane = piPane({ id: 'host-a:codex-1', agent: 'codex', stopped: { reason: 'update' } })
    await expect(handler({}, { pane_id: 'host-a:codex-1', text: 'hello' })).rejects.toMatchObject({
      code: 'agent_stopped',
      message: 'Codex exited after updating itself: restart it, then send again.',
    })
  })

  it('wires heldMessages into POST /api/interrupt', async () => {
    const coreInterruptSpy = vi.fn(async () => ({ ok: true, stopped: true }))
    const coreInputDepsSpy = vi.fn((h: unknown) => ({ held: h }))
    const sentinelHeld = { marker: 'held-store' }
    vi.stubGlobal('heldMessages', sentinelHeld)
    vi.stubGlobal('coreInputDeps', coreInputDepsSpy)
    vi.stubGlobal('coreInterrupt', coreInterruptSpy)
    vi.resetModules()
    const interruptMod = await import('../server/api/interrupt.post')
    const interruptHandler = interruptMod.default as unknown as typeof handler
    await interruptHandler({}, { pane_id: 'host-a:pi-1' })
    expect(coreInputDepsSpy).toHaveBeenCalledWith(sentinelHeld)
    expect(coreInterruptSpy).toHaveBeenCalledWith({ held: sentinelHeld }, { pane_id: 'host-a:pi-1' })
  })
})

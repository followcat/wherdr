import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pane, QueuedMessage } from '../shared/types'

// Set DATA_DIR before importing coreInput/pastes/delivered so module-level paths use an isolated temp dir.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-pi-held-'))
process.env.DATA_DIR = dataDir

vi.mock('../server/utils/pmTalk', () => ({ userWrote: vi.fn() }))
vi.mock('../server/utils/pmCoordinator', () => ({ userMessageTo: vi.fn(async () => {}) }))
vi.mock('../server/utils/pmStore', () => ({ pmStore: vi.fn(() => ({})) }))

const { createHeld, heldFile, PI_TURN_GRACE_MS } = await import('../server/utils/coreHeld')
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
    bornAt: 1_000,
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

function makeDeps(initialPane: Pane, opts: { now?: () => number, store?: ReturnType<typeof heldFile>, call?: CoreInputDeps['call'] } = {}) {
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

  it('never drains into lostToRestart, unknown status, screen blockers, replacement agents, or recreated panes', async () => {
    const p = piPane({ status: 'working', bornAt: 1000 })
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

    // Recreated Pi pane with a different bornAt or lostToRestart: drops instead of draining.
    const p2 = piPane({ id: 'host-a:pi-2', coreAddress: 'host-a:%2', status: 'working', bornAt: 2000 })
    env.setPane(p2)
    await coreSend(env.deps, { pane_id: p2.id, text: 'lost one', client_id: 'w-guard002' }, { holdWhileWorking: true })
    const lost = { ...p2, status: 'idle' as const, lostToRestart: true }
    env.setPane(lost)
    env.held.apply([lost])
    expect(env.sent).toEqual([])
    expect(env.held.find('w-guard002')).toBeUndefined()

    const p3 = piPane({ id: 'host-a:pi-3', coreAddress: 'host-a:%3', status: 'working', bornAt: 3000 })
    env.setPane(p3)
    await coreSend(env.deps, { pane_id: p3.id, text: 'reborn', client_id: 'w-guard003' }, { holdWhileWorking: true })
    const reborn = { ...p3, status: 'idle' as const, bornAt: 9999 }
    env.setPane(reborn)
    env.held.apply([reborn])
    expect(env.sent).toEqual([])
    expect(env.held.find('w-guard003')).toBeUndefined()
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
    expect(stopRes).toMatchObject({ ok: true, stopped: true, cleared: [{ id: 'w-race0001', text: 'must-not-send-after-stop' }] })
    expect(env.held.cancelledIds(p.coreAddress!)).toContain('w-race0001')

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

  it('uses authoritative live held queue for repeat detection, preserves pasted blocks on Stop, and only puts back on definite pre-core errors', async () => {
    let interruptErr: Error | null = null
    const p = piPane({ status: 'working' })
    const env = makeDeps(p, {
      call: async <T>(method: string) => {
        if (method === 'terminal.interrupt') {
          if (interruptErr) throw interruptErr
          return { outcome: 'stopped' } as unknown as T
        }
        return { started: null } as unknown as T
      },
    })

    const longPaste = Array.from({ length: 14 }, (_, i) => `log line ${i + 1}`).join('\n')
    const text = `Please inspect:\n${longPaste}`
    const pasteStart = text.indexOf(longPaste)
    await coreSend(
      env.deps,
      { pane_id: p.id, text, client_id: 'w-dup00001', pastes: [[pasteStart, longPaste.length]] },
      { holdWhileWorking: true },
    )

    // Repeat detection sees the live held queue immediately, even before p.queued is refreshed.
    await expect(
      coreSend(env.deps, { pane_id: p.id, text, client_id: 'w-dup00002' }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'already_sent' })

    // Definite pre-core error (invalid_params): puts the cleared follow-up back and drops cancelled mark.
    interruptErr = new CoreError('invalid_params', 'bad terminal')
    await expect(coreInterrupt(env.deps, { pane_id: p.id })).rejects.toThrow()
    expect(env.held.find('w-dup00001')).toBeDefined()
    expect(env.held.cancelledIds(p.coreAddress!)).toEqual([])

    // Timeout error: may have reached Pi, so do NOT putBack.
    interruptErr = new CoreError('timeout', 'timed out')
    await expect(coreInterrupt(env.deps, { pane_id: p.id })).rejects.toThrow()
    expect(env.held.find('w-dup00001')).toBeUndefined()
    expect(env.held.cancelledIds(p.coreAddress!)).toContain('w-dup00001')

    // Re-hold with a new id and confirm Stop returns preserved pasted blocks cleanly.
    interruptErr = null
    await coreSend(
      env.deps,
      { pane_id: p.id, text, client_id: 'w-dup00003', pastes: [[pasteStart, longPaste.length]] },
      { holdWhileWorking: true },
    )
    const stopped = await coreInterrupt(env.deps, { pane_id: p.id })
    expect(stopped).toMatchObject({
      ok: true,
      stopped: true,
      cleared: [{ id: 'w-dup00003', text, pasted: [longPaste] }],
    })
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
      owners: { 'host-a:%9': { agent: 'pi', bornAt: 1000 } },
    })

    const p = piPane({ id: 'host-a:pi-9', coreAddress: 'host-a:%9', status: 'idle', bornAt: 1000 })
    const env = makeDeps(p, { now: () => clock, store })
    env.held.apply([p])
    await new Promise(r => setTimeout(r, 20))
    // F1 became unseen; F2 is gated rather than immediately draining on the first poll after restart.
    expect(env.held.find('w-rst00001')?.queued).toMatchObject({ state: 'failed', reason: 'unseen' })
    expect(env.sent).toEqual([])

    // After grace passes while idle, F2 drains safely.
    clock += PI_TURN_GRACE_MS
    env.held.apply([p])
    await vi.waitFor(() => expect(env.held.find('w-rst00002')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([{ terminal: 'host-a:%9', text: 'queued behind it' }])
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
    const coreInputDepsSpy = vi.fn((_id: unknown, h: unknown) => ({ held: h }))
    const sentinelHeld = { marker: 'held-store' }
    vi.stubGlobal('heldMessages', sentinelHeld)
    vi.stubGlobal('coreInputDeps', coreInputDepsSpy)
    vi.stubGlobal('coreInterrupt', coreInterruptSpy)
    vi.resetModules()
    const interruptMod = await import('../server/api/interrupt.post')
    const interruptHandler = interruptMod.default as unknown as typeof handler
    await interruptHandler({}, { pane_id: 'host-a:pi-1' })
    expect(coreInputDepsSpy).toHaveBeenCalledWith('host-a:pi-1', sentinelHeld)
    expect(coreInterruptSpy).toHaveBeenCalledWith({ held: sentinelHeld }, { pane_id: 'host-a:pi-1' })
  })
})

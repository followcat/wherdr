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

const { createHeld } = await import('../server/utils/coreHeld')
const { coreSend, deliveryOutcome, suppliedClientId } = await import('../server/utils/coreInput')
const { createDelivered } = await import('../server/utils/delivered')
const { HerdrError } = await import('../server/utils/herdr')
const { chatPasted } = await import('../server/utils/pastes')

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

function makeDeps(initialPane: Pane) {
  let pane: Pane | undefined = initialPane
  const sent: Array<{ terminal: string, text: string }> = []
  const refresh = vi.fn()
  const delivered = createDelivered()
  let heldRef!: ReturnType<typeof createHeld>

  let deps!: CoreInputDeps
  heldRef = createHeld(
    (p: Pane, q: QueuedMessage) =>
      coreSend(deps, { pane_id: p.id, text: q.text, client_id: q.id, force: true }, { held: q }),
    Date.now,
  )

  deps = {
    pane: (id: string) => (pane && pane.id === id ? pane : undefined),
    panes: () => (pane ? [pane] : []),
    call: mockCall((terminal, text) => sent.push({ terminal, text })),
    delivered,
    held: heldRef,
    refresh,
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
  it('holds follow_up messages when pi is working and drains FIFO on done/idle', async () => {
    const p = piPane({ status: 'working' })
    const env = makeDeps(p)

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

    const workingSnap = { ...p, status: 'working' as const }
    env.setPane(workingSnap)
    env.held.apply([workingSnap])
    expect(workingSnap.queued?.map(q => q.text)).toEqual(['first follow-up', 'second follow-up'])
    expect(env.sent).toEqual([])

    const doneSnap = { ...p, status: 'done' as const }
    env.setPane(doneSnap)
    env.held.apply([doneSnap])
    await vi.waitFor(() => expect(env.held.find('w-c1111111')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([{ terminal: 'host-a:%1', text: 'first follow-up' }])

    const idleSnap = { ...p, status: 'idle' as const }
    env.setPane(idleSnap)
    env.held.apply([idleSnap])
    await vi.waitFor(() => expect(env.held.find('w-c2222222')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([
      { terminal: 'host-a:%1', text: 'first follow-up' },
      { terminal: 'host-a:%1', text: 'second follow-up' },
    ])

    const idleSnapAfter = { ...p, status: 'idle' as const }
    env.held.apply([idleSnapAfter])
    expect(idleSnapAfter.queued).toBeUndefined()
  })

  it('holds follow_up messages while pi is blocked and waits until idle/done', async () => {
    const p = piPane({ status: 'blocked' })
    const env = makeDeps(p)

    const res = await coreSend(
      env.deps,
      { pane_id: p.id, text: 'after unblock', client_id: 'w-blocked1' },
      { holdWhileWorking: true },
    )
    expect(res).toMatchObject({ ok: true, queued: { id: 'w-blocked1', text: 'after unblock', state: 'held' } })
    expect(env.sent).toEqual([])

    const blockedSnap = { ...p, status: 'blocked' as const }
    env.setPane(blockedSnap)
    env.held.apply([blockedSnap])
    expect(blockedSnap.queued?.map(q => q.text)).toEqual(['after unblock'])
    expect(env.sent).toEqual([])

    const idleSnap = { ...p, status: 'idle' as const }
    env.setPane(idleSnap)
    env.held.apply([idleSnap])
    await vi.waitFor(() => expect(env.held.find('w-blocked1')).toBeUndefined(), { timeout: 3000 })
    expect(env.sent).toEqual([{ terminal: 'host-a:%1', text: 'after unblock' }])
  })

  it('dispatches plain sends (steer) immediately while pi is working or blocked', async () => {
    const p = piPane({ status: 'working' })
    const env = makeDeps(p)

    await coreSend(
      env.deps,
      { pane_id: p.id, text: 'queued follow-up', client_id: 'w-held0001' },
      { holdWhileWorking: true },
    )
    env.held.apply([p])
    expect(p.queued).toHaveLength(1)

    const steer1 = await coreSend(env.deps, { pane_id: p.id, text: 'steer one', client_id: 'w-steer001' })
    expect(steer1).not.toHaveProperty('queued')
    expect(env.sent).toContainEqual({ terminal: 'host-a:%1', text: 'steer one' })

    const blocked = { ...p, status: 'blocked' as const }
    env.setPane(blocked)
    const steer2 = await coreSend(
      env.deps,
      { pane_id: blocked.id, text: 'steer blocked', client_id: 'w-steer002' },
      { holdWhileWorking: false },
    )
    expect(steer2).not.toHaveProperty('queued')
    expect(env.sent).toContainEqual({ terminal: 'host-a:%1', text: 'steer blocked' })
  })

  it('dispatches follow_up immediately when pi is idle or done and nothing is held', async () => {
    const idlePane = piPane({ status: 'idle' })
    const env = makeDeps(idlePane)

    const resIdle = await coreSend(
      env.deps,
      { pane_id: idlePane.id, text: 'send idle now', client_id: 'w-idle0001' },
      { holdWhileWorking: true },
    )
    expect(resIdle).not.toHaveProperty('queued')
    expect(env.sent).toContainEqual({ terminal: 'host-a:%1', text: 'send idle now' })

    const donePane = piPane({ status: 'done' })
    env.setPane(donePane)
    const resDone = await coreSend(
      env.deps,
      { pane_id: donePane.id, text: 'send done now', client_id: 'w-done0001' },
      { holdWhileWorking: true },
    )
    expect(resDone).not.toHaveProperty('queued')
    expect(env.sent).toContainEqual({ terminal: 'host-a:%1', text: 'send done now' })
  })

  it('queues follow_up behind an active held queue during the drain window', async () => {
    const p = piPane({ status: 'idle' })
    let releaseFirst!: () => void
    const firstPending = new Promise<void>(resolve => { releaseFirst = resolve })
    const sentTexts: string[] = []
    const held = createHeld(async (_pane, q) => {
      sentTexts.push(q.text)
      if (q.text === 'first') await firstPending
      return { ok: true }
    })
    const delivered = createDelivered()
    const deps: CoreInputDeps = {
      pane: (id: string) => (id === p.id ? p : undefined),
      panes: () => [p],
      call: mockCall((_terminal, text) => sentTexts.push(text)),
      delivered,
      held,
      refresh: vi.fn(),
    }

    p.status = 'working'
    await coreSend(deps, { pane_id: p.id, text: 'first', client_id: 'w-win00001' }, { holdWhileWorking: true })
    p.status = 'done'
    held.apply([p])
    expect(sentTexts).toEqual(['first'])
    expect(p.queued?.some(q => q.state === 'held')).toBe(true)

    const rSecond = await coreSend(
      deps,
      { pane_id: p.id, text: 'second', client_id: 'w-win00002' },
      { holdWhileWorking: true },
    )
    expect(rSecond).toMatchObject({ ok: true, queued: { id: 'w-win00002', text: 'second', state: 'held' } })
    expect(sentTexts).toEqual(['first'])

    releaseFirst()
    await vi.waitFor(() => expect(held.find('w-win00001')).toBeUndefined(), { timeout: 3000 })
    held.apply([p])
    await vi.waitFor(() => expect(sentTexts).toEqual(['first', 'second']), { timeout: 3000 })
  })

  it('marks timed-out/unconfirmed pi drains unseen without re-typing or blocking later follow-ups', async () => {
    const p = piPane({ status: 'working' })
    const sentTexts: string[] = []
    const timeoutErr = Object.assign(new Error('timed out'), { code: 'timeout' })
    let failNext = true
    const held = createHeld(async (_pane, q) => {
      sentTexts.push(q.text)
      if (failNext) {
        failNext = false
        throw timeoutErr
      }
      return { ok: true }
    })
    const deps: CoreInputDeps = {
      pane: (id: string) => (id === p.id ? p : undefined),
      panes: () => [p],
      call: mockCall((terminal, text) => {
        expect(terminal).toBe('host-a:%1')
        sentTexts.push(text)
      }),
      delivered: createDelivered(),
      held,
      refresh: vi.fn(),
    }

    await coreSend(deps, { pane_id: p.id, text: 'lost follow-up', client_id: 'w-unseen01' }, { holdWhileWorking: true })
    p.status = 'idle'
    held.apply([p])
    await vi.waitFor(() => expect(held.find('w-unseen01')?.queued.state).toBe('failed'), { timeout: 3000 })
    held.apply([p])
    expect(p.queued).toEqual([expect.objectContaining({ id: 'w-unseen01', text: 'lost follow-up', state: 'failed', reason: 'unseen' })])
    expect(sentTexts).toEqual(['lost follow-up'])

    // Subsequent apply() never re-types an 'unseen' item.
    held.apply([p])
    expect(sentTexts).toEqual(['lost follow-up'])

    // With only state: 'failed' ('unseen') on p.queued, an idle follow_up sends immediately.
    const nextRes = await coreSend(deps, { pane_id: p.id, text: 'fresh follow-up', client_id: 'w-unseen02' }, { holdWhileWorking: true })
    expect(nextRes).not.toHaveProperty('queued')
    expect(sentTexts).toEqual(['lost follow-up', 'fresh follow-up'])
  })

  it('preserves pastes, validates client_id/empty, deduplicates client_id, and enforces checkRepeat', async () => {
    const p = piPane({ status: 'working' })
    const env = makeDeps(p)

    await expect(
      coreSend(env.deps, { pane_id: p.id, text: 'bad cid', client_id: 'bad-id' }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'bad_delivery' })
    await expect(
      coreSend(env.deps, { pane_id: p.id, text: '!', client_id: 'w-bang0001' }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'empty' })
    expect(env.sent).toEqual([])

    const pasteBlock = Array.from({ length: 14 }, (_, i) => `pasted line ${i + 1}`).join('\n')
    const pasteMsg = `intro\n${pasteBlock}`
    await coreSend(
      env.deps,
      { pane_id: p.id, text: pasteMsg, pastes: [[6, pasteBlock.length]], client_id: 'w-paste001' },
      { holdWhileWorking: true },
    )
    expect(chatPasted<{ role: string, text: string, pasted?: string[] }>([{ role: 'user', text: pasteMsg }])[0].pasted).toEqual([pasteBlock])

    const cid = 'w-dup12345'
    const first = await coreSend(env.deps, { pane_id: p.id, text: 'same text', client_id: cid }, { holdWhileWorking: true })
    const retry = await coreSend(env.deps, { pane_id: p.id, text: 'same text', client_id: cid }, { holdWhileWorking: true })
    expect(first).toEqual(retry)

    env.held.apply([p])
    expect(p.queued).toHaveLength(2)

    await expect(
      coreSend(env.deps, { pane_id: p.id, text: 'different text', client_id: cid }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'delivery_conflict' })

    // Duplicate text with a different client_id hits checkRepeat unless force: true.
    await expect(
      coreSend(env.deps, { pane_id: p.id, text: 'same text', client_id: 'w-dup12346' }, { holdWhileWorking: true }),
    ).rejects.toMatchObject({ code: 'already_sent' })

    const forced = await coreSend(
      env.deps,
      { pane_id: p.id, text: 'same text', client_id: 'w-dup12346', force: true },
      { holdWhileWorking: true },
    )
    expect(forced).toMatchObject({ ok: true, queued: { id: 'w-dup12346', state: 'held' } })
  })

  it('drops held pi messages on exit, stop, or shell fallback and preserves non-pi behavior', async () => {
    const p = piPane({ status: 'working' })
    const env = makeDeps(p)

    await coreSend(
      env.deps,
      { pane_id: p.id, text: 'drop on exit', client_id: 'w-drop0001' },
      { holdWhileWorking: true },
    )
    expect(env.held.find('w-drop0001')).toBeTruthy()
    env.held.apply([])
    expect(env.held.find('w-drop0001')).toBeUndefined()
    expect(env.sent).toEqual([])

    await coreSend(
      env.deps,
      { pane_id: p.id, text: 'drop on stopped', client_id: 'w-drop0002' },
      { holdWhileWorking: true },
    )
    env.held.apply([{ ...p, status: 'idle', stopped: { reason: 'update' } }])
    expect(env.held.find('w-drop0002')).toBeUndefined()
    expect(env.sent).toEqual([])

    await coreSend(
      env.deps,
      { pane_id: p.id, text: 'drop on shell', client_id: 'w-drop0003' },
      { holdWhileWorking: true },
    )
    env.held.apply([{ ...p, agent: null, status: 'idle' }])
    expect(env.held.find('w-drop0003')).toBeUndefined()
    expect(env.sent).toEqual([])

    for (const [idx, agent] of (['claude', 'omp'] as const).entries()) {
      const other = piPane({ id: `host-a:${agent}-1`, coreAddress: `host-a:%${idx + 2}`, agent, status: 'working' })
      env.setPane(other)
      const res = await coreSend(
        env.deps,
        { pane_id: other.id, text: `${agent} immediate`, client_id: `w-other00${idx}` },
        { holdWhileWorking: true },
      )
      expect(res).not.toHaveProperty('queued')
      expect(env.sent).toContainEqual({ terminal: other.coreAddress!, text: `${agent} immediate` })
    }
  })
})

describe('POST /api/prompt follow_up routing', () => {
  let currentPane: Pane | undefined
  const coreSendSpy = vi.fn()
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

  it('passes holdWhileWorking: true only for strict follow_up: true on a pi pane', async () => {
    await handler({}, { pane_id: 'host-a:pi-1', text: 'queued', follow_up: true, client_id: 'w-api00001' })
    expect(coreSendSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ pane_id: 'host-a:pi-1', text: 'queued', follow_up: true }),
      expect.objectContaining({ holdWhileInstalling: true, holdWhileWorking: true }),
    )

    for (const [idx, followUp] of ([undefined, false, 'false', 'true', 1] as const).entries()) {
      const body: Record<string, unknown> = { pane_id: 'host-a:pi-1', text: `steer-${idx}`, client_id: `w-api0001${idx}` }
      if (followUp !== undefined) body.follow_up = followUp
      await handler({}, body)
      expect(coreSendSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ text: `steer-${idx}` }),
        expect.objectContaining({ holdWhileInstalling: true, holdWhileWorking: false }),
      )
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
})

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BacklotReqDoc, BacklotResDoc } from '../shared/backlot'
import { createBacklotHostAdapter, emitBacklotDocEvent, type BacklotDocReadResult, type BacklotDocWriteResult } from '../app/backlot/adapter'
import {
  canonicalJson, computeConfirmToken, createBacklotReqQueue, createReqId,
  extractDryRunConfirmToken, isReqExpired, requiresConfirmToken, versionFromEtag,
} from '../app/backlot/reqQueue'

function makeMemoryDocs(initial: { req?: BacklotReqDoc, reqVersion?: number, res?: BacklotResDoc, resVersion?: number } = {}) {
  let reqDoc: BacklotReqDoc = initial.req ?? { schema: 'backlot-req/1', queue: [] }
  let reqVersion = initial.reqVersion ?? 1
  let resDoc: BacklotResDoc = initial.res ?? { schema: 'backlot-res/1', acks: [] }
  let resVersion = initial.resVersion ?? 1

  const readDoc = vi.fn(async (name: string, target?: { etag?: string | null }): Promise<BacklotDocReadResult> => {
    if (name === 'plugin.backlot.req') {
      const etag = `"${reqVersion}"`
      if (target?.etag === etag) return { status: 304, etag }
      return { status: 200, etag, value: structuredClone(reqDoc) }
    }
    if (name === 'plugin.backlot.res') {
      const etag = `"${resVersion}"`
      if (target?.etag === etag) return { status: 304, etag }
      return { status: 200, etag, value: structuredClone(resDoc) }
    }
    return { status: 404, etag: null }
  })

  const writeDoc = vi.fn(async (_name: 'plugin.backlot.req', value: BacklotReqDoc, target: { version: number }): Promise<BacklotDocWriteResult> => {
    if (target.version !== reqVersion) {
      return { ok: false, status: 409, error: 'version_conflict' }
    }
    reqDoc = structuredClone(value)
    reqVersion = reqVersion + 1
    return { ok: true, status: 200, version: reqVersion, etag: `"${reqVersion}"` }
  })

  const pushAck = (ack: BacklotResDoc['acks'][number], session = '', machine = '') => {
    resDoc = { schema: 'backlot-res/1', acks: [...resDoc.acks, ack] }
    resVersion = resVersion + 1
    emitBacklotDocEvent({ type: 'doc', session, machine, name: 'plugin.backlot.res', version: resVersion })
  }

  return { readDoc, writeDoc, pushAck, getReqDoc: () => reqDoc }
}

describe('reqQueue', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('generates req_<ts36>_<rand> request IDs', () => {
    const a = createReqId(1732500000000)
    const b = createReqId(1732500000000)
    expect(a).toMatch(/^req_[0-9a-z]+_[0-9a-z]{6,}$/)
    expect(b).toMatch(/^req_[0-9a-z]+_[0-9a-z]{6,}$/)
    expect(a).not.toBe(b)
  })

  it('rejects approve and dead 0.6.28 verbs immediately without touching docs', async () => {
    const docs = makeMemoryDocs()
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc: docs.writeDoc })
    const queue = createBacklotReqQueue(adapter)

    const badApprove = await queue.enqueue({ kind: 'approve', studio: 'shop', person: 'alice', decision: 'allow' } as unknown as never)
    expect(badApprove.ok).toBe(false)
    expect(badApprove.code).toBe('validation')

    const badShow = await queue.enqueue({ kind: 'hollywood-show' } as unknown as never)
    expect(badShow.ok).toBe(false)
    expect(badShow.code).toBe('validation')

    const badStop = await queue.enqueue({ kind: 'server-stop' } as unknown as never)
    expect(badStop.ok).toBe(false)
    expect(badStop.code).toBe('validation')

    const badOpen = await queue.enqueue({ kind: 'design-open', studio: 'shop' } as unknown as never)
    expect(badOpen.ok).toBe(false)
    expect(badOpen.code).toBe('validation')

    expect(docs.readDoc).not.toHaveBeenCalled()
    expect(docs.writeDoc).not.toHaveBeenCalled()
  })

  it('fails cleanly with "server busy" when queue has 32 entries', async () => {
    const fullQueue = Array.from({ length: 32 }, (_, i) => ({
      req_id: `req_full_${i}`,
      ts_ms: 1732500000000,
      action: { kind: 'version' as const },
      confirm_token: null,
    }))
    const docs = makeMemoryDocs({ req: { schema: 'backlot-req/1', queue: fullQueue } })
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc: docs.writeDoc })
    const queue = createBacklotReqQueue(adapter, { now: () => 1732500000100 })

    const res = await queue.enqueue({ kind: 'version' })
    expect(res).toMatchObject({ ok: false, code: 'server_busy', error: 'server busy' })
    expect(docs.writeDoc).not.toHaveBeenCalled()
  })

  it('retries up to 3x on HTTP 409 CAS conflict and succeeds on the 4th attempt', async () => {
    const docs = makeMemoryDocs()
    let conflicts = 3
    const writeDoc = vi.fn(async (name: 'plugin.backlot.req', value: BacklotReqDoc, target: { version: number }) => {
      if (conflicts > 0) {
        conflicts--
        return { ok: false as const, status: 409 as const, error: 'version_conflict' as const }
      }
      const wr = await docs.writeDoc(name, value, target)
      if (wr.ok) {
        const added = value.queue.at(-1)!
        queueMicrotask(() => docs.pushAck({ req_id: added.req_id, ts_ms: 1732500000050, ok: true, result: { round: 2 } }))
      }
      return wr
    })

    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc })
    const queue = createBacklotReqQueue(adapter, { now: () => 1732500000000 })

    const res = await queue.enqueue({ kind: 'design-start-round', studio: 'shop' })
    expect(writeDoc).toHaveBeenCalledTimes(4)
    expect(res).toMatchObject({ ok: true, result: { round: 2 } })
  })

  it('fails cleanly with "server busy" after 4 consecutive HTTP 409 conflicts exhaust 3 retries', async () => {
    const docs = makeMemoryDocs()
    const writeDoc = vi.fn(async () => ({ ok: false as const, status: 409 as const, error: 'version_conflict' as const }))
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc })
    const queue = createBacklotReqQueue(adapter, { now: () => 1732500000000 })

    const res = await queue.enqueue({ kind: 'tell', studio: 'shop', role: 'producer', text: 'hi' })
    expect(writeDoc).toHaveBeenCalledTimes(4)
    expect(res).toMatchObject({ ok: false, code: 'server_busy', error: 'server busy' })
  })

  it('enforces the 60 s timestamp expiry window on submission and expired acks', async () => {
    let now = 1732500100000
    expect(isReqExpired(now - 60_000, now)).toBe(false)
    expect(isReqExpired(now - 60_001, now)).toBe(true)
    expect(isReqExpired(now + 60_000, now)).toBe(false)
    expect(isReqExpired(now + 60_001, now)).toBe(true)

    const docs = makeMemoryDocs()
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc: docs.writeDoc })
    const queue = createBacklotReqQueue(adapter, { now: () => now })

    const stale = await queue.enqueue({ kind: 'version' }, { ts_ms: now - 60_001 })
    expect(stale).toMatchObject({ ok: false, code: 'expired', error: 'request expired' })
    expect(docs.writeDoc).not.toHaveBeenCalled()

    const writeDoc = vi.fn(async (name: 'plugin.backlot.req', value: BacklotReqDoc, target: { version: number }) => {
      const wr = await docs.writeDoc(name, value, target)
      const added = value.queue.at(-1)!
      queueMicrotask(() => docs.pushAck({ req_id: added.req_id, ts_ms: now + 10, ok: false, error: 'request expired' }))
      return wr
    })
    const adapter2 = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc })
    const queue2 = createBacklotReqQueue(adapter2, { now: () => now })
    const expiredAck = await queue2.enqueue({ kind: 'version' })
    expect(expiredAck).toMatchObject({ ok: false, code: 'expired', error: 'request expired' })
  })

  it('correlates backlot-res/1 acks over onDoc with zero polling and times out cleanly after 15 s', async () => {
    vi.useFakeTimers()
    const intervalSpy = vi.spyOn(globalThis, 'setInterval')
    const docs = makeMemoryDocs()
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc: docs.writeDoc })
    const queue = createBacklotReqQueue(adapter, { now: () => 1732500000000 })

    // Unrelated acks are ignored; matching req_id resolves immediately.
    const pending = queue.enqueue({ kind: 'read', view: { of: 'hollywood-show', seq: 9 } })
    await vi.waitFor(() => expect(docs.getReqDoc().queue).toHaveLength(1))
    const reqId = docs.getReqDoc().queue[0]!.req_id

    docs.pushAck({ req_id: 'req_other_999999', ts_ms: 1732500000100, ok: true, result: { ignore: true } })
    docs.pushAck({ req_id: reqId, ts_ms: 1732500000200, ok: true, result: { lines: ['headline'] } })

    const outcome = await pending
    expect(outcome).toEqual({ ok: true, req_id: reqId, ts_ms: 1732500000000, result: { lines: ['headline'] } })
    expect(intervalSpy).not.toHaveBeenCalled()

    // Second request without ack times out at 15 s cleanly
    const timedOutPromise = queue.enqueue({ kind: 'runners' })
    await vi.waitFor(() => expect(docs.getReqDoc().queue).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(15_000)
    const timedOut = await timedOutPromise
    expect(timedOut.ok).toBe(false)
    expect(timedOut.code).toBe('timeout')
    expect(timedOut.error).toContain('timed out')
    expect(intervalSpy).not.toHaveBeenCalled()
  })

  it('provides confirm_token canonical sha256 and destructive confirmation guard helpers', async () => {
    const report = { studios: [{ finished: true, studio: 'shop' }] }
    const expected = createHash('sha256').update(canonicalJson(report)).digest('hex')
    expect(await computeConfirmToken(report)).toBe(expected)
    expect(extractDryRunConfirmToken({ report, confirm_token: expected })).toBe(expected)

    expect(requiresConfirmToken({ kind: 'studio-delete', studio: 'shop', dry_run: true })).toBe(false)
    expect(requiresConfirmToken({ kind: 'studio-delete', studio: 'shop', dry_run: false })).toBe(true)
    expect(requiresConfirmToken({ kind: 'studio-prune', studio: 'shop', dry_run: false })).toBe(true)
    expect(requiresConfirmToken({ kind: 'studio-restore', archived: 'a', dry_run: false }, { renamed: false })).toBe(false)
    expect(requiresConfirmToken({ kind: 'studio-restore', archived: 'a', dry_run: false }, { renamed: true })).toBe(true)

    const docs = makeMemoryDocs()
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc: docs.writeDoc })
    const queue = createBacklotReqQueue(adapter)
    const missingToken = await queue.enqueue({ kind: 'studio-delete', studio: 'shop', dry_run: false })
    expect(missingToken).toMatchObject({ ok: false, code: 'confirm_required', error: 'confirm this from a dry run first' })
    expect(docs.writeDoc).not.toHaveBeenCalled()
  })

  it('enforces confirm_token on studio-restore dry-run envelopes with nested report.renamed and flat renamed', async () => {
    expect(requiresConfirmToken(
      { kind: 'studio-restore', archived: 'acme-shop-20261125T000000Z', dry_run: false },
      { report: { renamed: true }, confirm_token: 'tok' },
    )).toBe(true)
    expect(requiresConfirmToken(
      { kind: 'studio-restore', archived: 'acme-shop-20261125T000000Z', dry_run: false },
      { report: { renamed: false }, confirm_token: null },
    )).toBe(false)
    expect(requiresConfirmToken(
      { kind: 'studio-restore', archived: 'acme-shop-20261125T000000Z', dry_run: false },
      { report: { renamed: false }, confirm_token: null },
      true,
    )).toBe(true)

    const docs = makeMemoryDocs()
    const adapter = createBacklotHostAdapter({ readDoc: docs.readDoc, writeDoc: docs.writeDoc })
    const queue = createBacklotReqQueue(adapter, { now: () => 1732500000000 })

    const missingNested = await queue.enqueue(
      { kind: 'studio-restore', archived: 'acme-shop-20261125T000000Z' },
      { dryRunResult: { report: { renamed: true }, confirm_token: 'tok' } },
    )
    expect(missingNested).toMatchObject({ ok: false, code: 'confirm_required', error: 'confirm this from a dry run first' })
    expect(docs.writeDoc).not.toHaveBeenCalled()

    const missingFlat = await queue.enqueue(
      { kind: 'studio-restore', archived: 'acme-shop-20261125T000000Z' },
      { dryRunResult: { renamed: true } },
    )
    expect(missingFlat).toMatchObject({ ok: false, code: 'confirm_required', error: 'confirm this from a dry run first' })
    expect(docs.writeDoc).not.toHaveBeenCalled()

    const noRename = await queue.enqueue(
      { kind: 'studio-restore', archived: 'acme-shop-20261125T000000Z' },
      { dryRunResult: { report: { renamed: false }, confirm_token: null }, waitForAck: false },
    )
    expect(noRename).toMatchObject({ ok: true })
    expect(docs.writeDoc).toHaveBeenCalledTimes(1)
  })

  it('uses safe-integer CAS versions from ETags and isolates primary empty-string session events', async () => {
    expect(versionFromEtag(null)).toBe(0)
    expect(versionFromEtag('"5"')).toBe(5)
    expect(versionFromEtag('W/"12"')).toBe(12)
    expect(versionFromEtag('"not-a-number"')).toBe(0)
    expect(versionFromEtag('-3')).toBe(0)

    const secKey = 'cafecafecafecafe'
    let currentVersion = 0
    const writeDoc = vi.fn(async (_name: 'plugin.backlot.req', _value: BacklotReqDoc, target: { version: number }): Promise<BacklotDocWriteResult> => {
      currentVersion = target.version + 1
      return { ok: true, status: 200, version: currentVersion, etag: `"${currentVersion}"` }
    })
    let ackedReqId = ''
    let ackReady = false
    let readResCount = 0
    const readDoc = vi.fn(async (name: string): Promise<BacklotDocReadResult> => {
      if (name === 'plugin.backlot.req') return { status: 404, etag: null }
      readResCount++
      if (ackReady && ackedReqId) {
        return {
          status: 200,
          etag: '"1"',
          value: { schema: 'backlot-res/1', acks: [{ req_id: ackedReqId, ts_ms: 1732500000010, ok: true, result: { ok: 1 } }] },
        }
      }
      return { status: 404, etag: null }
    })

    const adapter = createBacklotHostAdapter({ readDoc, writeDoc })
    const queue = createBacklotReqQueue(adapter, { session: secKey, now: () => 1732500000000, ackTimeoutMs: 500 })
    const pending = queue.enqueue({ kind: 'version' })
    await vi.waitFor(() => expect(writeDoc).toHaveBeenCalledTimes(1))
    expect(writeDoc.mock.calls[0]?.[2]).toEqual({ session: secKey, version: 0 })
    ackedReqId = writeDoc.mock.calls[0]![1].queue[0]!.req_id
    await vi.waitFor(() => expect(readResCount).toBe(1))
    ackReady = true

    // Primary session event (session: '') must not match a secondary session queue
    emitBacklotDocEvent({ type: 'doc', session: '', machine: '', name: 'plugin.backlot.res', version: 1 })
    await Promise.resolve()
    await Promise.resolve()
    expect(readResCount).toBe(1)

    // Matching secondary session event triggers ack read cleanly
    emitBacklotDocEvent({ type: 'doc', session: secKey, machine: '', name: 'plugin.backlot.res', version: 1 })
    const res = await pending
    expect(res).toMatchObject({ ok: true, result: { ok: 1 } })
    expect(readResCount).toBe(2)
  })

  it('isolates empty-string local machine events from remote targets in both directions', async () => {
    const runTargetCheck = async (targetMachine: string | undefined, ignoredMachine: string, matchingMachine: string) => {
      let ackReady = false
      let readResCount = 0
      let ackReqId = ''
      const writeDoc = vi.fn(async (): Promise<BacklotDocWriteResult> => ({ ok: true, status: 200, version: 1, etag: '"1"' }))
      const readDoc = vi.fn(async (name: string): Promise<BacklotDocReadResult> => {
        if (name === 'plugin.backlot.req') return { status: 404, etag: null }
        readResCount++
        if (ackReady && ackReqId) {
          return {
            status: 200,
            etag: '"1"',
            value: { schema: 'backlot-res/1', acks: [{ req_id: ackReqId, ts_ms: 1732500000010, ok: true, result: { ok: 1 } }] },
          }
        }
        return { status: 404, etag: null }
      })

      const adapter = createBacklotHostAdapter({ readDoc, writeDoc })
      const queue = createBacklotReqQueue(adapter, { machine: targetMachine, now: () => 1732500000000, ackTimeoutMs: 500 })
      const pending = queue.enqueue({ kind: 'version' })
      await vi.waitFor(() => expect(writeDoc).toHaveBeenCalledTimes(1))
      ackReqId = (writeDoc.mock.calls[0]![1] as BacklotReqDoc).queue[0]!.req_id
      await vi.waitFor(() => expect(readResCount).toBe(1))
      ackReady = true

      emitBacklotDocEvent({ session: '', machine: ignoredMachine, name: 'plugin.backlot.res', version: 1 })
      await Promise.resolve()
      await Promise.resolve()
      expect(readResCount).toBe(1)

      emitBacklotDocEvent({ session: '', machine: matchingMachine, name: 'plugin.backlot.res', version: 1 })
      const res = await pending
      expect(res).toMatchObject({ ok: true, result: { ok: 1 } })
      expect(readResCount).toBe(2)
    }

    await runTargetCheck('host-b', '', 'host-b')
    await runTargetCheck(undefined, 'host-b', '')
  })
})

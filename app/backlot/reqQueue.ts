// CAS writer and event-driven ack correlator for backlot-req/1 and backlot-res/1.
import {
  BACKLOT_REQ_ACK_TIMEOUT_MS,
  BACKLOT_REQ_CAS_RETRIES,
  BACKLOT_REQ_EXPIRY_MS,
  BACKLOT_REQ_QUEUE_MAX,
  parseBacklotResDoc,
  validateBacklotReqAction,
  type BacklotReqAction,
  type BacklotReqDoc,
  type BacklotReqItem,
} from '../../shared/backlot'
import type { BacklotDocEvent, BacklotHostAdapter } from './adapter'

export type BacklotReqErrorCode =
  | 'validation'
  | 'confirm_required'
  | 'server_busy'
  | 'expired'
  | 'timeout'
  | 'write_failed'
  | 'ack_failed'
  | 'aborted'

export type BacklotReqOutcome =
  | { ok: true, req_id: string, ts_ms: number, result?: unknown }
  | { ok: false, req_id: string, ts_ms: number, code: BacklotReqErrorCode, error: string, result?: unknown }

export class BacklotReqError extends Error {
  readonly code: BacklotReqErrorCode
  readonly reqId: string

  constructor(message: string, code: BacklotReqErrorCode, reqId = '') {
    super(message)
    this.name = 'BacklotReqError'
    this.code = code
    this.reqId = reqId
  }
}

export interface BacklotReqQueueConfig {
  machine?: string
  session?: string
  now?: () => number
  maxRetries?: number
  ackTimeoutMs?: number
}

export interface BacklotEnqueueOptions {
  machine?: string
  session?: string
  confirm_token?: string | null
  as?: 'user'
  ts_ms?: number
  dryRunResult?: unknown
  dryRunRenamed?: boolean
  ackTimeoutMs?: number
  waitForAck?: boolean
  signal?: AbortSignal
}

export function createReqId(now = Date.now()): string {
  const ts36 = Math.max(0, Math.floor(now)).toString(36)
  let rand = ''
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(6)
    globalThis.crypto.getRandomValues(bytes)
    for (const b of bytes) rand += (b % 36).toString(36)
  }
  else {
    for (let i = 0; i < 6; i++) rand += Math.floor(Math.random() * 36).toString(36)
  }
  return `req_${ts36}_${rand}`
}

export function versionFromEtag(etag: string | null | undefined): number {
  if (!etag) return 0
  let clean = etag.trim()
  if (clean.startsWith('W/')) clean = clean.slice(2).trim()
  if (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) clean = clean.slice(1, -1)
  if (!/^\d+$/.test(clean)) return 0
  const parsed = Number(clean)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}

export function isReqExpired(tsMs: number, nowMs = Date.now(), windowMs = BACKLOT_REQ_EXPIRY_MS): boolean {
  if (!Number.isFinite(tsMs) || !Number.isFinite(nowMs)) return true
  return Math.abs(nowMs - tsMs) > windowMs
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k]
      if (v !== undefined) sorted[k] = sortJsonValue(v)
    }
    return sorted
  }
  return value
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJsonValue(value))
}

export async function computeConfirmToken(report: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(report))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export function extractDryRunConfirmToken(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const token = (result as { confirm_token?: unknown }).confirm_token
  return typeof token === 'string' && token.length > 0 ? token : null
}

export function requiresConfirmToken(action: BacklotReqAction, dryRunResult?: unknown, dryRunRenamed?: boolean): boolean {
  if (action.kind === 'studio-delete' || action.kind === 'studio-prune') {
    return !action.dry_run
  }
  if (action.kind === 'studio-restore' && !action.dry_run) {
    if (dryRunRenamed === true) return true
    if (dryRunResult && typeof dryRunResult === 'object') {
      const obj = dryRunResult as { renamed?: unknown, report?: unknown }
      if (obj.renamed === true) return true
      if (obj.report && typeof obj.report === 'object') {
        return (obj.report as { renamed?: unknown }).renamed === true
      }
    }
  }
  return false
}

export function withConfirmToken<T extends BacklotReqAction>(action: T, dryRunResult: unknown): { action: T, confirm_token: string | null } {
  return { action, confirm_token: extractDryRunConfirmToken(dryRunResult) }
}

function eventMatchesTarget(ev: BacklotDocEvent, machine?: string, session?: string): boolean {
  if (ev.name !== 'plugin.backlot.res') return false
  if (ev.machine !== undefined && ev.machine !== (machine ?? '')) return false
  if (session !== undefined && ev.session !== undefined && ev.session !== session) return false
  return true
}

function readRawReqQueue(raw: unknown): BacklotReqItem[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const doc = raw as { schema?: unknown, queue?: unknown }
  if (doc.schema !== 'backlot-req/1' || !Array.isArray(doc.queue)) return []
  return doc.queue as BacklotReqItem[]
}

async function waitForResAck(
  adapter: BacklotHostAdapter,
  reqId: string,
  submittedTsMs: number,
  target: { machine?: string, session?: string },
  timeoutMs: number,
  now: () => number,
  subscribeDoc: (onEvent: () => void) => () => void,
  signal?: AbortSignal,
): Promise<BacklotReqOutcome> {
  let resEtag: string | null = null
  let done = false
  let reading = false
  let pendingRead = false

  return new Promise<BacklotReqOutcome>((resolve) => {
    let offDoc = () => {}
    let timer: ReturnType<typeof setTimeout> | null = null

    const finish = (outcome: BacklotReqOutcome) => {
      if (done) return
      done = true
      if (timer !== null) clearTimeout(timer)
      offDoc()
      signal?.removeEventListener('abort', onAbort)
      resolve(outcome)
    }

    const onAbort = () => finish({
      ok: false,
      req_id: reqId,
      ts_ms: submittedTsMs,
      code: 'aborted',
      error: 'request aborted',
    })

    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const checkAck = async () => {
      if (done) return
      if (reading) {
        pendingRead = true
        return
      }
      reading = true
      try {
        do {
          pendingRead = false
          if (done) return
          const res = await adapter.readDoc('plugin.backlot.res', { ...target, etag: resEtag })
          if (done) return
          if (res.status === 200) {
            resEtag = res.etag
            const parsed = parseBacklotResDoc(res.value)
            const ack = parsed?.acks.find(a => a.req_id === reqId)
            if (ack) {
              if (ack.ok) {
                finish({ ok: true, req_id: reqId, ts_ms: submittedTsMs, ...(ack.result !== undefined ? { result: ack.result } : {}) })
                return
              }
              const msg = ack.error || 'request failed'
              const code: BacklotReqErrorCode = msg === 'request expired' ? 'expired' : 'ack_failed'
              finish({ ok: false, req_id: reqId, ts_ms: submittedTsMs, code, error: msg, ...(ack.result !== undefined ? { result: ack.result } : {}) })
              return
            }
          }
        } while (pendingRead && !done)
      }
      catch {
        // Ignore transient read errors while waiting for either doc updates or deadline.
      }
      finally {
        reading = false
      }
    }

    offDoc = subscribeDoc(() => { void checkAck() })
    timer = setTimeout(() => {
      const expired = isReqExpired(submittedTsMs, now())
      finish({
        ok: false,
        req_id: reqId,
        ts_ms: submittedTsMs,
        code: expired ? 'expired' : 'timeout',
        error: expired ? 'request expired' : `timed out waiting for ack of '${reqId}' (no reply from server)`,
      })
    }, timeoutMs)

    void checkAck()
  })
}

export function createBacklotReqQueue(adapter: BacklotHostAdapter, config: BacklotReqQueueConfig = {}) {
  const now = config.now ?? (() => Date.now())
  const defaultRetries = config.maxRetries ?? BACKLOT_REQ_CAS_RETRIES
  const defaultTimeoutMs = config.ackTimeoutMs ?? BACKLOT_REQ_ACK_TIMEOUT_MS
  let casTail: Promise<void> = Promise.resolve()

  const serializeCas = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = casTail.then(fn, fn)
    casTail = next.then(() => undefined, () => undefined)
    return next
  }

  async function enqueue(actionInput: BacklotReqAction, options: BacklotEnqueueOptions = {}): Promise<BacklotReqOutcome> {
    const validated = validateBacklotReqAction(actionInput)
    const initialTs = options.ts_ms ?? now()
    if (!validated.ok) {
      return { ok: false, req_id: '', ts_ms: initialTs, code: 'validation', error: validated.error }
    }

    const action = validated.action
    const confirmToken = options.confirm_token ?? null
    if (requiresConfirmToken(action, options.dryRunResult, options.dryRunRenamed) && !confirmToken) {
      return { ok: false, req_id: '', ts_ms: initialTs, code: 'confirm_required', error: 'confirm this from a dry run first' }
    }
    if (isReqExpired(initialTs, now())) {
      return { ok: false, req_id: '', ts_ms: initialTs, code: 'expired', error: 'request expired' }
    }

    const target = {
      machine: options.machine ?? config.machine,
      session: options.session ?? config.session,
    }
    const reqId = createReqId(initialTs)

    // Subscribe to doc events before the CAS write so an immediate ack is never missed.
    const bufferedListeners = new Set<() => void>()
    let missedAckEvent = false
    const offPre = adapter.onDoc((ev) => {
      if (!eventMatchesTarget(ev, target.machine, target.session)) return
      if (bufferedListeners.size === 0) {
        missedAckEvent = true
        return
      }
      for (const fn of bufferedListeners) fn()
    })

    try {
      const casResult = await serializeCas(async (): Promise<BacklotReqOutcome | null> => {
        for (let attempt = 0; attempt <= defaultRetries; attempt++) {
          if (options.signal?.aborted) {
            return { ok: false, req_id: reqId, ts_ms: initialTs, code: 'aborted', error: 'request aborted' }
          }
          if (isReqExpired(initialTs, now())) {
            return { ok: false, req_id: reqId, ts_ms: initialTs, code: 'expired', error: 'request expired' }
          }

          const current = await adapter.readDoc('plugin.backlot.req', target)
          const existingQueue = current.status === 200 ? readRawReqQueue(current.value) : []
          if (existingQueue.length >= BACKLOT_REQ_QUEUE_MAX) {
            return { ok: false, req_id: reqId, ts_ms: initialTs, code: 'server_busy', error: 'server busy' }
          }

          const item: BacklotReqItem = {
            req_id: reqId,
            ts_ms: initialTs,
            action,
            confirm_token: confirmToken,
            ...(options.as === 'user' ? { as: 'user' as const } : {}),
          }
          const nextDoc: BacklotReqDoc = {
            schema: 'backlot-req/1',
            queue: [...existingQueue, item],
          }
          const version = current.status === 200 ? versionFromEtag(current.etag) : 0
          const writeRes = await adapter.writeDoc('plugin.backlot.req', nextDoc, { ...target, version })
          if (writeRes.ok) {
            return null
          }
          if (writeRes.status === 409) {
            if (attempt < defaultRetries) continue
            return { ok: false, req_id: reqId, ts_ms: initialTs, code: 'server_busy', error: 'server busy' }
          }
          return { ok: false, req_id: reqId, ts_ms: initialTs, code: 'write_failed', error: writeRes.error }
        }
        return { ok: false, req_id: reqId, ts_ms: initialTs, code: 'server_busy', error: 'server busy' }
      })

      if (casResult) return casResult
      if (options.waitForAck === false) {
        return { ok: true, req_id: reqId, ts_ms: initialTs }
      }

      const timeoutMs = options.ackTimeoutMs ?? defaultTimeoutMs
      return await waitForResAck(
        adapter,
        reqId,
        initialTs,
        target,
        timeoutMs,
        now,
        (onEvent) => {
          bufferedListeners.add(onEvent)
          if (missedAckEvent) {
            missedAckEvent = false
            queueMicrotask(onEvent)
          }
          return () => { bufferedListeners.delete(onEvent) }
        },
        options.signal,
      )
    }
    finally {
      offPre()
    }
  }

  async function enqueueStrict(actionInput: BacklotReqAction, options: BacklotEnqueueOptions = {}): Promise<unknown> {
    const res = await enqueue(actionInput, options)
    if (!res.ok) throw new BacklotReqError(res.error, res.code, res.req_id)
    return res.result
  }

  return { enqueue, enqueueStrict }
}

export async function enqueueBacklotReq(
  adapter: BacklotHostAdapter,
  action: BacklotReqAction,
  options: BacklotEnqueueOptions & BacklotReqQueueConfig = {},
): Promise<BacklotReqOutcome> {
  return createBacklotReqQueue(adapter, options).enqueue(action, options)
}

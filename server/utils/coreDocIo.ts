// Shared herdr-core document I/O for the thin HTTP routes: ETag reads,
// compare-and-set writes, bounded JSON write bodies, and CorePool routing.
// Kept free of plugin- or backlot-specific admission decisions.
import type { H3Event } from 'h3'
import { createError, getHeader, getRequestHeaders, setResponseHeader, setResponseStatus } from 'h3'
import { CoreError } from './core'
import type { CoreEntry } from './corePool'
import { readBodyLimited, sameOrigin } from './http'

export const DOC_WRITE_MAX = 64 * 1024

const SAFE_SESSION = /^$|^[a-zA-Z0-9._-]{1,64}$/
const SAFE_MACHINE = /^$|^[a-zA-Z0-9._-]{1,64}$/

type Call = <T>(method: string, params: object, timeout?: number) => Promise<T>
export interface CoreDocRead { value: unknown, version: number }
export interface CoreDocTarget { entry: Pick<CoreEntry, 'endpoint' | 'primary' | 'sessionKey' | 'call'>, on: string }

const cleanVersion = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
export const docEtag = (version: number) => `"${version}"`

export function matchesEtag(header: string | undefined, etag: string) {
  return Boolean(header) && header!.split(',').some((part) => {
    const value = part.trim()
    return value === '*' || value === etag || value === `W/${etag}`
  })
}

const params = (name: string, on: string) => ({ name, ...(on ? { on } : {}) })

export async function readCoreDoc(call: Call, name: string, on = ''): Promise<CoreDocRead> {
  const read = await call<{ value?: unknown, version?: unknown }>('doc.get', params(name, on), 4000)
  return { value: read?.value ?? null, version: cleanVersion(read?.version) }
}

export async function writeCoreDoc(call: Call, name: string, value: unknown, version: number, on = ''): Promise<number> {
  const written = await call<{ version?: unknown }>('doc.set', { ...params(name, on), value, version }, 4000)
  return cleanVersion(written?.version)
}

export function resolveCoreDocTarget(
  entries: readonly Pick<CoreEntry, 'endpoint' | 'primary' | 'sessionKey' | 'call'>[],
  input: { session?: unknown, on?: unknown },
): CoreDocTarget | null {
  const session = input.session === undefined ? '' : typeof input.session === 'string' ? input.session : null
  const on = input.on === undefined ? '' : typeof input.on === 'string' ? input.on : null
  if (session === null || on === null || !SAFE_SESSION.test(session) || !SAFE_MACHINE.test(on)) return null
  const entry = session
    ? entries.find(e => e.sessionKey === session)
    : entries.find(e => e.primary)
  return entry ? { entry, on } : null
}

export function sendDocRead(event: H3Event, read: CoreDocRead) {
  const etag = docEtag(read.version)
  setResponseHeader(event, 'cache-control', 'no-store')
  setResponseHeader(event, 'etag', etag)
  if (matchesEtag(getHeader(event, 'if-none-match'), etag)) {
    setResponseStatus(event, 304)
    return ''
  }
  return { value: read.value }
}

export function sendDocError(event: H3Event, status: number, error: string) {
  setResponseStatus(event, status)
  setResponseHeader(event, 'cache-control', 'no-store')
  return { error }
}

export function coreDocUnavailable(error: unknown) {
  const kind = error instanceof CoreError ? error.kind : 'unavailable'
  return createError({
    statusCode: 503,
    statusMessage: kind === 'unsupported_generation' || kind === 'needs_update'
      ? 'Update herdr-core to use documents'
      : 'herdr-core documents are unavailable',
  })
}

export const isDocConflict = (error: unknown) => error instanceof CoreError && error.kind === 'conflict'

export type CasBody = { value: unknown, version: number }
export type CasBodyResult = { ok: true, body: CasBody } | { ok: false, status: number, error: string }

// One write body: same-origin JSON, at most 64 KiB as received, with a safe
// uint64 representable exactly by JSON/JavaScript.
export async function readCasBody(event: H3Event): Promise<CasBodyResult> {
  const headers = getRequestHeaders(event)
  if (!sameOrigin(headers) || !String(headers['content-type'] || '').startsWith('application/json')) {
    return { ok: false, status: 403, error: 'Origin refused' }
  }
  const raw = await readBodyLimited(event.node.req, DOC_WRITE_MAX)
  if (!raw) {
    setResponseHeader(event, 'connection', 'close')
    return { ok: false, status: 400, error: 'document_too_large' }
  }
  let body: unknown
  try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {} } catch { return { ok: false, status: 400, error: 'invalid_json' } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, status: 400, error: 'invalid_body' }
  const record = body as Record<string, unknown>
  if (!Object.hasOwn(record, 'value')) return { ok: false, status: 400, error: 'invalid_body' }
  const version = record.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return { ok: false, status: 400, error: 'invalid_version' }
  return { ok: true, body: { value: record.value, version } }
}

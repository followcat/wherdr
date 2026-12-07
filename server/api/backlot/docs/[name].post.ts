import type { H3Event } from 'h3'
import { defineEventHandler, getQuery, getRouterParam, setResponseHeader, setResponseStatus } from 'h3'
import { coreDocUnavailable, docEtag, isDocConflict, readCasBody, resolveCoreDocTarget, sendDocError, writeCoreDoc } from '../../../utils/coreDocIo'
import { loadSettings } from '../../../utils/settings'
import { corePool, corePrimary } from '../../../utils/state'
import type { SettingsMap } from '../../../../shared/settings'

const WRITE_DOC = 'plugin.backlot.req'
const enabled = (settings: SettingsMap) => settings.backlotEnabled !== '0'
const targetFor = (entries: ReturnType<typeof corePool.entries>, query: { session?: unknown, on?: unknown }, settings: SettingsMap) =>
  resolveCoreDocTarget(entries, { session: query.session !== undefined ? query.session : settings.backlotSession, on: query.on })

const NOT_FOUND = { error: 'Not found' }
function refuse(event: H3Event) {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'cache-control', 'no-store')
  return NOT_FOUND
}

// POST /api/backlot/docs/[name]: the in-tree bridge's only write, a CAS update
// of plugin.backlot.req. Other backlot documents stay read-only here.
export default defineEventHandler(async (event) => {
  const name = String(getRouterParam(event, 'name') ?? '')
  const settings = await loadSettings().catch(() => null)
  if (!settings || !enabled(settings) || name !== WRITE_DOC) return refuse(event)

  const parsed = await readCasBody(event)
  if (!parsed.ok) return sendDocError(event, parsed.status, parsed.error)

  corePrimary()
  const entries = corePool.entries()
  if (!entries.length) throw coreDocUnavailable(null)
  const target = targetFor(entries, getQuery(event), settings)
  if (!target) return refuse(event)

  try {
    const version = await writeCoreDoc((method, params, timeout) => target.entry.call(method, params, timeout), name, parsed.body.value, parsed.body.version, target.on)
    const etag = docEtag(version)
    setResponseHeader(event, 'cache-control', 'no-store')
    setResponseHeader(event, 'etag', etag)
    return { version, etag }
  } catch (error) {
    if (isDocConflict(error)) return sendDocError(event, 409, 'version_conflict')
    throw coreDocUnavailable(error)
  }
})

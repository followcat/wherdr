import type { H3Event } from 'h3'
import { defineEventHandler, getQuery, getRouterParam, setResponseHeader, setResponseStatus } from 'h3'
import { coreDocUnavailable, readCoreDoc, resolveCoreDocTarget, sendDocRead } from '../../../utils/coreDocIo'
import { loadSettings } from '../../../utils/settings'
import { corePool, corePrimary } from '../../../utils/state'
import type { SettingsMap } from '../../../../shared/settings'

const READ_DOCS = new Set(['backlot', 'backlot-cat', 'plugin.backlot.req', 'plugin.backlot.res'])
const enabled = (settings: SettingsMap) => settings.backlotEnabled !== '0'
const targetFor = (entries: ReturnType<typeof corePool.entries>, query: { session?: unknown, on?: unknown }, settings: SettingsMap) =>
  resolveCoreDocTarget(entries, { session: query.session !== undefined ? query.session : settings.backlotSession, on: query.on })

const NOT_FOUND = { error: 'Not found' }
function refuse(event: H3Event) {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'cache-control', 'no-store')
  return NOT_FOUND
}

// GET /api/backlot/docs/[name]: the narrow in-tree bridge for backlot's fixed
// core documents. It never depends on Community plugins and is off only when
// backlotEnabled is explicitly '0'.
export default defineEventHandler(async (event) => {
  const name = String(getRouterParam(event, 'name') ?? '')
  const settings = await loadSettings().catch(() => null)
  if (!settings || !enabled(settings) || !READ_DOCS.has(name)) return refuse(event)

  corePrimary()
  const entries = corePool.entries()
  if (!entries.length) throw coreDocUnavailable(null)
  const target = targetFor(entries, getQuery(event), settings)
  if (!target) return refuse(event)

  try {
    return sendDocRead(event, await readCoreDoc((method, params, timeout) => target.entry.call(method, params, timeout), name, target.on))
  } catch (error) {
    throw coreDocUnavailable(error)
  }
})

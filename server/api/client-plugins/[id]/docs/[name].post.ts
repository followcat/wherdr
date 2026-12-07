import type { H3Event } from 'h3'
import { defineEventHandler, getHeader, getQuery, getRouterParam, setResponseHeader, setResponseStatus } from 'h3'
import { communityPluginsOn, listClientPlugins } from '../../../../utils/clientPlugins'
import { coreDocUnavailable, docEtag, isDocConflict, readCasBody, resolveCoreDocTarget, sendDocError, writeCoreDoc } from '../../../../utils/coreDocIo'
import { docsRefusal } from '../../../../utils/pluginDocs'
import { corePool, corePrimary } from '../../../../utils/state'
import { PLUGIN_STATE_HEADER } from '../../../../../shared/clientPlugins'

const NOT_FOUND = { error: 'Not found' }
function refuse(event: H3Event) {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'cache-control', 'no-store')
  return NOT_FOUND
}

// POST /api/client-plugins/[id]/docs/[name]: compare-and-set write of a
// declared document inside the plugin's own plugin.<id>.* namespace.
export default defineEventHandler(async (event) => {
  const id = String(getRouterParam(event, 'id') ?? '').replace(/@[0-9a-f]{0,40}$/, '')
  const name = String(getRouterParam(event, 'name') ?? '')
  const state = String(getHeader(event, PLUGIN_STATE_HEADER) ?? '')

  const plugins = await listClientPlugins()
  const community = await communityPluginsOn(plugins.length)
  if (docsRefusal({ community, plugins, id, name, state }) || !name.startsWith(`plugin.${id}.`)) return refuse(event)

  const parsed = await readCasBody(event)
  if (!parsed.ok) return sendDocError(event, parsed.status, parsed.error)

  corePrimary()
  const entries = corePool.entries()
  if (!entries.length) throw coreDocUnavailable(null)
  const q = getQuery(event)
  const target = resolveCoreDocTarget(entries, { session: q.session })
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

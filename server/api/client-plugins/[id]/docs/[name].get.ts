import type { H3Event } from 'h3'
import { defineEventHandler, getHeader, getQuery, getRouterParam, setResponseHeader, setResponseStatus } from 'h3'
import { communityPluginsOn, listClientPlugins } from '../../../../utils/clientPlugins'
import { coreDocUnavailable, readCoreDoc, resolveCoreDocTarget, sendDocRead } from '../../../../utils/coreDocIo'
import { docsRefusal } from '../../../../utils/pluginDocs'
import { corePool, corePrimary } from '../../../../utils/state'
import { PLUGIN_STATE_HEADER } from '../../../../../shared/clientPlugins'

// One identical refusal for every rejected request: same status, body and
// headers whether or not the document exists, so it cannot probe the store.
const NOT_FOUND = { error: 'Not found' }

function refuse(event: H3Event) {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'cache-control', 'no-store')
  return NOT_FOUND
}

// GET /api/client-plugins/[id]/docs/[name]: a core document declared by an
// installed plugin's manifest. Primary by default; an optional session key
// selects another followed hc session, never another machine.
export default defineEventHandler(async (event) => {
  const id = String(getRouterParam(event, 'id') ?? '').replace(/@[0-9a-f]{0,40}$/, '')
  const name = String(getRouterParam(event, 'name') ?? '')
  const state = String(getHeader(event, PLUGIN_STATE_HEADER) ?? '')

  const plugins = await listClientPlugins()
  const community = await communityPluginsOn(plugins.length)
  if (docsRefusal({ community, plugins, id, name, state })) return refuse(event)

  corePrimary()
  const entries = corePool.entries()
  if (!entries.length) throw coreDocUnavailable(null)
  const q = getQuery(event)
  const target = resolveCoreDocTarget(entries, { session: q.session })
  if (!target) return refuse(event)

  try {
    const read = await readCoreDoc((method, params, timeout) => target.entry.call(method, params, timeout), name, target.on)
    return sendDocRead(event, read)
  } catch (error) {
    throw coreDocUnavailable(error)
  }
})

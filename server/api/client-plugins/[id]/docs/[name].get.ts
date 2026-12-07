import type { H3Event } from 'h3'
import { createError, defineEventHandler, getHeader, getRouterParam, setResponseHeader, setResponseStatus } from 'h3'
import { coreCall, CoreError } from '../../../../utils/core'
import { communityPluginsOn, listClientPlugins } from '../../../../utils/clientPlugins'
import { docsRefusal } from '../../../../utils/pluginDocs'
import { PLUGIN_STATE_HEADER } from '../../../../../shared/clientPlugins'

// One identical refusal for every rejected request: same status, body and
// headers whether or not the document exists, so it cannot probe the store.
const NOT_FOUND = { error: 'Not found' }

function refuse(event: H3Event) {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'cache-control', 'no-store')
  return NOT_FOUND
}

// Only the name the page asked for; `on` never reaches core.
const matchesEtag = (header: string | undefined, etag: string) => Boolean(header) && header!
  .split(',')
  .some((part) => {
    const value = part.trim()
    return value === '*' || value === etag || value === `W/${etag}`
  })

// GET /api/client-plugins/[id]/docs/[name]: a core document declared by an
// installed plugin's manifest, read on this session only (HC_SOCKET), no `on`.
export default defineEventHandler(async (event) => {
  const id = String(getRouterParam(event, 'id') ?? '').replace(/@[0-9a-f]{0,40}$/, '')
  const name = String(getRouterParam(event, 'name') ?? '')
  const state = String(getHeader(event, PLUGIN_STATE_HEADER) ?? '')

  const plugins = await listClientPlugins()
  const community = await communityPluginsOn(plugins.length)
  if (docsRefusal({ community, plugins, id, name, state })) return refuse(event)

  const endpoint = process.env.HC_SOCKET
  if (!endpoint) throw createError({ statusCode: 503, statusMessage: 'herdr-core documents are unavailable' })

  const read = await coreCall<{ value?: unknown, version?: unknown }>(endpoint, 'doc.get', { name }).catch((error) => {
    const kind = error instanceof CoreError ? error.kind : 'unavailable'
    throw createError({ statusCode: 503, statusMessage: kind === 'unsupported_generation' ? 'Update herdr-core to read documents' : 'herdr-core documents are unavailable' })
  })

  const version = typeof read?.version === 'number' && Number.isFinite(read.version) ? read.version : 0
  const etag = `"${version}"`
  setResponseHeader(event, 'cache-control', 'no-store')
  setResponseHeader(event, 'etag', etag)
  if (matchesEtag(getHeader(event, 'if-none-match'), etag)) {
    setResponseStatus(event, 304)
    return ''
  }
  return { value: read?.value ?? null }
})

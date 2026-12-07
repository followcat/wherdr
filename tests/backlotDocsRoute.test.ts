// /api/backlot/docs/[name]: the in-tree backlot bridge, gated by
// backlotEnabled and independent from Community plugins. Reads use ETags;
// writes are CAS and strictly limited to plugin.backlot.req.
import { createServer, type Server } from 'node:http'
import { createServer as createSocketServer, type Server as SocketServer } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, createRouter, toNodeListener } from 'h3'

const cleanups: (() => Promise<void> | void)[] = []
let dir = ''
let port = 0
let calls: Record<string, { method: string, params: Record<string, unknown> }[]> = {}
let docs = new Map<string, { value: unknown, version: number }>()
const base = () => `http://127.0.0.1:${port}`
const url = (name: string, query = '') => `${base()}/api/backlot/docs/${encodeURIComponent(name)}${query}`
const scope = (sock: string) => createHash('sha256').update(`session:${sock}`).digest('hex').slice(0, 16)
const keyOf = (sock: string, on: unknown, name: unknown) => `${sock}\0${String(on || '')}\0${String(name)}`

async function snap(res: Response) {
  const body = await res.text()
  const headers: Record<string, string> = {}
  for (const [key, value] of res.headers) if (!['date', 'connection', 'keep-alive'].includes(key)) headers[key] = value
  return { status: res.status, body, headers }
}
const get = (name: string, query = '', headers: Record<string, string> = {}) => fetch(url(name, query), { headers }).then(snap)
const post = (name: string, body: unknown, query = '') => fetch(url(name, query), {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: base() },
  body: JSON.stringify(body),
}).then(snap)
const writeSettings = (settings: Record<string, string>) => writeFile(join(dir, 'settings.json'), JSON.stringify({ v: 1, settings }))

async function fakeCore(sock: string) {
  const server: SocketServer = createSocketServer((socket) => {
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      const line = buffer.split('\n')[0]
      if (!line) return
      const request = JSON.parse(line)
      calls[sock]!.push({ method: request.method, params: request.params })
      if (request.method === 'doc.get') {
        const doc = docs.get(keyOf(sock, request.params.on, request.params.name)) ?? { value: null, version: 0 }
        socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { value: doc.value, version: doc.version } })}\n`)
        return
      }
      if (request.method === 'doc.set') {
        const key = keyOf(sock, request.params.on, request.params.name)
        const doc = docs.get(key) ?? { value: null, version: 0 }
        if (request.params.version !== doc.version) {
          socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'conflict', data: { kind: 'conflict' } } })}\n`)
          return
        }
        const next = { value: request.params.value, version: doc.version + 1 }
        docs.set(key, next)
        socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { version: next.version } })}\n`)
        return
      }
      socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} })}\n`)
    })
  })
  await new Promise<void>(resolve => server.listen(sock, resolve))
  cleanups.push(() => new Promise(resolve => server.close(() => resolve())))
}

let primarySock = ''
let secondarySock = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wherdr-backlot-docs-'))
  primarySock = join(dir, 'default.sock')
  secondarySock = join(dir, 'backlot.sock')
  calls = { [primarySock]: [], [secondarySock]: [] }
  docs = new Map()
  await fakeCore(primarySock)
  await fakeCore(secondarySock)
  docs.set(keyOf(primarySock, '', 'backlot'), { value: { schema: 'backlot/1', studios: [] }, version: 3 })
  docs.set(keyOf(secondarySock, 'host-b', 'plugin.backlot.req'), { value: { schema: 'backlot-req/1', queue: [] }, version: 5 })
  await writeSettings({ communityPlugins: '0' })
  vi.stubEnv('DATA_DIR', dir)
  vi.stubEnv('HC_SOCKET', primarySock)
  vi.stubEnv('HC_SOCKETS', secondarySock)
  vi.resetModules()
  const getHandler = (await import('../server/api/backlot/docs/[name].get')).default
  const postHandler = (await import('../server/api/backlot/docs/[name].post')).default
  const router = createRouter()
  router.get('/api/backlot/docs/:name', getHandler as unknown as Parameters<typeof router.get>[1])
  router.post('/api/backlot/docs/:name', postHandler as unknown as Parameters<typeof router.post>[1])
  const server: Server = createServer(toNodeListener(createApp().use(router)))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  cleanups.push(() => new Promise(resolve => server.close(() => resolve())))
})

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
  vi.unstubAllEnvs()
})

it('reads a backlot document without Community plugins, with its CAS version as ETag', async () => {
  const first = await get('backlot')
  expect(first.status).toBe(200)
  expect(JSON.parse(first.body)).toEqual({ value: { schema: 'backlot/1', studios: [] } })
  expect(first.headers.etag).toBe('"3"')
  expect(calls[primarySock]!.filter(c => c.method === 'doc.get')).toEqual([{ method: 'doc.get', params: { name: 'backlot' } }])
  const second = await get('backlot', '', { 'if-none-match': '"3"' })
  expect(second.status).toBe(304)
  expect(second.body).toBe('')
})

it('returns one identical 404 when backlotEnabled is 0, before any core call', async () => {
  await writeSettings({ communityPlugins: '0', backlotEnabled: '0' })
  const missing = await get('backlot')
  const write = await post('plugin.backlot.req', { value: null, version: 0 })
  expect(write).toEqual(missing)
  expect(missing.status).toBe(404)
  expect(JSON.parse(missing.body)).toEqual({ error: 'Not found' })
  expect(calls[primarySock]).toEqual([])
  expect(calls[secondarySock]).toEqual([])
})

it('refuses documents outside the fixed backlot set and writes outside plugin.backlot.req', async () => {
  for (const name of ['herdr-app', 'plugin.backlot.other', 'UPPER']) {
    expect((await get(name)).status, name).toBe(404)
  }
  for (const name of ['backlot', 'backlot-cat', 'plugin.backlot.res']) {
    expect((await post(name, { value: null, version: 0 })).status, name).toBe(404)
  }
  expect(calls[primarySock]).toEqual([])
  expect(calls[secondarySock]).toEqual([])
})

it('writes plugin.backlot.req with CAS and answers 409 version_conflict on a stale write', async () => {
  const ok = await post('plugin.backlot.req', { value: { schema: 'backlot-req/1', queue: [] }, version: 0 })
  expect(ok.status).toBe(200)
  expect(JSON.parse(ok.body)).toEqual({ version: 1, etag: '"1"' })
  const stale = await post('plugin.backlot.req', { value: null, version: 0 })
  expect(stale.status).toBe(409)
  expect(JSON.parse(stale.body)).toEqual({ error: 'version_conflict' })
})

it('routes optional session and on remote parameters through the matching pool entry', async () => {
  const session = scope(secondarySock)
  const res = await get('plugin.backlot.req', `?session=${session}&on=host-b`)
  expect(res.status).toBe(200)
  expect(JSON.parse(res.body)).toEqual({ value: { schema: 'backlot-req/1', queue: [] } })
  expect(res.headers.etag).toBe('"5"')
  expect(calls[secondarySock]!.filter(c => c.method === 'doc.get')).toEqual([{ method: 'doc.get', params: { name: 'plugin.backlot.req', on: 'host-b' } }])
  expect(calls[primarySock]!.filter(c => c.method === 'doc.get')).toEqual([])

  const written = await post('plugin.backlot.req', { value: { schema: 'backlot-req/1', queue: [] }, version: 5 }, `?session=${session}&on=host-b`)
  expect(written.status).toBe(200)
  expect(calls[secondarySock]!.filter(c => c.method === 'doc.set')).toEqual([{ method: 'doc.set', params: { name: 'plugin.backlot.req', value: { schema: 'backlot-req/1', queue: [] }, version: 5, on: 'host-b' } }])
})

it('uses the synced backlotSession setting when no session query is present', async () => {
  await writeSettings({ communityPlugins: '0', backlotSession: scope(secondarySock) })
  const res = await get('plugin.backlot.req', '?on=host-b')
  expect(res.status).toBe(200)
  expect(calls[secondarySock]!.filter(c => c.method === 'doc.get')).toHaveLength(1)
  expect(calls[primarySock]!.filter(c => c.method === 'doc.get')).toEqual([])
})

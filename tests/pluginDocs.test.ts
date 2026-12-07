// GET/POST /api/client-plugins/[id]/docs/[name]: declared core documents of an
// installed, running plugin. Every refusal is one identical 404 and reaches no
// core at all; writes are compare-and-set and stay in plugin.<id>.*.
import { createServer, type Server } from 'node:http'
import { createServer as createSocketServer, type Server as SocketServer } from 'node:net'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, createRouter, toNodeListener } from 'h3'
import { PLUGIN_RUNNING, PLUGIN_STATE_HEADER } from '../shared/clientPlugins'

const ID = 'backlot'
const cleanups: (() => Promise<void> | void)[] = []
let dir = ''
let coreRequests: { method: string, params: Record<string, unknown> }[] = []
let doc: { value: unknown, version: number } = { value: null, version: 0 }
let port = 0
const base = () => `http://127.0.0.1:${port}`
const docUrl = (id: string, name: string) => `${base()}/api/client-plugins/${encodeURIComponent(id)}/docs/${encodeURIComponent(name)}`

interface Snap { status: number, body: string, headers: Record<string, string> }

async function get(url: string, state: string | null = PLUGIN_RUNNING, extra: Record<string, string> = {}): Promise<Snap> {
  const headers: Record<string, string> = { ...extra }
  if (state !== null) headers[PLUGIN_STATE_HEADER] = state
  const res = await fetch(url, { headers })
  const body = await res.text()
  const headersOut: Record<string, string> = {}
  for (const [key, value] of res.headers) {
    if (key === 'date' || key === 'connection' || key === 'keep-alive') continue
    headersOut[key] = value
  }
  return { status: res.status, body, headers: headersOut }
}

async function post(url: string, body: unknown, state: string | null = PLUGIN_RUNNING, raw?: string): Promise<Snap> {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: base() }
  if (state !== null) headers[PLUGIN_STATE_HEADER] = state
  const res = await fetch(url, { method: 'POST', headers, body: raw ?? JSON.stringify(body) })
  const text = await res.text()
  const headersOut: Record<string, string> = {}
  for (const [key, value] of res.headers) {
    if (key === 'date' || key === 'connection' || key === 'keep-alive') continue
    headersOut[key] = value
  }
  return { status: res.status, body: text, headers: headersOut }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wherdr-plugin-docs-'))
  await mkdir(join(dir, 'plugins', ID), { recursive: true })
  await writeFile(join(dir, 'plugins', ID, 'manifest.json'), JSON.stringify({ name: 'Backlot header', main: 'index.js', docs: ['backlot', 'plugin.backlot.req'] }))
  await writeFile(join(dir, 'plugins', ID, 'index.js'), '')
  coreRequests = []
  doc = { value: null, version: 0 }

  const core: SocketServer = createSocketServer((socket) => {
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      const line = buffer.split('\n')[0]
      if (!line) return
      const request = JSON.parse(line)
      coreRequests.push({ method: request.method, params: request.params })
      if (request.method === 'doc.set') {
        if (request.params.version !== doc.version) {
          socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'conflict', data: { kind: 'conflict' } } })}\n`)
          return
        }
        doc = { value: request.params.value, version: doc.version + 1 }
        socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { version: doc.version } })}\n`)
        return
      }
      const result = { value: doc.value, version: doc.version }
      socket.end(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`)
    })
  })
  const sock = join(dir, 'core.sock')
  await new Promise<void>(resolve => core.listen(sock, resolve))
  cleanups.push(() => new Promise(resolve => core.close(() => resolve())))
  vi.stubEnv('DATA_DIR', dir)
  vi.stubEnv('HC_SOCKET', sock)
  vi.resetModules()
  const handler = (await import('../server/api/client-plugins/[id]/docs/[name].get')).default
  const postHandler = (await import('../server/api/client-plugins/[id]/docs/[name].post')).default

  const router = createRouter()
  router.get('/api/client-plugins/:id/docs/:name', handler as unknown as Parameters<typeof router.get>[1])
  router.post('/api/client-plugins/:id/docs/:name', postHandler as unknown as Parameters<typeof router.post>[1])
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

const settings = (community: '0' | '1') => writeFile(join(dir, 'settings.json'), JSON.stringify({ v: 1, settings: { communityPlugins: community } }))

it('reads a declared name with no-store and the CAS version as its ETag, then answers 304', async () => {
  doc = { value: { schema: 'backlot/1' }, version: 2 }
  const first = await get(docUrl(ID, 'backlot'))
  expect(first.status).toBe(200)
  expect(JSON.parse(first.body)).toEqual({ value: { schema: 'backlot/1' } })
  expect(first.headers['cache-control']).toBe('no-store')
  expect(first.headers.etag).toBe('"2"')
  expect(coreRequests).toEqual([{ method: 'doc.get', params: { name: 'backlot' } }])
  expect(coreRequests[0]!.params).not.toHaveProperty('on')

  const second = await get(docUrl(ID, 'backlot'), PLUGIN_RUNNING, { 'if-none-match': '"2"' })
  expect(second.status).toBe(304)
  expect(second.body).toBe('')
  expect(coreRequests).toHaveLength(2)
  expect(coreRequests[1]).toEqual({ method: 'doc.get', params: { name: 'backlot' } })
})

it('answers a never-written name with value null and ETag "0"', async () => {
  const res = await get(docUrl(ID, 'backlot'))
  expect(res.status).toBe(200)
  expect(JSON.parse(res.body)).toEqual({ value: null })
  expect(res.headers['cache-control']).toBe('no-store')
  expect(res.headers.etag).toBe('"0"')
  expect(coreRequests).toHaveLength(1)
})

it('refuses every rejected request with one identical answer, never reaching core', async () => {
  const cases: { why: string, id: string, name: string, state?: string | null, community?: '0' }[] = [
    { why: 'plugins off', id: ID, name: 'backlot', community: '0' },
    { why: 'unknown plugin', id: 'ghost', name: 'backlot' },
    { why: 'disabled plugin', id: ID, name: 'backlot', state: 'off' },
    { why: 'failed plugin', id: ID, name: 'backlot', state: 'failed' },
    { why: 'undeclared name', id: ID, name: 'other' },
    { why: 'herdr-app', id: ID, name: 'herdr-app' },
    { why: 'another plugin namespace', id: ID, name: 'plugin.other.backlot' },
    { why: 'invalid name', id: ID, name: 'UPPER' },
  ]
  const answers: Snap[] = []
  for (const c of cases) {
    await settings(c.community ?? '1')
    // Whether the document would exist must change nothing: the route never asks.
    doc = { value: null, version: 0 }
    const missing = await get(docUrl(c.id, c.name), c.state === undefined ? PLUGIN_RUNNING : c.state)
    doc = { value: { schema: 'backlot/1' }, version: 2 }
    const present = await get(docUrl(c.id, c.name), c.state === undefined ? PLUGIN_RUNNING : c.state)
    expect(missing.status, c.why).toBe(404)
    expect(present, c.why).toEqual(missing)
    answers.push(missing)
  }
  expect(coreRequests).toEqual([])
  for (const answer of answers) expect(answer).toEqual(answers[0])
  expect(answers[0]).toMatchObject({ status: 404, body: JSON.stringify({ error: 'Not found' }) })
  expect(answers[0]!.headers['cache-control']).toBe('no-store')
  expect(answers[0]!.headers.etag).toBeUndefined()
})

it('keeps each plugin to its own namespace when plugin ids contain dots', async () => {
  const { docsRefusal } = await import('../server/utils/pluginDocs')
  const name = 'plugin.acme.tools.cfg'
  const plugins = [{ id: 'acme', docs: [name] }, { id: 'acme.tools', docs: [name] }]
  const ask = (id: string) => docsRefusal({ community: true, plugins, id, name, state: PLUGIN_RUNNING } as Parameters<typeof docsRefusal>[0])
  expect(ask('acme')).toBe('another plugin')
  expect(ask('acme.tools')).toBeNull()
})

it('writes a declared plugin-owned document with compare-and-set', async () => {
  const res = await post(docUrl(ID, 'plugin.backlot.req'), { value: { schema: 'backlot-req/1', queue: [] }, version: 0 })
  expect(res.status).toBe(200)
  expect(JSON.parse(res.body)).toEqual({ version: 1, etag: '"1"' })
  expect(res.headers.etag).toBe('"1"')
  expect(coreRequests).toEqual([{ method: 'doc.set', params: { name: 'plugin.backlot.req', value: { schema: 'backlot-req/1', queue: [] }, version: 0 } }])
})

it('rejects a CAS write body missing its required value before core', async () => {
  const res = await post(docUrl(ID, 'plugin.backlot.req'), { version: 0 })
  expect(res.status).toBe(400)
  expect(JSON.parse(res.body)).toEqual({ error: 'invalid_body' })
  expect(coreRequests).toEqual([])
})

it('never forwards an on machine parameter on reads or writes', async () => {
  doc = { value: { schema: 'backlot/1' }, version: 2 }
  const read = await get(`${docUrl(ID, 'backlot')}?on=host-b`)
  expect(read.status).toBe(200)
  expect(coreRequests.at(-1)).toEqual({ method: 'doc.get', params: { name: 'backlot' } })

  doc = { value: null, version: 0 }
  const written = await post(`${docUrl(ID, 'plugin.backlot.req')}?on=host-b`, { value: { schema: 'backlot-req/1', queue: [] }, version: 0 })
  expect(written.status).toBe(200)
  expect(coreRequests.at(-1)).toEqual({ method: 'doc.set', params: { name: 'plugin.backlot.req', value: { schema: 'backlot-req/1', queue: [] }, version: 0 } })
})

it('answers a stale CAS write with 409 version_conflict', async () => {
  doc = { value: { schema: 'backlot-req/1', queue: [{}] }, version: 2 }
  const res = await post(docUrl(ID, 'plugin.backlot.req'), { value: { schema: 'backlot-req/1', queue: [] }, version: 1 })
  expect(res.status).toBe(409)
  expect(JSON.parse(res.body)).toEqual({ error: 'version_conflict' })
  expect(coreRequests).toEqual([{ method: 'doc.set', params: { name: 'plugin.backlot.req', value: { schema: 'backlot-req/1', queue: [] }, version: 1 } }])
})

it('refuses writes outside the plugin namespace, malformed names and bad versions before core', async () => {
  const cases = [
    { why: 'read-only shared name', name: 'backlot', body: { value: null, version: 0 } },
    { why: 'another plugin namespace', name: 'plugin.other.req', body: { value: null, version: 0 } },
    { why: 'herdr-app', name: 'herdr-app', body: { value: null, version: 0 } },
    { why: 'invalid name', name: 'UPPER', body: { value: null, version: 0 } },
    { why: 'overlong name', name: `plugin.backlot.${'x'.repeat(32)}`, body: { value: null, version: 0 } },
    { why: 'negative version', name: 'plugin.backlot.req', body: { value: null, version: -1 } },
    { why: 'fractional version', name: 'plugin.backlot.req', body: { value: null, version: 1.5 } },
  ]
  for (const c of cases) {
    const res = await post(docUrl(ID, c.name), c.body)
    expect([400, 404], c.why).toContain(res.status)
  }
  expect(coreRequests).toEqual([])
})

it('refuses a write body over 64 KiB before core and closes the connection', async () => {
  const raw = JSON.stringify({ value: `x${'x'.repeat(64 * 1024)}`, version: 0 })
  const res = await fetch(docUrl(ID, 'plugin.backlot.req'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base(), [PLUGIN_STATE_HEADER]: PLUGIN_RUNNING },
    body: raw,
  })
  expect(res.status).toBe(400)
  expect(res.headers.get('connection')).toBe('close')
  expect(coreRequests).toEqual([])
})

it('applies longest-prefix ownership to writes when plugin ids contain dots', async () => {
  const name = 'plugin.acme.tools.cfg'
  for (const id of ['acme', 'acme.tools']) {
    await mkdir(join(dir, 'plugins', id), { recursive: true })
    await writeFile(join(dir, 'plugins', id, 'manifest.json'), JSON.stringify({ name: id, main: 'index.js', docs: [name] }))
    await writeFile(join(dir, 'plugins', id, 'index.js'), '')
  }
  expect((await post(docUrl('acme', name), { value: 1, version: 0 })).status).toBe(404)
  expect(coreRequests).toEqual([])
  expect((await post(docUrl('acme.tools', name), { value: 1, version: 0 })).status).toBe(200)
  expect(coreRequests).toEqual([{ method: 'doc.set', params: { name, value: 1, version: 0 } }])
})

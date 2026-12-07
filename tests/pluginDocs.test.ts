// GET /api/client-plugins/[id]/docs/[name]: a declared core document of an
// installed, running plugin, read on this session only. Every refusal is one
// identical 404 and reaches no core at all.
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
let documentExists = false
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

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wherdr-plugin-docs-'))
  await mkdir(join(dir, 'plugins', ID), { recursive: true })
  await writeFile(join(dir, 'plugins', ID, 'manifest.json'), JSON.stringify({ name: 'Backlot header', main: 'index.js', docs: ['backlot'] }))
  await writeFile(join(dir, 'plugins', ID, 'index.js'), '')
  coreRequests = []
  documentExists = false

  const core: SocketServer = createSocketServer((socket) => {
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      const line = buffer.split('\n')[0]
      if (!line) return
      const request = JSON.parse(line)
      coreRequests.push({ method: request.method, params: request.params })
      const result = { value: documentExists ? { schema: 'backlot/1' } : null, version: documentExists ? 2 : 0 }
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

  const router = createRouter()
  router.get('/api/client-plugins/:id/docs/:name', handler as unknown as Parameters<typeof router.get>[1])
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
  documentExists = true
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
    documentExists = false
    const missing = await get(docUrl(c.id, c.name), c.state === undefined ? PLUGIN_RUNNING : c.state)
    documentExists = true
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

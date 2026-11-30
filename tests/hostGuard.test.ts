// DNS rebinding: a page on another name that resolves to this machine reaches
// wherdr with that name in its Host header. The guard middleware refuses it
// before anything else answers, even from this machine.
import { request, createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as h3 from 'h3'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('../server/utils/network', async importOriginal => ({
  ...await importOriginal<typeof import('../server/utils/network')>(),
  networkReady: async () => {}, ensureRecent: async () => {},
  checkRequestClient: () => ({ ok: true, zone: 'local' }),
}))
vi.mock('../server/utils/phone', () => ({ adoptServed: async () => {} }))

let server: Server
let port = 0
beforeAll(async () => {
  for (const name of ['defineEventHandler', 'setResponseStatus', 'setResponseHeader', 'appendResponseHeader'] as const) vi.stubGlobal(name, h3[name])
  vi.stubGlobal('sendError', (event: h3.H3Event, status: number, body: object) => { h3.setResponseStatus(event, status); return body })
  vi.stubGlobal('reqOf', (event: h3.H3Event) => ({ headers: h3.getRequestHeaders(event) }))
  vi.stubGlobal('auth', { isEnabled: () => false, isUnlocked: () => true, renew: () => null })
  const guard = (await import('../server/middleware/guard')).default
  const app = h3.createApp()
  app.use(guard)
  app.use('/api/config', h3.defineEventHandler(() => ({ answered: true })))
  server = createServer(h3.toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(() => { server?.close(); vi.unstubAllGlobals() })

const get = (host: string, accept = 'application/json') => new Promise<{ status: number, body: string }>((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path: '/api/config', headers: { host, accept } }, (res) => {
    let body = ''
    res.on('data', c => (body += c))
    res.on('end', () => resolve({ status: res.statusCode!, body }))
  })
  req.on('error', reject)
  req.end()
})

it('refuses a request whose Host header names another site', async () => {
  expect(await get(`localhost:${port}`)).toEqual({ status: 200, body: JSON.stringify({ answered: true }) })
  const refused = await get(`rebind.example:${port}`)
  expect(refused.status).toBe(403)
  expect(JSON.parse(refused.body)).toEqual({ error: 'Host not allowed', code: 'host' })
  // Neither the route's answer nor the refused name comes back.
  const page = await get('rebind.example', 'text/html')
  expect(page.status).toBe(403)
  expect(page.body).not.toContain('answered')
  expect(page.body).not.toContain('rebind.example')
})

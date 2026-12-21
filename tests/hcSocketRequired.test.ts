import { existsSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { MIGRATION_GUIDE, defaultHcSocket } from '../bin/lib/hc.mjs'
import { serverEnv } from '../bin/lib/core.mjs'

afterEach(() => vi.unstubAllGlobals())

// The server's first plugin: without HC_SOCKET it logs why and exits at startup.
async function plugin() {
  vi.stubGlobal('defineNitroPlugin', (setup: unknown) => setup)
  return await import('../server/plugins/0.hc-socket')
}

it('exits at startup naming HC_SOCKET and the path to set when it is unset and no default session runs', async () => {
  const { requireHcSocket } = await plugin()
  const exit = vi.fn()
  const log = vi.fn()
  requireHcSocket({}, exit, log, '/home/u', () => false)
  expect(exit).toHaveBeenCalledWith(1)
  expect(log).toHaveBeenCalledOnce()
  expect(log.mock.calls[0]![0]).toMatch(/^wherdr: HC_SOCKET is not set .*hc server start.*\/home\/u\/\.local\/state\/herdr-core\/default\/default\.sock.*docs\/migrate-from-v2\.md/)
  // The guide it names is a real page.
  expect(existsSync(new URL(`../${MIGRATION_GUIDE}`, import.meta.url))).toBe(true)
})

it('starts normally when HC_SOCKET is set', async () => {
  const { requireHcSocket } = await plugin()
  const exit = vi.fn()
  const log = vi.fn()
  requireHcSocket({ HC_SOCKET: '/run/hc.sock' }, exit, log)
  expect(exit).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalled()
})

it('uses the default session\'s socket when HC_SOCKET is unset and it exists', async () => {
  const { requireHcSocket } = await plugin()
  const exit = vi.fn()
  const log = vi.fn()
  const env: NodeJS.ProcessEnv = { XDG_RUNTIME_DIR: '/run/user/1000' }
  const exists = vi.fn(() => true)
  requireHcSocket(env, exit, log, '/home/u', exists)
  expect(exists).toHaveBeenCalledWith('/run/user/1000/herdr-core/default.sock')
  expect(env.HC_SOCKET).toBe('/run/user/1000/herdr-core/default.sock')
  expect(exit).not.toHaveBeenCalled()
  expect(log.mock.calls[0]![0]).toContain('using the default hc session at /run/user/1000/herdr-core/default.sock')
})

it('knows hc\'s default socket on Linux and macOS, and the CLI starts on it when it exists', () => {
  expect(defaultHcSocket({ XDG_RUNTIME_DIR: '/run/user/1000' }, '/home/u')).toBe('/run/user/1000/herdr-core/default.sock')
  expect(defaultHcSocket({}, '/Users/u')).toBe('/Users/u/.local/state/herdr-core/default/default.sock')
  // A throwaway home with no hc session: the CLI leaves HC_SOCKET unset (and refuses to start).
  expect(serverEnv({}, { HOME: '/nonexistent-home' }, '/nonexistent-home').HC_SOCKET).toBeUndefined()
  expect(serverEnv({}, { HC_SOCKET: '/run/hc.sock' }, '/home/u').HC_SOCKET).toBe('/run/hc.sock')
})

it('wires process.exit as the Nitro plugin', async () => {
  const setup = (await plugin()).default as unknown as () => void
  vi.stubEnv('HC_SOCKET', '')
  vi.stubEnv('XDG_RUNTIME_DIR', '/nonexistent-runtime')
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    setup()
    expect(exit).toHaveBeenCalledWith(1)
    expect(error.mock.calls[0]![0]).toContain('HC_SOCKET')
  } finally {
    exit.mockRestore()
    error.mockRestore()
    vi.unstubAllEnvs()
  }
})

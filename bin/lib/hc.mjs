// herdr-core (hc) protocol check, shared by the server (server/utils/core.ts)
// and the command line (`wherdr doctor`). No dependency: the CLI runs it as is.
import { statSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

// First usable milestone (A–D2). Later file/document features negotiate separately.
export const CORE_METHODS = ['hello', 'rpc.discover', 'terminal.list', 'terminal.get',
  'machine.list', 'terminal.run', 'terminal.read', 'terminal.attach', 'terminal.send',
  'terminal.keys', 'terminal.interrupt', 'terminal.put', 'terminal.kill', 'terminal.keep', 'events.subscribe',
  'machine.add', 'machine.connect', 'machine.rename', 'machine.rm', 'server.status']
export class CoreError extends Error {
  constructor(kind, message, hint) {
    super(message)
    this.kind = kind
    this.hint = hint
  }
}
const MAX_REPLY = 16 * 1024 * 1024

// Guide for a 2.x install moving to wherdr 3 (in the checkout's docs/).
export const MIGRATION_GUIDE = 'docs/migrate-from-v2.md'
// The default hc session's socket: hc's own default when neither HC_SESSION
// nor its config.toml chose another. Linux: $XDG_RUNTIME_DIR/herdr-core/default.sock;
// without XDG_RUNTIME_DIR (macOS): ~/.local/state/herdr-core/default/default.sock.
export function defaultHcSocket(env = process.env, home = homedir()) {
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, 'herdr-core', 'default.sock')
  return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'herdr-core', 'default', 'default.sock')
}
const isSocket = file => { try { return statSync(file).isSocket() } catch { return false } }
// HC_SOCKET, else the default session's socket when it exists, else ''.
export function hcSocketOrDefault(env = process.env, home = homedir(), exists = isSocket) {
  if (env.HC_SOCKET) return env.HC_SOCKET
  const fallback = defaultHcSocket(env, home)
  return exists(fallback) ? fallback : ''
}
// Why wherdr cannot start without hc, or '' when HC_SOCKET is set.
export function missingHcSocket(env = process.env, home = homedir()) {
  return env.HC_SOCKET ? '' : `HC_SOCKET is not set and the default hc session is not running: start it (hc server start), or set HC_SOCKET to your hc session's socket (the default session is at ${defaultHcSocket(env, home)}; --hc-socket <path>). Coming from wherdr 2.x? See ${MIGRATION_GUIDE}.`
}

// A bounded, one-shot connection: no mutation retries, leaked listeners or idle sockets.
// Endpoint comes exclusively from server configuration. Never expose an arbitrary RPC route.
export async function coreCall(endpoint, method, params = {}, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint)
    const chunks = []
    let bytes = 0
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new CoreError('timeout', 'herdr-core did not respond in time')), timeout)
    socket.once('connect', () => socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n'))
    socket.once('error', () => finish(new CoreError('unavailable', 'Cannot connect to herdr-core. Check HC_SOCKET and start hc.')))
    socket.once('close', () => finish(new CoreError('disconnected', 'herdr-core closed the connection before replying')))
    socket.on('data', chunk => {
      const end = chunk.indexOf(10)
      const part = end < 0 ? chunk : chunk.subarray(0, end)
      bytes += part.length
      if (bytes > MAX_REPLY) return finish(new CoreError('protocol', 'herdr-core reply is too large'))
      chunks.push(part)
      if (end < 0) return
      try {
        const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (reply.jsonrpc !== '2.0' || reply.id !== 1 || ('error' in reply) === ('result' in reply)) throw new Error()
        if ('error' in reply) {
          const e = reply.error
          if (!e || typeof e.code !== 'number' || typeof e.message !== 'string') throw new Error()
          return finish(new CoreError(e.data?.kind || 'rpc', e.data?.kind === 'unsupported_generation' ? 'Incompatible herdr-core. Protocol generation 1 is required.' : e.message, e.data?.hint))
        }
        finish(undefined, reply.result)
      } catch { finish(new CoreError('protocol', 'Invalid JSON-RPC response from herdr-core')) }
    })
  })
}

export async function checkCore(endpoint) {
  const hello = await coreCall(endpoint, 'hello', { generation: 1, framed: false })
  if (hello?.generation !== 1 || hello.framed !== false || typeof hello.version !== 'string'
    || !Array.isArray(hello.methods) || !Array.isArray(hello.features)) {
    throw new CoreError('incompatible', 'Incompatible herdr-core. Protocol generation 1 is required.')
  }
  const schema = await coreCall(endpoint, 'rpc.discover')
  if (!Array.isArray(schema?.methods)) throw new CoreError('protocol', 'Invalid herdr-core capability document')
  const missing = CORE_METHODS.filter(name => !hello.methods.includes(name) || !schema.methods.some(m => m?.name === name))
  if (missing.length) throw new CoreError('incompatible', 'herdr-core is missing required capabilities', missing.join(', '))
  return { version: hello.version, generation: hello.generation }
}

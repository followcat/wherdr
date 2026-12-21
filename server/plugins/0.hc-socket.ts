// First plugin to run: wherdr 3 cannot work without herdr-core. HC_SOCKET
// unset: the default hc session's socket when it exists (a first launch with
// `hc server start` and plain `npm start`). Else (a 2.x one-tap update that
// installed wherdr 3 by mistake, a service file without it), stop at startup
// with a clear log line naming the path to set instead of serving an app that
// fails on every request: the updater sees the exit and rolls back.
import { homedir } from 'node:os'
import { hcSocketOrDefault, missingHcSocket } from '../utils/core'

export function requireHcSocket(env: NodeJS.ProcessEnv, exit: (code: number) => void, log = console.error, home = homedir(), exists?: (file: string) => boolean) {
  if (!env.HC_SOCKET) {
    const found = hcSocketOrDefault(env, home, exists)
    if (found) {
      env.HC_SOCKET = found
      log(`wherdr: HC_SOCKET is not set: using the default hc session at ${found}`)
      return
    }
  }
  const missing = missingHcSocket(env, home)
  if (!missing) return
  log(`wherdr: ${missing}`)
  exit(1)
}

export default defineNitroPlugin(() => requireHcSocket(process.env, code => process.exit(code)))

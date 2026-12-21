// Runs first: refuses to start a second wherdr server on the same data folder
// (server/utils/dataLock.ts), before any plugin reads or writes it. The lock is
// released when this process exits, however it exits.
import { DATA_DIR } from '../utils/env'
import { takeDataLock } from '../utils/dataLock'

export default defineNitroPlugin(() => {
  const lock = takeDataLock(DATA_DIR)
  if (!lock.ok) {
    console.error(`wherdr: another wherdr server (pid ${lock.owner.pid}) already uses the data folder ${DATA_DIR}. Stop it first, or give this one its own DATA_DIR.`)
    process.exit(1)
  }
  // One listener per process, though dev reloads run this plugin again.
  const g = globalThis as { wherdrDataLockRelease?: () => void }
  if (!g.wherdrDataLockRelease) process.once('exit', () => { try { g.wherdrDataLockRelease?.() } catch {} })
  g.wherdrDataLockRelease = lock.release
})

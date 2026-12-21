// One wherdr server per data folder (WHR-797): two servers on the same
// DATA_DIR would each keep their own copy of the board, the hooks and the held
// sends in memory and write over each other. DATA_DIR/server.lock holds the
// pid and command line of the server that owns the folder; a second server
// refuses to start while that one runs. A lock left by a server that died
// (SIGKILL, a power cut) is stale, and is taken over: its pid is gone, or now
// belongs to another program.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export interface LockOwner { pid: number, cmd: string }

// The command line of a running process; '' when it cannot be read (then the
// pid alone decides). Linux: /proc; macOS: ps.
export function commandOf(pid: number): string {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim() } catch {}
  if (process.platform === 'win32') return ''
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

// The other server still holding the lock, or null when it is free, ours or stale.
export function liveOwner(owner: LockOwner | null, self: number, isAlive = alive, cmdOf = commandOf): LockOwner | null {
  if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid === self) return null
  if (!isAlive(owner.pid)) return null
  const now = cmdOf(owner.pid)
  return !now || !owner.cmd || now === owner.cmd ? owner : null
}

const readOwner = (file: string): LockOwner | null => {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'))
    return o && typeof o.pid === 'number' ? { pid: o.pid, cmd: typeof o.cmd === 'string' ? o.cmd : '' } : null
  } catch { return null }
}

// Takes the folder's lock, or returns the server that holds it. The lock is
// created with O_EXCL, so two servers starting together cannot both win.
export function takeDataLock(dataDir: string, self = process.pid, cmd = commandOf(process.pid)): { ok: true, release: () => void } | { ok: false, owner: LockOwner } {
  const file = path.join(dataDir, 'server.lock')
  fs.mkdirSync(dataDir, { recursive: true })
  const text = JSON.stringify({ pid: self, cmd }) + '\n'
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 })
      const release = () => { if (readOwner(file)?.pid === self) fs.rmSync(file, { force: true }) }
      return { ok: true, release }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    const owner = readOwner(file)
    const other = liveOwner(owner, self)
    if (other) return { ok: false, owner: other }
    // Ours (a dev reload) or stale: removed, then created again.
    fs.rmSync(file, { force: true })
  }
  const owner = readOwner(file)
  return { ok: false, owner: owner ?? { pid: 0, cmd: '' } }
}

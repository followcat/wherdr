import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { liveOwner, takeDataLock } from '../server/utils/dataLock'

describe('one server per data folder', () => {
  it('refuses a second server while the first runs, and takes over once it is gone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'datalock-'))
    try {
      // This test process plays the running server; a made-up pid the second one.
      const first = takeDataLock(dir, process.pid, 'node server')
      expect(first.ok).toBe(true)
      const lock = JSON.parse(fs.readFileSync(path.join(dir, 'server.lock'), 'utf8'))
      expect(lock.pid).toBe(process.pid)
      // The first server still runs: the second is refused.
      fs.writeFileSync(path.join(dir, 'server.lock'), JSON.stringify({ pid: process.pid, cmd: '' }))
      const second = takeDataLock(dir, 999_999_999, 'node server')
      expect(second).toEqual({ ok: false, owner: { pid: process.pid, cmd: '' } })
      // A server killed outright left its lock: taken over.
      fs.writeFileSync(path.join(dir, 'server.lock'), JSON.stringify({ pid: 999_999_998, cmd: 'node server' }))
      const third = takeDataLock(dir, 999_999_999, 'node server')
      expect(third.ok).toBe(true)
      if (third.ok) third.release()
      expect(fs.existsSync(path.join(dir, 'server.lock'))).toBe(false)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a live pid now running another program is a stale lock', () => {
    const alive = () => true
    expect(liveOwner({ pid: 42, cmd: 'node server' }, 1, alive, () => 'vim notes')).toBeNull()
    expect(liveOwner({ pid: 42, cmd: 'node server' }, 1, alive, () => 'node server')).toEqual({ pid: 42, cmd: 'node server' })
    expect(liveOwner({ pid: 42, cmd: 'node server' }, 1, alive, () => '')).toEqual({ pid: 42, cmd: 'node server' })
    expect(liveOwner({ pid: 42, cmd: 'node server' }, 42, alive, () => 'x')).toBeNull()
    expect(liveOwner({ pid: 42, cmd: 'node server' }, 1, () => false, () => 'node server')).toBeNull()
  })
})

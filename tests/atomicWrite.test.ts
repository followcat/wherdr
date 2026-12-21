import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncDir, writeFileAtomic, writeFileAtomicSync } from '../server/utils/atomicWrite'

describe('atomic writes', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('a write cut halfway leaves the old file whole and no temporary file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'))
    const file = path.join(dir, 'f.json')
    try {
      await writeFileAtomic(file, 'old\n')
      const open = fs.promises.open
      // Half of the new data reaches the disk, then the write fails (a full disk).
      vi.spyOn(fs.promises, 'open').mockImplementation(async (p, flags, mode) => {
        const handle = await open(p, flags, mode)
        handle.writeFile = async (d) => { await fs.promises.appendFile(p as string, String(d).slice(0, 3)); throw new Error('ENOSPC') }
        return handle
      })
      await expect(writeFileAtomic(file, 'new content\n')).rejects.toThrow('ENOSPC')
      vi.spyOn(fs, 'fsyncSync').mockImplementation(() => { throw new Error('EIO') })
      expect(() => writeFileAtomicSync(file, 'new content\n')).toThrow('EIO')
      expect(fs.readFileSync(file, 'utf8')).toBe('old\n')
      expect(fs.readdirSync(dir)).toEqual(['f.json'])
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('flushes the temporary file before the rename, then the folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'))
    const file = path.join(dir, 'f.json')
    const order: string[] = []
    const fsync = fs.fsyncSync, rename = fs.renameSync
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => { order.push('fsync'); fsync(fd) })
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => { order.push('rename'); rename(a, b) })
    try {
      writeFileAtomicSync(file, 'x')
      expect(order).toEqual(process.platform === 'win32' ? ['fsync', 'rename'] : ['fsync', 'rename', 'fsync'])
      expect(fs.readFileSync(file, 'utf8')).toBe('x')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('syncDir', () => {
  const fakeFs = () => ({ openSync: vi.fn(() => 7), fsyncSync: vi.fn(), closeSync: vi.fn() })
  it('fsyncs the folder on Linux and macOS, never on Windows', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const f = fakeFs()
      syncDir('/data', platform, f as never)
      expect(f.openSync).toHaveBeenCalledWith('/data', 'r')
      expect(f.fsyncSync).toHaveBeenCalledWith(7)
      expect(f.closeSync).toHaveBeenCalledWith(7)
    }
    const w = fakeFs()
    syncDir('C:\\data', 'win32', w as never)
    expect(w.openSync).not.toHaveBeenCalled()
    expect(w.fsyncSync).not.toHaveBeenCalled()
  })
})

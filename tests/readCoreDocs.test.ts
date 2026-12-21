import { describe, expect, it } from 'vitest'
import { clearCoreDocs, readCoreDocs } from '../server/utils/readCoreDocs'

const doc = (n: number) => ({ value: { version: 1, spaces: [{ id: `s${n}` }] } })

describe('readCoreDocs', () => {
  it('reads again at once after clearCoreDocs, and a read in flight does not refill the cache', async () => {
    clearCoreDocs()
    let n = 0
    let release: () => void = () => {}
    const call = async <T>(_method: string, params: object) => {
      if ((params as { name?: string }).name !== 'herdr-app') return { value: null } as T
      const mine = ++n
      if (mine === 2) await new Promise<void>(r => { release = r })
      return doc(mine) as T
    }
    const first = await readCoreDocs(call, [], 1000)
    clearCoreDocs()
    const inFlight = readCoreDocs(call, [], 1001)
    clearCoreDocs()
    release()
    await inFlight
    const after = await readCoreDocs(call, [], 1002)
    expect(n).toBe(3)
    expect(first['']?.spaces[0]?.id).toBe('s1')
    expect(after['']?.spaces[0]?.id).toBe('s3')
  })
})

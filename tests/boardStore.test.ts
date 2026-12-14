import { afterEach, expect, it, vi } from 'vitest'
import { DAY_MS } from '../shared/sessionLimit'

// The stored board summary follows the offline-lease rule (mayReadOffline), both ways.
const saved: unknown[] = []
let defer = false, release = () => {} // a stored read that answers when released
const kept = { active: { projects: [], cards: [] }, done: [] }
vi.mock('../app/utils/offlineCache', () => ({
  saveBoardSummary: (b: unknown) => { saved.push(b) },
  readBoardSummary: () => (defer ? new Promise((r) => { release = () => r(kept) }) : Promise.resolve(kept)),
}))
const access = { value: null as string | null }
globalThis.localStorage = { getItem: () => access.value } as unknown as Storage
const { forgetBoard, storeBoard, storedBoard, useBoard } = await import('../app/composables/useBoard')

afterEach(() => { saved.length = 0; defer = false; forgetBoard() })

it('stores and reads the board summary only while the lease allows offline reading', async () => {
  const b = kept as never
  access.value = JSON.stringify({ enabled: true, expiresAt: Date.now() + DAY_MS })
  storeBoard(b)
  expect(saved).toEqual([b])
  expect(await storedBoard()).toBe(kept)
  for (const refused of [null, JSON.stringify({ enabled: true, expiresAt: Date.now() - 1 })]) {
    access.value = refused
    storeBoard(b)
    expect(await storedBoard()).toBeNull()
  }
  expect(saved).toHaveLength(1)
})

it('drops a stored read that ends after the lease ended or the session locked', async () => {
  const lease = JSON.stringify({ enabled: true, expiresAt: Date.now() + DAY_MS })
  defer = true
  access.value = lease
  const read = storedBoard()
  access.value = JSON.stringify({ enabled: true, expiresAt: Date.now() - 1 }) // the lease ends meanwhile
  release()
  expect(await read).toBeNull()

  access.value = lease
  useBoard()
  access.value = null; forgetBoard() // locked (showLock) while the read waits
  access.value = lease // even a lease back does not revive a read of the locked session
  release()
  await new Promise(r => setTimeout(r, 0))
  expect(useBoard().active.value).toBeNull()
})

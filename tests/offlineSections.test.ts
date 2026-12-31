import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { DAY_MS } from '../shared/sessionLimit'
import type { ChatItem } from '../shared/types'
import { clearOffline, flushOffline, MAX_BYTES, readChat, readHomeSections, saveChat, saveHomeSection, type HomeSections } from '../app/utils/offlineCache'

// Home's sections kept on the device, against a real (in-memory) IndexedDB.
const access = { value: null as string | null }
globalThis.localStorage = { getItem: () => access.value } as unknown as Storage
const lease = (ms = DAY_MS) => JSON.stringify({ enabled: true, expiresAt: Date.now() + ms })

const none = { alfred: null, coordinators: null, agents: null, handle: null }
const sections = {
  alfred: { name: 'Alfred', program: 'claude' },
  coordinators: [{ project: 'DEMO', name: 'Demo' }],
  agents: { 'demo-1': { task: 'DEMO-1' } },
  handle: [{ id: 'DEMO-1', shown: 'DEMO-1', project: 'DEMO', title: 'Demo task', action: 'Review', label: 'Review' }],
} as unknown as HomeSections
const saveAll = () => { for (const k of Object.keys(sections) as (keyof HomeSections)[]) saveHomeSection(k, sections[k]) }

// The kv store as another tab sees it.
const kv = <T>(use: (s: IDBObjectStore) => IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  const open = indexedDB.open('wherdr-offline', 2)
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const r = use(open.result.transaction('kv', 'readwrite').objectStore('kv'))
    r.onsuccess = () => { open.result.close(); resolve(r.result) }
    r.onerror = () => reject(r.error)
  }
})
const storedKeys = async () => (await kv(s => s.getAllKeys())).filter(k => String(k).startsWith('section:'))

beforeEach(async () => { access.value = lease(); await clearOffline() })

it('reads the sections back, waiting then stored, and writes an unchanged one only once', async () => {
  expect(await readHomeSections()).toEqual(none)
  saveAll()
  expect(await readHomeSections()).toEqual(sections)
  await flushOffline()
  expect(await storedKeys()).toHaveLength(4)
  expect(await readHomeSections()).toEqual(sections)

  await kv(s => s.delete('section:handle'))
  saveAll()
  await flushOffline()
  expect(await storedKeys()).toHaveLength(3) // unchanged: not written again
  saveHomeSection('handle', [])
  await flushOffline()
  expect((await readHomeSections())?.handle).toEqual([])
})

it('saves and reads nothing without a valid lease', async () => {
  for (const refused of [null, lease(-1)]) {
    access.value = refused
    saveAll()
    await flushOffline()
    expect(await storedKeys()).toEqual([])
  }
  access.value = lease()
  saveAll()
  await flushOffline()
  const read = readHomeSections()
  access.value = null // ends while the read is on its way
  expect(await read).toBeNull()
  expect(await readHomeSections()).toBeNull()
})

it('erases the sections on lock, with the writes waiting or on their way', async () => {
  saveAll()
  await flushOffline()
  saveHomeSection('handle', [])
  void flushOffline() // on its way
  saveHomeSection('coordinators', []) // waiting
  await clearOffline()
  await flushOffline()
  expect(await storedKeys()).toEqual([])
  // The same data is kept again after an unlock.
  saveAll()
  await flushOffline()
  expect(await readHomeSections()).toEqual(sections)
})

it('keeps the whole store within the size bound', async () => {
  const chatIds = Array.from({ length: 12 }, (_, i) => `w1:p${i}`)
  const items: ChatItem[] = [{ role: 'assistant', text: 'x'.repeat(100_000), ts: null }]
  const saveChats = async () => { for (const id of chatIds) saveChat(id, items); await flushOffline() }
  const chatsKept = async () => (await Promise.all(chatIds.map(readChat))).filter(c => c !== null).length
  const sectionBytes = async () => (await Promise.all((await storedKeys()).map(k => kv<string>(s => s.get(k)))))
    .reduce((a, json) => a + json.length * 2, 0)
  const bounded = async () => expect(await sectionBytes() + await chatsKept() * JSON.stringify(items[0]).length * 2).toBeLessThanOrEqual(MAX_BYTES)

  // Another tab grows a section this one already wrote: conversations make room.
  saveHomeSection('handle', [])
  await saveChats()
  expect(await chatsKept()).toBe(12)
  await kv(s => s.put(JSON.stringify(['x'.repeat(1_000_000)]), 'section:handle'))
  await saveChats()
  expect(await chatsKept()).toBeLessThan(12)
  await bounded()

  // A section too big for the store is not kept, the others and the conversations are.
  await clearOffline()
  saveAll()
  saveHomeSection('handle', [{ title: 'x'.repeat(MAX_BYTES / 2) }] as unknown as HomeSections['handle'])
  await saveChats()
  expect(await readHomeSections()).toEqual({ ...sections, handle: null })
  expect(await chatsKept()).toBe(12)
  await bounded()
})

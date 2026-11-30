// A "Not sent" record whose message is in the conversation goes, from memory
// and from the storage the tabs share (WHR-627).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '#shared/types'

const T0 = Date.parse('2026-01-01T10:00:00Z')
const KEY = 'outbox:p1'
const record = (id: string, text: string, extra = {}) => ({ id, text, at: T0, state: 'failed', local: true, ...extra })
const user = (text: string): ChatItem => ({ role: 'user', text, ts: new Date(T0 + 2000).toISOString() })
const load = async () => {
  vi.resetModules()
  return await import('~/composables/useOutbox')
}
const storedIds = () => (JSON.parse(localStorage.getItem(KEY) || '[]') as { id: string }[]).map(q => q.id)

describe('outboxLanded', () => {
  beforeEach(() => localStorage.clear())

  it('deletes a delivered record from memory and storage, keeps one that is not there', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'delivered'), record('w-b', 'not delivered')]))
    const o = await load()
    o.outboxLanded('p1', [user('delivered')])
    expect(o.outboxFor('p1').map(q => q.id)).toEqual(['w-b'])
    expect(storedIds()).toEqual(['w-b'])
  })

  it('a message sending at the reload goes back to the field only if it is not in the conversation', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'delivered', { unsure: true })]))
    const o = await load()
    o.outboxLanded('p1', [user('delivered')])
    expect(useDraft('p1').text).toBe('')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a message sending at the reload that another tab found already never goes back to the field', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'found elsewhere', { unsure: true })]))
    const o = await load()
    localStorage.removeItem(KEY)
    o.outboxLanded('p1', [])
    expect(useDraft('p1').text).toBe('')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a tab that loaded a record does not write it back once another tab removed it', async () => {
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'delivered')]))
    const o = await load()
    // The other tab found it in the conversation.
    localStorage.removeItem(KEY)
    // This tab saves the conversation again.
    o.outboxAdd('p1', { id: 'w-c', text: 'run', at: T0 + 5000 } as never)
    expect(storedIds()).toEqual([])
    expect(o.outboxFor('p1').map(q => q.id)).toEqual(['w-c'])
  })
})

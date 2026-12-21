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
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); vi.doUnmock('~/composables/useActions') })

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

  it('a second tab never restores nor removes a message another live tab is sending; that tab does after its reload', async () => {
    localStorage.setItem('outbox-tabs', JSON.stringify({ 'w-taba': Date.now() }))
    localStorage.setItem(KEY, JSON.stringify([record('w-a', 'sending in tab A', { unsure: true, tab: 'w-taba' })]))
    const o = await load()
    o.outboxLanded('p1', [])
    o.outboxAdd('p1', { id: 'w-c', text: 'run', at: T0 + 5000 } as never)
    expect(useDraft('p1').text).toBe('')
    expect(storedIds()).toEqual(['w-a'])
    // A page opened from tab A (window.open, a duplicated tab) inherits its id: it takes a new one.
    sessionStorage.setItem('outbox-tab', 'w-taba')
    const copy = await load()
    copy.outboxLanded('p1', [])
    expect(sessionStorage.getItem('outbox-tab')).not.toBe('w-taba')
    expect(storedIds()).toEqual(['w-a'])
    // Tab A reloads: its page went away (pagehide released its id), the same
    // id comes back and takes its record back (into its field).
    localStorage.setItem('outbox-tabs', JSON.stringify({}))
    sessionStorage.setItem('outbox-tab', 'w-taba')
    const a = await load()
    dispatchEvent(new Event('pagehide'))
    expect(JSON.parse(localStorage.getItem('outbox-tabs')!)).not.toHaveProperty('w-taba')
    a.outboxLanded('p1', [])
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  // The server is asked for the id's receipt first (WHR-858).
  it('a send answered by a proxy 502 is Not confirmed, not Not sent, unless its receipt says typed', async () => {
    vi.doMock('~/composables/useActions', async () => {
      const { ApiError } = await import('~/composables/useHerdr')
      return { sendMessage: async () => { throw new ApiError('HTTP 502', 502) } }
    })
    let delivery = 'unknown'
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return Response.json({ delivery }) })
    const o = await load()
    await expect(o.outboxSend(undefined, 'p1', 'hi')).rejects.toBeTruthy()
    expect(o.outboxFor('p1')).toMatchObject([{ text: 'hi', state: 'failed', local: true, lost: true }])
    expect(asked[0]).toMatch(/^\/api\/delivery\?pane_id=p1&client_id=w-/)
    delivery = 'sent'
    await expect(o.outboxSend(undefined, 'p2', 'typed')).resolves.toBeNull()
    expect(o.outboxFor('p2')).toMatchObject([{ text: 'typed' }])
    expect(o.outboxFor('p2')[0]).not.toHaveProperty('local')
    vi.unstubAllGlobals()
  })

  it('a send answered 200 with a body that is not JSON fails, as maybe sent', async () => {
    const { api } = await import('~/composables/useHerdr')
    vi.stubGlobal('fetch', async () => new Response('<html>proxy</html>', { status: 200 }))
    await expect(api('/api/input', {}, undefined, true)).rejects.toMatchObject({ unanswered: true })
    await expect(api('/api/input', {})).resolves.toEqual({})
    vi.unstubAllGlobals()
  })
})

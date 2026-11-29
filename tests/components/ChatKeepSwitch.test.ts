// A tab switch unmounts ChatView; coming back must poll with the token and
// count it held, so the reply is a delta or "unchanged", never the whole list
// again (utils/chatKeep.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, shallowRef } from 'vue'
import { UApp } from '#components'
import ChatView from '~/components/ChatView.vue'
import { eventsOpen, herdrState, locked, netDown } from '~/composables/useHerdr'
import { clearKeptChats, keptChats } from '~/utils/chatKeep'
import { clearOuts } from '~/composables/useChatOut'
import type { ChatItem, Pane } from '#shared/types'

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/home/user/demo', agentSession: 's1', bornAt: 1000, coreAddress: '/tmp/hc.sock' }
const ITEMS: ChatItem[] = [
  { role: 'user', text: 'first question', ts: '2026-01-01T00:00:00Z' },
  { role: 'assistant', text: 'first reply', ts: '2026-01-01T00:00:01Z' },
]
const TOKEN = 'demo.jsonl:500:0:1'

// The /api/chat answers, and the queries it received.
const queries: Record<string, string>[] = []
let answer: (q: Record<string, string>) => Record<string, unknown>

const mounted: VueWrapper[] = []
const current = shallowRef<Pane>(pane)
async function mountChat(p: Pane = pane) {
  current.value = p
  herdrState.value = { ok: true, session: 'core-a', workspaces: [], panes: [p] }
  const Host = defineComponent({ render: () => h(UApp, null, () => h(ChatView, { pane: current.value, localQueued: [] })) })
  const w = await mountSuspended(Host)
  mounted.push(w)
  return w
}

beforeEach(() => {
  queries.length = 0
  clearKeptChats()
  clearOuts()
  locked.value = false; netDown.value = false; eventsOpen.value = true
  answer = () => ({ available: true, file: 'demo.jsonl', token: TOKEN, start: 0, items: ITEMS, queue: [] })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.startsWith('/api/chat?')) return Response.json({})
    const q = Object.fromEntries(new URL(url, 'http://x').searchParams)
    queries.push(q)
    return Response.json(answer(q))
  }))
})
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
  eventsOpen.value = false
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  clearKeptChats()
  vi.unstubAllGlobals()
})

describe('a tab switch back to a conversation', () => {
  it('polls with the token and count it held, so the reply is a delta', async () => {
    const a = await mountChat()
    await expect.poll(() => a.text()).toContain('first reply')
    // The first read carried no token.
    expect(queries[0]).toMatchObject({ since: '', n: '0' })
    a.unmount()
    mounted.splice(mounted.indexOf(a), 1)
    // Its state is kept for the pane's identity.
    expect(keptChats().keys.length).toBe(1)

    // The server now answers a poll with the token: a delta of one item.
    answer = q => (q.since === TOKEN
      ? { available: true, file: 'demo.jsonl', token: `${TOKEN}#abcdef0123456789`, start: 0, keep: 2, items: [{ role: 'assistant', text: 'new reply', ts: '2026-01-01T00:00:02Z' }] }
      : { available: true, unchanged: true, token: TOKEN })
    queries.length = 0
    const b = await mountChat()
    // The kept list shows at once, before the network answers.
    await expect.poll(() => b.text()).toContain('first reply')
    await flushPromises()
    // The first request back carried the kept token and its item count.
    expect(queries[0]).toMatchObject({ since: TOKEN, n: '2' })
    expect(b.text()).toContain('new reply')
    await nextTick()
  })

  it('takes a rewritten transcript as a full list again (forgotten token)', async () => {
    const a = await mountChat()
    await expect.poll(() => a.text()).toContain('first reply')
    a.unmount()
    mounted.splice(mounted.indexOf(a), 1)
    // The server forgot the list: it sends the whole list, with another token.
    answer = () => ({ available: true, file: 'demo.jsonl', token: 'demo.jsonl:900:0:2', start: 0, items: [{ role: 'assistant', text: 'rewritten', ts: '2026-01-02T00:00:00Z' }], queue: [] })
    queries.length = 0
    const b = await mountChat()
    await expect.poll(() => b.text()).toContain('rewritten')
    expect(queries[0]).toMatchObject({ since: TOKEN, n: '2' })
  })

  it('a pane id showing another agent gets no kept state', async () => {
    const a = await mountChat()
    await expect.poll(() => a.text()).toContain('first reply')
    a.unmount()
    mounted.splice(mounted.indexOf(a), 1)
    queries.length = 0
    // Same pane id, another process (bornAt): another conversation, read from scratch.
    const b = await mountChat({ ...pane, bornAt: 2000 })
    await flushPromises()
    expect(queries[0]).toMatchObject({ since: '', n: '0' })
    void b
  })
})

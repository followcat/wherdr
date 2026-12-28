// Messages sent while Claude works: "Queued by Claude" while its transcript
// still lists them in its queue; otherwise "Sending…" with a loader until the
// transcript has them (WHR-471). The rules are decided lower, in
// tests/pendingLabel.test.ts.
import { afterEach, describe, expect, it } from 'vitest'
import { clearKeptChats } from '~/utils/chatKeep'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ChatView from '~/components/ChatView.vue'
import { herdrState } from '~/composables/useHerdr'
import type { ChatItem, ClaudeQueueEntry, Pane } from '#shared/types'

// Each test opens as a fresh page: nothing kept from a previous mount (utils/chatKeep.ts).
afterEach(() => clearKeptChats())

const ONE = 'Add a test for the parser too'
const TWO = 'And update the changelog'
const pane: Pane = { id: 'w1:p7', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'working', title: null, cwd: '/tmp/demo', agentSession: null }
const items: ChatItem[] = [{ role: 'user', text: 'Fix the page title', ts: '2026-01-01T00:00:00Z' }]
let queue: ClaudeQueueEntry[] = []
registerEndpoint('/api/chat', () => ({ available: true, token: `queued-labels-${items.length}`, file: '/tmp/demo/transcript.jsonl', items, queue }))
const sent = [
  { id: 'a', text: ONE, at: Date.now() - 2000, settledAt: Date.now() - 1900 },
  { id: 'b', text: TWO, at: Date.now() - 1000, settledAt: Date.now() - 900 },
]

async function tags(q: ClaudeQueueEntry[], p: Pane, expected: string[], loaders = 0) {
  queue = q
  herdrState.value = { ok: true, workspaces: [], panes: [p] }
  const w = await mountSuspended(ChatView, { props: { pane: p, localQueued: sent } })
  try {
    await expect.poll(() => w.find('.chat').text()).toContain('Fix the page title')
    await expect.poll(() => w.findAll('.msg-user-wrap .queued-tag').map(t => t.text())).toEqual(expected)
    expect(w.findAll('.msg-user-wrap .queued-tag .spin')).toHaveLength(loaders)
  } finally { w.unmount() }
}

describe('labels of messages sent while Claude works', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('still in Claude\'s queue: queued by Claude, not read', async () => {
    await tags([{ text: ONE, ts: '2026-01-01T00:00:01Z' }, { text: TWO, ts: '2026-01-01T00:00:02Z' }], pane,
      ['Queued by Claude · sent when it finishes', 'Queued by Claude · sent when it finishes'])
  })

  it('send answered, Claude idle, not in the transcript yet: sending, with a loader', async () => {
    await tags([], { ...pane, status: 'idle' }, ['Sending…', 'Sending…'], 2)
  })
})

// WHR-867: from the tap to the transcript's copy, the bubble is one element:
// Vue patches it (its tag gives way to its time), never remounts it (a blink).
describe('a sent message landing in the transcript', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('keeps its element: Sending… becomes its time on the same bubble', async () => {
    queue = []
    const p = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [p] }
    const w = await mountSuspended(ChatView, { props: { pane: p, localQueued: [sent[0]!] } })
    try {
      await expect.poll(() => w.findAll('.msg-user-wrap .queued-tag').map(t => t.text())).toEqual(['Sending…'])
      const bubble = w.findAll('.msg-user-wrap').at(-1)!.element
      items.push({ role: 'user', text: ONE, ts: new Date().toISOString() })
      ;(w.vm as unknown as { reload: () => void }).reload()
      await expect.poll(() => w.findAll('.msg-user-wrap .msg-stamp').length, { timeout: 3000 }).toBe(2)
      expect(w.findAll('.msg-user-wrap').at(-1)!.element).toBe(bubble)
      expect(bubble.querySelector('.msg-pending')).toBeNull()
    } finally {
      items.pop()
      w.unmount()
    }
  })
})

// WHR-867: the turn ends before the transcript read that brings the answer:
// the working line waits for that read, so the list never bounces.
describe('the working line at the end of a turn', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('stays until the next read of the conversation, then goes', async () => {
    queue = []
    const working = { ...pane, status: 'working' as const, activity: 'Pondering' }
    herdrState.value = { ok: true, workspaces: [], panes: [working] }
    const w = await mountSuspended(ChatView, { props: { pane: working, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Fix the page title')
      expect(w.find('.chat-status').text()).toContain('Pondering…')
      // The turn's end reads the conversation again: the answer comes with that read.
      items.push({ role: 'assistant', text: 'Done.', ts: new Date().toISOString() })
      await w.setProps({ pane: { ...working, status: 'idle', activity: undefined } })
      expect(w.find('.chat-status').text()).toContain('Pondering…')
      ;(w.vm as unknown as { reload: () => void }).reload()
      await expect.poll(() => w.find('.chat-status').exists()).toBe(false)
      expect(w.find('.msg-ai').exists()).toBe(true)
    } finally {
      items.pop()
      w.unmount()
    }
  })
})

// WHR-867: while the server still submits a message the conversation shows,
// Claude's input box adds no second "Sending…" line under its bubble (the list jumped).
describe('a message the server is still submitting from Claude\'s input', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('shows one bubble with one tag, nothing more from the input box', async () => {
    queue = []
    const p = { ...pane, status: 'idle' as const, sending: true, draft: { text: ONE, lines: 1 } }
    herdrState.value = { ok: true, workspaces: [], panes: [p] }
    const w = await mountSuspended(ChatView, { props: { pane: p, localQueued: [{ ...sent[0]!, state: 'sending' as const }] } })
    try {
      await expect.poll(() => w.findAll('.msg-user-wrap .queued-tag').map(t => t.text())).toEqual(['Sending…'])
      expect(w.find('[data-testid="unsent-input"]').exists()).toBe(false)
      expect(w.find('.queued-list').exists()).toBe(false)
    } finally { w.unmount() }
  })
})

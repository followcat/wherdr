// WHR-773: a sent quote taken from another conversation ("in <name>@<code>")
// opens that conversation, in Conversation even when it was left on its
// terminal, and flashes the message it names there (utils/refJump.ts resolves
// the pane; tests/refJump.test.ts the other cases).
import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'
import { useRouter } from '#app'
import ChatView from '~/components/ChatView.vue'
import AgentView from '~/components/AgentView.vue'
import { herdrState, paneViewMode, setPaneViewMode } from '~/composables/useHerdr'
import { refJump } from '~/utils/refJump'
import { messageId } from '#shared/reference'
import type { ChatItem, Pane } from '#shared/types'

const base: Pane = { id: '', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/tmp/demo', agentSession: null }
const source = { ...base, id: 'w1:p1', name: 'api-review', agentSession: '1a2b3c4d-0000-4000-8000-000000000001' }
const asking = { ...base, id: 'w1:p2', agentSession: 'ffff0000-0000-4000-8000-000000000002' }
const passage = { role: 'assistant', text: 'Rate limiting is per IP, but it should be per project instead.', ts: '2026-01-01T11:37:00Z' } as ChatItem
const code = messageId({ ts: passage.ts!, text: passage.text })
const quote = { role: 'user', text: `↳ Quote point 11:37 ~${code} in api-review@1a2b3c4d : Rate limiting is per IP —\n> Rate limiting is per IP\n\nWhy?`, ts: '2026-01-01T11:40:00Z' } as ChatItem
const stubs = { global: { stubs: { UTooltip: { template: '<slot />' } } } }
// AgentView around the source: only its choice of Conversation or Terminal matters.
vi.mock('~/composables/useTerminal', async () => {
  const { ref } = await import('vue')
  const ctl = () => new Proxy({ loading: ref(false), kbdOn: ref(false), frameTick: ref(0), scrollAck: ref(0), scrollInputVersion: ref(0), virtualModifiers: ref([]), lastVirtualChord: ref(''), selectionHint: { visible: ref(false), dismiss: () => {} } } as Record<string, unknown>, {
    get: (o, k: string) => (k in o ? o[k] : k === 'mount' ? async () => true : k === 'rowHeight' ? () => 16 : k === 'pageRows' ? () => 24 : () => false),
  })
  return { createTerminal: () => ctl() }
})
const tile = (name: string) => defineComponent({ name, template: '<div><slot /></div>' })
const agentStubs = { global: { stubs: {
  SpaceTabs: true, PhoneIdentity: true, ViewToggle: true, UButton: true, UIcon: true, StatusPill: true, TabMap: true, GridBackdrop: true,
  CoordinatorButton: true, InteractiveTerminal: true, ChoicesPanel: true, FilesView: true, MachineLocalBadge: true, AlfredEmblem: true,
  ProjectBadge: true, OmpContext: true, UiOpenCard: true, UiShowCard: true, UModal: true, TerminalView: true, Keybar: true, Composer: true,
  HeaderMenu: tile('HeaderMenu'), UTooltip: tile('UTooltip'), UDropdownMenu: tile('UDropdownMenu'), AppSheet: tile('AppSheet'),
} } }
const chats: Record<string, ChatItem[]> = { [source.id]: [{ role: 'user', text: 'Review the API', ts: '2026-01-01T11:30:00Z' }, passage], [asking.id]: [quote] }
registerEndpoint('/api/chat', e => ({ available: true, token: 't', file: '/tmp/demo/t.jsonl', items: chats[new URL(e.path, 'http://x').searchParams.get('pane') || ''] || [] }))

it('opens the source in Conversation, even left on its terminal, and flashes the quoted message; a closed source stays put', async () => {
  Element.prototype.scrollIntoView ||= () => {}
  // The source closed: nowhere to go, nothing left pending.
  herdrState.value = { ok: true, workspaces: [], panes: [asking] }
  const w = await mountSuspended(ChatView, { props: { pane: asking, localQueued: [] }, ...stubs })
  try {
    await expect.poll(() => w.find('.msg-ref').exists()).toBe(true)
    expect(w.find('.msg-ref-meta').text()).toBe('11:37 · api-review')
    await w.find('.msg-ref').trigger('click')
    expect(useRouter().currentRoute.value.path).toBe('/')
    expect(refJump.value).toBeNull()
    // Live, and left on its terminal (set once the state has settled: a state
    // change forgets the modes of panes the test state does not list).
    herdrState.value = { ok: true, workspaces: [], panes: [source, asking] }
    await nextTick()
    setPaneViewMode(source.id, 'term')
    await w.find('.msg-ref').trigger('click')
    await expect.poll(() => useRouter().currentRoute.value.path).toBe('/a/w1:p1')
    expect(refJump.value?.pane).toBe('w1:p1')
    expect(paneViewMode(source.id)).toBe('chat')
  } finally { w.unmount() }

  // The source's view, as the navigation opens it: AgentView shows its
  // conversation, which flashes the message.
  const s = await mountSuspended(AgentView, { props: { paneId: source.id }, ...agentStubs })
  try {
    await expect.poll(() => s.find('.msg-flash').exists()).toBe(true)
    expect(s.find('.msg-flash').text()).toContain('per project instead')
    expect(refJump.value).toBeNull()
  } finally {
    s.unmount()
    await useRouter().replace('/')
    herdrState.value = { ok: false, workspaces: [], panes: [] }
  }
}, 40000)

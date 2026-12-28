// Run in a reply: the command shows at once as a live "You ran" card and the
// button says Running…; once the transcript writes it, its entry alone shows
// (no second card) and the button says when it ran.
import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ChatView from '~/components/ChatView.vue'
import { coarse, desk, herdrState } from '~/composables/useHerdr'
import { menuState } from '~/composables/useUi'
import { codeRuns } from '~/composables/useCodeRun'
import { clearKeptChats } from '~/utils/chatKeep'
import type { ChatItem, Pane } from '#shared/types'

const CMD = 'CARGO_BUILD_JOBS=1 cargo build --release && systemctl --user restart demo'
const pane: Pane = { id: 'w1:p9', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'working', title: null, cwd: '/tmp/demo', agentSession: null }
const reply: ChatItem = { role: 'assistant', text: `Then run:\n\n1. **Backend**\n   \`\`\`\n   ! ${CMD}\n   \`\`\``, ts: '2026-01-01T00:00:00Z' }
let items: ChatItem[] = [reply]
registerEndpoint('/api/chat', () => ({ available: true, token: `code-run-${items.length}`, file: '/tmp/demo/t.jsonl', items, queue: [] }))
registerEndpoint('/api/open-terminal', () => ({ available: true }))

async function mount() {
  herdrState.value = { ok: true, workspaces: [], panes: [pane] }
  const w = await mountSuspended(ChatView, { props: { pane, localQueued: [] } })
  await expect.poll(() => w.find('.chat').text()).toContain('Then run')
  return w
}

describe('Run from a reply', () => {
  afterEach(() => { herdrState.value = { ok: false, workspaces: [], panes: [] }; clearKeptChats() })

  it('shows the run at once, then only the transcript entry', async () => {
    codeRuns.value = { [pane.id]: [{ cmd: CMD, at: Date.now() }] }
    const w = await mount()
    try {
      await expect.poll(() => w.findAll('.queued-list .omp-run.live').map(c => c.text())).toEqual([expect.stringContaining(CMD)])
      expect(w.find('.code-run').text()).toBe('Running…')
    } finally { w.unmount() }

    // A second, independent open (not a tab switch back): nothing kept from the first.
    clearKeptChats()
    items = [reply, { role: 'bash', text: CMD, ts: new Date(Date.now() + 1000).toISOString(), out: 'Finished release', ms: 900 }]
    const v = await mount()
    try {
      await expect.poll(() => v.findAll('.omp-run').length).toBe(1)
      expect(v.find('.queued-list').exists()).toBe(false)
      expect(v.find('.code-run').text()).toBe('Run')
      expect(v.find('.code-ran').text()).toMatch(/^Ran at /)
    } finally { v.unmount() }
  })

  // WHR-913: the items that open a new shell are there for every agent; Run… needs its shell mode.
  it('offers Run in my terminal and the splits for an agent without a shell mode', async () => {
    const gem: Pane = { ...pane, id: 'w1:p10', agent: 'gemini', status: 'idle' }
    items = [{ role: 'assistant', text: 'Then `npm run build`.', ts: '2026-01-01T00:00:00Z' }]
    herdrState.value = { ok: true, workspaces: [], panes: [gem] }
    coarse.value = true
    const w = await mountSuspended(ChatView, { props: { pane: gem, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.md-cmd').exists()).toBe(true)
      await new Promise(r => setTimeout(r, 50)) // the open-terminal answer
      await w.find('.md-cmd').trigger('click')
      expect(menuState.items.map(i => 'label' in i ? i.label : '')).toEqual(['Run in my terminal', 'Run in split right', 'Run in split down', 'Copy command'])
      menuState.open = false
      // On a computer, the dropdown is bounded (main.css .code-menu).
      coarse.value = false
      desk.value = true
      await w.vm.$nextTick()
      await w.find('.md-cmd').trigger('click')
      await expect.poll(() => document.querySelector('.hw-dropdown.code-menu') !== null).toBe(true)
    } finally { w.unmount(); coarse.value = false; desk.value = false }
  })
})

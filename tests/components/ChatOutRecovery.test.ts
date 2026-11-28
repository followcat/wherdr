// A cut output whose full text the server no longer keeps (a restart, a deploy,
// 30 idle minutes): "Show all" and Copy must still get the whole text — the
// conversation's list is reloaded once with an empty token (the full reply puts
// the texts back on the server), then the fetch is retried (fix round 1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, shallowRef } from 'vue'
import { UApp } from '#components'
import ChatView from '~/components/ChatView.vue'
import { eventsOpen, herdrState, locked, netDown, setToaster } from '~/composables/useHerdr'
import { clearKeptChats } from '~/utils/chatKeep'
import { clearOuts } from '~/composables/useChatOut'
import { chatOutPath } from '~/utils/chatOut'
import { TRIM_CUT } from '#shared/chatTrim'
import type { ChatItem, Pane } from '#shared/types'

const FULL = `head of the output\n${'middle line of output\n'.repeat(300)}tail of the output`
const TRIMMED = `head of the output\n${TRIM_CUT}tail of the output`
// A bash command whose output was cut: the "Show all" control its OmpTool shows.
const OUT_KEY = '00000000000000aa'
const item = (out = TRIMMED, outFull: number | undefined = 12_400): ChatItem => ({
  role: 'bash', text: 'pnpm build', ts: '2026-01-01T00:00:00.000Z', out, outKey: OUT_KEY, ...(outFull ? { outFull } : {}),
})
const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'claude', name: null, label: null, status: 'idle', title: null, cwd: '/home/user/demo', agentSession: 's1', bornAt: 1000, coreAddress: '/tmp/hc.sock' }
const TOKEN = 'demo.jsonl:500:0:1'

type Plan = {
  // /api/chat/out answers, in order: 'missing' (404) or 'found' (then FULL).
  outs: ('missing' | 'found')[]
  // The /api/chat reply per request: the trimmed list (first) or the full one
  // (after the empty-token reload, it carries the whole text).
  chats: () => Record<string, unknown>
}
const queries: Record<string, string>[] = []
const outPaths: string[] = []
let plan: Plan

const mounted: ReturnType<typeof mountSuspended>[] = []
const current = shallowRef<Pane>(pane)
async function mountChat() {
  current.value = pane
  herdrState.value = { ok: true, session: 'core-a', workspaces: [], panes: [pane] }
  const Host = defineComponent({ render: () => h(UApp, null, () => h(ChatView, { pane: current.value, localQueued: [] })) })
  const w = await mountSuspended(Host)
  mounted.push(w)
  return w
}
const showAll = (w: Awaited<ReturnType<typeof mountChat>>) => w.find('[data-testid="out-show-all"]')

beforeEach(() => {
  queries.length = 0; outPaths.length = 0; clearKeptChats(); clearOuts()
  locked.value = false; netDown.value = false; eventsOpen.value = true
  plan = { outs: ['missing', 'found'], chats: () => ({ available: true, file: 'demo.jsonl', token: TOKEN, start: 0, items: [item()], queue: [] }) }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/chat/out?')) {
      outPaths.push(url)
      const step = plan.outs.shift() ?? 'found'
      return step === 'found' ? Response.json({ text: FULL }) : Response.json({ error: 'Output not kept', code: 'not_found' }, { status: 404 })
    }
    if (!url.startsWith('/api/chat?')) return Response.json({})
    const q = Object.fromEntries(new URL(url, 'http://x').searchParams)
    queries.push(q)
    // After the empty-token reload, the reply carries the whole text.
    if (!q.since) {
      const full = { available: true, file: 'demo.jsonl', token: TOKEN, start: 0, items: [item(FULL, undefined)], queue: [] }
      return Response.json(queries.filter(x => !x.since).length > 1 ? full : plan.chats())
    }
    return Response.json({ available: true, unchanged: true, token: TOKEN })
  }))
})
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
  eventsOpen.value = false
  herdrState.value = { ok: false, workspaces: [], panes: [] }
  clearKeptChats(); clearOuts()
  vi.unstubAllGlobals()
})

async function openOutput(w: Awaited<ReturnType<typeof mountChat>>) {
  await expect.poll(() => w.text()).toContain('pnpm build')
  const head = w.find('button.omp-tool-head')
  await head.trigger('click')
  await nextTick()
}

describe('a full text the server forgot', () => {
  it('"Show all" reloads the list once, retries, and shows the whole text', async () => {
    const w = await mountChat()
    await openOutput(w)
    // The trimmed form shows, with its cut marker.
    expect(w.find('.omp-tool-out pre').text()).toContain(TRIM_CUT.trim())
    expect(showAll(w).exists()).toBe(true)

    await showAll(w).trigger('click')
    await flushPromises()
    await nextTick()

    // The whole text is on screen; the control is gone.
    expect(w.find('.omp-tool-out pre').text()).toContain('middle line of output')
    expect(showAll(w).exists()).toBe(false)
    // Two /api/chat/out asks (miss then hit), and the reload asked with no token.
    expect(outPaths).toHaveLength(2)
    expect(queries.filter(q => !q.since).length).toBeGreaterThanOrEqual(2)
  })

  it('Copy goes through the same recovery and copies the whole text', async () => {
    const copied: string[] = []
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async (t: string) => { copied.push(t) }) } })
    const w = await mountChat()
    await openOutput(w)
    await w.find('[data-testid="out-copy"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(copied).toEqual([FULL])
    expect(outPaths).toHaveLength(2)
  })

  it('a second miss is a refusal, shown on the control, never dead', async () => {
    plan.outs = ['missing', 'missing']
    const w = await mountChat()
    await openOutput(w)
    await showAll(w).trigger('click')
    await flushPromises()
    await nextTick()
    const control = showAll(w)
    // The control stays, disabled, saying the output is unavailable.
    expect(control.exists()).toBe(true)
    expect(control.attributes('disabled')).toBeDefined()
    expect(control.text()).toContain('unavailable')
    // It tried once more after the reload, then stopped.
    expect(outPaths).toHaveLength(2)
  })

  it('a refused Copy says so instead of handing over the trimmed text', async () => {
    plan.outs = ['missing', 'missing']
    const copied: string[] = []
    const toasts: string[] = []
    setToaster({ clear() {}, add: (tt: { title: string }) => { toasts.push(tt.title) } } as never)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async (t: string) => { copied.push(t) }) } })
    const w = await mountChat()
    await openOutput(w)
    // A first click refuses it (two misses: the attempt and its retry).
    await showAll(w).trigger('click')
    await flushPromises()
    await nextTick()
    // Its own attempt and retry miss too, so it stays refused.
    plan.outs = ['missing', 'missing']
    await w.find('[data-testid="out-copy"]').trigger('click')
    await flushPromises()
    await nextTick()
    // Nothing trimmed reached the clipboard, and the toast said why.
    expect(copied).toEqual([])
    expect(toasts).toEqual(['The whole output isn’t available'])
  })

  it('a stale identity (409) does not reload the list', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/chat/out?')) { outPaths.push(url); return Response.json({ error: 'Output changed', code: 'stale' }, { status: 409 }) }
      if (!url.startsWith('/api/chat?')) return Response.json({})
      const q = Object.fromEntries(new URL(url, 'http://x').searchParams)
      queries.push(q)
      return Response.json({ available: true, file: 'demo.jsonl', token: TOKEN, start: 0, items: [item()], queue: [] })
    }))
    const w = await mountChat()
    await openOutput(w)
    await showAll(w).trigger('click')
    await flushPromises()
    await nextTick()
    expect(showAll(w).attributes('disabled')).toBeDefined()
    expect(outPaths).toHaveLength(1)
    expect(queries.filter(q => !q.since)).toHaveLength(1) // only the mount's read
  })
})

// The request the view names an item by (a guard against a path drift).
it('names the item at /api/chat/out with its outKey', () => {
  expect(chatOutPath('w1:p1', 'demo.jsonl', { key: `k:${OUT_KEY}`, rev: '' })).toContain('id=k%3A00000000000000aa')
})

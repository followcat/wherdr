// A cut output (server/utils/chatTrim.ts): its "Show all" fetches the whole
// text from /api/chat/out and shows it, and Copy puts the whole text on the
// clipboard, not the trimmed head and tail.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OmpTool from '~/components/OmpTool.vue'
import { clearOuts } from '~/composables/useChatOut'
import { TRIM_CUT } from '#shared/chatTrim'
import type { ChatItem, OmpToolView } from '#shared/types'

const FULL = `head of the output\n…\n${'middle line of output\n'.repeat(300)}tail of the output`
const TRIMMED = `head of the output\n${TRIM_CUT}tail of the output`
const cut = (): ChatItem & { omp: OmpToolView } => ({
  role: 'tool', name: 'Bash', text: 'pnpm build', ts: '2026-01-01T00:00:00.000Z',
  omp: { title: 'Bash', target: 'pnpm build', ms: 1200, out: TRIMMED }, outFull: 12_400,
})

const copied: string[] = []
beforeEach(() => {
  clearOuts()
  copied.length = 0
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async (t: string) => { copied.push(t) }) } })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.startsWith('/api/chat/out?')) return Response.json({})
    const q = new URL(url, 'http://x').searchParams
    // Only the identity the trimmed item advertises is served.
    if (q.get('id') !== 'k:0123456789abcdef') return Response.json({ error: 'Output not kept', code: 'not_found' }, { status: 404 })
    return Response.json({ text: FULL })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); clearOuts() })

describe('a cut omp output', () => {
  it('shows "Show all" and swaps in the whole text when asked', async () => {
    const it = cut()
    it.outKey = '0123456789abcdef'
    const w = await mountSuspended(OmpTool, { props: { tool: it, pane: 'w1:p1', file: 'demo.jsonl' } })
    await w.find('button.omp-tool-head').trigger('click')
    // Only the head and tail are shown, with the cut marker.
    expect(w.find('.omp-tool-out pre').text()).toContain(TRIM_CUT.trim())
    const showAll = w.find('[data-testid="out-show-all"]')
    expect(showAll.exists()).toBe(true)
    expect(showAll.text()).toContain('Show all')
    expect(showAll.text()).toContain('kB')
    await showAll.trigger('click')
    await flushPromises()
    // The whole text is now on screen, and the control is gone.
    expect(w.find('.omp-tool-out pre').text()).toContain('middle line of output')
    expect(w.find('[data-testid="out-show-all"]').exists()).toBe(false)
    // The fetch named the item the way the view holds it.
    const call = vi.mocked(fetch).mock.calls.find(c => String(c[0]).startsWith('/api/chat/out'))!
    expect(String(call[0])).toContain('id=k%3A0123456789abcdef')
    expect(String(call[0])).toContain('file=demo.jsonl')
  })

  it('Copy fetches the whole text first', async () => {
    const it = cut()
    it.outKey = '0123456789abcdef'
    const w = await mountSuspended(OmpTool, { props: { tool: it, pane: 'w1:p1', file: 'demo.jsonl' } })
    await w.find('button.omp-tool-head').trigger('click')
    await w.find('[data-testid="out-copy"]').trigger('click')
    await flushPromises()
    expect(copied).toEqual([FULL])
  })

  it('a short output has no "Show all" and copies what it holds', async () => {
    const it: ChatItem & { omp: OmpToolView } = {
      role: 'tool', name: 'Bash', text: 'ls', ts: '2026-01-01T00:00:00.000Z',
      omp: { title: 'Bash', target: 'ls', out: 'a.txt\nb.txt' },
    }
    const w = await mountSuspended(OmpTool, { props: { tool: it, pane: 'w1:p1', file: 'demo.jsonl' } })
    await w.find('button.omp-tool-head').trigger('click')
    expect(w.find('[data-testid="out-show-all"]').exists()).toBe(false)
    await w.find('[data-testid="out-copy"]').trigger('click')
    await flushPromises()
    expect(copied).toEqual(['a.txt\nb.txt'])
  })
})

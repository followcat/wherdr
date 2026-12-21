// WHR-769: the card above the composer at a usage limit: offer, Claude's own
// resume (Cancel = Esc), unknown reset, armed; a draft change cancels a resume.
import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LimitDock from '~/components/LimitDock.vue'
import type { Pane } from '#shared/types'

const base: Pane = { id: 'w1:p9', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'codex', name: null, label: null, status: 'idle', title: 'Example agent', cwd: '~/project', agentSession: null, machine: 'local' }
const resetsAt = Date.now() + 2 * 3_600_000
const limit = { program: 'codex' as const, resetsAt, automatic: false, source: 'screen' as const }
const state = (w: { find: (s: string) => { attributes: (a: string) => string | undefined, exists: () => boolean } }) =>
  w.find('[data-testid="limit-dock"]').exists() ? w.find('[data-testid="limit-dock"]').attributes('data-state') : null

afterEach(() => vi.unstubAllGlobals())

it('offers, mirrors Claude, waits on an unknown reset, and shows an arm that a draft cancels', async () => {
  const calls: { url: string, method: string, body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, o?: RequestInit) => {
    calls.push({ url, method: o?.method ?? 'GET', body: o?.body ? JSON.parse(String(o.body)) : null })
    return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })
  }))
  const w = await mountSuspended(LimitDock, { props: { pane: { ...base, usageLimit: limit } } })
  expect(state(w)).toBe('offer')
  await w.find('[data-testid="limit-snooze"]').trigger('click')
  await expect.poll(() => calls.at(-1)?.body).toEqual({ pane_id: base.id, mode: 'snooze' })

  await w.setProps({ pane: { ...base, status: 'working', usageLimit: limit } })
  expect(state(w)).toBe(null)

  await w.setProps({ pane: { ...base, agent: 'claude', usageLimit: { ...limit, program: 'claude', automatic: true } } })
  expect(state(w)).toBe('automatic')
  expect(w.find('[data-testid="limit-resume"]').exists()).toBe(false)
  await w.find('[data-testid="limit-esc"]').trigger('click')
  await expect.poll(() => calls.at(-1)?.body).toEqual({ pane_id: base.id, keys: ['esc'] })

  await w.setProps({ pane: { ...base, usageLimit: { ...limit, resetsAt: null } } })
  expect(state(w)).toBe('unknown')
  await w.find('[data-testid="limit-check"]').trigger('click')
  await expect.poll(() => calls.at(-1)?.body).toEqual({ machine: 'local' })
  await w.find('[data-testid="limit-dismiss"]').trigger('click')
  expect(state(w)).toBe(null)

  const armedAt = Date.now()
  await w.setProps({ pane: { ...base, usageLimit: limit, resumeAt: { mode: 'resume', text: 'Continue where you left off.', resetsAt, armedAt } } })
  expect(state(w)).toBe('armed')
  expect(w.text()).toContain('Continue where you left off.')
  useDraft(base.id).text = 'something new'
  await expect.poll(() => calls.at(-1)?.method).toBe('DELETE')
  expect(calls.at(-1)?.url).toContain(`pane_id=${encodeURIComponent(base.id)}`)
  await expect.poll(() => state(w)).toBe('offer')
}, 60_000) // a mount can take 20 s on a busy machine

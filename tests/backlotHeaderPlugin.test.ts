// @vitest-environment happy-dom
// The backlot-header example: a defensive reader for the backlot/1 document,
// and a read-only header widget that polls it with its ETag while visible.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createPluginHost, type HostDeps, type ReadDocResult } from '../app/utils/pluginHost'
import { createHeaderActionsMount, registerHeaderActionsSlot } from '../app/utils/headerActions'
import { parseBacklotDoc } from '../docs/examples/plugins/backlot-header/src/index'

const dir = resolve(__dirname, '../docs/examples/plugins/backlot-header')
const bundle = () => import(/* @vite-ignore */ pathToFileURL(resolve(dir, 'index.js')).href)

const sample = {
  schema: 'backlot/1',
  updated_ms: 1,
  studios: [{
    id: 'acme-shop',
    title: 'Acme shop',
    state: 'live',
    next: 'review t1 — director',
    roles: [
      { role: 'producer', name: 'alice', state: 'live', work: 'waiting', attention: 'permission prompt', attention_user: true },
      { role: 'actor-t1-c1', name: 'bob', state: 'live', work: 'working', attention: 'stalled', attention_class: 'stuck' },
      { role: 'director', name: 'carol', state: 'live', work: 'working' },
    ],
    tasks: [{ id: 't1', title: 'Fix the cart', status: 'running', rework_rounds: 2, rework_cap: 2 }],
  }],
  hollywood: { state: 'live', cards: [{ id: 'c1', studio: 'acme-shop', action: 'pause t1', why: 'the cart test loops' }] },
}

const hosts: ReturnType<typeof createPluginHost>[] = []
const slotCleanups: (() => void)[] = []

function mountSlot() {
  document.body.innerHTML = '<div class="agent-actions"><span data-wherdr="header-actions" class="header-actions"></span></div>'
  const el = document.querySelector('[data-wherdr="header-actions"]')!
  const unregister = registerHeaderActionsSlot(el)
  slotCleanups.push(unregister)
}

function setup(readDoc: HostDeps['readDoc']) {
  let prefs = { off: [] as string[], failed: {} as Record<string, string> }
  const host = createPluginHost({
    list: async () => ({ plugins: [{ id: 'backlot-header', name: 'Backlot header', version: '1.0.0', description: '', main: 'index.js', docs: ['backlot'] }], enabled: true }),
    load: bundle,
    getDraft: () => null,
    setDraft: () => {},
    insertDraft: () => {},
    focusDraft: () => {},
    currentAgent: () => null,
    subscribeNavigate: () => () => {},
    mountHeaderAction: createHeaderActionsMount(),
    readDoc,
    prefs: () => prefs,
    savePrefs: (p) => { prefs = p },
    changed: () => {},
    timeoutMs: 1000,
  })
  hosts.push(host)
  return host
}

const button = () => document.querySelector<HTMLButtonElement>('.backlot-header')
const panel = () => document.querySelector<HTMLElement>('.backlot-panel')

function setVisible(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(async () => {
  for (const h of hosts.splice(0)) await h.setEnabled('backlot-header', false)
  for (const off of slotCleanups.splice(0)) off()
  vi.useRealTimers()
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

describe('backlot/1 reader', () => {
  it('never throws: null, a wrong version, a truncated document and unknown fields', () => {
    expect(parseBacklotDoc(null)).toBeNull()
    expect(parseBacklotDoc('backlot/1')).toBeNull()
    expect(parseBacklotDoc({ schema: 'backlot/2', studios: [] })).toBeNull()
    const truncated = parseBacklotDoc({ schema: 'backlot/1', studios: [{ id: 'acme-shop' }] })!
    expect(truncated.studios).toEqual([{ id: 'acme-shop', title: 'acme-shop', state: 'live', error: '', next: '', roles: [], tasks: [] }])
    expect(() => parseBacklotDoc({ schema: 'backlot/1', studios: [null, 7, { id: 3 }], hollywood: 'x' })).not.toThrow()
  })

  it('reads a real-shaped sample of neutral fixtures, ignores unknown fields and caps strings', () => {
    const doc = parseBacklotDoc(sample)!
    expect(doc.studios[0]).toMatchObject({ id: 'acme-shop', title: 'Acme shop', next: 'review t1 — director' })
    expect(doc.studios[0]!.roles.map(r => [r.name, r.attentionClass, r.attentionUser])).toEqual([
      ['alice', '', true], ['bob', 'stuck', false], ['carol', '', false],
    ])
    expect(doc.studios[0]!.tasks[0]).toMatchObject({ id: 't1', reworkRounds: 2, reworkCap: 2 })
    expect(doc.cards).toEqual([{ id: 'c1', studio: 'acme-shop', action: 'pause t1', why: 'the cart test loops' }])
    const long = parseBacklotDoc({ schema: 'backlot/1', studios: [{ id: 'acme-shop', title: 'x'.repeat(300) }] })!
    expect(long.studios[0]!.title).toHaveLength(96)
    expect(parseBacklotDoc({ ...sample, extra: { ignored: true } })!.studios).toHaveLength(1)
  })
})

describe('backlot-header example plugin', () => {
  it('draws nothing without a backlot document or with another version', async () => {
    vi.useFakeTimers()
    mountSlot()
    const readDoc = vi.fn(async () => ({ value: null, etag: '"0"' }) as ReadDocResult)
    const host = setup(readDoc)
    await host.init()
    await vi.advanceTimersByTimeAsync(0)
    expect(host.rows()[0]!.status).toBe('running')
    expect(button()).not.toBeNull()
    expect(button()!.closest('[hidden]')).not.toBeNull()
    expect(panel()!.hidden).toBe(true)

    readDoc.mockResolvedValue({ value: { schema: 'backlot/2' }, etag: '"1"' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(button()!.closest('[hidden]')).not.toBeNull()
  })

  it('counts what needs the person, opens one block per studio, and polls with the ETag only while visible', async () => {
    vi.useFakeTimers()
    mountSlot()
    const readDoc = vi.fn(async () => ({ value: sample, etag: '"3"' }) as ReadDocResult)
    const host = setup(readDoc)
    await host.init()
    await vi.advanceTimersByTimeAsync(0)
    expect(readDoc).toHaveBeenLastCalledWith('backlot-header', 'backlot', {})

    // 1 permission prompt + 1 stall + 1 task at its cap + 1 open card.
    expect(button()!.textContent).toContain('4')
    expect(button()!.getAttribute('aria-label')).toBe('Backlot, 4 need you')
    expect(button()!.closest('[hidden]')).toBeNull()

    button()!.click()
    expect(panel()!.hidden).toBe(false)
    const text = panel()!.textContent!
    expect(text).toContain('Acme shop')
    expect(text).toContain('alice')
    expect(text).toContain('permission prompt')
    expect(text).toContain('stalled')
    expect(text).toContain('rework cap')
    expect(text).toContain('pause t1')
    expect(text).toContain('Next: review t1 — director')

    await vi.advanceTimersByTimeAsync(2000)
    expect(readDoc).toHaveBeenLastCalledWith('backlot-header', 'backlot', { etag: '"3"' })

    const calls = readDoc.mock.calls.length
    setVisible('hidden')
    await vi.advanceTimersByTimeAsync(6000)
    expect(readDoc).toHaveBeenCalledTimes(calls)
    setVisible('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(readDoc).toHaveBeenCalledTimes(calls + 1)
  })

  it('removes its button, panel and style when switched off', async () => {
    vi.useFakeTimers()
    mountSlot()
    const host = setup(async () => ({ value: sample, etag: '"1"' }))
    await host.init()
    await vi.advanceTimersByTimeAsync(0)
    expect(button()).not.toBeNull()
    expect(panel()).not.toBeNull()
    expect(document.getElementById('backlot-header-style')).not.toBeNull()

    await host.setEnabled('backlot-header', false)
    expect(button()).toBeNull()
    expect(panel()).toBeNull()
    expect(document.getElementById('backlot-header-style')).toBeNull()
  })
})

describe('no plugin', () => {
  it('makes no document request when no plugin is installed', async () => {
    vi.useFakeTimers()
    const readDoc = vi.fn(async () => null)
    let prefs = { off: [] as string[], failed: {} as Record<string, string> }
    const host = createPluginHost({
      list: async () => ({ plugins: [], enabled: true }),
      load: async () => ({}),
      getDraft: () => null, setDraft() {}, insertDraft() {}, focusDraft() {}, currentAgent: () => null,
      subscribeNavigate: () => () => {}, mountHeaderAction: createHeaderActionsMount(),
      readDoc, prefs: () => prefs, savePrefs: (p) => { prefs = p }, changed: () => {}, timeoutMs: 100,
    })
    hosts.push(host)
    await host.init()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(readDoc).not.toHaveBeenCalled()
    expect(document.querySelector('.backlot-header')).toBeNull()
  })
})

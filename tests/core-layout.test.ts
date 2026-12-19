import { afterEach, describe, expect, it } from 'vitest'
import { cleanDoc, cleanHcTuiDocs, mergeCoreDocs, placementLabels, rootTerminals, type CoreDocs } from '../shared/coreLayout'
import { coreState } from '../shared/coreState'
import { clearCoreDocs, readCoreDocs } from '../server/utils/readCoreDocs'
import type { CoreTerminal } from '../shared/coreInventory'

const term = (address: string, extra: Partial<CoreTerminal> = {}): CoreTerminal => ({ address, cwd: '/w/app', state: 'live', ...extra })
const docs: CoreDocs = {
  '': cleanDoc({ spaces: [
    { id: 'sp1', name: 'App', folder: '/w/app', tabs: [{ id: 'tbA', name: 'Main' }, { id: 'tbB', name: 'Logs' }] },
    { id: 'sp2', name: 'Docs', folder: '/w/docs', tabs: [{ id: 'tbC', name: 'Edit', root: { kind: 'block', content: { terminal: 't9' } } }] },
  ] }),
  vps: cleanDoc({ spaces: [{ id: 'sp1', name: 'Remote', folder: '/srv', tabs: [{ id: 'tbA', name: 'Shell' }] }] }),
}

describe('herdr-app spaces and tabs on the home', () => {
  it('groups by herdr.space / herdr.tab, names them from the document, orders tabs like the document', () => {
    const s = coreState([
      term('t1', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbB' } }),
      term('t2', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } }),
      term('t3', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } }),
    ], [], docs)
    expect(s.workspaces).toHaveLength(1)
    expect(s.workspaces[0]).toMatchObject({ label: 'App', path: '/w/app' })
    expect(s.workspaces[0]!.coreSpace).toBe('sp1')
    expect(s.tabs!.map(t => [t.label, t.number])).toEqual([['Main', 1], ['Logs', 2]])
    expect(s.panes.filter(p => p.tab === s.tabs![0]!.id).map(p => p.coreAddress)).toEqual(['t2', 't3'])
  })
  it('puts a tab missing from the document after the known ones', () => {
    const s = coreState([term('t1', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'new' } }),
      term('t2', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbB' } })], [], docs)
    expect(s.tabs!.map(t => t.label)).toEqual(['Logs', 'app'])
    // Named by the document (Rename tab is not offered there), or by its terminal.
    expect(s.tabs!.map(t => t.docName ?? false)).toEqual([true, false])
  })
  it('keeps the same ids for a machine whose space ids equal the local ones', () => {
    const s = coreState([term('t1', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } }),
      term('vps/t1', { labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' } })], [{ name: 'vps', state: 'connected' }], docs)
    expect(s.workspaces.map(w => [w.label, w.machine === ''])).toEqual([['App', true], ['Remote', false]])
  })
  it('places a terminal through the layout of a document tab, with no label', () => {
    const s = coreState([term('t9', { cwd: '/x' })], [], docs)
    expect(s.workspaces[0]).toMatchObject({ label: 'Docs', coreSpace: 'sp2' })
    expect(s.tabs![0]!.label).toBe('Edit')
  })
  it('falls back to the folder for unlabelled terminals, unknown spaces and a missing document', () => {
    const s = coreState([term('t1'), term('t2', { labels: { 'herdr.space': 'zzz', 'herdr.tab': 'tb1' } })], [], {})
    expect(s.workspaces.map(w => [w.label, w.coreSpace])).toEqual([['app', undefined], ['app', 'zzz']])
    expect(s.tabs).toHaveLength(2)
  })
  it('drops what a document should not contain and reads layout trees', () => {
    expect(cleanDoc(null)).toBeNull()
    expect(cleanDoc({ spaces: [{ id: 3 }, { id: 'a', tabs: [{ name: 'x' }] }] })).toEqual({ spaces: [{ id: 'a', name: undefined, folder: undefined, tabs: [] }] })
    expect(rootTerminals({ a: [{ terminal: 't1' }], b: { c: { terminal: 'm/t2' } } })).toEqual(['t1', 'm/t2'])
  })
  it('builds placement labels: deepest folder, else a new space', () => {
    const spaces = [{ id: 'a', folder: '/w' }, { id: 'b', folder: '/w/app/' }]
    let n = 0
    const id = (p: string) => `${p}${++n}`
    expect(placementLabels(spaces, '/w/app/src', id)).toEqual({ 'herdr.space': 'b', 'herdr.tab': 'tb1', 'herdr.seen': '0' })
    expect(placementLabels(spaces, '/other', id)['herdr.space']).toBe('sp2')
    expect(placementLabels(spaces, '/w', id, 'zz')['herdr.space']).toBe('zz')
  })
})

describe('hc-tui layout document', () => {
  it('parses local, remote and multi-byte UTF-8 tab keys, applies order, and sets tabDocName', () => {
    const utf8Tab = 'Devin SWE2 · r34' // 16 UTF-16 chars, 17 UTF-8 bytes
    const tui = cleanHcTuiDocs({
      schema: 1,
      adoptions: {
        '0:/space:4:core': { custom_label: false, name: '~' },
        '5:box-a/space:3:ops': { custom_label: true, name: 'Ops Space' },
      },
      order: {
        '0:/space:4:core': ['space:4:core/tab:3:tb2', 'space:4:core/tab:3:tb1'],
      },
      tabs: {
        '0:/space:4:core/tab:3:tb1': { name: 'wherdr', root: { terminal: 't1', type: 'pane' } },
        '0:/space:4:core/tab:3:tb2': { name: 'hctui', root: { terminal: 't2', type: 'pane' } },
        '0:/checkout:4:repo/tab:!default': { name: 'ignored-checkout', root: { terminal: 't1', type: 'pane' } },
        '0:/space:4:core/tab:!default': { name: 'ignored-default', root: { terminal: 't1', type: 'pane' } },
        '5:box-a/space:3:ops/tab:3:tb9': { name: 'backend', root: { terminal: 'box-a/t8', type: 'pane' } },
        [`5:box-b/space:5:tabby/tab:17:${utf8Tab}`]: { name: 'ops-dash', root: { terminal: 'box-b/t1db', type: 'pane' } },
      },
    })
    const s = coreState([
      term('t1', { cwd: '/home/u/core', labels: { 'herdr.space': 'core', 'herdr.tab': 'tb1' } }),
      term('t2', { cwd: '/home/u/core', labels: { 'herdr.space': 'core', 'herdr.tab': 'tb2' } }),
      term('box-a/t8', { cwd: '/home/u', labels: { 'herdr.space': 'ops', 'herdr.tab': 'tb9' } }),
      term('box-b/t1db', { cwd: '/home/u/tabby', labels: { 'herdr.space': 'tabby', 'herdr.tab': utf8Tab } }),
    ], [{ name: 'box-a', state: 'connected' }, { name: 'box-b', state: 'connected' }], tui)
    const coreTabs = s.tabs!.filter(t => t.machine === '')
    expect(coreTabs.map(t => [t.label, t.docName, t.number])).toEqual([['hctui', true, 1], ['wherdr', true, 2]])
    expect(s.workspaces.find(w => w.coreSpace === 'core')?.label).toBe('core') // custom_label=false keeps folder
    expect(s.workspaces.find(w => w.coreSpace === 'ops')?.label).toBe('Ops Space') // custom_label=true wins
    expect(s.panes.find(p => p.coreAddress === 't1')).toMatchObject({ tabLabel: 'wherdr', tabDocName: true })
    expect(s.panes.find(p => p.coreAddress === 'box-a/t8')).toMatchObject({ tabLabel: 'backend', tabDocName: true })
    expect(s.panes.find(p => p.coreAddress === 'box-b/t1db')).toMatchObject({ tabLabel: 'ops-dash', tabDocName: true })
  })

  it('merges herdr-app over hc-tui while filling missing tabs and names', () => {
    const primary: CoreDocs = {
      '': cleanDoc({ spaces: [{ id: 'sp1', name: 'App', tabs: [{ id: 'tbA', name: 'PrimaryName' }, { id: 'tbB' }] }] }),
    }
    const fallback = cleanHcTuiDocs({
      tabs: {
        '0:/space:3:sp1/tab:3:tbA': { name: 'TuiIgnored' },
        '0:/space:3:sp1/tab:3:tbB': { name: 'FilledFromTui' },
        '0:/space:3:sp1/tab:3:tbC': { name: 'AddedFromTui' },
        '3:vps/space:3:sp2/tab:3:tb1': { name: 'RemoteTui' },
      },
    })
    const merged = mergeCoreDocs(primary, fallback)
    expect(merged['']?.spaces?.[0]?.tabs?.map(t => [t.id, t.name])).toEqual([
      ['tbA', 'PrimaryName'],
      ['tbB', 'FilledFromTui'],
      ['tbC', 'AddedFromTui'],
    ])
    expect(merged.vps?.spaces?.[0]?.tabs?.[0]).toMatchObject({ id: 'tb1', name: 'RemoteTui' })
  })
})

describe('reading the herdr-app and hc-tui documents', () => {
  afterEach(clearCoreDocs)
  it('reads the local one and each connected machine, merges local hc-tui, caches, and tolerates failures', async () => {
    const calls: object[] = []
    const call = async (_m: string, p: object) => {
      calls.push(p)
      const params = p as { name?: string; on?: string }
      if (params.on === 'bad') throw new Error('x')
      if (params.name === 'hc-tui') return { value: { tabs: { '3:vps/space:2:s2/tab:2:t2': { name: 'RemoteTab' } } } } as never
      return { value: { spaces: [{ id: 's', tabs: [] }] } } as never
    }
    const machines = [{ name: 'vps', state: 'connected' }, { name: 'bad', state: 'connected' }, { name: 'off', state: 'unreachable' }]
    const d = await readCoreDocs(call, machines, 1000)
    expect(Object.keys(d)).toEqual(['', 'vps', 'bad'])
    expect(d.bad).toBeNull()
    expect(d.vps?.spaces?.map(s => s.id)).toEqual(['s', 's2'])
    expect(d.vps?.spaces?.[1]?.tabs?.[0]?.name).toBe('RemoteTab')
    expect(calls).toHaveLength(4)
    await readCoreDocs(call, machines, 2000)
    expect(calls).toHaveLength(4)
    await readCoreDocs(call, machines, 7000)
    expect(calls).toHaveLength(8)
  })
})

import { describe, expect, it } from 'vitest'
import { coreState } from '../shared/coreState'
import { splitLabels } from '../shared/coreLayout'
import type { CoreDocs } from '../shared/coreLayout'
import type { CoreTerminal } from '../shared/coreInventory'

const terminal = (address: string, labels?: Record<string, string>): CoreTerminal => ({ address, cwd: '~/project', state: 'live', ...(labels ? { labels } : {}) })
// Split `from` (t1 by default) down: label the new terminal (and the source when asked)
// as the server does, from the source workspace's folder, then place them all again.
// `cwd`: the new terminal's folder (Open in split on a folder path), else the source's.
function split(terminals: CoreTerminal[], docs: CoreDocs = {}, { cwd, from = 't1', to = 't2' }: { cwd?: string, from?: string, to?: string } = {}) {
  const before = coreState(terminals, [], docs)
  const pane = before.panes.find(p => p.coreAddress.endsWith(from))!
  const ws = before.workspaces.find(w => w.id === pane.workspace)
  const s = splitLabels(pane, ws?.coreSpace, () => 'wt1', ws?.path)!
  const source = terminals.find(t => t.address.endsWith(from))!
  const relabelled = terminals.map(t => (t === source && s.relabel ? { ...t, labels: { ...t.labels, ...s.relabel } } : t))
  const added: CoreTerminal = { ...terminal(source.address.replace(from, to)), ...(cwd ? { cwd } : {}), labels: s.labels }
  const all = [...relabelled, added]
  const after = coreState(all, [], docs)
  return { s, after, all, tabs: after.panes.map(p => p.tab) }
}

describe('Split down placement', () => {
  it('uses the herdr.space / herdr.tab labels of the terminal', () => {
    const { s, after, tabs } = split([terminal('t1', { 'herdr.space': 'sp1', 'herdr.tab': 'tb1' })])
    expect(s.relabel).toBeUndefined()
    expect(s.labels).toMatchObject({ 'herdr.space': 'sp1', 'herdr.tab': 'tb1' })
    expect(new Set(tabs).size).toBe(1)
    expect(after.tabs).toHaveLength(1)
  })
  it('uses the herdr-app document that holds the terminal', () => {
    const docs: CoreDocs = { '': { spaces: [{ id: 'sp1', tabs: [{ id: 'tb1', root: { kind: 'block', content: { terminal: 't1' } } }] }] } }
    const { s, tabs } = split([terminal('t1')], docs)
    expect(s.labels).toMatchObject({ 'herdr.space': 'sp1', 'herdr.tab': 'tb1' })
    expect(new Set(tabs).size).toBe(1)
  })
  it('labels both terminals of a folder tab with wherdr.tab, on another machine too', () => {
    const { s, after, tabs } = split([terminal('m1/t1')])
    expect(s.relabel).toEqual({ 'wherdr.tab': 'wt1' })
    expect(new Set(tabs).size).toBe(1)
    expect(after.workspaces).toHaveLength(1)
    // A second split of that tab reuses its label.
    const pane = after.panes[0]!
    expect(splitLabels(pane, undefined, () => 'other')).toEqual({ labels: { 'wherdr.tab': 'wt1' } })
  })
  it('gives a simple tab back once one of the two is closed', () => {
    const { after } = split([terminal('t1')])
    const left = coreState([{ ...terminal('t1'), labels: { 'wherdr.tab': 'wt1' } }], [])
    expect(after.tabs).toHaveLength(1)
    expect(left.tabs).toHaveLength(1)
    expect(left.panes.filter(p => p.tab === left.tabs![0]!.id)).toHaveLength(1)
  })
  it.each([
    ['an agent alone in its folder tab', terminal('t1')],
    ['an agent of a folder-grouped tab', terminal('t1', { 'wherdr.tab': 'wt0' })],
    ['a coordinator', terminal('t1', { 'wherdr.coordinator': '' })],
  ])('keeps a split opened on another folder beside %s, a split of it too', (_, source) => {
    const { s, after, all } = split([source], {}, { cwd: '~/project/docs' })
    expect(s.labels['wherdr.folder']).toBe('~/project')
    expect(new Set(after.panes.map(p => p.tab)).size).toBe(1)
    expect(after.panes).toHaveLength(2)
    expect(after.workspaces).toHaveLength(1)
    expect(after.workspaces[0]!.path).toBe('~/project')
    // The new shell keeps its own folder.
    expect(after.panes.find(p => p.coreAddress === 't2')!.cwd).toBe('~/project/docs')
    // Split the split on yet another folder: still the same tab, all three leaves.
    const again = split(all, {}, { cwd: '/elsewhere', from: 't2', to: 't3' })
    expect(again.s.labels['wherdr.folder']).toBe('~/project')
    expect(new Set(again.tabs).size).toBe(1)
    expect(again.after.panes).toHaveLength(3)
    expect(again.after.workspaces).toHaveLength(1)
  })
})

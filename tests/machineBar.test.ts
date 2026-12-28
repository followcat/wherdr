import { describe, expect, it } from 'vitest'
import { BAR_ALL, groupedBarItems, machineCodes, nameFits, readMachineGroups, readProjectGroups, barMachineSelection, barItems, barPick, moveBarItem, readBarList, readBarPick, readBarStyle, setBarItemShown } from '../app/utils/machineBar'
import { tabsFit } from '../app/utils/fitTabs'

// The local machine's key is ''.
const machines = ['', 'laptop', 'devbox']

describe('machine bar items', () => {
  it('defaults to All, then every machine in the home list order', () => {
    expect(barItems([], machines)).toEqual([BAR_ALL, '', 'laptop', 'devbox'])
  })

  it('keeps the saved order and drops machines that are gone', () => {
    expect(barItems(['devbox', BAR_ALL, 'old', '', 'laptop'], machines)).toEqual(['devbox', BAR_ALL, '', 'laptop'])
  })

  it('puts a new machine last and All first when the saved order lacks them', () => {
    expect(barItems(['laptop', ''], machines)).toEqual([BAR_ALL, 'laptop', '', 'devbox'])
    expect(barItems(['laptop', BAR_ALL], machines)).toEqual(['laptop', BAR_ALL, '', 'devbox'])
  })

  it('ignores duplicates in a saved order', () => {
    expect(barItems(['laptop', 'laptop', BAR_ALL], ['laptop'])).toEqual(['laptop', BAR_ALL])
  })

})

describe('machine tab codes', () => {
  const codes = (...names: string[]) => Object.fromEntries(machineCodes(names.map(name => ({ id: name, name }))))

  it('gives a code only to a name its tab would cut: the first letter of each part, a number whole', () => {
    expect(nameFits('notebook-pro1')).toBe(true)
    expect(nameFits('notebook-pro-a')).toBe(false)
    expect(codes('studio', 'mac-mini', 'notebook-pro1', 'notebook-pro-alice', 'bob_pc.home.lan', 'Build Box (2)-east', 'server-rack-10'))
      .toEqual({ 'notebook-pro-alice': 'NPA', 'bob_pc.home.lan': 'BPHL', 'Build Box (2)-east': 'BB2E', 'server-rack-10': 'SR10' })
  })

  it('leaves a long name of one part as it is', () => {
    expect(codes('averyveryverylongname', 'averyveryverylong-')).toEqual({})
  })

  it('tells machines with the same initials apart with more letters of one part', () => {
    expect(codes('notebook-pro-alice', 'notebook-pro-anna')).toEqual({ 'notebook-pro-alice': 'NPAL', 'notebook-pro-anna': 'NPAN' })
    expect(codes('home-office-pc', 'hotel-office-pc')).toEqual({ 'home-office-pc': 'HOMOP', 'hotel-office-pc': 'HOTOP' })
  })

  it('keeps a number readable: the initials stay when unique, a number goes after a dash', () => {
    expect(codes('build-server-1', 'build-server-2', 'build-server-10'))
      .toEqual({ 'build-server-1': 'BS1', 'build-server-2': 'BS2', 'build-server-10': 'BS10' })
    expect(codes('build-server10', 'build-server20', 'build-box-east-7'))
      .toEqual({ 'build-server10': 'BS10', 'build-server20': 'BS20', 'build-box-east-7': 'BBE7' })
    expect(codes('build-server10', 'build-server-10')).toEqual({ 'build-server-10': 'BS10-1', 'build-server10': 'BS10-2' })
    expect(codes('build-server-1x', 'build-server-1y')).toEqual({ 'build-server-1x': 'BS1X', 'build-server-1y': 'BS1Y' })
    expect([...machineCodes([{ id: 'b', name: 'build-server-1' }, { id: 'a', name: 'build-server-1' }])].sort()).toEqual([['a', 'BS1-1'], ['b', 'BS1-2']])
  })

  it('never repeats another machine\'s code or a name shown whole', () => {
    expect(codes('big-bad-machine', 'BBM')).toEqual({ 'big-bad-machine': 'BBMA' })
    const all = Object.values(codes('aaaaaaa-bbbbbbbc', 'aaaaaaa-bbbbbbbd', 'aaaa-bbbbbb-cccc', 'aaaa-bbbbbb-dddd', 'abc'))
    expect(new Set([...all, 'ABC']).size).toBe(5)
  })

  it('gives the same codes whatever the order of the machines', () => {
    const names = ['notebook-pro-alice', 'notebook-pro-anna', 'nnnnn-ppppp-aaaa', 'build-box-east1', 'big-bus-express', 'laptop']
    expect(codes(...[...names].reverse())).toEqual(codes(...names))
  })
})

describe('machine bar choice', () => {
  const shown = [BAR_ALL, '', 'laptop']

  it('keeps the saved choice while the bar shows it', () => {
    expect(barPick('laptop', shown)).toBe('laptop')
    // The local machine's key is empty, and still a choice.
    expect(barPick('', shown)).toBe('')
  })

  it('falls back to the first item when the choice is gone or hidden', () => {
    expect(barPick('devbox', shown)).toBe(BAR_ALL)
    expect(barPick(null, shown)).toBe(BAR_ALL)
    expect(barPick('devbox', ['laptop', ''])).toBe('laptop')
    // "All" placed after a machine is still the choice by default.
    expect(barPick(null, ['laptop', BAR_ALL])).toBe(BAR_ALL)
    expect(barPick('laptop', [])).toBeNull()
  })

})

describe('machine bar settings', () => {
  const items = [BAR_ALL, '', 'laptop', 'devbox']

  it('moves an item to a gap of the list', () => {
    expect(moveBarItem(items, 'devbox', 0)).toEqual(['devbox', BAR_ALL, '', 'laptop'])
    expect(moveBarItem(items, BAR_ALL, 4)).toEqual(['', 'laptop', 'devbox', BAR_ALL])
    expect(moveBarItem(items, '', 3)).toEqual([BAR_ALL, 'laptop', '', 'devbox'])
    // Its own gaps: no change.
    expect(moveBarItem(items, 'laptop', 2)).toEqual(items)
    expect(moveBarItem(items, 'laptop', 3)).toEqual(items)
    expect(moveBarItem(items, 'nope', 0)).toEqual(items)
  })

  it('hides and shows an item', () => {
    expect(setBarItemShown([], '', false)).toEqual([''])
    expect(setBarItemShown([''], '', false)).toEqual([''])
    expect(setBarItemShown(['', 'laptop'], '', true)).toEqual(['laptop'])
  })

  it('reads what the device saved, whatever it holds', () => {
    expect(readBarList('["*","","laptop","laptop",3]')).toEqual(['*', '', 'laptop'])
    expect(readBarList('{"a":1}')).toEqual([])
    expect(readBarList('not json')).toEqual([])
    expect(readBarList(null)).toEqual([])
    expect(readBarPick('""')).toBe('')
    expect(readBarPick('"laptop"')).toBe('laptop')
    expect(readBarPick('null')).toBeNull()
    expect(readBarPick('3')).toBeNull()
    expect(readBarPick('oops')).toBeNull()
    expect(readBarPick(null)).toBeNull()
  })
})

describe('saved machine groups', () => {
  const groups = [{ id: '*group:home', name: 'Home', machines: ['laptop', ''] }]
  it('inserts groups after All and preserves custom positions', () => {
    expect(groupedBarItems([], machines, groups)).toEqual([BAR_ALL, '*group:home', ...machines])
    expect(groupedBarItems(['laptop', BAR_ALL, ''], machines, groups)).toEqual(['laptop', BAR_ALL, '*group:home', '', 'devbox'])
    expect(groupedBarItems(['*group:home', 'laptop', BAR_ALL], machines, groups)).toEqual(['*group:home', 'laptop', BAR_ALL, '', 'devbox'])
    expect(groupedBarItems(['*group:old'], machines, [])).toEqual([BAR_ALL, ...machines])
  })
  it('selects the ordered members, including the local key and empty groups', () => {
    expect(barMachineSelection('*group:home', groups)).toEqual(['laptop', ''])
    expect(barMachineSelection(BAR_ALL, groups)).toBeNull()
    expect(barMachineSelection('', groups)).toEqual([''])
    expect(barMachineSelection('*group:empty', [{ id: '*group:empty', name: 'Empty', machines: [] }])).toEqual([])
  })
  it('tolerates corrupt storage, duplicate groups and duplicate members', () => {
    expect(readMachineGroups('invalid')).toEqual([])
    expect(readMachineGroups('{}')).toEqual([])
    expect(readMachineGroups(JSON.stringify([null, { id: 'laptop', name: 'Bad', machines: [] }, ...groups, ...groups]))).toEqual(groups)
    expect(readMachineGroups(JSON.stringify([{ id: '*group:x', name: ' X ', machines: ['', '', 4, '*'] }]))).toEqual([{ id: '*group:x', name: 'X', machines: [''] }])
    // Project groups (the project tabs) list `projects`.
    expect(readProjectGroups(JSON.stringify([{ id: '*group:p', name: 'Apps', projects: ['ABC', 'ABC', 'TV'] }, { id: '*group:m', name: 'M', machines: [] }]))).toEqual([{ id: '*group:p', name: 'Apps', projects: ['ABC', 'TV'] }])
  })
})

describe('machine bar style', () => {
  it('defaults to Auto, keeps an explicit Tabs or Picker', () => {
    expect([null, '', 'bogus', 'auto', 'tabs', 'picker'].map(readBarStyle)).toEqual(['auto', 'auto', 'auto', 'auto', 'tabs', 'picker'])
  })

  it('Auto: tabs while they fit, the picker past the limit, back only with room to spare', () => {
    // Tabs showing: they stay up to the exact width, overflow switches to the picker.
    expect(tabsFit(true, 300, 300)).toBe(true)
    expect(tabsFit(true, 301, 300)).toBe(false)
    // Picker showing: a width right at the limit keeps the picker (no flip back and forth).
    expect(tabsFit(false, 300, 300)).toBe(false)
    expect(tabsFit(false, 290, 300)).toBe(false)
    expect(tabsFit(false, 284, 300)).toBe(true)
    // Not laid out: keep what shows.
    expect(tabsFit(false, 100, 0)).toBe(false)
    expect(tabsFit(true, 0, 300)).toBe(true)
  })
})

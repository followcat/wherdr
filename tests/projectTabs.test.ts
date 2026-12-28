import { describe, expect, it } from 'vitest'
import { BAR_ALL, barMachineSelection, barPick, type MachineGroup } from '../app/utils/machineBar'
import { barShownMachines, countsTotal, focusSplit, projectFocusKeys, projectPickGone, projectOnTab, projectsMatching, projectTabMachines, projectTabsOnTab, tabCounts, tabHolds } from '../app/utils/projectTabs'
import { readProjectTabs } from '../shared/settings'

const groups: MachineGroup[] = [
  { id: '*group:personal', name: 'Personal', machines: ['', 'laptop'] },
  { id: '*group:work', name: 'Work', machines: ['devbox'] },
]
const home = { machines: [''] }
const mix = { machines: ['', 'devbox'] } // home in Personal, an allowed machine in Work
const loose = { machines: ['spare'] } // in no group
const on = (p: { machines: string[], paused?: string[], busy?: string[] }, pick: string, override?: string, gs = groups) =>
  projectOnTab(projectTabMachines(p, override, gs), barMachineSelection(pick, gs))

describe('project tabs', () => {
  it('automatic: shown on the tabs holding one of its machines, and on All', () => {
    expect(on(home, '*group:personal')).toBe(true)
    expect(on(home, '*group:work')).toBe(false)
    expect(on(home, BAR_ALL)).toBe(true)
  })

  it('multi-group: shown on each group holding one of its machines', () => {
    expect(on(mix, '*group:personal')).toBe(true)
    expect(on(mix, '*group:work')).toBe(true)
  })

  it('override group: shown on that group only, whatever its machines', () => {
    expect(on(mix, '*group:work', '*group:work')).toBe(true)
    expect(on(mix, '*group:personal', '*group:work')).toBe(false)
    expect(on(home, '*group:work', '*group:work')).toBe(true)
  })

  it('All tabs: shown on every tab', () => {
    expect(projectTabMachines(home, BAR_ALL, groups)).toBeNull()
    expect(on(loose, '*group:work', BAR_ALL)).toBe(true)
    expect(on(loose, 'laptop', BAR_ALL)).toBe(true)
  })

  it('automatic: a machine paused for the project counts only while one of its tasks runs there', () => {
    const paused = { machines: ['', 'devbox'], paused: ['devbox'] }
    expect(projectTabMachines(paused, undefined, groups)).toEqual([''])
    expect(on(paused, '*group:work')).toBe(false)
    expect(on({ ...paused, busy: ['devbox'] }, '*group:work')).toBe(true)
    expect(on(paused, '*group:work', '*group:work')).toBe(true) // a group picked still holds it
  })

  it('deleted group: back to automatic', () => {
    expect(projectTabMachines(home, '*group:gone', groups)).toEqual([''])
    expect(on(home, '*group:personal', '*group:gone')).toBe(true)
  })

  it('no group: shown on All and on its own machines\' tabs only', () => {
    expect(on(loose, BAR_ALL)).toBe(true)
    expect(on(loose, 'spare')).toBe(true)
    expect(on(loose, '*group:personal')).toBe(false)
    expect(on(home, '', undefined, [])).toBe(true)
    expect(on(home, 'laptop', undefined, [])).toBe(false)
  })

  it('machine tab: shown when the project may run there', () => {
    expect(on(mix, 'devbox')).toBe(true)
    expect(on(mix, 'laptop')).toBe(false)
    expect(on(mix, 'laptop', '*group:personal')).toBe(true)
  })

  it('reads the setting: group ids and All only', () => {
    expect(readProjectTabs('{"WHR":"*group:work","SITE":"*","BAD":"laptop","N":3}')).toEqual({ WHR: '*group:work', SITE: '*' })
    expect(readProjectTabs('[]')).toEqual({})
    expect(readProjectTabs('nope')).toEqual({})
    expect(readProjectTabs(null)).toEqual({})
  })
})

describe('tab counts', () => {
  // Agent rows by machine, then Alfred (every tab) and two project coordinators.
  const rows = [
    { base: '', group: 'working' as const },
    { base: 'laptop', group: 'blocked' as const },
    { base: 'devbox', group: 'ready' as const },
  ]
  const coordinators = [
    { tabMachines: null, group: 'ready' as const }, // Alfred
    { tabMachines: projectTabMachines(home, undefined, groups), group: 'blocked' as const }, // waiting for the user
    { tabMachines: projectTabMachines(mix, undefined, groups), group: 'working' as const }, // on both groups
  ]
  const tab = (pick: string) => tabCounts(rows, coordinators, barMachineSelection(pick, groups))

  it('counts the rows and coordinators the tab shows, a waiting coordinator in Your turn', () => {
    expect(tab(BAR_ALL)).toEqual({ blocked: 2, working: 2, ready: 2 })
    expect(tab('*group:personal')).toEqual({ blocked: 2, working: 2, ready: 1 })
    expect(tab('*group:work')).toEqual({ blocked: 0, working: 1, ready: 2 })
    expect(tab('laptop')).toEqual({ blocked: 1, working: 0, ready: 1 })
  })

  it('a tab badge is its counters total', () => {
    expect(countsTotal(tab(BAR_ALL))).toBe(6)
    expect(countsTotal(tab('*group:work'))).toBe(3)
  })

  // docs/home.md (States): the counters are the list's rows, plus Alfred and the running coordinators (WHR-912).
  it('counts the rows the list shows: a task\'s agents are one row, an offline machine keeps only its task agents', () => {
    const listed = [
      { base: 'laptop', group: 'working' as const, task: 'API-12', urgency: 2 }, // worker
      { base: 'laptop', group: 'ready' as const, task: 'API-12', urgency: 3 }, // its reviewer, same row
      { base: 'devbox', group: 'working' as const, task: 'API-7', urgency: 2, offline: true }, // keeps its card
      { base: 'devbox', group: 'ready' as const, offline: true }, // no card
    ]
    const alfred = [{ tabMachines: null, group: 'ready' as const }]
    expect(tabCounts(listed, alfred, null)).toEqual({ blocked: 0, working: 2, ready: 1 })
    expect(tabCounts(listed, alfred, ['laptop'])).toEqual({ blocked: 0, working: 1, ready: 1 })
    expect(tabCounts(listed, alfred, ['devbox'])).toEqual({ blocked: 0, working: 1, ready: 1 })
    // A worker and its reviewer on two machines: one row on each machine's tab, one on both.
    const split = [{ ...listed[0]!, base: 'devbox' }, listed[1]!]
    expect(tabCounts(split, [], ['devbox'])).toEqual({ blocked: 0, working: 1, ready: 0 })
    expect(tabCounts(split, [], ['laptop'])).toEqual({ blocked: 0, working: 0, ready: 1 })
    expect(tabCounts(split, [], null)).toEqual({ blocked: 0, working: 1, ready: 0 })
  })
})

// Settings › Projects' list (WHR-442): the tab filter's rule, then its search.
describe('projects on a tab, then searched', () => {
  const places = new Map<string, string[] | null>([['HOME', ['']], ['WORK', ['devbox']], ['ALF', null]])
  const holds = (key: string, pick: string) => tabHolds(places.get(key), barMachineSelection(pick, groups))
  it('All holds every project; a tab holds those on its machines, one on every tab, and one not loaded yet', () => {
    expect(['HOME', 'WORK', 'ALF', 'NEW'].map(k => holds(k, BAR_ALL))).toEqual([true, true, true, true])
    expect(['HOME', 'WORK', 'ALF', 'NEW'].map(k => holds(k, '*group:work'))).toEqual([false, true, true, true])
    expect(['HOME', 'WORK', 'ALF', 'NEW'].map(k => holds(k, 'laptop'))).toEqual([false, false, true, true])
  })
  const projects = [
    { key: 'WEB', name: 'Website', path: '~/src/site' },
    { key: 'API', label: 'SRV', aliases: ['OLD'], name: 'Backend', path: '~/src/api' },
  ]
  const found = (q: string) => projectsMatching(projects, q).map(p => p.key)
  it('searches by name, key (shown, fixed or former) and path, any case; empty finds all', () => {
    expect(found('webs')).toEqual(['WEB'])
    expect(found('srv')).toEqual(['API'])
    expect(found('api')).toEqual(['API'])
    expect(found('old')).toEqual(['API'])
    expect(found('SRC/SITE')).toEqual(['WEB'])
    expect(found('  ')).toEqual(['WEB', 'API'])
    expect(found('nothing')).toEqual([])
  })
})

describe('project tabs on a machine tab', () => {
  // home on '', devbox on Work's machine, spare on a machine with no tab, pinned on every tab.
  const places = new Map<string, string[] | null>([['HOME', ['']], ['DEV', ['devbox']], ['SPARE', ['spare']], ['PIN', null]])
  const pgroups = [{ id: '*group:a', projects: ['HOME', 'SPARE'] }, { id: '*group:b', projects: ['SPARE'] }]
  const items = [BAR_ALL, 'HOME', 'DEV', 'SPARE', 'PIN', '*group:a', '*group:b']
  const shownMachines = barShownMachines([BAR_ALL, '*group:personal', 'devbox'], groups)
  const row = (selection: string[] | null) => projectTabsOnTab(items, pgroups, p => tabHolds(places.get(p), selection ?? shownMachines))

  it('All lists the projects with a machine on the machine tabs; a tab or group only its own', () => {
    expect(shownMachines).toEqual(['', 'laptop', 'devbox'])
    expect(row(null)).toEqual([BAR_ALL, 'HOME', 'DEV', 'PIN', '*group:a'])
    expect(row(barMachineSelection('devbox', groups))).toEqual([BAR_ALL, 'DEV', 'PIN'])
    expect(row(barMachineSelection('*group:personal', groups))).toEqual([BAR_ALL, 'HOME', 'PIN', '*group:a'])
    // Every machine unchecked: only a project pinned to every tab; the row off: every machine.
    expect(projectTabsOnTab(items, pgroups, p => tabHolds(places.get(p), barShownMachines([BAR_ALL], groups)))).toEqual([BAR_ALL, 'PIN'])
    expect(barShownMachines([], groups)).toBeNull()
  })

  it('a pick the machine tab no longer shows falls back to All', () => {
    expect(barPick('HOME', row(barMachineSelection('devbox', groups)))).toBe(BAR_ALL)
    expect(barPick('DEV', row(barMachineSelection('devbox', groups)))).toBe('DEV')
    // Kept as All, also when the row hides (a single project left on the tab).
    expect(projectPickGone('HOME', row(barMachineSelection('devbox', groups)))).toBe(true)
    expect(projectPickGone('HOME', [BAR_ALL, 'HOME'])).toBe(false)
    expect(projectPickGone(BAR_ALL, [])).toBe(false)
  })
})

describe('Tasks to review under the project tabs (focusSplit)', () => {
  const tasks = [{ id: 'WEB-1', p: 'WEB' }, { id: 'API-2', p: 'API' }, { id: 'DOC-3', p: 'DOC' }, { id: 'WEB-4', p: 'WEB' }, { id: 'API-5', p: 'API' }]
  const gs = [{ id: '*pgroup:apps', projects: ['WEB', 'API'] }]
  const coords = [{ project: 'WEB' }, { project: 'API' }, { project: 'DOC' }]
  const ids = (xs: { id: string }[]) => xs.map(x => x.id)
  const inFocus = (focus: Set<string> | null) => focus && ((x: { p: string }) => focus.has(x.p))
  const split = (pick: string | null) => focusSplit(tasks, inFocus(projectFocusKeys(pick, gs, coords)), x => x.p)

  it('a project tab: its tasks, the others grouped by project after them', () => {
    const r = split('WEB')
    expect(ids(r.focused)).toEqual(['WEB-1', 'WEB-4'])
    expect(ids(r.others)).toEqual(['API-2', 'API-5', 'DOC-3'])
  })
  it('a group tab: the tasks of its projects', () => {
    const r = split('*pgroup:apps')
    expect(ids(r.focused)).toEqual(['WEB-1', 'API-2', 'WEB-4', 'API-5'])
    expect(r.others.length).toBe(1)
  })
  it('All: every task, no others', () => {
    expect(ids(split(BAR_ALL).focused)).toEqual(ids(tasks))
    expect(split(null).others).toEqual([])
  })
  it('a project shown under another key (renamed) is in focus', () => {
    const r = focusSplit([{ id: 'SITE-9', p: 'SITE' }], inFocus(projectFocusKeys('WEB', gs, [{ project: 'WEB', label: 'SITE' }])), x => x.p)
    expect(r.others).toEqual([])
  })
})

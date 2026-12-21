// WHR-295: the notes whiteboard: its store (add, edit, remove, scope, links
// inside the notes folder, no path out of it) and a coordinator's default scope.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_BODY, contentLines, machineScope, noteBody, noteLinks, noteMarkdown, noteTabs, notesShown, parseNotes, projectNoteTabs, projectScope, resolveScope, projectScopes, NOTES_FOLLOW, type Note } from '../shared/notes'
import { parseAlfredCommand } from '../shared/pm/alfredCli'
import { parseCommand } from '../shared/pm/coordinator'
import { notesStore, runNotes } from '../server/utils/notesStore'

const groups = [{ id: '*group:work', name: 'Work', machines: ['mac'] }, { id: '*group:home', name: 'Home', machines: ['', 'pi'] }]
const project = { key: 'WD', machine: '', machines: ['pi'] }
const tabs = noteTabs(['*', ...groups.map(g => g.id)], groups, k => k)
const projectGroups = [{ id: '*group:clients', name: 'Clients', projects: ['AC', 'WD'] }]
const projects = [{ key: 'WD' }, { key: 'AC', label: 'ACME' }]
const withWork = [...projects, { key: 'WORK' }] // WORK: also a machine tab's name (Work)
let dir: string, settingsFile: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-'))
  settingsFile = path.join(dir, 'settings.json')
  await fs.writeFile(settingsFile, JSON.stringify({ v: 1, settings: { machineGroups: JSON.stringify(groups), projectGroups: JSON.stringify(projectGroups) } }))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const run = (argv: string[], input?: string, who: Parameters<typeof runNotes>[3] = { by: 'Alfred' }, ps = projects) => {
  const cmd = parseAlfredCommand(['notes', ...argv])
  if ('error' in cmd || cmd.name !== 'notes') throw new Error('error' in cmd ? cmd.error : cmd.name)
  return runNotes(notesStore(path.join(dir, 'notes')), cmd.notes, input, who, settingsFile, [], ps) as Promise<Record<string, any>>
}

describe('notes store', () => {
  it('adds, edits and removes a note, logs who did it, and keeps its file readable', async () => {
    const { added } = await run(['add', 'Look at the plan', '--scope', 'home'], '- [ ] Read the **[Plan](plans/x.md)**\n')
    expect(added).toMatchObject({ id: 'look-at-the-plan', scope: 'Home', body: '- [ ] Read the **[Plan](plans/x.md)**' })
    expect((await run(['add', 'Look at the plan'], 'again')).added.id).toBe('look-at-the-plan-2')
    await run(['file', 'put', 'plans/x.md'], '# Plan\n')
    expect((await run(['edit', 'look-at-the-plan', '--title', 'Plan for X', '--scope', 'all'], '')).edited).toMatchObject({ title: 'Plan for X', scope: 'all', body: added.body })
    expect(await run(['list'])).toMatchObject({ notes: [{ id: 'look-at-the-plan', title: 'Plan for X' }, { id: 'look-at-the-plan-2' }], files: ['plans/x.md'] })
    expect((await run(['show', 'plans/x.md'])).text).toBe('# Plan\n')
    await run(['remove', 'look-at-the-plan'])
    expect((await run(['list'])).notes.map((n: { id: string }) => n.id)).toEqual(['look-at-the-plan-2'])
    const log = (await fs.readFile(path.join(dir, 'notes/.log.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l))
    expect(log.map(l => `${l.by} ${l.action} ${l.what}`)).toEqual(['Alfred add look-at-the-plan', 'Alfred add look-at-the-plan-2', 'Alfred file put plans/x.md', 'Alfred edit look-at-the-plan', 'Alfred remove look-at-the-plan'])
  })

  it('edit --if-updated: refused once the note changed since; a failed write leaves no temp file', async () => {
    const { added } = await run(['add', 'Plan'], 'one')
    expect((await run(['edit', 'plan', '--if-updated', added.updated], 'two')).edited.body).toBe('two')
    await expect(run(['edit', 'plan', '--if-updated', added.updated], 'three')).rejects.toMatchObject({ code: 'conflict' })
    expect(parseNotes(['edit', 'plan'], { 'if-updated': 'yesterday' })).toHaveProperty('error')
    await fs.mkdir(path.join(dir, 'notes/plans/x.md'), { recursive: true })
    await expect(run(['file', 'put', 'plans/x.md'], '# Plan\n')).rejects.toThrow()
    expect(await fs.readdir(path.join(dir, 'notes/plans'))).toEqual(['x.md'])
  })

  it('an unreadable settings file: refused, never scoped on the defaults', async () => {
    await fs.writeFile(settingsFile, '{ not json')
    await expect(run(['add', 'Plan', '--scope', 'home'], 'one')).rejects.toMatchObject({ code: 'settings_damaged' })
  })

  it('keeps notes short and says which links lead nowhere yet', async () => {
    await expect(run(['add', 'Long'], Array(13).fill('- line').join('\n'))).rejects.toThrow(/linked file/)
    expect(await run(['add', 'Links'], '[a](other.md) [b](plans/y.md) [c](#/board?task=WD-1) [d](https://example.com)')).toMatchObject({ missing: ['other.md', 'plans/y.md'] })
  })

  it('never reaches outside the notes folder', async () => {
    for (const p of ['../x.md', 'plans/../../x.md', '/etc/x.md', 'x.md', 'plans/.log.md', 'plans/x.txt']) expect(parseNotes(['file', 'put', p], {})).toHaveProperty('error')
    expect(noteLinks('[x](../secret.md)')).toHaveProperty('error')
    expect(noteLinks('[x](plans/../../secret.md)')).toHaveProperty('error')
    await expect(run(['add', 'Bad'], '[x](../../settings.json)')).rejects.toThrow(/never \.\./)
    await expect(run(['show', '../settings.json'])).rejects.toThrow(/No file/)
  })
})

describe('note body', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => `- item ${i + 1}`)
  it('counts only content lines: blank lines, separators and headings do not count', () => {
    expect(contentLines(['# Title', '', '---', '***', '#### Small', 'text', '- [ ] box', '##### deep'])).toBe(3)
    const shaped = ['# Plan', ...items(4), '', '---', '## Next', ...items(4), '---', '### Later', ...items(4)]
    expect(noteBody(shaped.join('\n'))).toBe(shaped.join('\n'))
    expect(noteBody([...shaped, 'one more'].join('\n'))).toMatchObject({ error: expect.stringContaining('12 content lines') })
    expect(noteBody('x'.repeat(MAX_BODY + 1))).toMatchObject({ error: expect.any(String) })
  })
  it('sets a separator apart so it never turns the line above into a heading, outside code', () => {
    expect(noteMarkdown('a\n---\nb')).toBe('a\n\n---\n\nb')
    expect(noteMarkdown('```\n---\n```')).toBe('```\n---\n```')
  })
})

describe('notes scope rules', () => {
  it('lets a coordinator list, edit, move and remove any note, adding to its own project by default', async () => {
    expect(projectScopes(project, undefined, groups, tabs)).toEqual(['*group:home'])
    expect(projectScopes(project, '*', groups, tabs)).toEqual(['all', '*group:work', '*group:home'])
    expect(projectScopes(project, '*group:work', groups, tabs)).toEqual(['*group:work'])
    expect(projectScopes(project, undefined, [], [])).toEqual(['all'])
    const wd = { by: 'coordinator WD', project }
    expect((await run(['add', 'Mine'], 'x', wd)).added.scope).toBe('WD')
    await run(['add', 'Alfred\'s', '--scope', 'work'], 'x')
    expect((await run(['list'], undefined, wd)).notes.map((n: { id: string }) => n.id).sort()).toEqual(['alfred-s', 'mine'])
    expect((await run(['edit', 'alfred-s', '--title', 'Moved', '--scope', 'all'], 'y', wd)).edited).toMatchObject({ title: 'Moved', scope: 'all', body: 'y' })
    expect((await run(['add', 'Theirs', '--scope', 'Work'], 'x', wd)).added.scope).toBe('Work')
    expect(await run(['remove', 'alfred-s'], undefined, wd)).toEqual({ removed: 'alfred-s' })
    const log = (await fs.readFile(path.join(dir, 'notes/.log.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l))
    expect(log.map(l => `${l.by} ${l.action} ${l.what}`)).toEqual(['coordinator WD add mine', 'Alfred add alfred-s', 'coordinator WD edit alfred-s', 'coordinator WD add theirs', 'coordinator WD remove alfred-s'])
  })

  it('takes a project or a project group as a scope, and Follow tab follows both rows', async () => {
    const ptabs = projectNoteTabs(['*group:clients', 'WD', 'AC', 'WORK'], projectGroups, k => withWork.find(p => p.key === k)?.label ?? k)
    expect(ptabs.map(t => t.name)).toEqual(['Clients', 'WD', 'ACME', 'WORK'])
    expect(resolveScope('acme', tabs, ptabs)).toBe(projectScope('AC'))
    expect(resolveScope('AC', tabs, ptabs)).toBe(projectScope('AC')) // its fixed key too
    expect(resolveScope('clients', tabs, ptabs)).toBe(projectScope('*group:clients'))
    expect(resolveScope('Home', tabs, ptabs)).toBe('*group:home')
    // Work is a machine tab and WORK a project: refused, with the way to say which
    expect(resolveScope('work', tabs, ptabs)).toEqual({ error: 'work is both a machine tab and a project: --scope tab:work or --scope project:work' })
    expect(resolveScope('tab:work', tabs, ptabs)).toBe('*group:work')
    expect(resolveScope('project:Work', tabs, ptabs)).toBe(projectScope('WORK'))
    expect(resolveScope('project:Home', tabs, ptabs)).toMatchObject({ error: expect.stringContaining('Unknown scope') })

    const n = (id: string, scope: string): Note => ({ id, title: id, scope, body: '', created: '', updated: '' })
    const list = [n('every', 'all'), n('wd', projectScope('WD')), n('ac', projectScope('AC')), n('clients', projectScope('*group:clients')), n('other', projectScope('WORK')), n('home', '*group:home'), n('work', '*group:work')]
    const ids = (filter: string, tab: string | null, project: string | null) => notesShown(list, filter, { tab, project }, groups, projectGroups).map(x => x.id)
    // a project: its notes and its groups'; with a machine tab picked, that tab's too
    expect(ids(NOTES_FOLLOW, null, projectScope('WD'))).toEqual(['every', 'wd', 'clients'])
    expect(ids(NOTES_FOLLOW, '*group:home', projectScope('WD'))).toEqual(['every', 'wd', 'clients', 'home'])
    // a group's tab: the group's and its projects'
    expect(ids(NOTES_FOLLOW, null, projectScope('*group:clients'))).toEqual(['every', 'wd', 'ac', 'clients'])
    // the project tab on All: as before
    expect(ids(NOTES_FOLLOW, '*group:home', null)).toEqual(['every', 'home'])
    expect(ids(projectScope('WORK'), '*group:home', projectScope('WD'))).toEqual(['every', 'other'])

    // the CLI: a key, a group, or tab:/project: when a name is both
    expect((await run(['add', 'For ACME', '--scope', 'acme'], 'x')).added.scope).toBe('ACME')
    expect((await run(['add', 'For clients', '--scope', 'Clients'], 'x')).added.scope).toBe('Clients')
    await expect(run(['add', 'Which', '--scope', 'Work'], 'x', undefined, withWork)).rejects.toThrow('--scope tab:Work or --scope project:Work')
    expect((await run(['edit', 'for-acme', '--scope', 'project:work'], '', undefined, withWork)).edited.scope).toBe('WORK')
  })

  it('takes a machine shown as its own tab as a scope, and shows its notes on that tab and on its group', async () => {
    const all = noteTabs(['*', '*group:work', 'laptop'], groups, k => (k === 'laptop' ? 'Laptop' : k))
    expect(all.map(t => t.name)).toEqual(['Work', 'Laptop'])
    expect(resolveScope('laptop', all)).toBe(machineScope('laptop'))
    expect(resolveScope('Nope', all)).toEqual({ error: 'Unknown scope Nope: all, a project or project group (none yet), or a machine tab (Work, Laptop)' })
    expect(projectScopes({ machine: 'laptop' }, undefined, groups, all)).toEqual([machineScope('laptop')])
    const n = (id: string, scope: string): Note => ({ id, title: id, scope, body: '', created: '', updated: '' })
    const list = [n('every', 'all'), n('lap', machineScope('laptop')), n('work', '*group:work'), n('home', '*group:home')]
    const ids = (filter: string, tab: string | null, g = groups) => notesShown(list, filter, { tab, project: null }, g).map(x => x.id)
    expect(ids(NOTES_FOLLOW, machineScope('laptop'))).toEqual(['every', 'lap'])
    expect(ids(machineScope('laptop'), null)).toEqual(['every', 'lap'])
    expect(ids(NOTES_FOLLOW, '*group:work')).toEqual(['every', 'work'])
    // the laptop joins the Work group: its note shows there too
    expect(ids(NOTES_FOLLOW, '*group:work', [{ ...groups[0]!, machines: ['mac', 'laptop'] }, groups[1]!])).toEqual(['every', 'lap', 'work'])
    expect(ids(NOTES_FOLLOW, null)).toEqual(['every', 'lap', 'work', 'home'])
    await fs.writeFile(settingsFile, JSON.stringify({ v: 1, settings: { machineGroups: JSON.stringify(groups), machineBarHidden: JSON.stringify(['pi', 'mac', '']) } }))
    const cmd = parseAlfredCommand(['notes', 'add', 'Charge it', '--scope', 'Laptop'])
    if ('error' in cmd || cmd.name !== 'notes') throw new Error('not a notes command')
    const machines = ['', 'mac', 'pi', 'laptop'].map(key => ({ key, label: key === 'laptop' ? 'Laptop' : key, local: !key, status: 'online' as const, error: null }))
    expect(await runNotes(notesStore(path.join(dir, 'notes')), cmd.notes, 'x', { by: 'Alfred' }, settingsFile, machines)).toMatchObject({ added: { scope: 'Laptop' } })
    // the laptop joins Work and its tab is taken off the bar: its note stays readable and writable
    await fs.writeFile(settingsFile, JSON.stringify({ v: 1, settings: { machineGroups: JSON.stringify([{ ...groups[0]!, machines: ['mac', 'laptop'] }, groups[1]!]), machineBarHidden: JSON.stringify(['laptop']) } }))
    const again = async (argv: string[], who: Parameters<typeof runNotes>[3]) => {
      const c = parseAlfredCommand(['notes', ...argv])
      if ('error' in c || c.name !== 'notes') throw new Error('not a notes command')
      return runNotes(notesStore(path.join(dir, 'notes')), c.notes, '', who, settingsFile, machines) as Promise<Record<string, any>>
    }
    expect((await again(['list'], { by: 'Alfred' })).notes).toMatchObject([{ id: 'charge-it', scope: 'Laptop' }])
    expect((await again(['list'], { by: 'coordinator L', project: { key: 'L', machine: 'mac' } })).notes.map((x: { id: string }) => x.id)).toEqual(['charge-it'])
    expect(await again(['remove', 'charge-it'], { by: 'Alfred' })).toEqual({ removed: 'charge-it' })
  })

  it('parses the same notes words under wherdr pm', () => {
    expect(parseCommand(['notes', 'edit', 'a-note', '--title', 'New'])).toEqual({ name: 'notes', notes: { verb: 'edit', id: 'a-note', title: 'New' } })
    expect(parseCommand(['notes', 'remove', 'a', '--scope', 'all'])).toHaveProperty('error')
  })
})

describe('notes under load and linked files', () => {
  it('keeps both notes when two agents add the same title at once', async () => {
    const store = notesStore(path.join(dir, 'notes'))
    const r = await Promise.allSettled([1, 2, 3].map(i => store.add({ title: 'Same', scope: 'all', body: `body ${i}` }, 'Alfred')))
    expect(r.map(x => x.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled'])
    expect((await store.list()).map(n => n.body).sort()).toEqual(['body 1', 'body 2', 'body 3'])
  })

  it('lets a coordinator change a linked file another project\'s note links to', async () => {
    const wd = { by: 'coordinator WD', project }
    await run(['add', 'Work plan', '--scope', 'work'], '[Plan](plans/work.md)')
    await run(['file', 'put', 'plans/work.md'], '# Work\n')
    await run(['file', 'put', 'plans/work.md'], '# New\n', wd)
    expect((await run(['show', 'plans/work.md'])).text).toBe('# New\n')
    expect(await run(['file', 'remove', 'plans/work.md'], undefined, wd)).toEqual({ removed: 'plans/work.md' })
  })
})

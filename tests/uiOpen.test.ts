import { describe, expect, it } from 'vitest'
import { EXISTS_SCRIPT } from '../server/utils/files'
import { localMachine, type Machine } from '../server/utils/machines'
import { findTaskFiles, taskFileElsewhere } from '../server/utils/taskFiles'
import { openUi, showUi, type UiOpenDeps } from '../server/utils/uiOpen'
import { parseAlfredCommand } from '../shared/pm/alfredCli'
import { parseCommand } from '../shared/pm/coordinator'
import { parseOpenLine, uiPlaceLabel, usedAt, type UiDevice } from '../shared/uiOpen'
import type { Pane } from '../shared/types'
import type { Task } from '../shared/pm/run'
import { folderPath, parseShowLine, taskFilePath } from '../shared/uiShow'

// Alfred (_main) runs in pane p1, the WEB coordinator in p2.
// WEB was renamed: it shows WB and was once WW.
// Each app: the conversation it shows, its kind, minutes since last used.
type App = string | null | { pane: string, device: UiDevice, ago: number }
function setup(viewing: App[]) {
  const now = Date.now()
  const got = viewing.map(v => typeof v === 'object' && v
    ? { pane: v.pane, device: v.device, activeAt: now - v.ago * 60_000, msgs: [] as string[] }
    : { pane: v, device: undefined, activeAt: now, msgs: [] as string[] })
  const terminals: Record<string, string> = { _main: 't-alfred', WEB: 't-web' }
  const deps: UiOpenDeps = {
    store: {
      project: async (k: string) => (k === 'WEB' ? { key: 'WEB', label: 'WB', aliases: ['WW'] } : undefined),
      coordinator: async (k: string) => (terminals[k] ? { project: k, tokenHash: '', terminal: terminals[k] } : null),
    } as unknown as UiOpenDeps['store'],
    panes: () => [{ id: 'p1', coreAddress: 't-alfred' }, { id: 'p2', coreAddress: 't-web' }] as Pane[],
    clients: () => got.map(g => ({ pane: g.pane, device: g.device, activeAt: g.activeAt, send: (d: string) => g.msgs.push(d) })),
  }
  return { deps, got }
}
const web = { scope: 'WEB', main: false, by: 'WEB coordinator' }
// A machine with these files only, its shell answering the existence checks.
const machine = (key: string, home: string, files: string[]): Machine => ({
  ...localMachine, key, label: key || 'host', local: !key, home,
  exec: async (script: string, args: string[]) => {
    const pairs = script === EXISTS_SCRIPT ? args.slice(1) : args
    const out = Array.from({ length: pairs.length / 2 }, (_, i) => script === EXISTS_SCRIPT && files.includes(`/${pairs[2 * i + 1]}`) ? '1' : '0')
    return { code: 0, stdout: Buffer.from(out.join('\n')), stderr: '' }
  },
})

describe('ui open', () => {
  it('goes to the device the user is on: a card on the phone, the side panel on a computer', async () => {
    const link = '#/settings?section=projects&project=WEB&tab=guards'
    // Phone used a minute ago, a computer left on the same conversation, another conversation.
    const phone = setup([{ pane: 'p2', device: 'phone', ago: 1 }, { pane: 'p2', device: 'computer', ago: 40 }, { pane: 'p1', device: 'computer', ago: 0 }])
    await expect(openUi(phone.deps, { ...web, raw: link, turn: 'user' })).resolves.toMatchObject({ opened: link, 'opened on': 'phone' })
    expect(phone.got.map(g => g.msgs.length)).toEqual([1, 0, 0])
    expect(JSON.parse(phone.got[0]!.msgs[0]!)).toEqual({ type: 'ui-open', pane: 'p2', link, by: 'WEB coordinator', show: 'card' })
    // The other way round.
    const desk = setup([{ pane: 'p2', device: 'phone', ago: 30 }, { pane: 'p2', device: 'computer', ago: 2 }])
    const out = await openUi(desk.deps, { ...web, raw: link, turn: 'user' })
    expect(out).toMatchObject({ 'opened on': 'computer' })
    expect(out.note).toContain(`\`\`\`wherdr\nopen ${link}\n\`\`\``)
    expect(desk.got.map(g => g.msgs.length)).toEqual([0, 1])
    expect(JSON.parse(desk.got[1]!.msgs[0]!)).toMatchObject({ show: 'panel' })
    // Not in use for a while: the coordinator gives the link instead.
    const idle = setup([{ pane: 'p2', device: 'phone', ago: 60 }])
    await expect(openUi(idle.deps, { ...web, raw: link, turn: 'user' })).rejects.toThrow(/No open wherdr is in use/)
    expect(idle.got[0]!.msgs).toEqual([])
  })

  it('dates the last use from the last input, not from the heartbeat', () => {
    // A focused computer left alone 90 s ago still heartbeats: its time stays 90 s back,
    // behind the phone the user wrote from 5 s ago.
    expect(usedAt({ visible: true, idle: 90_000 }, 1_000_000)).toBe(910_000)
    expect(usedAt({ visible: true, idle: 5_000 }, 1_000_000)).toBe(995_000)
    expect(usedAt({ visible: false, idle: 0 }, 1_000_000)).toBeNull()
    expect(usedAt({ visible: true }, 1_000_000)).toBeNull()
  })

  it('is refused in a wake turn or with no known turn', async () => {
    const { deps, got } = setup(['p1'])
    for (const turn of ['wake', 'none'] as const)
      await expect(openUi(deps, { scope: '_main', main: true, by: 'Alfred', raw: '#/settings?section=phone', turn })).rejects.toThrow(/turn that comes from the user/)
    expect(got[0]!.msgs).toEqual([])
  })

  it('keeps a coordinator to its project\'s places and the global settings', async () => {
    const { deps } = setup(['p2'])
    for (const raw of ['#/settings?section=projects&project=APP', '#/board?task=APP-3', '#/board?project=APP', '#/decisions', '#/'])
      await expect(openUi(deps, { ...web, raw, turn: 'user' })).rejects.toThrow(/project WB's places/)
    // Its shown key and former keys name it too.
    for (const raw of ['#/board?task=WEB-3', '#/board?task=WB-9', '#/board?task=ww-2', '#/board?project=web', '#/board?project=WB', '#/settings?section=projects&project=WB', '#/settings?section=phone'])
      await expect(openUi(deps, { ...web, raw, turn: 'user' })).resolves.toMatchObject({ 'opened on': 'phone' })
    // Alfred opens any place.
    const alfred = setup(['p1'])
    await expect(openUi(alfred.deps, { scope: '_main', main: true, by: 'Alfred', raw: '#/decisions', turn: 'user' })).resolves.toMatchObject({ 'opened on': 'phone' })
  })

  it('is refused when no open app shows the conversation, or for a non-app link', async () => {
    const { deps } = setup(['p1', null])
    await expect(openUi(deps, { ...web, raw: '#/settings?section=phone', turn: 'user' })).rejects.toThrow(/No open wherdr is in use/)
    await expect(openUi(deps, { ...web, raw: 'https://example.com', turn: 'user' })).rejects.toThrow(/Not an in-app link/)
  })

  it('parses in both CLIs and names the place', () => {
    expect(parseAlfredCommand(['ui', 'open', '#/settings?section=phone'])).toEqual({ name: 'ui open', link: '#/settings?section=phone' })
    expect(parseCommand(['ui', 'open', '/board?task=WEB-3'])).toEqual({ name: 'ui open', link: '/board?task=WEB-3' })
    expect(uiPlaceLabel('#/settings?section=conversation&tab=read-aloud')).toBe('Settings › Conversation › Read aloud')
    expect(uiPlaceLabel('#/settings?section=projects&project=WEB&tab=guards')).toBe('Settings › Projects › WEB › Guards')
    // The card kept in the reply: `open <link>`, quoted or not.
    expect(parseOpenLine('open \'#/board?project=WEB\'')).toBe('#/board?project=WEB')
    expect(parseOpenLine('open https://example.com')).toBeNull()
  })

  it('points at one setting: --target in both CLIs, refused in a wake or for a target it does not hold', async () => {
    const link = '#/settings?section=terminal&target=terminal.key-order'
    expect(parseAlfredCommand(['ui', 'open', '--target', 'terminal.key-order'])).toEqual({ name: 'ui open', link })
    expect(parseCommand(['ui', 'open', '--target', 'terminal.key-order'])).toEqual({ name: 'ui open', link })
    expect(parseCommand(['ui', 'open', '--target', 'nope'])).toEqual({ error: expect.stringMatching(/Unknown target nope/) })
    expect(parseAlfredCommand(['ui', 'open', '#/', '--target', 'agents.pace'])).toHaveProperty('error')
    expect(parseCommand(['ui', 'targets'])).toEqual({ name: 'ui targets' })
    expect(parseAlfredCommand(['ui', 'targets'])).toEqual({ name: 'ui targets' })
    // A coordinator highlights a global setting; the phone card names it.
    const phone = setup([{ pane: 'p2', device: 'phone', ago: 1 }])
    const out = await openUi(phone.deps, { ...web, raw: link, turn: 'user' })
    expect(out.note).toMatch(/Terminal › Phone key bar highlighted once the user taps the card/)
    await expect(openUi(phone.deps, { ...web, raw: link, turn: 'wake' })).rejects.toThrow(/never in a wake/)
    // Unknown, or held by another section or tab.
    for (const raw of ['#/settings?section=terminal&target=nope', '#/settings?section=phone&target=terminal.key-order', '#/settings?section=conversation&tab=dictation&target=conversation.typewriter', '#/board?target=agents.pace'])
      await expect(openUi(phone.deps, { ...web, raw, turn: 'user' })).rejects.toThrow(/Unknown target/)
    expect(phone.got[0]!.msgs).toHaveLength(1)
    // A part of a project's sheet needs the project; a coordinator only its own.
    const guards = '#/settings?section=projects&tab=guards&project=WEB&target=project.guards'
    expect(parseCommand(['ui', 'open', '--target', 'project.guards', '--project', 'WEB'])).toEqual({ name: 'ui open', link: guards })
    expect(parseAlfredCommand(['ui', 'open', '--target', 'project.guards'])).toEqual({ error: expect.stringContaining('add --project <KEY>') })
    expect(parseAlfredCommand(['ui', 'open', '--target', 'agents.pace', '--project', 'WEB'])).toHaveProperty('error')
    await expect(openUi(phone.deps, { ...web, raw: guards.replace('WEB', 'API'), turn: 'user' })).rejects.toThrow(/Your token opens project/)
  })

  // WHR-196: the same names label a chat's in-app links.
  it('names every kind of place', () => {
    const names = ['#/settings', '#/settings?section=phone', '#/settings?section=pacing', '#/settings?section=projects', '#/settings?section=projects&project=web&tab=nope',
      '#/board', '#/board?project=WEB', '#/board?tag=ui', '#/board?project=WEB&tag=ui', '#/board?task=WEB-3', '#/review', '#/decisions', '#/'].map(uiPlaceLabel)
    expect(names).toEqual(['Settings', 'Settings › Phone', 'Settings › Agents › Pace', 'Settings › Projects', 'Settings › Projects › WEB › General',
      'Board', 'Board › WEB', 'Board › ui', 'Board › WEB › ui', 'Task WEB-3', 'Tasks to review', 'Tasks to review', 'Home'])
  })
})

describe('ui show', () => {
  it('shows a file of the agent\'s folder only, on the device the user is on', async () => {
    const { deps, got } = setup([{ pane: 'p2', device: 'computer', ago: 1 }])
    deps.panes = () => [{ id: 'p2', coreAddress: 't-web', cwd: '/w/web' }] as Pane[]
    const out = await showUi(deps, { ...web, turn: 'user', what: 'file', path: '/w/web/docs/plan.md' })
    expect(JSON.parse(got[0]!.msgs[0]!)).toEqual({ type: 'ui-show', pane: 'p2', what: 'file', arg: 'docs/plan.md', by: 'WEB coordinator' })
    expect(out.note).toContain('```wherdr\nshow file docs/plan.md\n```')
    for (const path of ['../x', '~/.ssh/id', '/etc/hosts', 'a/../../b'])
      await expect(showUi(deps, { ...web, turn: 'user', what: 'file', path })).rejects.toThrow(/your own folder/)
    await expect(showUi(deps, { ...web, turn: 'wake', what: 'file', path: 'a.md' })).rejects.toThrow(/never in a wake/)
  })

  it('shows a file of a task\'s folder the agent may reach, by its absolute path', async () => {
    const { deps, got } = setup([{ pane: 'p2', device: 'computer', ago: 1 }])
    const tasks = '/h/.wherdr/pm/tasks'
    deps.panes = () => [{ id: 'p2', coreAddress: 't-web', cwd: '/h/.wherdr/pm/coordinators/WEB' }] as Pane[]
    deps.machine = async () => machine('', '/h', [`${tasks}/WEB-3/mockups/page.html`])
    // As the coordinator's command checks it: another project's task is refused.
    const taskOf = async (id: string) => { if (!id.startsWith('WEB-')) throw new Error('refused: project OTHER'); return { id, project: 'WEB' } }
    const show = (path: string) => showUi(deps, { ...web, turn: 'user', what: 'file', path, taskOf })
    for (const path of ['WEB-3/mockups/page.html', `${tasks}/WEB-3/mockups/page.html`]) await show(path)
    expect(got[0]!.msgs.map(m => JSON.parse(m).arg)).toEqual([`${tasks}/WEB-3/mockups/page.html`, `${tasks}/WEB-3/mockups/page.html`])
    await expect(show('OTHER-1/report.md')).rejects.toThrow(/project OTHER/)
    for (const path of ['WEB-3/../../x', `${tasks}/WEB-3/../WEB-4/a`, `${tasks}/../coordinators/WEB/memory.md`, '/etc/WEB-3/a'])
      await expect(show(path)).rejects.toThrow(/your project's tasks/)
    expect(taskFilePath('web-3/report.md')).toEqual({ task: 'WEB-3', rel: 'report.md' })
    expect(parseShowLine(`show file ${tasks}/WEB-3/report.md`)).toEqual({ what: 'file', arg: `${tasks}/WEB-3/report.md` })
    expect(parseShowLine(`show file ${tasks}/WEB-3/../../x`)).toBeNull()
  })

  it('reads a task\'s file on the machine the task ran on, and says not_found when it is not there', async () => {
    const { deps, got } = setup([{ pane: 'p2', device: 'computer', ago: 1 }])
    deps.panes = () => [{ id: 'p2', coreAddress: 't-web', cwd: '/h/.wherdr/pm/coordinators/WEB' }] as Pane[]
    const there = '/remote/.wherdr/pm/tasks/WEB-3/report.md'
    const away = machine('machine-a', '/remote', [there])
    deps.machine = async key => key === 'machine-a' ? away : machine('', '/h', [])
    deps.store.projects = async () => [{ key: 'WEB', label: 'WB' }] as never
    const task = { id: 'WEB-3', project: 'WEB', machine: 'machine-a' }
    const show = (path: string) => showUi(deps, { ...web, turn: 'user', what: 'file', path, taskOf: async () => task })
    await expect(show('WEB-3/report.md')).resolves.toMatchObject({ shown: `file ${there}` })
    await expect(show('WEB-3/missing.md')).rejects.toMatchObject({ code: 'not_found', message: 'No file missing.md in WB-3\'s folder on machine-a' })
    expect(got[0]!.msgs).toHaveLength(1)

    // In the chat: the coordinator's own path to it, and the one `ui show` gave.
    const files = { store: { projects: async () => [], task: async () => task } as never, machine: deps.machine }
    const own = { key: '', home: '/h' }
    for (const path of ['/h/.wherdr/pm/tasks/WEB-3/report.md', '~/.wherdr/pm/tasks/WEB-3/report.md', there])
      expect(await taskFileElsewhere(own, path, files)).toEqual({ machine: away, path: there })
    expect(await taskFileElsewhere(own, '/other/.wherdr/pm/tasks/WEB-3/report.md', files)).toBeNull()
    expect(await taskFileElsewhere(away, there, files)).toBeNull()
    const resolved = await findTaskFiles(own, ['/h/.wherdr/pm/tasks/WEB-3/report.md', '/h/.wherdr/pm/tasks/WEB-3/no.md', 'docs/a.md'], { level: 'all', protected: false }, files)
    expect(resolved).toEqual({ rest: ['docs/a.md'], found: { '/h/.wherdr/pm/tasks/WEB-3/report.md': [{ where: 'agent', abs: there }], '/h/.wherdr/pm/tasks/WEB-3/no.md': [] } })
  })

  it('shows a task\'s screenshots once it has some, and approves nothing', async () => {
    const { deps, got } = setup([{ pane: 'p2', device: 'phone', ago: 1 }])
    deps.store.projects = async () => [{ key: 'WEB', label: 'WB' }] as never
    const task = { id: 'WEB-3', project: 'WEB', step: { shots: { work: [{ file: 'a.png', phase: 'after', at: 1 }] } } } as unknown as Task
    const out = await showUi(deps, { ...web, turn: 'user', what: 'shots', task })
    expect(JSON.parse(got[0]!.msgs[0]!)).toMatchObject({ what: 'shots', arg: 'WB-3' })
    expect(out.note).toContain('ui action step WB-3')
    // No screenshots of a step: its folder's shots/, else refused.
    const bare = { ...task, step: undefined }
    deps.folderShots = async () => ({ files: ['home.png'] })
    await expect(showUi(deps, { ...web, turn: 'user', what: 'shots', task: bare })).resolves.toMatchObject({ shown: 'shots WB-3' })
    deps.folderShots = async () => ({ files: [] })
    await expect(showUi(deps, { ...web, turn: 'user', what: 'shots', task: bare })).rejects.toThrow(/no screenshots/)
  })

  it('parses the command and the kept block', () => {
    expect(parseCommand(['ui', 'show', 'file', 'docs/a b.md'])).toEqual({ name: 'ui show', what: 'file', path: 'docs/a b.md' })
    expect(parseCommand(['ui', 'show', 'shots', 'WEB-3'])).toEqual({ name: 'ui show', what: 'shots', task: 'WEB-3' })
    expect(parseCommand(['ui', 'show', 'shots'])).toHaveProperty('error')
    expect(folderPath('./a.md')).toBe('a.md')
    expect(parseShowLine('show file docs/a.md')).toEqual({ what: 'file', arg: 'docs/a.md' })
    expect(parseShowLine('show file /etc/hosts')).toBeNull()
    expect(parseShowLine('show shots web-3')).toBeNull()
  })
})

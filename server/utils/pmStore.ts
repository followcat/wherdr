// Project management storage, in DATA_DIR/projects/ (one engine, on the wherdr
// host): pm.json (the on/off switch and this install's id), projects.json,
// templates/<id>.json, template-log/<id>.json (saved templates, no longer shown),
// workflows/<KEY>.json, workflow-log/<KEY>.json (each project's own copy, what its tasks follow), project-log/<KEY>.json, tasks/<KEY>-<n>.json, runs/<id>.json, receipts/<id>.json,
// shots/<KEY>-<n>/<file> (a task's screenshots),
// coordinators/<KEY>.json (the hash of the coordinator's token, its current turn, its autopilot),
// wakes.jsonl (the coordinators' wake queue, append-only: the last line of an id wins),
// automations/<KEY>.json (the project's automations and where its tasks stood at the last tick),
// incidents.json (why agents were gone, newest last: shared/pm/incident.ts),
// maps/<WS>.json (a workspace's map: shared/pm/workspaceMap.ts).
// Atomic writes (temp file + rename), one at a time. Switched off, every
// write is refused except turning it back on.
import type { WokenBy } from './pmCoordinatorRest'
import type { Pushed } from './pmFinish'
import { namedAgents } from './settings'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { UiCard } from '../../shared/uiActions'
import { allowedMachines, cleanProjectInput, isBranch, isGitBranch, machinesOf, isTemplateId, KEY_RE, type PmOverview, type Project, type ProjectUpdate, type TemplateInfo } from '../../shared/pm/project'
import { changeReach } from '../../shared/pm/reach'
import { defaultColor, keyClash, projectOf, renamed, showIds, shownKey, storedTaskId } from '../../shared/pm/projectKey'
import type { RepoVisibility } from '../../shared/pm/visibility'
import type { SharedInstall } from '../../shared/pm/sharedInstall'
import { WEIGHTS, defaultWorkflow, isContextError, isWeight, readContext, startOverFrom, validateTemplate, type Template } from '../../shared/pm/workflow'
import { checkTaskContext } from '../../shared/pm/context'
import { templateChanges, type LogEntry } from '../../shared/pm/templateText'
import { taskPlan, taskPrefsOf, type Run, type Task, type TaskLogEntry } from '../../shared/pm/run'
import { runEnded } from '../../shared/pm/attempts'
import { replan } from '../../shared/pm/steps'
import { afterIds } from '../../shared/pm/advance'
import { parseFiles } from '../../shared/pm/files'
import type { Receipt } from '../../shared/pm/actions'
import { SHOT_FILE_RE } from '../../shared/pm/shots'
import { withMark } from '../../shared/pm/times'
import { HerdrError } from './herdr'
import { forgetOpencodeAccess } from './opencodeApi'
import type { FolderOptions } from '../../shared/pm/newProject'
import type { Elsewhere } from '../../shared/pm/elsewhere'
import { MAIN, type CoordinatorAgent, type NotedTurn, type Proposal, type ProposalAnswer } from '../../shared/pm/coordinator'
import type { Incident } from '../../shared/pm/incident'
import { DEFAULT_RELEASE_IDLE_MIN } from '../../shared/pm/releaseIdle'
import { NEW_AUTOPILOT, type Autopilot, type DayCount, type LastWake, type TaskStatus } from '../../shared/pm/autopilot'
import { readQueue, sinceYesterday, type Wake, type WakeSkip } from '../../shared/pm/wakes'
import type { HealthSent } from '../../shared/pm/health'
import type { Automation, AutomationProposal, Mark } from '../../shared/pm/automations'
import { EXAMPLES } from '../../shared/pm/examples'
import { afterRefusal, subTasks } from '../../shared/pm/feature'
import { parseRefs } from '../../shared/pm/planRefs'
import { eventOf, stateChanges, type TaskStateName } from '../../shared/pm/onState'
import { SHARED_FIELDS, backToWorkspace, effectiveProject, followShared, isSharedField, cleanWorkspaceFields, effectiveProjects, liftShared, needsSink, sinkShared, isWorkspace, memberOverrides, ownWorkflow, workflowOverrides, effectiveWorkflow, sharedSetup, workspaceErrors, workspaceOf, workspaceTaskError, removeRefusal } from '../../shared/pm/workspace'
import type { MapFile } from '../../shared/pm/workspaceMap'
import { DATA_DIR } from './env'
import { writeFileAtomic, writeJsonAtomic } from './atomicWrite'

// A project coordinator: the sha256 of its token, its terminal (herdr-core
// address), where its current turn comes from (said: the user's message), the
// project's default agent, the agent its conversation ran with, and a template
// change waiting for the user.
export interface PastTerminal { terminal: string, from?: number, to: number }
export interface CoordinatorRecord {
  // since: when it took its terminal. past: its earlier ones, latest last (an address alone: when is not known). Who sent an agent message (agentSenders.ts).
  // cliHash: Alfred's `wherdr alfred` token (the main coordinator's record only).
  project: string, tokenHash: string, cliHash?: string, terminal?: string, since?: number, past?: (string | PastTerminal)[], turn?: { kind: NotedTurn, at: number, said?: string, look?: true }
  // answers: the last answers to its proposals, oldest first (answered: the one
  // kept before there were several).
  agent?: CoordinatorAgent, ran?: CoordinatorAgent, proposal?: Proposal, answers?: ProposalAnswer[], answered?: ProposalAnswer
  // userAt: the user's last message. seen: each task's status at the last tick; ranAt: the last interval wake.
  // wroteAt: when the user's own last message reached it (userWroteTo); relayedAt: a relay's or a card's. pushed: what was told of its turns (pmFinish.ts).
  wroteAt?: number, relayedAt?: number, pushed?: Pushed
  userAt?: number, autopilot?: Autopilot, seen?: Record<string, TaskStatus>, ranAt?: number
  atRan?: number // before routines: the last wake at autopilot.at, read as routine 'at''s
  routineRan?: Record<string, number> // each routine's last slot (run or skipped), or when its time was set
  woke?: LastWake // the last wake the engine queued, and where tasks stood then
  quiet?: true // its saved autopilot's old default events dropped, once (quietEvents)
  health?: { at: number, seen: Record<string, TaskStatus>, sent?: HealthSent } // the last scheduled slot's health lines (health.ts): where tasks stood then, the last ones sent
  oneWake?: true // its saved health check interval joined Every, once (oneSchedule)
  skips?: WakeSkip[] // wakes not sent, and why (autopilot show)
  skipped?: DayCount // scheduled wakes skipped that day: nothing to do (or the new work limit reached)
  lookAdded?: DayCount // tasks added that day in the turns of look-for-new-work wakes
  // version: wherdr's when this session started; told: the newer version it was told of.
  version?: string, told?: string
  cards?: UiCard[] // the action buttons it put in its replies (shared/uiActions.ts), newest first
  cardNotes?: string[] // what the user did with its cards while it did not run, said at its next start (cardOutcome.ts)
  visits?: { at: number, by: string, what: string }[] // what other coordinators did on its project since its last wake (reach.ts)
  undelivered?: { texts: string[], why: string, at: number, queued?: true, user?: true } // first messages its session never got; queued: still being typed; user: the user's own among them (coordinatorFirst.ts)
  openTab?: string // Alfred's: the home tab the user had open at their last message (a note scope: all, *group:…, machine:…)
  briefs?: Record<string, number> // Alfred's: when it last ran `brief` for each scope
  wokenBy?: WokenBy // started by a wake while stopped: stops again once at rest (pmCoordinatorRest.ts)
  wakeStarts?: DayCount & { full?: true } // those starts that day; full: the log said the cap (WAKE.STARTS_PER_DAY) was reached
  rested?: { terminal: string, at: number, guessed?: true } // its terminal ended (the user's Stop, or stopped again after a wake): only a wake that came since `at` starts it again. guessed: only seen ended (noteStopped), when is not known
}

// A whole-record save from an older copy does not drop the Stop saved meanwhile.
const keepRested = (c: CoordinatorRecord, now: CoordinatorRecord | null): CoordinatorRecord =>
  now?.rested && now.rested.terminal === c.terminal && (c.rested?.terminal !== c.terminal || c.rested!.guessed) ? { ...c, rested: now.rested } : c
// What was told of its turns, and the user's last message to it, are only ever changed in
// place (pmFinish.ts): kept from disk, for its conversation only. A new one starts with none.
const keepPushed = (c: CoordinatorRecord, now: CoordinatorRecord | null): CoordinatorRecord => {
  const { pushed: _, wroteAt: __, ...rest } = c
  return now && now.terminal === c.terminal ? { ...rest, ...(now.pushed ? { pushed: now.pushed } : {}), ...(now.wroteAt !== undefined ? { wroteAt: now.wroteAt } : {}) } : rest
}
const PAST_TERMINALS = 100
const keepPast = (c: CoordinatorRecord, now: CoordinatorRecord | null): CoordinatorRecord => {
  const { since: _, past: __, ...rest } = c
  const same = now?.terminal === c.terminal, at = Date.now()
  const since = c.terminal ? (same ? now?.since : at) : undefined
  const past = now?.terminal && !same
    ? [...(now.past ?? []), { terminal: now.terminal, ...(now.since !== undefined ? { from: now.since } : {}), to: at }].slice(-PAST_TERMINALS)
    : now?.past
  return { ...rest, ...(since !== undefined ? { since } : {}), ...(past ? { past } : {}) }
}

export interface AutomationsFile { automations: Automation[], seen?: Record<string, Mark>, proposals?: AutomationProposal[] }

// The checks the store cannot make itself: the machine, a git folder there
// (or, with plain, any folder). Resolves to the folder's absolute path, and
// whether it is a git repository (a bare path: it is).
export type FolderCheck = (machine: string, folder: string, opts?: FolderOptions) => Promise<string | { path: string, git: boolean }>

async function readJson<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

const writeJsonStored = (file: string, data: unknown) => writeJsonAtomic(file, data, { dirMode: 0o700 })

// A line of a project's log: a task removed (task), or a contributor's PR
// merged on the user's yes (pr, said: the user's own message), by whom and why.
// adopted: a repository a workspace adopted (repo adopt), listed in its next health check.
export interface ProjectLogEntry extends TaskLogEntry { task?: string, pr?: number, said?: string, adopted?: { project: string, repo: string } }

const TASK_ID_RE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/
const badInput = (errors: { path: string, message: string }[]) =>
  new HerdrError('bad_input', errors.map(e => (e.path ? `${e.path}: ${e.message}` : e.message)).join('; '))

export function createPmStore(dir = path.join(DATA_DIR, 'projects')) {
  const files = {
    pm: path.join(dir, 'pm.json'), projects: path.join(dir, 'projects.json'), templates: path.join(dir, 'templates'), templateLog: path.join(dir, 'template-log'), projectLog: path.join(dir, 'project-log'),
    tasks: path.join(dir, 'tasks'), runs: path.join(dir, 'runs'), receipts: path.join(dir, 'receipts'), shots: path.join(dir, 'shots'),
    workflows: path.join(dir, 'workflows'), workflowLog: path.join(dir, 'workflow-log'),
    coordinators: path.join(dir, 'coordinators'), replies: path.join(dir, 'replies'), wakes: path.join(dir, 'wakes.jsonl'), automations: path.join(dir, 'automations'),
    incidents: path.join(dir, 'incidents.json'), maps: path.join(dir, 'maps'),
  }
  let queue: Promise<unknown> = Promise.resolve()
  // Told each task's state changes once saved (pmOnState.ts runs the project's command).
  let onStates: ((t: Task, states: TaskStateName[]) => void) | undefined
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn)
    queue = run.catch(() => {})
    return run
  }

  const pm = async () => (await readJson<{ enabled?: boolean, install?: string, workflows?: number }>(files.pm)) ?? {}
  const enabled = async () => (await pm()).enabled === true
  const readAll = async <T>(folder: string) => {
    const names = (await fs.readdir(folder).catch(() => [] as string[])).filter(n => n.endsWith('.json')).sort()
    return (await Promise.all(names.map(n => readJson<T>(path.join(folder, n)).catch(() => null)))).filter((x): x is Awaited<T> & {} => !!x)
  }
  // The runs and the tasks, kept in memory: clients and ticks ask for them all
  // the time, and finished runs and archived tasks pile up (hundreds of tasks
  // parsed again on every tick kept a small host's CPU busy and its memory high).
  // Every save is a rename into the folder, which changes the folder's mtime:
  // while it stays the same, nothing is read; when it changes, only the files
  // whose mtime, size or inode changed are read again. Our own writes also mark
  // the folder stale (a rename within the clock's tick may leave its mtime as is).
  // A write during a read leaves that read untrusted. The objects are shared
  // between callers: never change one in place.
  const folders = new Map<string, () => void>()
  function cachedFolder<T>(folder: string) {
    let cache: { at: number, files: Map<string, { mtime: number, size: number, ino: number, value: T | null }>, list: T[] } | null = null
    let gen = 0
    folders.set(folder, () => { gen++; if (cache) cache.at = -1 })
    return async (): Promise<T[]> => {
      const g = gen, at = (await fs.stat(folder).catch(() => null))?.mtimeMs
      if (at === undefined) return []
      if (cache?.at === at) return [...cache.list]
      const names = (await fs.readdir(folder).catch(() => [] as string[])).filter(n => n.endsWith('.json')).sort()
      const old = cache?.files, next = new Map<string, { mtime: number, size: number, ino: number, value: T | null }>()
      await Promise.all(names.map(async (n) => {
        const file = path.join(folder, n), s = await fs.stat(file).catch(() => null)
        if (!s) return
        const was = old?.get(n)
        const value = was && was.mtime === s.mtimeMs && was.size === s.size && was.ino === s.ino ? was.value : await readJson<T>(file).catch(() => null)
        next.set(n, { mtime: s.mtimeMs, size: s.size, ino: s.ino, value })
      }))
      cache = { at: g === gen ? at : -1, files: next, list: names.flatMap(n => next.get(n)?.value ?? []) }
      return [...cache.list]
    }
  }
  const stale = (file: string) => folders.get(path.dirname(file))?.()
  const writeJson = async (file: string, data: unknown) => { try { await writeJsonStored(file, data) } finally { stale(file) } }
  const runs = cachedFolder<Run>(files.runs)
  const tasks = cachedFolder<Task>(files.tasks)
  // The project's log: the tasks removed, by whom and why.
  const projectLog = async (key: string) =>
    (TASK_ID_RE.test(`${key}-1`) ? (await readJson<{ entries?: ProjectLogEntry[] }>(path.join(files.projectLog, `${key}.json`)))?.entries : null) ?? []
  const readProjects = async () => (await readJson<{ projects?: Project[] }>(files.projects))?.projects ?? []
  // A list with a workspace mistake (workspace.ts) is never saved.
  const saveProjects = (list: Project[]) => {
    const errors = workspaceErrors(list)
    if (errors.length) throw badInput(errors.map(message => ({ path: 'workspace', message })))
    return writeJson(files.projects, { v: 1, projects: list })
  }
  const workflowFile = (key: string) => path.join(files.workflows, `${key}.json`)
  const workflowLogFile = (key: string) => path.join(files.workflowLog, `${key}.json`)
  const readLog = async (file: string) => (await readJson<{ entries?: LogEntry[] }>(file))?.entries ?? []
  const appendLog = async (file: string, line: LogEntry) => writeJson(file, { v: 1, entries: [...await readLog(file), line].slice(-200) })
  // Saves a versioned template (library or workflow): each save that changes
  // something is a new version and a line of its log. keep: the version stays
  // (a copy into a project that had no workflow yet).
  async function saveVersioned(file: string, logFile: string, t: Template, old: Template | null, by: string, said = '', note = '') {
    const changes = templateChanges(old, t)
    if (old && !changes.length && !note) return old.version ?? 1
    const version = old ? (old.version ?? 1) + 1 : (note ? t.version || 1 : 1)
    await writeJson(file, { ...t, version })
    await appendLog(logFile, { at: Date.now(), by, version, changes: note ? [note, ...(old ? changes : [])] : changes, ...(said ? { said } : {}) })
    return version
  }
  // A copy of library template `t` becomes project `key`'s workflow.
  async function copyTemplate(key: string, t: Template, by: string) {
    const old = await readJson<Template>(workflowFile(key))
    const version = await saveVersioned(workflowFile(key), workflowLogFile(key), { ...t, id: key.toLowerCase() }, old, by, '', `copied from template ${t.id} v${t.version ?? 1}`)
    return { from: { template: t.id, version: t.version ?? 1 }, version }
  }
  // Once: each project that pointed at a template gets its own copy of it, with
  // the template's version and log (so a waiting proposal still applies).
  // Idempotent; nothing is deleted, the templates stay as the library.
  async function migrate() {
    const cur = await pm()
    if (cur.workflows) return
    const list = await readProjects()
    for (const [i, p] of list.entries()) {
      const { template: id, ...rest } = p as Project & { template?: string }
      if (id === undefined) continue
      const t = isTemplateId(id) ? await readJson<Template>(path.join(files.templates, `${id}.json`)) : null
      if (t && !await readJson(workflowFile(p.key))) {
        const log = await readLog(path.join(files.templateLog, `${id}.json`))
        await writeJson(workflowLogFile(p.key), { v: 1, entries: log })
        await saveVersioned(workflowFile(p.key), workflowLogFile(p.key), { ...t, id: p.key.toLowerCase() }, null, 'wherdr', '', `copied from template ${id} v${t.version ?? 1}`)
      }
      list[i] = t ? { ...rest, from: { template: id, version: t.version ?? 1 } } : rest
    }
    if (!list.length) return // nothing to copy: projects added from now on get a workflow
    await saveProjects(list)
    await writeJson(files.pm, { ...await pm(), v: 1, workflows: 1 })
  }
  // Each project's key is its fixed id already (every reference uses it):
  // the projects without a color get one. Idempotent.
  async function migrateColors() {
    const list = await readProjects()
    if (list.every(p => p.color)) return
    const out: Project[] = []
    for (const p of list) out.push(p.color ? p : { ...p, color: defaultColor([...out, ...list.filter(x => x.color)]) })
    await saveProjects(out)
  }
  // A workspace that kept its working branch (branch name, placement, archive
  // delay, branch kept) on itself: they go into `shared`, where its members read them. Idempotent.
  async function migrateShared() {
    const list = await readProjects()
    const moved = list.filter(needsSink)
    if (!moved.length) return
    await saveProjects(list.map(p => (needsSink(p) ? sinkShared(p) : p)))
    console.warn(`[pm] workspace settings moved into shared, for their members: ${moved.map(p => p.key).join(', ')}`)
  }
  let migrated: Promise<void> | null = null
  // A migration that fails (a workspace error in saveProjects, say) is logged and
  // skipped: the board keeps serving the projects as stored, and tries it again at the next start.
  const tryMigrate = (name: string, run: () => Promise<void>) => run().catch((e) => { console.warn(`[pm] ${name} migration skipped: ${e instanceof Error ? e.message : e}`) })
  // As stored: what writes change. Readers get effective ones (shown below).
  const projects = async () => { await (migrated ??= tryMigrate('workflow', migrate).then(() => tryMigrate('color', migrateColors)).then(() => tryMigrate('workspace', migrateShared))); return readProjects() }
  async function templates(): Promise<TemplateInfo[]> {
    const names = await fs.readdir(files.templates).catch(() => [] as string[])
    const out: TemplateInfo[] = []
    for (const n of names.filter(n => n.endsWith('.json')).sort()) {
      const t = await readJson<Template>(path.join(files.templates, n)).catch(() => null)
      if (t && isTemplateId(t.id) && `${t.id}.json` === n) out.push({ id: t.id, ...(t.version !== undefined ? { version: t.version } : {}) })
    }
    return out
  }
  // In `write` only.
  const appendWakes = async (changed: Wake[]) => {
    if (!changed.length) return
    const text = await fs.readFile(files.wakes, 'utf8').catch(() => '')
    const lines = text.split('\n').filter(Boolean)
    if (lines.length < 500) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      // A cut append left a line without its newline: the next wake starts
      // on a line of its own, never glued to the cut one (both lost).
      const cut = text && !text.endsWith('\n') ? '\n' : ''
      return fs.appendFile(files.wakes, cut + changed.map(w => JSON.stringify(w) + '\n').join(''), { mode: 0o600 })
    }
    const ids = new Set(changed.map(w => w.id))
    const keep = [...readQueue(lines, Date.now(), Date.now() - sinceYesterday(Date.now())).filter(w => !ids.has(w.id)), ...changed]
    await writeFileAtomic(files.wakes, keep.map(w => JSON.stringify(w) + '\n').join(''))
  }
  // Every write but the switch goes through here.
  const write = <T>(fn: () => Promise<T>) => serial(async () => {
    if (!await enabled()) throw new HerdrError('pm_off', 'Projects are switched off')
    return fn()
  })
  // A run that ends settles which of its role is taken up again (attempts.ts), whoever ends it; one that runs is never spare.
  const writeRun = async (r: Run) => {
    const file = (x: Run) => path.join(files.runs, `${x.id}.json`)
    if (r.state !== 'ended') return writeJson(file(r), r.spare ? { ...r, spare: undefined } : r)
    const all = await runs(), ends = all.some(x => x.id === r.id && x.state !== 'ended')
    const task = ends ? await readJson<Task>(path.join(files.tasks, `${r.task}.json`)) : null
    for (const x of task ? runEnded(all, task, r) : [r]) await writeJson(file(x), x)
  }
  // The task with the marks on disk (a caller's copy may be older) and a new one if its step or turn changed.
  // Its state changes since (onState.ts) are kept on it, and told once it is saved.
  const writeTask = async (t: Task) => {
    const disk = TASK_ID_RE.test(t.id) ? await readJson<Task>(path.join(files.tasks, `${t.id}.json`)) : null
    // The events seen stay seen, even when a caller's copy is older.
    const ran = disk?.stateRan || t.stateRan ? { stateRan: { ...disk?.stateRan, ...t.stateRan } } : {}
    const now = Date.now(), m = withMark({ ...t, ...ran }, disk?.marks ?? t.marks, now)
    // Waits for you runs again at a new wait only for a project that opted in (onStateChange.repeatWaits): its setting is
    // read only when that would add a wait, so an ordinary write costs nothing extra and the default is once per task.
    // Not for a caller's older copy: the store keeps the disk's marks and only it adds one, so a copy whose marks are not
    // the disk's was taken before a later change (a decision adds a mark) and a wait the owner has decided is not told
    // again. Compared by count and last mark, not by time: two marks in one millisecond are still two.
    const lastMark = (x?: Task) => x?.marks?.at(-1)
    const stale = !!disk?.marks && (t.marks?.length !== disk.marks.length || JSON.stringify(lastMark(t)) !== JSON.stringify(lastMark(disk)))
    const once = stateChanges(disk, m), again = stale ? once : stateChanges(disk, m, true)
    const repeat = !once.includes('waits') && again.includes('waits') && !!projectOf(effectiveProjects(await readProjects()), m.project)?.onStateChange?.repeatWaits
    const states = repeat ? again : once
    const out = states.length ? { ...m, stateRan: { ...m.stateRan, ...Object.fromEntries(states.map(x => [eventOf(x), now])) } } : m
    await writeJson(path.join(files.tasks, `${t.id}.json`), out)
    if (states.length && onStates) setImmediate(() => onStates!(out, states))
    return out
  }
  async function findProject(key: unknown) {
    const list = await projects()
    const i = list.indexOf(projectOf(list, key)!)
    if (i < 0) throw new HerdrError('not_found', 'Unknown project')
    return { list, i }
  }
  // A workflow change moves each started task of the project by its step's id
  // (replan), said in its log. Within the workflow's write.
  // A new task from addTask's input, checked, not saved; pending: those of
  // the same write, not saved yet.
  // A task's own prefs (task add --agent), checked as the workflow's: an agent
  // names a program or a named agent of Settings › Agents. Empty ones dropped.
  async function taskPrefs(raw: unknown): Promise<Task['prefs']> {
    const r = taskPrefsOf(raw, await namedAgents())
    if ('errors' in r) throw badInput(r.errors)
    return r.prefs
  }
  async function newTask(raw: unknown, pending: Task[] = []): Promise<Task> {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '')
    const list = await projects(), p = projectOf(list, o.project)
    if (!p) throw new HerdrError('not_found', 'Unknown project')
    const title = str('title'), type = str('type')
    if (!title || title.length > 200) throw badInput([{ path: 'title', message: '1 to 200 characters' }])
    if (!type) throw badInput([{ path: 'type', message: 'is required' }])
    const refused = workspaceTaskError(p, type)
    if (refused) throw badInput([{ path: 'type', message: refused }])
    // A removed task's number is never given again.
    const known = [...await tasks(), ...pending]
    const ids = [...known.filter(t => t.project === p.key).map(t => t.id), ...(await projectLog(p.key)).flatMap(e => (e.task ? [e.task] : []))]
    const n = 1 + Math.max(0, ...ids.map(id => Number(id.slice(p.key.length + 1)) || 0))
    // Added by a coordinator: also tasks of the projects it reaches (reach.ts).
    const actor = list.find(x => x.key === str('addedBy'))
    const after = afterIds({ after: str('after') }).map(a => storedTaskId(list, a) ?? a).join(',')
    const outside = afterRefusal(p.key, afterIds({ after }), known, list, undefined, 'after', actor)
    if (outside) throw badInput([{ path: 'after', message: outside }])
    const mergeAfter = afterIds({ after: str('mergeAfter') }).map(a => storedTaskId(list, a) ?? a).join(',')
    const late = afterRefusal(p.key, afterIds({ after: mergeAfter }), known, list, undefined, 'mergeAfter', actor)
    if (late) throw badInput([{ path: 'mergeAfter', message: late }])
    // A member's sub-task names a feature of its workspace.
    const feature = str('feature') && (storedTaskId(list, str('feature')) ?? str('feature'))
    if (feature && !known.some(t => t.id === feature && t.kind === 'feature' && !t.closed && t.project === p.workspace)) throw badInput([{ path: 'feature', message: 'an open feature of the project\'s workspace' }])
    const auto = str('auto'), addedBy = str('addedBy').slice(0, 100), planned = parseFiles(o.files), fromBranch = str('fromBranch')
    if (fromBranch && !isGitBranch(fromBranch)) throw badInput([{ path: 'fromBranch', message: 'a branch name' }])
    if (o.weight !== undefined && o.weight !== '' && !isWeight(o.weight)) throw badInput([{ path: 'weight', message: `one of ${WEIGHTS.join(', ')}` }])
    const weight = isWeight(o.weight) ? o.weight : undefined
    // Context folders: only a member's task, naming other members of its workspace.
    const asked = readContext(o.context)
    if (isContextError(asked)) throw badInput([{ path: 'context', message: asked.error }])
    const checked = asked && checkTaskContext(asked, p, list)
    if (checked && 'error' in checked) throw badInput([{ path: 'context', message: checked.error }])
    const origin = (['coordinator', 'automation', 'mission'] as const).find(x => x === o.origin) ?? 'user'
    const refs = parseRefs(o.refs)
    if ('error' in refs) throw badInput([{ path: 'refs', message: refs.error }])
    if (refs.length && !feature) throw badInput([{ path: 'refs', message: 'plan lines of a feature: the task needs a feature' }])
    const prefs = await taskPrefs(o.prefs)
    return { id: `${p.key}-${n}`, project: p.key, title, description: str('description').slice(0, 20000), type, state: 'todo', origin, createdAt: Date.now(), ...(isWorkspace(p) ? { kind: 'feature' as const } : {}), ...(feature ? { feature } : {}), ...(refs.length ? { refs } : {}), ...(after ? { after } : {}), ...(mergeAfter ? { mergeAfter } : {}), ...(auto ? { auto } : {}), ...(addedBy ? { addedBy } : {}), ...(weight ? { weight } : {}), ...(planned.length ? { files: planned } : {}), ...(fromBranch ? { fromBranch } : {}), ...(checked ? { context: checked.context } : {}), ...(prefs ? { prefs } : {}) }
  }

  async function replanTasks(key: string, before: Template, after: Template) {
    const { list, i } = await findProject(key)
    const p = list[i]!
    for (const task of (await tasks()).filter(x => x.project === p.key && x.step)) {
      const moved = replan(taskPlan(before, task, p), taskPlan(after, task, p), task.step!, Date.now())
      if (!moved) continue
      const text = moved.from === moved.to ? `workflow changed: still at ${moved.to}` : `workflow changed: ${moved.from} is gone, on to ${moved.to}`
      await writeTask({ ...task, step: moved.state, log: [...(task.log ?? []), { at: Date.now(), by: 'engine', text }].slice(-200) })
    }
  }
  // A member's overrides recomputed from its stored form (no change: nothing written).
  async function keepOverrides(i: number, of: (p: Project) => Pick<Project, 'overrides'>, list: Project[]) {
    if (!list[i]!.workspace) return
    const { overrides: old, ...rest } = list[i]!
    const next = of(list[i]!)
    if (JSON.stringify(next.overrides) === JSON.stringify(old)) return
    list[i] = { ...rest, ...next }
    await saveProjects(list)
  }
  async function knownTemplate(id: string) {
    const t = isTemplateId(id) ? await readJson<Template>(path.join(files.templates, `${id}.json`)) : null
    if (!t) throw new HerdrError('not_found', 'Unknown template')
    return t
  }
  // A library template by id, or a built-in example (example:<id>), not saved into the library.
  const sourceOf = async (id: string) => {
    const ex = id.startsWith('example:') ? EXAMPLES.find(e => `example:${e.id}` === id) : undefined
    return ex ? structuredClone(ex) as Template : knownTemplate(id)
  }

  const workflowOf = async (key: string) => {
    if (!KEY_RE.test(key)) return null
    const list = await projects(), p = list.find(x => x.key === key), ws = p && workspaceOf(p, list)
    const saved = await readJson<Template>(workflowFile(key)), shared = ws ? await readJson<Template>(workflowFile(ws.key)) : null
    // With no accepted workflow (its own or its workspace's), the tasks run on the coordinator's own
    // agent: a member's is its workspace's.
    const c = saved || shared ? null : await readJson<CoordinatorRecord>(path.join(files.coordinators, `${ws?.key ?? key}.json`))
    return effectiveWorkflow(key, saved, p, ws, shared, c?.ran ?? c?.agent)
  }
  return {
    files,
    async overview(): Promise<PmOverview> {
      return { enabled: await enabled(), projects: effectiveProjects(await projects()), templates: await templates() }
    },
    setEnabled: (on: boolean) => serial(async () => writeJson(files.pm, { ...await pm(), v: 1, enabled: on })),
    // Marks the terminals this wherdr starts (wherdr.install), so that two
    // instances on one herdr-core never take each other's.
    install: () => serial(async () => {
      const cur = await pm()
      if (cur.install) return cur.install
      const install = randomUUID().slice(0, 8)
      await writeJson(files.pm, { v: 1, ...cur, install })
      return install
    }),
    enabled,
    tasks,
    // The projects as stored, for a read that must write nothing: `projects` first runs the migrations, which save files.
    storedProjects: readProjects,
    // Each member with its workspace's settings in force (effectiveProject).
    projects: async () => effectiveProjects(await projects()),
    // A task by its id, or by a key the project had or has now (WD-5 finds WHR-5).
    task: async (id: unknown) => {
      const direct = typeof id === 'string' && TASK_ID_RE.test(id) ? await readJson<Task>(path.join(files.tasks, `${id}.json`)) : null
      const stored = direct ? null : storedTaskId(await projects(), id)
      return direct ?? (stored ? readJson<Task>(path.join(files.tasks, `${stored}.json`)) : null)
    },
    // A project by any of its keys (any case), or undefined.
    project: async (key: unknown) => projectOf(effectiveProjects(await projects()), key),
    template: (id: string) => (isTemplateId(id) ? readJson<Template>(path.join(files.templates, `${id}.json`)) : Promise.resolve(null)),
    templateLog: async (id: string) => (isTemplateId(id) ? readLog(path.join(files.templateLog, `${id}.json`)) : []),
    // The project's own workflow (a Template), what its tasks follow: the
    // minimal default until the user accepts one. saved: the accepted one only (null: none yet).
    // A member without its own runs its workspace's (effectiveWorkflow).
    workflow: workflowOf,
    savedWorkflow: (key: string) => (KEY_RE.test(key) ? readJson<Template>(workflowFile(key)) : Promise.resolve(null)),
    workflowLog: (key: string) => (KEY_RE.test(key) ? readLog(workflowLogFile(key)) : Promise.resolve([])),
    // by, said: as saveTemplate. Its id is always the project's (lowercased key).
    // A member's first one becomes its own: its tasks followed its workspace's.
    // raw a function: a change of the workflow as it is now (the default, or its
    // workspace's, until it has its own), read and saved in one step of the
    // store's queue, so two changes at once (guards, agents, worktree setup) both stay.
    saveWorkflow: (key: string, raw: unknown, { by = 'user', said = '' } = {}) => write(async () => {
      const { list, i } = await findProject(key)
      if (typeof raw === 'function') raw = (raw as (t: Template) => Template)((await workflowOf(list[i]!.key))!)
      const t = raw && typeof raw === 'object' && !Array.isArray(raw) ? ownWorkflow(raw as Template) : raw
      const errors = validateTemplate(t, await namedAgents())
      if (errors.length) throw badInput(errors)
      const old = await readJson<Template>(workflowFile(key)), ws = workspaceOf(list[i]!, list)
      const shared = ws ? await readJson<Template>(workflowFile(ws.key)) : null
      const version = await saveVersioned(workflowFile(key), workflowLogFile(key), { ...(t as Template), id: key.toLowerCase() }, old, by, said)
      await keepOverrides(i, p => workflowOverrides(p, ws, t as Template, shared), list)
      // Before the first one, the tasks followed the workspace's or the default workflow.
      await replanTasks(key, old ?? (shared && { ...shared, id: key.toLowerCase() }) ?? defaultWorkflow(key), t as Template)
      // A workspace's: the tasks of its members without their own follow it too.
      if (isWorkspace(list[i])) {
        for (const m of list.filter(x => x.workspace === key)) {
          if (!await readJson(workflowFile(m.key))) await replanTasks(m.key, { ...(old ?? defaultWorkflow(m.key)), id: m.key.toLowerCase() }, { ...(t as Template), id: m.key.toLowerCase() })
        }
      }
      return { id: key.toLowerCase(), version }
    }),
    runs,
    saveTask: (t: Task) => write(() => writeTask(t)),
    onStateChanges: (fn: typeof onStates) => { onStates = fn },
    // A screenshot of the task: `change` gives the task with it, from the task
    // read in the same write (refused: it throws, nothing is kept).
    addShot: (id: string, file: string, data: Buffer, change: (t: Task) => Task) => write(async () => {
      const task = TASK_ID_RE.test(id) && SHOT_FILE_RE.test(file) ? await readJson<Task>(path.join(files.tasks, `${id}.json`)) : null
      if (!task) throw new HerdrError('not_found', 'Unknown task')
      const next = change(task)
      const folder = path.join(files.shots, id)
      await fs.mkdir(folder, { recursive: true, mode: 0o700 })
      await writeFileAtomic(path.join(folder, file), data)
      return writeTask(next)
    }),
    // Where it is on this machine, for the coordinator to open.
    shotPath: (id: string, file: string) => path.join(files.shots, id, file),
    shot: (id: string, file: string) => (TASK_ID_RE.test(id) && SHOT_FILE_RE.test(file) ? fs.readFile(path.join(files.shots, id, file)).catch(() => null) : Promise.resolve(null)),
    // A change made on the task as it is on disk, in one write (with a log line
    // when given): a caller's older copy never undoes what another wrote since
    // (an engine action that ended meanwhile). null: no such task, or the
    // change gave null (nothing to write on the task as it is now). all: every
    // task as it is now, for a check that must hold at the write (a cycle in after).
    updateTask: (id: string, change: (t: Task, all: () => Promise<Task[]>) => Task | null | Promise<Task | null>, log?: { by: string, text: string }) => write(async () => {
      const task = TASK_ID_RE.test(id) ? await readJson<Task>(path.join(files.tasks, `${id}.json`)) : null
      if (!task) return null
      const next = await change(task, tasks)
      if (!next) return null
      return writeTask(log ? { ...next, log: [...(next.log ?? []), { at: Date.now(), by: log.by, text: showIds(await readProjects(), log.text) }].slice(-200) } : next)
    }),
    // A line of the task's log, saved with the task.
    logTask: (t: Task, by: string, text: string) => write(async () => {
      return writeTask({ ...t, log: [...(t.log ?? []), { at: Date.now(), by, text: showIds(await readProjects(), text) }].slice(-200) })
    }),
    // A task removed for good (never started: nothing else to clean up), and a
    // line of its project's log, since its own log goes with it.
    removeTask: (t: Task, by: string, text: string) => write(async () => {
      const logFile = path.join(files.projectLog, `${t.project}.json`)
      const entries = await projectLog(t.project)
      await writeJson(logFile, { v: 1, entries: [...entries, { at: Date.now(), by, text: showIds(await readProjects(), text), task: t.id }].slice(-500) })
      const file = path.join(files.tasks, `${t.id}.json`)
      await fs.rm(file, { force: true }).finally(() => stale(file))
    }),
    projectLog,
    logProject: (key: string, entry: Omit<ProjectLogEntry, 'at'>) => write(async () => {
      if (!KEY_RE.test(key)) throw new HerdrError('not_found', 'Unknown project')
      const entries = await projectLog(key)
      await writeJson(path.join(files.projectLog, `${key}.json`), { v: 1, entries: [...entries, { at: Date.now(), ...entry }].slice(-500) })
    }),
    coordinator: (key: string) => readJson<CoordinatorRecord>(path.join(files.coordinators, `${key}.json`)),
    coordinators: () => readAll<CoordinatorRecord>(files.coordinators),
    // Alfred (the main coordinator) also runs with projects off: its record is saved then too.
    saveCoordinator: (c: CoordinatorRecord) => (c.project === MAIN ? serial : write)(async () => {
      const file = path.join(files.coordinators, `${c.project}.json`)
      const now = await readJson<CoordinatorRecord>(file)
      await writeJson(file, keepPushed(keepPast(keepRested(c, now), now), now))
    }),
    // Its record back as it was, when what changed it is undone (Make Home): it held its terminal all along.
    // A Stop saved meanwhile stays, and so does what was told of its turns.
    restoreCoordinator: (c: CoordinatorRecord) => write(async () => {
      const file = path.join(files.coordinators, `${c.project}.json`), now = await readJson<CoordinatorRecord>(file)
      await writeJson(file, keepPushed(keepRested(c, now), now))
    }),
    // A change of a coordinator's record as it is on disk, in the store's queue: two changes at once both stay. null: none.
    updateCoordinator: (key: string, change: (c: CoordinatorRecord) => CoordinatorRecord | null) => (key === MAIN ? serial : write)(async () => {
      const file = path.join(files.coordinators, `${key}.json`), c = await readJson<CoordinatorRecord>(file)
      const changed = c && change({ ...c }), next = changed && keepPast(changed, c)
      if (next) await writeJson(file, next)
      return next || null
    }),
    // The user's direct replies to a coordinator's tasks' agents not said yet (pmReply.ts), in their own
    // file: a whole-record save of the coordinator from an older copy (saveCoordinator) cannot drop them.
    replies: async (key: string) => (await readJson<Elsewhere[]>(path.join(files.replies, `${key}.json`))) ?? [],
    // A change of that list as it is on disk, in the store's queue: replies added and said at once all stay.
    updateReplies: (key: string, change: (list: Elsewhere[]) => Elsewhere[]) => (key === MAIN ? serial : write)(async () => {
      const file = path.join(files.replies, `${key}.json`), next = change((await readJson<Elsewhere[]>(file)) ?? [])
      await writeJson(file, next)
      return next
    }),
    // keepMs: ended wakes as old as this (default a day; the file keeps two).
    wakes: async (keepMs?: number) => readQueue((await fs.readFile(files.wakes, 'utf8').catch(() => '')).split('\n'), Date.now(), keepMs),
    // Appends the changed wakes; the file is rewritten (atomically) once it holds many old lines.
    saveWakes: (changed: Wake[]) => write(() => appendWakes(changed)),
    // A change of one wake as it is on disk, in the store's queue (reasons added meanwhile stay). null back: nothing is saved.
    updateWake: (id: string, change: (w: Wake) => Wake | null) => write(async () => {
      const w = readQueue((await fs.readFile(files.wakes, 'utf8').catch(() => '')).split('\n'), Date.now()).find(x => x.id === id)
      const next = w ? change(w) : null
      if (next) await appendWakes([next])
      return next
    }),
    incidents: async () => (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? [],
    addIncidents: (list: Omit<Incident, 'id'>[]) => write(async () => {
      if (!list.length) return []
      const added = list.map(i => ({ id: randomUUID().slice(0, 8), ...i }))
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: [...old, ...added].slice(-200) })
      return added
    }),
    // A task the incident also holds (its start found the machine out of reach): in its tasks, once.
    // run: an agent it also took (a login incident's next one).
    linkIncident: (id: string, task: string, run?: string) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      const add = (xs: string[], x?: string) => (x && !xs.includes(x) ? [...xs, x] : xs)
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (i.id === id ? { ...i, tasks: add(i.tasks, task), runs: add(i.runs, run) } : i)) })
    }),
    // A login incident's login renewed at this time (its credentials file, or the user's word).
    renewIncident: (id: string, at: number) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (i.id === id ? { ...i, renewed: at } : i)) })
    }),
    // An agent of it that was there after all, with the fact that shows it.
    incidentBack: (id: string, run: string, fact: string) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (i.id === id && !i.back?.includes(run) ? { ...i, back: [...i.back ?? [], run], evidence: [...i.evidence, fact] } : i)) })
    }),
    // Their Incident wake queued: never again.
    toldIncidents: (ids: string[], at: number) => write(async () => {
      const old = (await readJson<{ incidents?: Incident[] }>(files.incidents))?.incidents ?? []
      await writeJson(files.incidents, { v: 1, incidents: old.map(i => (ids.includes(i.id) ? { ...i, told: at } : i)) })
    }),
    automations: async (key: string): Promise<AutomationsFile> =>
      ({ automations: [], ...(TASK_ID_RE.test(`${key}-1`) ? await readJson<AutomationsFile>(path.join(files.automations, `${key}.json`)) : null) }),
    // `change` gets the file as it is now, inside the write: no firing is lost to a concurrent save.
    changeAutomations: <T>(key: string, change: (f: AutomationsFile) => { file: AutomationsFile, out: T }) => write(async () => {
      if (!TASK_ID_RE.test(`${key}-1`)) throw new HerdrError('not_found', 'Unknown project')
      const file = path.join(files.automations, `${key}.json`)
      const r = change({ automations: [], ...(await readJson<AutomationsFile>(file)) })
      await writeJson(file, { v: 1, ...r.file })
      return r.out
    }),
    map: async (key: string): Promise<MapFile> =>
      ({ entries: [], ...(TASK_ID_RE.test(`${key}-1`) ? await readJson<MapFile>(path.join(files.maps, `${key}.json`)) : null) }),
    // `change` gets the map as it is now, inside the write.
    changeMap: (key: string, change: (f: MapFile) => MapFile) => write(async () => {
      if (!TASK_ID_RE.test(`${key}-1`)) throw new HerdrError('not_found', 'Unknown project')
      const file = path.join(files.maps, `${key}.json`)
      const next = change({ entries: [], ...(await readJson<MapFile>(file)) })
      await writeJson(file, next)
      return next
    }),
    // An ended run's OpenCode API is forgotten: its address may be reused by another agent.
    saveRun: (r: Run) => write(() => writeRun(r)).then(() => { if (r.state === 'ended') forgetOpencodeAccess(r.id) }),
    // A change made on the run as it is on disk, in one write (as updateTask); null: nothing to write.
    // Never ends a run: that goes through saveRun, which marks the spare ones (runEnded).
    updateRun: (id: string, change: (r: Run) => Run | null) => write(async () => {
      const file = path.join(files.runs, `${id}.json`), run = await readJson<Run>(file)
      const next = run && change(run)
      if (next) await writeJson(file, next)
      return next || run
    }),
    receipt: (id: string) => readJson<Receipt>(path.join(files.receipts, `${id}.json`)),
    saveReceipt: (r: Receipt) => write(() => writeJson(path.join(files.receipts, `${r.id}.json`), r)),

    taskPrefs,
    // { project, title, description?, type, after?, mergeAfter?, feature?, auto?, origin?, addedBy?, prefs? }: a new task, to do (origin: 'user' when unset).
    // own: fields set by the server, never from the raw input (a webhook's task: its origin, marks and hold), in the same write.
    addTask: (raw: unknown, own: Partial<Task> = {}) => write(async () => {
      const task = { ...await newTask(raw), ...own }
      await writeJson(path.join(files.tasks, `${task.id}.json`), task)
      return task
    }),
    // A feature's sub-tasks (feature.ts), all added or none: each raw is
    // addTask's, afterIndex naming earlier ones of the same split,
    // mergeAfterIndex any other one; the feature keeps the plan's order.
    splitFeature: (id: string, raws: (Record<string, unknown> & { afterIndex: number[], mergeAfterIndex?: number[] })[], order: string, by: string, file?: string) => write(async () => {
      const all = await tasks(), feature = all.find(t => t.id === id)
      if (feature?.kind !== 'feature' || feature.closed) throw new HerdrError('refused', `${id} is not an open feature`)
      if (subTasks(feature, all).length) throw new HerdrError('refused', `${id} is already split: add a sub-task with task add --feature ${id}`)
      const added: Task[] = [], at = Date.now()
      for (const { afterIndex, mergeAfterIndex: _, ...raw } of raws) {
        const t = await newTask({ ...raw, feature: id, after: [raw.after, ...afterIndex.map(i => added[i]!.id)].filter(Boolean).join(',') }, added)
        added.push({ ...t, log: [{ at, by, text: `added the task, a sub-task of ${id}${t.after ? `, after ${t.after}` : ''}` }] })
      }
      // Merges may follow any sub-task of the split (parsePlan refused a cycle).
      for (const [i, t] of added.entries()) {
        const mergeAfter = [t.mergeAfter, ...(raws[i]!.mergeAfterIndex ?? []).map(j => added[j]!.id)].filter(Boolean).join(',')
        if (mergeAfter) added[i] = { ...t, mergeAfter, log: [...t.log!, { at, by, text: `merges after ${mergeAfter}` }] }
      }
      const split = { ...feature, plan: { order, ...(file ? { file } : {}) }, log: [...(feature.log ?? []), { at, by, text: `split into ${added.map(t => t.id).join(', ')}: ${order}${file ? ` (plan file ${file})` : ''}` }].slice(-200) }
      // A write that fails removes the sub-tasks written before it.
      const written: string[] = []
      try {
        for (const t of added) { const f = path.join(files.tasks, `${t.id}.json`); await writeJson(f, t); written.push(f) }
        await writeJson(path.join(files.tasks, `${id}.json`), split)
      } catch (e) {
        await Promise.all(written.map(f => fs.rm(f, { force: true }).catch(() => {}).finally(() => stale(f))))
        throw e
      }
      return { feature: split, tasks: added }
    }),

    addProject: (raw: unknown, check: FolderCheck, opts?: FolderOptions) => write(async () => {
      const { project, errors } = cleanProjectInput(raw)
      const ws = cleanWorkspaceFields(raw)
      if (!project || ws.errors.length) throw badInput([...errors, ...ws.errors])
      const list = await projects()
      const clash = keyClash(list, project.key)
      if (clash) throw new HerdrError('exists', `Project ${clash.name} already has the key ${project.key}`)
      // A member keeps only its key, name, color, machine, path and workspace: the rest comes from the workspace.
      const { template, ...fields } = project
      const source = template && !ws.fields.workspace ? await sourceOf(template) : null
      const checked = await check(project.machine, project.path, ws.fields.kind ? { ...opts, plain: true } : opts)
      const { path: folder, git } = typeof checked === 'string' ? { path: checked, git: true } : checked
      // A member at its workspace's root (the root's own repository) shares the workspace's folder.
      if (list.some(p => p.machine === project.machine && p.path === folder && !(isWorkspace(p) && p.key === ws.fields.workspace))) throw new HerdrError('exists', 'This folder is already a project')
      // A removed project's workflow and log under the same key are not the new one's.
      await Promise.all([workflowFile(fields.key), workflowLogFile(fields.key)].map(f => fs.rm(f, { force: true })))
      let added: Project = ws.fields.workspace
        ? { key: fields.key, name: fields.name, color: fields.color ?? defaultColor(list, ws.fields.workspace), machine: fields.machine, path: folder, workspace: ws.fields.workspace, addedAt: Date.now() }
        : { ...fields, ...ws.fields, color: fields.color ?? defaultColor(list), path: folder, ...(git && !ws.fields.kind ? {} : { git: false as const }), addedAt: Date.now() }
      if (source) added = { ...added, from: (await copyTemplate(added.key, source, 'user')).from }
      await saveProjects([...list, added])
      if (added.workspace) return added // no coordinator of its own: the workspace's runs it
      // A new project's tasks at once: Auto, from its machines (an existing project keeps its number);
      // quiet: its default events (done, stuck) are not the old ones quietEvents drops.
      const coordinator = path.join(files.coordinators, `${added.key}.json`)
      if (!(await readJson(coordinator))) await writeJson(coordinator, { project: added.key, tokenHash: '', autopilot: NEW_AUTOPILOT, quiet: true } satisfies CoordinatorRecord)
      return added
    }),

    // Replaces the project's workflow with a copy of a library template or an
    // example (example:<id>); '' removes it (its log stays). keepGuards: the
    // project's own guards stay (the template's task types may still add theirs).
    setTemplate: (key: unknown, template: unknown, { keepGuards = false, by = 'user' } = {}) => write(async () => {
      const id = typeof template === 'string' ? template : ''
      if (id && !isTemplateId(id.replace(/^example:/, ''))) throw badInput([{ path: 'template', message: 'invalid template id' }])
      let source = id ? await sourceOf(id) : null
      const { list, i } = await findProject(key)
      const { from: _old, ...rest } = list[i]!
      // No workflow yet: nothing to keep, the template's guards come with it.
      if (source && keepGuards) source = startOverFrom(source, await readJson<Template>(workflowFile(rest.key)))
      const ws = workspaceOf(rest, list), old = !source && ws ? await readJson<Template>(workflowFile(rest.key)) : null
      if (source) list[i] = { ...rest, from: (await copyTemplate(rest.key, source, by)).from }
      else { await fs.rm(workflowFile(rest.key), { force: true }); list[i] = ws ? backToWorkspace(rest) : rest }
      await saveProjects(list)
      // A member without its own: it follows its workspace's again, said in its log.
      if (old && ws) {
        await replanTasks(rest.key, old, effectiveWorkflow(rest.key, null, list[i], ws, await readJson<Template>(workflowFile(ws.key))))
        await writeJson(path.join(files.projectLog, `${rest.key}.json`), { v: 1, entries: [...await projectLog(rest.key), { at: Date.now(), by, text: `its own workflow removed: it follows workspace ${ws.key}'s again` }].slice(-500) })
      }
      return list[i]!
    }),

    // A member back on its workspace's value for one field (followShared); its
    // agents or worktree setup only while it runs the workspace's workflow.
    followWorkspace: (key: unknown, field: unknown) => write(async () => {
      const { list, i } = await findProject(key)
      const ws = workspaceOf(list[i]!, list)
      if (!ws) throw new HerdrError('refused', 'Only a workspace\'s project follows its workspace\'s settings')
      if (!isSharedField(field)) throw badInput([{ path: 'follow', message: 'a shared setting' }])
      if ((field === 'prefs' || field === 'worktree') && await readJson<Template>(workflowFile(list[i]!.key))) throw new HerdrError('refused', `${list[i]!.key} runs its own workflow: follow workspace ${ws.key}'s workflow in its Workflow tab`)
      list[i] = followShared(list[i]!, field)
      await saveProjects(list)
      return effectiveProject(list[i]!, ws)
    }),

    // A member's own agents (prefs) or worktree setup, from its General tab,
    // without a workflow of its own: kept on the member, never a workflow copy.
    // The same as its workspace's (or none): back to the workspace's. setup a
    // function: a change of its agents and setup as it runs them now, read and
    // saved in one step of the queue, so two devices' changes at once both stay.
    setMemberSetup: (key: unknown, raw: MemberSetup | ((t: Template) => MemberSetup)) => write(async () => {
      const { list, i } = await findProject(key)
      const p = list[i]!, ws = workspaceOf(p, list)
      const setup = typeof raw === 'function' ? raw((await workflowOf(p.key))!) : raw
      const own = new Set(p.overrides ?? []), next = { ...p } as Project
      // The workspace's value as its members get it: its shared field, else its workflow's.
      const theirs = sharedSetup(ws, ws ? await readJson<Template>(workflowFile(ws.key)) : null)
      for (const f of ['prefs', 'worktree'] as const) {
        if (!(f in setup)) continue
        const v = setup[f], same = v === undefined || !Object.keys(v).length || JSON.stringify(v) === JSON.stringify(theirs[f])
        if (same) { own.delete(f); delete next[f] }
        else { own.add(f); Object.assign(next, { [f]: v }) }
      }
      delete next.overrides
      list[i] = { ...next, ...(own.size ? { overrides: SHARED_FIELDS.filter(x => own.has(x)) } : {}) }
      await saveProjects(list)
      return list[i]!
    }),

    // update: from cleanProjectUpdate (a base of '' goes back to the repository's current branch).
    // A new key: a key no other project has (any case, former keys too); the old one stays an alias.
    updateProject: (key: unknown, update: ProjectUpdate) => write(async () => {
      const { list, i } = await findProject(key)
      // A workspace's shared fields are worked on as its own, then go back into `shared` (sinkShared).
      list[i] = liftShared(list[i]!)
      const { base: _base, label: _label, aliases: _aliases, branchName: _bn, commitMessage: _cm, onStateChange: _os, deleteBranch: _db, coordinatorName: _cn, reach: _r, releaseIdleMinutes: oldRelease, ...rest } = list[i]!
      // 10 minutes is the default: stored only when it differs.
      const releaseIdle = update.releaseIdleMinutes ?? oldRelease
      const keepBranch = (update.deleteBranch ?? list[i]!.deleteBranch) === false
      const base = update.base ?? list[i]!.base
      // '' goes back to task/{id}.
      const branchName = update.branchName ?? list[i]!.branchName
      // '' goes back to the usual commit message.
      const commitMessage = update.commitMessage ?? list[i]!.commitMessage
      const onStateChange = update.onStateChange ?? list[i]!.onStateChange
      // '' (or the project's own name) goes back to following the project's name.
      const coordinatorName = update.coordinatorName ?? list[i]!.coordinatorName
      // Only other projects that exist, never its own.
      const reach = (update.reach ?? changeReach(list[i]!.reach, update.reachChange)).filter(r => r.project !== rest.key && list.some(x => x.key === r.project))
      const ownName = coordinatorName && coordinatorName !== (update.name ?? rest.name) ? { coordinatorName } : {}
      const next = update.key ?? shownKey(list[i]!)
      const clash = keyClash(list, next, rest.key)
      if (clash) throw new HerdrError('exists', `Project ${clash.name} already has the key ${next}`)
      const { machines: _m, clones: _c, paused: _p, placement: _s, overrides: _o, instructionsFiles: oldFiles, ...kept } = rest
      // Workspace instructions files: a member's own list (null: the workspace's again), a workspace's shared one (null: the default).
      const files = update.instructionsFiles === undefined ? oldFiles : update.instructionsFiles
      const { instructionsFiles: _sf, ...sharedRest } = rest.shared ?? {}
      const instr = rest.workspace && files ? { instructionsFiles: files }
        : isWorkspace(rest) && update.instructionsFiles !== undefined ? { shared: { ...sharedRest, ...(update.instructionsFiles ? { instructionsFiles: update.instructionsFiles } : {}) } } : {}
      // A workspace's commit message template is the one its members take: it goes in its shared settings.
      const sharedNow = 'shared' in instr ? instr.shared : rest.shared
      // So is its On state change command.
      const { commitMessage: _scm, onStateChange: _sos, ...sharedOther } = sharedNow ?? {}
      const pickShared = <K extends 'commitMessage' | 'onStateChange'>(k: K) => (update[k] === undefined ? (sharedNow?.[k] !== undefined ? { [k]: sharedNow[k] } : {}) : update[k] ? { [k]: update[k] } : {})
      const sharedMessage = isWorkspace(rest) && (update.commitMessage !== undefined || update.onStateChange !== undefined)
        ? { shared: { ...sharedOther, ...pickShared('commitMessage'), ...pickShared('onStateChange') } } : {}
      const ownMessage = !isWorkspace(rest) ? { ...(commitMessage ? { commitMessage } : {}), ...(onStateChange ? { onStateChange } : {}) } : {}
      const placement = update.placement ?? rest.placement
      const allowed = machinesOf(rest, update)
      if (allowed.errors.length) throw badInput(allowed.errors)
      const overrides = memberOverrides(list[i]!, update)
      list[i] = { ...kept, ...overrides, ...renamed(list[i]!, next), ...(update.name ? { name: update.name } : {}), ...ownName, ...(base ? { base } : {}), ...(branchName ? { branchName } : {}), ...ownMessage, ...(update.color ? { color: update.color } : {}), ...(allowed.machines ? { machines: allowed.machines, clones: allowed.clones } : {}), ...(allowed.paused ? { paused: allowed.paused } : {}), ...(placement && placement !== 'strongest' ? { placement } : {}), ...(update.archiveAfter !== undefined ? { archiveAfter: update.archiveAfter } : {}), ...(keepBranch ? { deleteBranch: false as const } : {}), ...(releaseIdle !== undefined && releaseIdle !== DEFAULT_RELEASE_IDLE_MIN ? { releaseIdleMinutes: releaseIdle } : {}), ...(reach.length ? { reach } : {}), ...instr, ...sharedMessage }
      if (update.stopWoken === null) delete list[i]!.stopWoken
      else if (update.stopWoken !== undefined) list[i]!.stopWoken = update.stopWoken
      // A workspace's root skills: only None is kept (rootSkills: false).
      if (isWorkspace(rest) && update.rootSkills !== undefined) {
        const { rootSkills: _rs, ...others } = list[i]!.shared ?? {}
        list[i] = { ...list[i]!, shared: { ...others, ...(update.rootSkills ? {} : { rootSkills: false as const }) } }
      }
      list[i] = sinkShared(list[i]!)
      await saveProjects(list)
      return list[i]!
    }),

    // A renamed machine (coreRenameMachine): its new key replaces the old one in the
    // projects (Home, allowed, clones, paused, and a workspace's shared ones its
    // members take), the tasks and the live runs. Projects switched off too: they
    // keep their machines for when they are back on.
    renameMachine: (from: string, to: string) => serial(async () => {
      if (!from || from === to) return
      const swap = (m: string) => (m === from ? to : m)
      const holds = (x?: Pick<Project, 'machines' | 'clones' | 'paused'>) => !!x && (!!x.machines?.includes(from) || x.clones?.[from] !== undefined || !!x.paused?.includes(from))
      const move = <T extends Pick<Project, 'machines' | 'clones' | 'paused'>>(x: T): T => ({
        ...x,
        ...(x.machines ? { machines: x.machines.map(swap) } : {}),
        ...(x.clones ? { clones: Object.fromEntries(Object.entries(x.clones).map(([m, c]) => [swap(m), c])) } : {}),
        ...(x.paused ? { paused: x.paused.map(swap) } : {}),
      })
      const list = await projects()
      const moved = list.map((p): Project => (p.machine !== from && !holds(p) && !holds(p.shared)) ? p
        : { ...move(p), machine: swap(p.machine), ...(p.shared ? { shared: move(p.shared) } : {}) })
      if (moved.some((p, i) => p !== list[i])) await writeJson(files.projects, { v: 1, projects: moved })
      for (const t of (await tasks()).filter(x => x.machine === from || x.machineWait === from)) {
        await writeTask({ ...t, ...(t.machine === from ? { machine: to } : {}), ...(t.machineWait === from ? { machineWait: to } : {}) })
      }
      for (const r of (await runs()).filter(x => x.machine === from && x.state !== 'ended')) await writeJson(path.join(files.runs, `${r.id}.json`), { ...r, machine: to })
    }),
    // Make Home (pmHomeMove.ts): another allowed machine becomes the project's own,
    // its clone the project's folder; the old Home stays allowed, its folder its clone.
    // A task started before machines were saved (none of its own) stays on the old Home.
    setHome: (key: unknown, machine: string) => write(async () => {
      const { list, i } = await findProject(key)
      const p = list[i]!, old = p.machine, folder = p.clones?.[machine]
      if (machine === old || !folder || !allowedMachines(p).includes(machine)) throw new HerdrError('bad_input', 'Not one of the project\'s other machines')
      const { [machine]: _, ...clones } = p.clones ?? {}
      list[i] = { ...p, machine, path: folder, machines: [machine, ...allowedMachines(p).filter(m => m !== machine)], clones: { ...clones, [old]: p.path } }
      await saveProjects(list)
      for (const t of (await tasks()).filter(x => x.project === p.key && x.run && x.machine === undefined)) await writeTask({ ...t, machine: old })
      return list[i]!
    }),

    // Its folder became a git repository. A check made while it had no remote
    // ("unknown") goes too, so the repository's visibility is checked; the user's stays.
    markGit: (key: unknown) => write(async () => {
      const { list, i } = await findProject(key)
      const { git, visibility, ...rest } = list[i]!
      if (git !== false || isWorkspace(rest) || rest.workspace) return list[i]!
      list[i] = { ...rest, ...(visibility && (visibility.by === 'user' || visibility.value !== 'unknown') ? { visibility } : {}) }
      await saveProjects(list)
      return list[i]!
    }),

    // The project's shared install on a machine, from a task's worktree setup there (sharedInstall.ts).
    setInstall: (key: unknown, machine: string, change: (s: SharedInstall | undefined) => SharedInstall) => write(async () => {
      const { list, i } = await findProject(key)
      list[i] = { ...list[i]!, installs: { ...list[i]!.installs, [machine]: change(list[i]!.installs?.[machine]) } }
      await saveProjects(list)
      return list[i]!
    }),

    // A public repository's guardrails: its visibility, checked by wherdr or set by the user.
    setVisibility: (key: unknown, v: RepoVisibility) => write(async () => {
      if (!['public', 'private', 'unknown'].includes(v?.value)) throw badInput([{ path: 'value', message: 'public or private' }])
      const { list, i } = await findProject(key)
      list[i] = { ...list[i]!, visibility: v }
      await saveProjects(list)
      return list[i]!
    }),

    // The working branch ('' clears it). Only new starts use it: a running
    // task's worktree and its planned branches stay as they are.
    setBase: (key: unknown, base: unknown) => write(async () => {
      const b = typeof base === 'string' ? base.trim() : ''
      if (b && !isBranch(b)) throw badInput([{ path: 'base', message: 'invalid branch name' }])
      const { list, i } = await findProject(key)
      const { base: _old, overrides: _o, ...rest } = liftShared(list[i]!)
      list[i] = sinkShared({ ...rest, ...(b ? { base: b } : {}), ...memberOverrides(list[i]!, { base: b }) })
      await saveProjects(list)
      return list[i]!
    }),

    // Refused while it has members or open tasks (removeRefusal).
    removeProject: (key: unknown) => write(async () => {
      const { list, i } = await findProject(key)
      const why = removeRefusal(list[i]!.key, list, await tasks())
      if (why) throw new HerdrError('refused', why)
      list.splice(i, 1)
      await saveProjects(list)
    }),

    // replace: the caller opened this template and means to change it. Without
    // it, an id already taken is refused: nothing is overwritten by mistake.
    // by, said: who saved it ('user' by default), and the user's sentence behind a coordinator's edit.
    saveTemplate: (t: unknown, { replace = false, by = 'user', said = '' } = {}) => write(async () => {
      const errors = validateTemplate(t)
      const id = (t as Template | null)?.id
      if (!errors.length && !isTemplateId(id)) errors.push({ path: 'id', message: 'lowercase letters, digits, . _ -' })
      if (errors.length) throw badInput(errors)
      const file = path.join(files.templates, `${id}.json`)
      const old = await readJson<Template>(file)
      if (old && !replace) throw new HerdrError('exists', 'A template already has this id')
      return { id: id!, version: await saveVersioned(file, path.join(files.templateLog, `${id}.json`), t as Template, old, by, said) }
    }),
  }
}

export type PmStore = ReturnType<typeof createPmStore>
type MemberSetup = Pick<Project, 'prefs' | 'worktree'>
let store: PmStore | null = null
export const pmStore = () => (store ??= createPmStore())

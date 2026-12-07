// A task's folder (<home>/.wherdr/pm/tasks/<ID>: its report, screenshots,
// mockups) is on the machine the task ran on only: `ui show file` (uiOpen.ts)
// and a path written in a conversation (api/files) read it there.
import { projectOf, storedTaskId } from '../../shared/pm/projectKey'
import type { Project } from '../../shared/pm/project'
import type { Task } from '../../shared/pm/run'
import type { ChatFilesPolicy } from '../../shared/chatFiles'
import type { PathFound } from '../../shared/filePaths'
import { taskFilePath } from '../../shared/uiShow'
import { coreFilesMachine } from './coreFilesMachine'
import { findWritten } from './files'
import type { Machine } from './machines'
import { pmDir } from './pmHome'
import { pmStore, type PmStore } from './pmStore'

export interface TaskFileDeps { store: Pick<PmStore, 'projects' | 'task'>, machine?: (key: string) => Promise<Machine> }

// The machine a task runs on ('' = the wherdr host); none before its first start.
export const taskRanOn = (task: Pick<Task, 'machine' | 'run'>, p?: Pick<Project, 'machine'>) =>
  task.machine ?? (task.run ? p?.machine : undefined)

export const tasksDirOn = (m: Pick<Machine, 'home'>) => `${m.home.replace(/\/+$/, '')}/${pmDir()}/tasks`

// A written path into the folder of a task that ran on another machine than the
// conversation's (`own`), as written from either machine's home or ~: that
// machine and the file's path there. Else null: read as written, on `own`.
// Throws when that machine is unreachable.
export async function taskFileElsewhere(own: Pick<Machine, 'key' | 'home'>, written: unknown, deps: TaskFileDeps = { store: pmStore() }): Promise<{ machine: Machine, path: string } | null> {
  const marker = `/${pmDir()}/tasks/`
  const w = String(written ?? '').trim()
  const at = w.indexOf(marker)
  if (at < 1 || w.endsWith('/')) return null
  const home = w.slice(0, at), file = taskFilePath(w.slice(at + marker.length))
  if (!file || !/^(~$|\/)/.test(home)) return null
  const projects = await deps.store.projects()
  const task = await deps.store.task(storedTaskId(projects, file.task) ?? file.task)
  const on = task ? taskRanOn(task, projectOf(projects, task.project)) : undefined
  if (on === undefined || on === own.key) return null
  const machine = await (deps.machine ?? coreFilesMachine)(on)
  if (!['~', own.home, machine.home].includes(home)) return null
  return { machine, path: `${tasksDirOn(machine)}/${task!.id}/${file.rel}` }
}

// For POST /api/files/resolve: the paths of task folders elsewhere, checked on
// their machine (`found`); the others (`rest`) are the caller's. A file on an
// unreachable machine, or a folder there (no shell opens in it from this
// conversation), is in neither: it stays unknown.
export async function findTaskFiles(own: Pick<Machine, 'key' | 'home'>, paths: string[], policy: ChatFilesPolicy, deps?: TaskFileDeps) {
  const rest: string[] = []
  const away = new Map<string, { machine: Machine, files: [written: string, path: string][] }>()
  await Promise.all(paths.map(async (w) => {
    try {
      const t = await taskFileElsewhere(own, w, deps)
      if (!t) return void rest.push(w)
      const group = away.get(t.machine.key) ?? away.set(t.machine.key, { machine: t.machine, files: [] }).get(t.machine.key)!
      group.files.push([w, t.path])
    } catch { /* its machine is unreachable */ }
  }))
  const found: Record<string, PathFound[]> = {}
  await Promise.all([...away.values()].map(async ({ machine, files }) => {
    const there = await findWritten(machine, null, [], files.map(f => f[1]), policy).catch(() => null)
    if (!there) return
    for (const [w, p] of files) if (!there[p]?.some(f => f.dir)) found[w] = there[p] ?? []
  }))
  return { rest, found }
}

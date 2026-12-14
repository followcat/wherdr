// A task's own files (shared/pm/taskFiles.ts) on the machine it ran on: listed
// for its To review row (api/pm/task-files), read by FilesView's task source
// (api/files/read and download with ?task=). Nothing outside its folder.
import { MAX_TASK_FILES, taskFile } from '../../shared/pm/taskFiles'
import { listFilesUnder } from './files'
import { HerdrError } from './herdr'
import type { Machine } from './machines'
import { taskFolder } from './pmShotsFolder'
import { pmStore, type PmStore } from './pmStore'

export interface TaskFilesDeps { store: Pick<PmStore, 'projects' | 'task'>, machine?: (key: string) => Promise<Machine> }

async function folderOf(deps: TaskFilesDeps, id: unknown) {
  const task = await deps.store.task(String(id ?? ''))
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  return taskFolder(deps, task)
}

export async function taskFiles(id: unknown, deps: TaskFilesDeps = { store: pmStore() }) {
  const { m, root } = await folderOf(deps, id)
  // The engine's own files, listed by find, are left out after.
  const found = await listFilesUnder(m, root, MAX_TASK_FILES + 4)
  return { files: found.filter(f => taskFile(f)).slice(0, MAX_TASK_FILES) }
}

// The machine, folder and path of one of those files; any other path is refused.
export async function taskFileAt(id: unknown, rel: unknown, deps: TaskFilesDeps = { store: pmStore() }) {
  const file = taskFile(String(rel ?? ''))
  if (!file) throw new HerdrError('outside', 'Not a file of this task')
  return { ...await folderOf(deps, id), rel: file }
}

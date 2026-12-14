// The images of a task's own `shots/` folder (<pm>/tasks/<ID>/shots on the
// machine the task ran on), what `ui show shots` shows of a task with no
// screenshots of a step (a study's before/after captures, mockups). Listed and read one by
// one, with the file browser's checks (files.ts): nothing outside that folder.
import path from 'node:path'
import { projectOf } from '../../shared/pm/projectKey'
import type { Task } from '../../shared/pm/run'
import { FOLDER_SHOT_TYPES, MAX_FOLDER_SHOTS, folderShotPath } from '../../shared/pm/shots'
import { coreFilesMachine } from './coreFilesMachine'
import { listImagesUnder, readBytesUnder } from './files'
import { HerdrError } from './herdr'
import type { Machine } from './machines'
import type { PmStore } from './pmStore'
import { taskRanOn, tasksDirOn } from './taskFiles'

export interface ShotsFolderDeps { store: Pick<PmStore, 'projects'>, machine?: (key: string) => Promise<Machine> }

// The task's folder, on the machine it ran on (pmTaskFiles.ts too).
export async function taskFolder(deps: ShotsFolderDeps, task: Pick<Task, 'id' | 'project' | 'machine' | 'run'>) {
  const on = taskRanOn(task, projectOf(await deps.store.projects(), task.project))
  const m = await (deps.machine ?? coreFilesMachine)(on ?? '')
  return { m, root: `${tasksDirOn(m)}/${task.id}` }
}

// In the order shown: by folder and name, numbers as numbers. cut: more than shown.
export async function folderShots(deps: ShotsFolderDeps, task: Pick<Task, 'id' | 'project' | 'machine' | 'run'>) {
  const { m, root } = await taskFolder(deps, task)
  const found = (await listImagesUnder(m, root, 'shots', MAX_FOLDER_SHOTS + 1)).filter(f => folderShotPath(f))
  const files = found.slice(0, MAX_FOLDER_SHOTS).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  return { files, cut: found.length > MAX_FOLDER_SHOTS }
}

export async function folderShot(deps: ShotsFolderDeps, task: Pick<Task, 'id' | 'project' | 'machine' | 'run'>, file: string) {
  const rel = folderShotPath(file)
  if (!rel) throw new HerdrError('not_found', 'Image not found')
  const { m, root } = await taskFolder(deps, task)
  const { body } = await readBytesUnder(m, root, `shots/${rel}`)
  return { type: FOLDER_SHOT_TYPES[rel.split('.').pop()!.toLowerCase()]!, body }
}

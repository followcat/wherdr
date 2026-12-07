// { pane, paths }: where each path written in the pane's conversation is found
// (agent's folder, repository, notes), within the Security setting's folders
// (utils/chatFiles.ts); a task's file on the task's machine (utils/taskFiles.ts).
// One request for all the new paths of a message.
import os from 'node:os'
import { chatFilesRoots } from '../../../shared/chatFiles'
import { chatFilesPolicy } from '../../utils/chatFiles'
import { findWritten, notesAllowed } from '../../utils/files'
import { notesStore } from '../../utils/notesStore'
import { findTaskFiles } from '../../utils/taskFiles'
import { repoDirs } from '../../utils/writtenPlaces'
import { WRITTEN_BATCH } from '../../../shared/filePaths'

export default defineApi(async (_event, b) => {
  const p = findPane(String(b.pane || ''))
  if (!p) throw new HerdrError('bad_pane', 'Pane not found')
  const paths = Array.isArray(b.paths) ? b.paths : []
  const m = await coreFilesMachine(p.machine)
  const policy = await chatFilesPolicy()
  const store = notesStore()
  const notes = await notesAllowed(store.dir, chatFilesRoots(os.homedir(), policy.level)) ? { dir: store.dir, read: store.readFile } : undefined
  const asked = paths.filter((w: unknown): w is string => typeof w === 'string' && w.length <= 1024).slice(0, WRITTEN_BATCH)
  const tasks = await findTaskFiles(m, asked, policy)
  return { found: { ...await findWritten(m, p.cwd, await repoDirs(p, m.home), tasks.rest, policy, notes), ...tasks.found } }
})

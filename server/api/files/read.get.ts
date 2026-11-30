import { chatFilesPolicy } from '../../utils/chatFiles'
import { readFilePreview, readWrittenPreview } from '../../utils/files'
import { taskFileElsewhere } from '../../utils/taskFiles'

// `from=chat`: a path as written in a conversation (where the Security
// setting allows, utils/chatFiles.ts; a task's file on the task's machine,
// utils/taskFiles.ts),
// otherwise a path relative to the browsed project.
export default defineApi(async (event) => {
  const q = getQuery(event)
  const p = findPane(String(q.pane || ''))
  if (!p) throw new HerdrError('bad_pane', 'Pane not found')
  if (q.from === 'chat') {
    const own = await coreFilesMachine(p.machine)
    const t = await taskFileElsewhere(own, q.path)
    return readWrittenPreview(t?.machine ?? own, p.cwd, t?.path ?? q.path, await chatFilesPolicy())
  }
  if (!p.cwd) throw new HerdrError('bad_cwd', 'This agent’s folder is unknown')
  return readFilePreview(await coreFilesMachine(p.machine), p.cwd, q.path)
})

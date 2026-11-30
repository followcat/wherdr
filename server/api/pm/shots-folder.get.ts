// ?task=: the images of the task's `shots/` folder (pmShotsFolder.ts);
// ?task=&file=: one of them.
import { HerdrError } from '../../utils/herdr'
import { folderShot, folderShots } from '../../utils/pmShotsFolder'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async (event) => {
  const q = getQuery(event), store = pmStore()
  const task = await store.task(String(q.task || ''))
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  if (q.file === undefined) return folderShots({ store }, task)
  const img = await folderShot({ store }, task, String(q.file))
  sendImage(event, img)
  // A study may retake an image under the same name: not kept for a day.
  setResponseHeader(event, 'cache-control', 'private, max-age=300')
  return img.body
})

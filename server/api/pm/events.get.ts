// What happened to the tasks since a time, oldest first (shared/pm/markEvents.ts), from the marks the
// tasks keep. Read-only and outside the store's write queue: the cached task list, so a polling
// consumer never delays a save.
import { pmStore } from '../../utils/pmStore'
import { HerdrError } from '../../utils/herdr'
import { markEvents, parseEventsQuery, type PmEventsPage } from '../../../shared/pm/markEvents'
import { shownKey, shownTaskId } from '../../../shared/pm/projectKey'

export default defineApi(async (event): Promise<PmEventsPage> => {
  const q = parseEventsQuery(getQuery(event))
  if ('refused' in q) throw new HerdrError('bad_input', q.refused)
  const store = pmStore()
  // The projects as stored: the usual read first runs the store's migrations, which save files, and this read saves nothing.
  const [list, tasks] = await Promise.all([store.storedProjects(), store.tasks()])
  const shown = (id: string) => {
    const p = list.find(x => x.key === id.slice(0, id.lastIndexOf('-')))
    return { id: shownTaskId(list, id), project: p ? shownKey(p) : id.slice(0, id.lastIndexOf('-')) }
  }
  return markEvents(tasks, q, { now: Date.now(), shown })
})

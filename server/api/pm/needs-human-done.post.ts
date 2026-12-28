// { id }: the user's Done, go on on a task that needs a person (pmNeedsHuman.ts needsHumanDone).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { needsHumanDone } from '../../utils/pmNeedsHuman'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => ({ task: publicTask(await needsHumanDone({ ...coreAdminDeps(), store: pmStore() }, body.id)) }))

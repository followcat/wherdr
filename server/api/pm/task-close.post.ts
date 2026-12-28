// { id, seen? }: the user marks the task done where it stands (the task sheet's and the session pill's Mark done): no step's action runs.
// Refused while its PR is open (server/utils/pmGhCheck.ts markDone).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { markDone } from '../../utils/pmGhCheck'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => ({ task: publicTask(await markDone({ ...coreAdminDeps(), store: pmStore() }, body.id, body.seen)) }))

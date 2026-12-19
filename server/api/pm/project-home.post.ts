// { key, machine }: Make Home, from the project sheet's Machines block: the
// project's Home and its coordinator move to that machine (pmHomeMove.ts).
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { coordinatorUrls } from '../../utils/pmCoordinator'
import { moveHome } from '../../utils/pmHomeMove'
import { pmStore } from '../../utils/pmStore'

export default defineApi((event, body) => moveHome({ ...coreAdminDeps(), store: pmStore() }, body.key, String(body.machine ?? ''), coordinatorUrls(getRequestURL(event)), 'the user'))

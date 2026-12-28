import { pmStore } from '../utils/pmStore'
import { stopTerminal } from '../utils/pmCoordinatorRest'

export default defineApi(async (_event, b) => coreKill({ ...coreInputDeps(b.pane_id), stop: (terminal, kill) => stopTerminal(pmStore(), terminal, kill) }, b))

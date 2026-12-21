import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { coreRenameMachine } from '../../utils/coreCreate'
import { renameMemorySettings } from '../../utils/pmMemory'
import { pmStore } from '../../utils/pmStore'

// The machine's key follows its name: its projects and memory settings move to the new one.
export default defineApi((_event, body) => coreRenameMachine(coreAdminDeps(body.key), body,
  (from, to) => Promise.all([pmStore().renameMachine(from, to), renameMemorySettings(from, to)])))

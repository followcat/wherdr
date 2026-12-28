// { id, role, agent }: Continue with another agent (WHR-944), for a task's worker
// or reviewer on a usage limit: stopped, its agent changed, started again
// (server/utils/pmSwitch.ts). Answers before the new agent starts.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { resumeTask, stopTask } from '../../utils/pmStop'
import { LIMIT_WHY, switchAgent } from '../../utils/pmSwitch'
import { pmStore } from '../../utils/pmStore'
import { namedAgents } from '../../utils/settings'
import { getState } from '../../utils/state'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (event, body) => {
  const deps = { ...coreAdminDeps(), store: pmStore(), origin: getRequestURL(event).origin }
  return { task: publicTask(await switchAgent({
    store: deps.store,
    named: () => namedAgents(),
    limited: terminal => !!getState().panes.find(p => p.coreAddress === terminal)?.usageLimit,
    stop: id => stopTask(deps, id, { who: 'user' }, LIMIT_WHY, 'user'),
    resume: id => resumeTask(deps, id, 'continue', { who: 'user' }, 'user'),
  }, body.id, body.role, body.agent)) }
})

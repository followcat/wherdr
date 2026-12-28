// ?id&role: the agents Continue with… may offer for a task's worker or reviewer,
// those its switch accepts (server/utils/pmSwitch.ts switchable).
import { switchable } from '../../utils/pmSwitch'
import { pmStore } from '../../utils/pmStore'
import { namedAgents } from '../../utils/settings'

export default defineApi((event) => {
  const q = getQuery(event)
  return switchable({ store: pmStore(), named: () => namedAgents() }, q.id, q.role).then(agents => ({ agents }))
})

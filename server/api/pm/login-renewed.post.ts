// { id }: the user's "I logged in" on a login incident: the engine restarts
// its stuck agents on its next pass (server/utils/pmRecovery.ts), one after another,
// with the tasks of that account and machine stopped again on their login (loginRenewed).
import { HerdrError } from '../../utils/herdr'
import { pmStore } from '../../utils/pmStore'
import { loginRenewed } from '../../../shared/pm/recovery'

export default defineApi(async (_event, body) => {
  const store = pmStore()
  const incidents = await store.incidents()
  const i = incidents.find(x => x.id === body.id && x.cause === 'login')
  if (!i) throw new HerdrError('not_found', 'Unknown login incident')
  const now = Date.now()
  const { renew, restart } = loginRenewed(i, incidents, await store.tasks())
  for (const id of new Set([i.id, ...renew])) await store.renewIncident(id, now)
  for (const t of restart) await store.logTask(t, 'user', `I logged in: wherdr restarts it (incident ${t.recovery.incident})`)
  return { ok: true }
})

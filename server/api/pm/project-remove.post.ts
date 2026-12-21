// { key }: forgets a project (its folder and repository stay as they are) and
// revokes its webhooks. A workspace member is removed the same way.
import { hookStore } from '../../utils/pmHooks'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async (_event, body) => {
  const p = await pmStore().project(body.key)
  await pmStore().removeProject(body.key)
  if (p) await hookStore().removeProject(p.key)
  return { ok: true }
})

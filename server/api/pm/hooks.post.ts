// The user's changes to a project's webhooks, from their session only (a
// coordinator's or Alfred's token never reaches this route):
// { project, create: { name, kind } } → { hook, token } (the token, this once);
// { project, id, revoke: true }; { project, id, manualMerge: boolean }.
import { HerdrError } from '../../utils/herdr'
import { hookStore } from '../../utils/pmHooks'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async (_event, body) => {
  const p = await pmStore().project(typeof body.project === 'string' ? body.project : '')
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  const hooks = hookStore()
  if (body.create && typeof body.create === 'object') return hooks.create(p.key, body.create)
  const id = typeof body.id === 'string' ? body.id : ''
  if (body.revoke === true) { await hooks.revoke(p.key, id); return { ok: true } }
  if (typeof body.manualMerge === 'boolean') return { hook: await hooks.setManualMerge(p.key, id, body.manualMerge) }
  throw new HerdrError('bad_input', 'create, revoke or manualMerge')
})

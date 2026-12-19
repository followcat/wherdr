// ?project=KEY: the project's inbound webhooks (never their tokens).
import { HerdrError } from '../../utils/herdr'
import { hookStore } from '../../utils/pmHooks'
import { pmStore } from '../../utils/pmStore'

export default defineApi(async (event) => {
  const p = await pmStore().project(String(getQuery(event).project ?? ''))
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return { hooks: await hookStore().list(p.key) }
})

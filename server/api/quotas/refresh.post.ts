import { HerdrError } from '../../utils/herdr'
import { refreshCodexQuota } from '../../utils/quotas'

export default defineApi((_event, body) => {
  if (typeof body?.machine !== 'string') throw new HerdrError('bad_machine', 'A machine key is required')
  return refreshCodexQuota(body.machine)
})

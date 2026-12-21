// { id }: the user's Continue with the same model, on a task the engine
// stopped because its agent refused its model: it goes on where it stands.
import { continueModel } from '../../utils/pmMechanic'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => ({
  task: publicTask(await continueModel(pmStore(), String(body.id))),
}))

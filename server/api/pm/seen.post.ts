// { id }: the user saw a task merged on GitHub before they looked (Seen in Tasks to review): off the list, in its log.
import { userEvent } from '../../utils/pmBoard'
import { pmStore } from '../../utils/pmStore'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => ({ task: publicTask(await userEvent(pmStore(), body.id, { kind: 'seen' })) }))

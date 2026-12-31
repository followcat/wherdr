// { id, allow, asked?, prompt? }: the user's answer to a task agent's permission request; asked, prompt: the request as the card showed it.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { answerPermission } from '../../utils/pmPermission'
import { pmStore } from '../../utils/pmStore'
import { corePaint } from '../../utils/coreDraft'
import { publicTask } from '../../../shared/pm/run'

export default defineApi(async (_event, body) => ({ task: publicTask(await answerPermission({ ...coreAdminDeps(), store: pmStore(), paint: t => corePaint(process.env.HC_SOCKET || '', t) }, body.id, body.allow, body.asked, body.prompt)) }))

// A project's inbound webhook: Authorization: Bearer <its token>, a JSON body of
// its kind (docs/project-management.md, Webhooks). The token is the only right:
// no session, no Origin (server/utils/pmHookCall.ts; the guard lets it past the
// passkey lock, network.ts cliTokenCall).
import { HOOK_LIMITS } from '../../../shared/pm/hooks'
import { HerdrError } from '../../utils/herdr'
import { clientKey, readBodyLimited } from '../../utils/http'
import { log } from '../../utils/env'
import { projectNotificationAllowed } from '../../utils/notificationRules'
import { hookCall } from '../../utils/pmHookCall'
import { hookCaps } from '../../utils/pmHookCaps'
import { hookStore } from '../../utils/pmHooks'
import { pmStore } from '../../utils/pmStore'
import { pushSend } from '../../utils/push'

const notify = async (title: string, body: string, project: string) =>
  await projectNotificationAllowed(project, 'review') ? pushSend({ title, body, tag: `pm-hook-${project}`, url: '/#/board' }) : 0

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    const body = await readBodyLimited(event.node.req, HOOK_LIMITS.body)
    if (!body) setResponseHeader(event, 'connection', 'close')
    const r = await hookCall({ store: pmStore(), byToken: hookStore().byToken, caps: hookCaps(), address: clientKey(event), notify }, getRequestHeader(event, 'authorization'), body)
    setResponseStatus(event, r.status)
    return r.body
  } catch (e) {
    const known = e instanceof HerdrError
    if (!known) log('error', 'POST /api/pm/hook', e)
    setResponseStatus(event, known ? 400 : 500)
    return { error: known ? (e as Error).message : 'Internal error', code: known ? (e as HerdrError).code : 'internal' }
  }
})

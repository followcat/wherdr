import { userMessageTo } from '../utils/pmCoordinator'
import { pmStore } from '../utils/pmStore'
import { userWrote } from '../utils/pmTalk'

// The user's message. To a project coordinator, it also starts a user turn
// (what --user-said and template edit need), noted before it is sent; to
// Alfred, with the home tab open (tab: a note scope, all for every machine).
// Codex installing or updating itself, and Pi follow-up sends while busy, wait
// on the server and are typed once ready (coreHeld.ts). When the agent stopped
// (for instance Codex after its update), sending is refused ("Not sent"), and
// the conversation offers to restart it first.
export default defineApi(async (_event, b) => {
  // A supplied malformed ID is refused first, whatever the pane's state (coreSend does the same).
  suppliedClientId(b.client_id)
  const deps = coreInputDeps(heldMessages)
  const p = deps.pane(String(b.pane_id))
  const text = typeof b.text === 'string' ? b.text : ''
  if (p?.stopped && text.trim()) {
    throw new HerdrError(
      'agent_stopped',
      p.agent === 'codex'
        ? 'Codex exited after updating itself: restart it, then send again.'
        : 'The agent stopped: restart it, then send again.',
    )
  }
  return coreSend(deps, b, {
    holdWhileInstalling: true,
    holdWhileWorking: b.follow_up === true && p?.agent === 'pi',
    beforeSend: async () => {
      userWrote(p?.coreAddress)
      await userMessageTo(pmStore(), p?.coreAddress, text, b.tab).catch(() => {})
    },
  })
})

import { userWroteTo } from '../utils/pmFinish'
import { pmStore } from '../utils/pmStore'

// Text left unsent in Claude's input box, or its queue (WHR-286):
// action "send" (Enter), "clear" (empty the box) or "send-queued" (ctrl+enter).
// Sent: the user's own message, a coordinator's next finish answers it (pmFinish.ts).
export default defineApi(async (_event, b) => {
  const r = await coreDraft(coreDraftDeps(b.pane_id), b)
  if (b.action !== 'clear') await userWroteTo(pmStore(), findPane(String(b.pane_id))?.coreAddress).catch(() => {})
  return r
})

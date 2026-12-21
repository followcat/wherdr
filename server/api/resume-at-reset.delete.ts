// Cancel the snooze or resume set on a pane (?pane_id=…). A send already
// started is not stopped: { ok: false }.
import { resumeAtReset } from '../utils/resumeAtReset'

export default defineApi(async (event) => {
  const p = findPane(String(getQuery(event).pane_id || ''))
  return { ok: Boolean(p?.coreAddress && resumeAtReset().cancel(p.coreAddress)) }
})

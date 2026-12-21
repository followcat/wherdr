// Arm a snooze or a resume at the reset of the limit this pane shows
// (server/utils/resumeAtReset.ts): { pane_id, mode: 'snooze' | 'resume', text }.
// 'resume' types `text`, the message the person confirmed, once at the reset.
import { resumeAtReset } from '../utils/resumeAtReset'

export default defineApi(async (_event, b) => {
  const p = findPane(String(b.pane_id || ''))
  if (!p?.coreAddress) throw new HerdrError('not_found', 'Terminal not found')
  const mode = b.mode === 'resume' ? 'resume' : b.mode === 'snooze' ? 'snooze' : null
  if (!mode) throw new HerdrError('bad_mode', 'Unknown mode')
  return { ok: true, arm: await resumeAtReset().arm(p, mode, typeof b.text === 'string' ? b.text : undefined) }
})

// Claude Code's jobs still running in the background, with their latest output (WHR-625).
import { publicJob } from '../utils/claudeJobs'

export default defineApi(async (event) => {
  const p = findPane(String(getQuery(event).pane || ''))
  if (!p) throw new HerdrError('bad_pane', 'Pane not found')
  return { jobs: p.agent === 'claude' ? (await transcripts.jobs(p)).map(publicJob) : [] }
})

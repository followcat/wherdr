// A worker's conversation, kept on its run (Run.session) to be taken up again.
// Claude's id is pinned at launch (sessionNow: the one it moved to). omp's is its session file, read once omp has
// written it from what omp records for its terminal (transcripts.ts, ompSession): every
// minute, and right before its agent is ended. The folder's newest file is
// only a guess (its reviewer works in the same folder), so it is never kept.
import { sameAgent, workerPlan, type Run } from '../../shared/pm/run'
import type { CoreAdminDeps } from './coreCreate'
import { AGENT_CHANGED, exec, runOn, sessionNow, type PmLaunchDeps } from './pmLaunch'
import { namedAgents } from './settings'

// The run with the session its omp worker is in now; as it was when that is not known for certain.
// alive: its terminal was just seen to run, whatever the run says (a stop whose kill failed).
// One it left for a session that cannot be kept (not on disk, another folder's) is forgotten: never the wrong one.
export async function noteSession(deps: Pick<PmLaunchDeps, 'store'> & Partial<Pick<CoreAdminDeps, 'panes' | 'ompSession'>>, run: Run, alive = false): Promise<Run> {
  if (run.program !== 'omp' || run.role !== 'worker' || (run.state === 'ended' && !alive) || !run.terminal) return run
  const pane = deps.ompSession && deps.panes?.().find(p => p.coreAddress === run.terminal)
  const found = pane ? await deps.ompSession!(pane).catch(() => null) : null
  if (!found) return run
  // Kept only in omp's folder for its directory, reached through no link (transcripts.ts, ompSession).
  const session = found.file ?? undefined
  if (session === run.session) return run
  // On the run as it is at the write: it may have ended during the read.
  const over = (r: Run) => (alive ? !!r.terminal && r.terminal !== run.terminal : r.state === 'ended' || r.terminal !== run.terminal)
  const saved = await deps.store.updateRun(run.id, r => (over(r) ? null : { ...r, terminal: run.terminal, session }))
  return saved ?? run
}

export async function noteSessions(deps: PmLaunchDeps) {
  await Promise.all((await deps.store.runs()).map(r => noteSession(deps, r)))
}

// Run on its machine right before the resume: 3, the file is gone or empty; 4, it is a link, or its
// folder, resolved (cd -P: realpath is missing on older macOS), is not that folder right under omp's
// resolved sessions root (a link leading out of it).
export const SESSION_CHECK = `[ -s "$1" ] || exit 3
dir=\${1%/*}
[ ! -L "$1" ] && d=$(cd -P -- "$dir" 2>/dev/null && pwd) && r=$(cd -P -- "$HOME/.omp/agent/sessions" 2>/dev/null && pwd) && [ "$d" = "$r/\${dir##*/}" ] || exit 4`

// What a start needs to take an ended worker's conversation up again; for omp, why
// it cannot (`lost`): another agent or model starts now (checked again at the launch, pmLaunch.ts),
// none recorded, its file gone from its machine, reached through a link, or not checked (SESSION_CHECK).
export async function keptSession(deps: PmLaunchDeps, worker: Run): Promise<{ session?: string, lost?: string }> {
  if (worker.program !== 'omp') return { session: await sessionNow(deps, worker) }
  const task = await deps.store.task(worker.task), t = task && await deps.store.workflow(task.project)
  const next = task && t ? workerPlan(t, task, await namedAgents()) : undefined
  if (next && 'program' in next && !sameAgent(next, worker)) return { lost: AGENT_CHANGED }
  if (!worker.session) return { lost: 'no omp session of it is known' }
  const seen = await Promise.resolve().then(() => exec(deps, runOn(deps, worker), SESSION_CHECK, [worker.session!])).catch(() => null)
  if (seen?.code === 3) return { lost: 'its omp session file is gone' }
  if (seen?.code === 4) return { lost: 'its omp session file is not in omp\'s sessions folder' }
  // Only a check that passed: one that timed out or failed proves nothing of where the file is.
  return seen?.code === 0 ? { session: worker.session } : { lost: 'its omp session file could not be checked on its machine' }
}

// Added to the log line of the start that could not take it up.
export const lostNote = (lost: string | undefined) => (lost ? `; its conversation could not be taken up again (${lost}): a new agent reads a handover note` : '')

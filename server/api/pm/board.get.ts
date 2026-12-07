// The board: each project's columns and every task's card.
// ?view=summary&projects=A,B: the lighter list of those projects' cards (shared/pm/boardSummary.ts);
// no query: the whole board, as ever.
import { board, boardSummary } from '../../utils/pmBoard'
import { pmStore } from '../../utils/pmStore'
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { HerdrError } from '../../utils/herdr'
import { parseBoardQuery, type BoardSummary } from '../../../shared/pm/boardSummary'
import type { Board } from '../../../shared/pm/board'

export default defineApi(async (event): Promise<Board | BoardSummary> => {
  const q = parseBoardQuery(getQuery(event))
  if ('refused' in q) throw new HerdrError('bad_input', q.refused)
  const machines = coreAdminDeps().machines()
  return q.view === 'summary' ? boardSummary(pmStore(), machines, q.projects) : board(pmStore(), machines)
})

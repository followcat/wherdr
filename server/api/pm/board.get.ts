// The board: each project's columns and every task's card.
// ?view=summary&projects=A,B&cards=active|done: the lighter list of those projects' cards (shared/pm/boardSummary.ts);
// no query: the whole board, as ever. Tagged (ETag): an unchanged board polled again is a 304 with no body (its readAt left out of the tag).
import { board, boardSummary } from '../../utils/pmBoard'
import { pmStore } from '../../utils/pmStore'
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { HerdrError } from '../../utils/herdr'
import { boardTagPart, parseBoardQuery, type BoardSummary } from '../../../shared/pm/boardSummary'
import type { Board } from '../../../shared/pm/board'

export default defineApi(async (event): Promise<Board | BoardSummary> => {
  const q = parseBoardQuery(getQuery(event))
  if ('refused' in q) throw new HerdrError('bad_input', q.refused)
  const machines = coreAdminDeps().machines()
  return q.view === 'summary' ? boardSummary(pmStore(), machines, q.projects, q.cards) : board(pmStore(), machines)
}, { etag: boardTagPart })

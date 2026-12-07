// The board's summary view, `GET /api/pm/board?view=summary&projects=A,B`: the cards of the
// named projects without what only a card's sheet needs (description, log, plan, step state,
// reports, times), each with the one native answer to "does this wait for the user" (`waitsOnYou`,
// the rule of Tasks to handle) and the user's snooze or dismissal (`hidden`). A pure projection of
// the cards the board already builds: the server (pmBoard.ts) picks the tasks, this keeps the shape.
import { cardStatus, needsPerson, waitsOnYou, type Card, type CardStatus, type BoardProject } from './board'
import { KEY_RE } from './project'

export const SUMMARY_VERSION = 1
// A filter names projects by the key they have now, the one they had before a rename or their
// fixed key (projectKey.ts projectOf); the longest key is 10 characters. A longer list is a mistake.
export const SUMMARY_MAX_PROJECTS = 64

// What a card tells without its sheet. Optional fields are absent when empty, as on the full card.
// `waitsOnYou` is the board's one rule (board.ts waitsOnYou): a badge, not done, not snoozed or
// dismissed, project management on, and either no agent working or a need only a person meets. `yourTurn` stays when it is
// hidden, so a consumer can say "snoozed" instead of "nothing".
export interface SummaryCard {
  id: string // the stored id: stable for good
  shown: string // the id as the user sees it now
  project: string // the project's fixed key
  color?: string
  title: string
  tags: string[]
  links: { label: string, url: string }[]
  kind?: 'feature'
  feature?: string
  column: string
  phase: Card['phase']
  step?: string
  holder: Card['holder']
  waitsOnYou: boolean
  yourTurn?: string
  hidden?: Card['hidden']
  needsHuman?: Card['needsHuman']
  needsPerson?: true // what needs a person whatever its agent does (a *Needs you now* item, a question, a red CI)
  userLabel?: string
  asks?: { kind: NonNullable<Card['asks']>['kind'], text: string } // the first line only: the whole question is on the card's sheet
  stopped?: Card['stopped']
  stall?: Card['stall']
  held?: string
  parked?: Card['parked']
  after?: string[]
  mergeAfter?: string[]
  sameFiles?: string
  queue?: number
  queueOut?: string
  status?: CardStatus // the card's status line, as the board words it
  prNow?: string
  pr?: Card['pr']
  branch?: string
  terminal?: string
  report?: { at: number, block: boolean } // a problem the user reported, open: its text is on the sheet
}

export interface BoardSummaryProject extends Pick<BoardProject, 'key' | 'label' | 'aliases' | 'name' | 'color' | 'kind' | 'workspace' | 'columns'> {}

// readAt: the server's clock when it read the tasks. archived: the count per named project, as on the full board.
export interface BoardSummary { v: typeof SUMMARY_VERSION, readAt: number, projects: BoardSummaryProject[], cards: SummaryCard[], archived: Record<string, number> }

export const summaryProject = (p: BoardProject): BoardSummaryProject => ({
  key: p.key, name: p.name, columns: p.columns,
  ...(p.label ? { label: p.label } : {}), ...(p.aliases ? { aliases: p.aliases } : {}), ...(p.color ? { color: p.color } : {}),
  ...(p.kind ? { kind: p.kind } : {}), ...(p.workspace ? { workspace: p.workspace } : {}),
})

// A card as the summary tells it. No agent's live state is known to the server (waitsOnYou's `working`).
// enabled: project management is on; off, nothing waits for the user (GET /api/pm/handle lists none), the card says the rest.
export function summaryCard(c: Card, enabled = true): SummaryCard {
  const status = cardStatus(c)
  return {
    id: c.id, shown: c.shown, project: c.project, ...(c.color ? { color: c.color } : {}), title: c.title, tags: c.tags, links: c.links,
    ...(c.kind ? { kind: c.kind } : {}), ...(c.feature ? { feature: c.feature } : {}),
    column: c.column, phase: c.phase, ...(c.step ? { step: c.step } : {}), holder: c.holder,
    waitsOnYou: enabled && waitsOnYou(c),
    ...(c.yourTurn ? { yourTurn: c.yourTurn } : {}), ...(c.hidden ? { hidden: c.hidden } : {}),
    ...(c.needsHuman ? { needsHuman: c.needsHuman } : {}), ...(needsPerson(c) ? { needsPerson: true as const } : {}),
    ...(c.userLabel ? { userLabel: c.userLabel } : {}),
    ...(c.asks ? { asks: { kind: c.asks.kind, text: c.asks.text } } : {}),
    ...(c.stopped ? { stopped: c.stopped } : {}), ...(c.stall ? { stall: c.stall } : {}), ...(c.held ? { held: c.held } : {}),
    ...(c.parked ? { parked: c.parked } : {}), ...(c.after ? { after: c.after } : {}), ...(c.mergeAfter ? { mergeAfter: c.mergeAfter } : {}),
    ...(c.sameFiles ? { sameFiles: c.sameFiles } : {}), ...(c.queue ? { queue: c.queue } : {}), ...(c.queueOut ? { queueOut: c.queueOut } : {}),
    ...(status ? { status } : {}), ...(c.prNow ? { prNow: c.prNow } : {}), ...(c.pr ? { pr: c.pr } : {}), ...(c.branch ? { branch: c.branch } : {}),
    ...(c.terminal ? { terminal: c.terminal } : {}),
    ...(c.report ? { report: { at: c.report.at, block: c.report.block } } : {}),
  }
}

export type BoardQuery = { view: 'full' } | { view: 'summary', projects?: string[] } | { refused: string }

// The query of GET /api/pm/board. None, or `view=full`: the whole board, as it always was (any other
// parameter is ignored, as before). `view=summary` takes only `projects`, a comma-separated list of
// project keys; an unknown parameter, a repeated one, an empty name or a name that is no key is
// refused, so a typo never reads as "no filter". `projects` without `view=summary` is refused too: the
// full board has no filter, and a consumer that sent one would take everything for a filtered answer.
export function parseBoardQuery(q: Record<string, unknown>): BoardQuery {
  const view = q.view
  if (view === undefined && q.projects === undefined) return { view: 'full' }
  if (view !== undefined && view !== 'summary' && view !== 'full') return { refused: 'view: summary or full' }
  if (view !== 'summary') return q.projects === undefined ? { view: 'full' } : { refused: 'projects: only with view=summary' }
  const unknown = Object.keys(q).find(k => k !== 'view' && k !== 'projects')
  if (unknown !== undefined) return { refused: `Unknown parameter: ${unknown.slice(0, 40)}` }
  if (q.projects === undefined) return { view: 'summary' }
  if (typeof q.projects !== 'string') return { refused: 'projects: one comma-separated list' }
  const names = q.projects.split(',').map(n => n.trim().toUpperCase())
  if (names.some(n => !KEY_RE.test(n))) return { refused: 'projects: comma-separated project keys' }
  if (names.length > SUMMARY_MAX_PROJECTS) return { refused: `projects: at most ${SUMMARY_MAX_PROJECTS}` }
  return { view: 'summary', projects: [...new Set(names)] }
}

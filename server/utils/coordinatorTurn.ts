// The coordinator's turn, noted by whatever delivers a message to it: the user's
// message from the interface (with its text) or an engine wake; relay and
// card (shared/pm/coordinator.ts Turn) are refused by every user-only gate.
import { FIRST_REPLY, type NotedTurn } from '../../shared/pm/coordinator'
import { WORKSPACE_FIRST } from '../../shared/pm/workspace'
import { cardNoteOf } from '../../shared/uiActions'
import { HerdrError } from './herdr'
import type { PmStore } from './pmStore'

// look: a look-for-new-work wake, whose turn counts the tasks it adds.
// The user's message is kept whole (a long one too) for the proposal it may lead to;
// a relay's or a card's, for the log only.
const SAID_MAX = 8000
// tab: the home tab the user has open (Alfred's `groups` and `brief` read it).
export async function noteTurn(store: Pick<PmStore, 'coordinator' | 'saveCoordinator'>, key: string, kind: NotedTurn, said?: string, look = false, tab?: string) {
  const c = await store.coordinator(key)
  if (!c) throw new HerdrError('not_found', 'No coordinator for this project')
  const at = Date.now()
  await store.saveCoordinator({ ...c, turn: { kind, at, ...(kind !== 'wake' && said ? { said: said.slice(0, SAID_MAX) } : {}), ...(kind === 'wake' && look ? { look: true as const } : {}) }, ...(kind !== 'wake' ? { userAt: at } : {}), ...(kind === 'relay' || kind === 'card' ? { relayedAt: at } : {}), ...(tab ? { openTab: tab } : {}) })
}

// A start's first messages (replayed or sent again): starting the coordinator is the
// user's request, so its first reply's workflow proposal follows the user's turn.
// A replayed message keeps no more than it can show it came with (WHR-512): the
// start's own proposal, the user's; card notes, a card's; anything else (a relay,
// a report), a relay's.
export function firstTurnKind(texts: string[]): 'user' | 'card' | 'relay' {
  if (texts.some(x => x === FIRST_REPLY || x === WORKSPACE_FIRST)) return 'user'
  return texts.every(x => cardNoteOf(x) !== null) ? 'card' : 'relay'
}

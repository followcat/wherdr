// Tasks to review (ReviewCard.vue, ReviewSheet.vue): the sheet open or not and
// its filter, kept on the server like the Board's project picker: Follow tab,
// All, a project (`p:KEY`) or a machine group (its id); null until the user
// picks (then Follow tab).
import { unseenMerge, waitsOnYou, type Card } from '#shared/pm/board'
import { endsItself } from '#shared/pm/run'
import type { SummaryCard } from '#shared/pm/boardSummary'
import { syncedRef } from './useSyncedSettings'

export const REVIEW_FOLLOW = 'follow'
export const REVIEW_ALL = 'all'
export const reviewOpen = ref(false)
// focused: opened from Home's card under a project tab, the sheet then follows
// that tab (projectFocus), like the card; anywhere else (a #/review link, the
// board, the command menu) it lists every project.
export const reviewFocused = ref(false)
export const showReview = (v = true, focused = false) => { reviewOpen.value = v; reviewFocused.value = v && focused }
// A card the sheet lists (before what it handled itself): the board's To review counts the same, as
// Home's card and the coordinators' rows do (waitsOnYou): not what the user snoozed or dismissed, nor
// a task whose agent works.
export const reviewWaits = (c: Card) => waitsOnYou(c, taskAgentWorking)
// The same rule on the board's summary card, which says needsPerson itself.
export const reviewWaitsSummary = (c: SummaryCard) => ((!!c.yourTurn && !c.state?.done) || unseenMerge(c)) && !c.hidden && !endsItself(c.asks) && (!taskAgentWorking(c.id) || !!c.needsPerson)
export const reviewFilter = syncedRef<string | null>('reviewFilter', raw => raw || null, v => v || null)

// The filter as it applies: a group or project removed since it was picked falls back to the default.
export const reviewPick = (known: (v: string) => boolean) => {
  const saved = reviewFilter.value
  return saved && (saved === REVIEW_FOLLOW || saved === REVIEW_ALL || known(saved)) ? saved : REVIEW_FOLLOW
}

// Whether a project's tasks show under that filter: Follow tab, the home tabs'
// projects as Home's card counts them (the machine tab, projectOnBar, and once
// opened from that card the project tab, projectInFocus), every project, one
// project, or the projects on a group's machines.
export function reviewShows(pick: string, project: string) {
  if (pick === REVIEW_ALL) return true
  if (pick === REVIEW_FOLLOW) return projectOnBar(project) && (!reviewFocused.value || projectInFocus(project))
  if (pick.startsWith('p:')) return pick.slice(2) === project
  const group = machineGroups.value.find(g => g.id === pick)
  return !group || projectOnBarItem(project, pick)
}

// What happened to a task that left the open list elsewhere (`was` as last shown,
// `now` as the board reads it, undefined once off the board): the muted
// *Handled elsewhere* line that keeps it on screen.
export function handledElsewhere(was: Card, now: Card | undefined) {
  if (!now) return 'removed from the board'
  if (unseenMerge(was) && !unseenMerge(now)) return 'seen'
  if (now.state?.done) return 'done'
  if (now.stopped) return 'stopped'
  if (now.yourTurn) return 'no longer under this filter'
  if (was.asks?.kind === 'question') return 'question answered'
  return `moved on to ${now.column}`
}

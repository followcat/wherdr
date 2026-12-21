// A task's whole card, read on its own from GET /api/pm/archived?id= (any task,
// archived ones too: shared/pm/archive.ts): the board's sheet (its lanes read only
// the summary), a sheet opened by a link, a notification or a chat's task card. Read
// once per id, again after an action in a task's sheet or on readCard; the last card
// stays shown while it is read again.
import type { Card } from '#shared/pm/board'

const known = reactive(new Map<string, Card | null>())
// One read per id at a time; one asked meanwhile (after an action) is sent once it ends, so an
// answer sent before the action never stays shown.
const asking = new Map<string, boolean>() // id → asked again while in flight
function ask(id: string) {
  if (asking.has(id)) { asking.set(id, true); return }
  asking.set(id, false)
  api<{ card: Card | null }>(`/api/pm/archived?id=${encodeURIComponent(id)}`)
    .then(r => known.set(id, r.card), () => { if (!known.has(id)) known.set(id, null) })
    .finally(() => { const again = asking.get(id); asking.delete(id); if (again) ask(id) })
}
// Read this task's card again (a sheet left open while its board polls).
export const readCard = (id: string) => ask(id)
// Read at least once: a null card is then unknown, or could not be read.
export const cardRead = (id: string) => known.has(id)
// A card already in hand (a row of the archived sheet): no read.
export const keepArchivedCard = (c: Card) => { known.set(c.id, c) }
// What a task's sheet shows while its whole card is read, so it opens at once: the summary's title, id
// and badge when the board's summary has it, else its id alone. None once read (an unknown task).
type Head = Pick<Card, 'id' | 'shown' | 'project' | 'title' | 'color' | 'column' | 'phase' | 'holder' | 'tags' | 'links'>
export function cardHead(id: string, cards: Head[] | undefined, stored = id): Card | null {
  if (known.has(id)) return null
  const c: Head = cards?.find(x => x.id === stored || x.shown === id) ?? { id: stored, shown: id, project: '', title: '', column: '', phase: 'todo', holder: 'none', tags: [], links: [] }
  return { id: c.id, shown: c.shown, project: c.project, title: c.title, color: c.color, column: c.column, phase: c.phase, holder: c.holder, tags: c.tags, links: c.links, description: '', log: [], plan: [] }
}

// id: the task asked for; missing: the board is read and does not have it.
export function useArchivedCard(id: () => string | null, missing: () => boolean) {
  watchEffect(() => { const v = id(); if (v && missing() && !known.has(v)) ask(v) })
  watch(taskSheetTick, () => { for (const v of known.keys()) ask(v) })
  return computed(() => { const v = id(); return v && missing() ? known.get(v) ?? null : null })
}

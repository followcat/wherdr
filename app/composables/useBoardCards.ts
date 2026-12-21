// A task's card for a task card in the chats (ChatTaskCard.vue) and a task agent's
// pill (TaskPill.vue): that card alone (useArchivedCard, GET /api/pm/archived?id=),
// read again every 15 s while it shows and the page is visible, and after an
// action in a task's sheet. Not the whole board, which grows with every task.
import type { Card } from '#shared/pm/board'

// The card of a task, by any key its project had, archived ones too; undefined until it is read, null when unknown.
export function useBoardCard(id: MaybeRefOrGetter<string>) {
  let timer: ReturnType<typeof setInterval> | undefined
  onMounted(() => {
    timer = setInterval(() => { const v = toValue(id); if (v && !document.hidden) readCard(v) }, 15_000)
  })
  onBeforeUnmount(() => clearInterval(timer))
  const card = useArchivedCard(() => toValue(id) || null, () => true)
  return computed<Card | null | undefined>(() => (cardRead(toValue(id)) ? card.value : undefined))
}

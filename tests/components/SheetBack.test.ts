// WHR-658: on a phone, the back gesture closes the topmost open window (Tasks
// to review, the menu, a confirmation) and leaves the route as it was; a sheet
// keeps its layout, and what is typed in it, when a large phone is rotated.
import { h } from 'vue'
import { expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import AppSheet from '~/components/AppSheet.vue'
import ConfirmSheet from '~/components/ConfirmSheet.vue'
import MenuSheet from '~/components/MenuSheet.vue'
import ReviewSheet from '~/components/ReviewSheet.vue'
import { reviewOpen, showReview } from '~/composables/useReview'
import { askConfirm, menuState, openMenu } from '~/composables/useUi'

registerEndpoint('/api/pm/board', () => ({ projects: [], cards: [] }))
registerEndpoint('/api/pm/handle', () => [])

// A phone, until `rotate()` turns it to a wide landscape (a computer's layout).
let phone = true
const listeners = new Set<(e: { matches: boolean }) => void>()
vi.spyOn(window, 'matchMedia').mockImplementation(q => ({
  get matches() { return phone }, media: q,
  addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn), removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
}) as unknown as MediaQueryList)
const rotate = () => { phone = !phone; listeners.forEach(fn => fn({ matches: phone })) }
const settle = () => new Promise(r => setTimeout(r, 30))
const depth = () => history.state?.wherdrSheet ?? 0

it('the back gesture closes Tasks to review, the menu, then a confirmation on top of it, and the route stays', async () => {
  const router = useRouter()
  const review = await mountSuspended({ setup: () => () => (reviewOpen.value ? h(ReviewSheet, { onClosed: () => showReview(false) }) : null) }, { attachTo: document.body })
  const menu = await mountSuspended(MenuSheet, { attachTo: document.body })
  const confirm = await mountSuspended(ConfirmSheet, { attachTo: document.body })

  const route = router.currentRoute.value.fullPath
  const length = history.length
  showReview()
  await vi.waitFor(() => expect(depth()).toBe(1))
  expect(history.length).toBe(length + 1)
  history.back()
  await vi.waitFor(() => expect(reviewOpen.value).toBe(false))
  await settle()
  expect([router.currentRoute.value.fullPath, depth()]).toEqual([route, 0])

  // The menu, then a confirmation asked from it: one entry each, back closes the top one.
  openMenu([{ label: 'Close' }])
  await vi.waitFor(() => expect(depth()).toBe(1))
  const answer = askConfirm('Close it?', 'Close')
  await vi.waitFor(() => expect(depth()).toBe(2))
  history.back()
  expect(await answer).toBe(false)
  await settle()
  expect([menuState.open, depth(), router.currentRoute.value.fullPath]).toEqual([true, 1, route])
  history.back()
  await vi.waitFor(() => expect(menuState.open).toBe(false))
  await settle()
  expect([depth(), router.currentRoute.value.fullPath]).toEqual([0, route])

  // Closed another way, its entry is taken back: one back then leaves the page.
  openMenu([{ label: 'Close' }])
  await vi.waitFor(() => expect(depth()).toBe(1))
  menuState.open = false
  await vi.waitFor(() => expect(depth()).toBe(0))
  expect(router.currentRoute.value.fullPath).toBe(route)

  // A window opened while that back is still under way gets its entry once it lands.
  openMenu([{ label: 'Close' }])
  await vi.waitFor(() => expect(depth()).toBe(1))
  const go = history.go.bind(history)
  let land = () => {}
  const held = vi.spyOn(history, 'go').mockImplementation((n) => { land = () => go(n) })
  menuState.open = false
  await vi.waitFor(() => expect(held).toHaveBeenCalledWith(-1)) // asked for, not landed
  held.mockRestore()
  const late = askConfirm('Close it?', 'Close')
  await settle()
  land()
  await vi.waitFor(() => expect(depth()).toBe(1))
  await settle()
  expect(depth()).toBe(1)
  history.back()
  expect(await late).toBe(false)
  await settle()
  expect([depth(), router.currentRoute.value.fullPath]).toEqual([0, route])
  review.unmount(); menu.unmount(); confirm.unmount()
})

it('a rotation to a wide landscape keeps an open sheet and the note typed in it', async () => {
  const w = await mountSuspended(AppSheet, {
    props: { open: true, title: 'Send back' },
    slots: { default: () => h('textarea', { 'data-testid': 'note' }) },
    attachTo: document.body,
  })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="note"]')).toBeTruthy())
  const note = document.querySelector<HTMLTextAreaElement>('[data-testid="note"]')!
  note.value = 'The button is cut off'
  rotate()
  await settle()
  expect(document.querySelector('[data-testid="note"]')).toBe(note)
  expect(note.value).toBe('The button is cut off')
  w.unmount()
  rotate()
})

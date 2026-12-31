// WHR-294: Home's Tasks to review card counts what waits for the user on the
// home tab's projects; a tap opens the review sheet, one task at a time: Approve
// (Accept, the next one shows), Reject (a note and screenshots back to the worker),
// the others' own answers, previous and next (a task passed over stays), the keys,
// All done after the last; its filter follows the group tab by default.
import { afterEach, expect, it, vi } from 'vitest'
import { createError, readBody, setResponseStatus } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import ReviewCard from '~/components/ReviewCard.vue'
import MenuSheet from '~/components/MenuSheet.vue'
import ReviewSheet from '~/components/ReviewSheet.vue'
import { coordinators } from '~/composables/useCoordinators'
import { machineBarSaved, machineGroups } from '~/composables/useMachineBar'
import { reviewFilter, reviewOpen, showReview } from '~/composables/useReview'
import { lightboxSrc, menuState } from '~/composables/useUi'
import { taskSheetTick } from '~/composables/useTaskSheet'
import { setToaster } from '~/composables/useHerdr'
import { toHandle, type Card } from '#shared/pm/board'

// Home's card, and the sheet as app.vue shows it.
const Home = defineComponent({ setup: () => () => [h(ReviewCard), reviewOpen.value ? h(ReviewSheet, { onClosed: () => showReview(false) }) : null] })

const plan = [{ id: 'work', holder: 'worker', ends: 'report' }, { id: 'review', holder: 'reviewer', ends: 'verdict' }, { id: 'merge', holder: 'user', ends: 'user', action: { kind: 'github.merge' } }]
const card = (id: string, project: string, over: Partial<Card> = {}): Card => ({
  id, shown: id, project, title: `Task ${id}`, description: '', column: 'Merge', phase: 'your-turn', holder: 'user', tags: [], log: [],
  links: [{ label: 'PR', url: `https://example.com/o/r/pull/${id.length}` }], plan: plan as Card['plan'], yourTurn: 'Merge', userLabel: 'Accept', tldr: `What ${id} changes.`,
  state: { at: 2, started: true, proofs: {}, rounds: { review: 1 }, yourTurn: { reason: 'user', badge: 'Merge' }, shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] } },
  ...over,
})
let cards: Card[] = []
const accepted: string[] = []
registerEndpoint('/api/pm/board', () => ({ projects: [{ key: 'home', name: 'Home', columns: [], types: [] }, { key: 'work', name: 'Work', columns: [], types: [] }], cards }))
registerEndpoint('/api/pm/handle', () => toHandle(cards))
registerEndpoint('/api/pm/step-user', { method: 'POST', handler: async (e) => {
  const { id } = await readBody(e) as { id: string }
  if (id === 'HO-X') throw createError({ statusCode: 409, statusMessage: 'The PR has conflicts' })
  // A merge retried: the task moves on to Merging at once, its request runs on through the checks.
  if (id === 'HO-L') { cards = cards.map(c => (c.id === id ? { ...c, yourTurn: undefined, column: 'Merging', state: { ...c.state!, yourTurn: undefined, acting: true } } : c)); return new Promise(() => {}) }
  if (id === 'HO-R') return { task: { id, step: { yourTurn: { reason: 'action', badge: 'Merge refused: conflict' } } } }
  if (id === 'HO-S') await stepHeld
  accepted.push(id)
  cards = cards.filter(c => c.id !== id)
  return { task: { id } }
} })
let stepHeld: Promise<void> | undefined
const hid: Record<string, unknown>[] = []
registerEndpoint('/api/pm/review-hide', { method: 'POST', handler: async (e) => {
  const b = await readBody(e) as { id: string, until?: number, dismiss?: boolean, show?: boolean }
  hid.push(b)
  cards = cards.map(c => (c.id !== b.id ? c : b.show ? { ...c, hidden: undefined } : { ...c, hidden: b.dismiss ? { kind: 'dismissed' as const } : { kind: 'snoozed' as const, until: b.until! } }))
  return { ok: true }
} })
const seen: string[] = []
registerEndpoint('/api/pm/seen', { method: 'POST', handler: async (e) => {
  const { id } = await readBody(e) as { id: string }
  seen.push(id)
  cards = cards.map(c => (c.id === id ? { ...c, state: { ...c.state!, unseen: undefined } } : c))
  return { task: { id } }
} })
let sentBack: unknown
registerEndpoint('/api/pm/step-back', { method: 'POST', handler: async (e) => { sentBack = await readBody(e); return { task: {} } } })
afterEach(() => { menuState.open = false; hid.length = 0; reviewOpen.value = false; reviewFilter.value = null; accepted.length = 0 })

const sheet = () => document.querySelector('[data-testid="review-sheet"]')
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const shown = () => sheet()?.querySelector('[data-testid="review-item"]')?.getAttribute('data-task') ?? (q('review-done') ? 'done' : null)
const progress = () => q('review-progress')?.textContent

it('counts what waits on Home and reviews it one by one: Approve, Reject, the others\' own answers, previous, next and the keys', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home', { tldr: undefined, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Merge' } } }),
    card('HO-3', 'home', { yourTurn: 'Merge refused: conflict', state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: 'Merge refused: conflict' } } })]
  const w = await mountSuspended(Home)
  await expect.poll(() => w.find('[data-testid="review-count"]').exists() && w.find('[data-testid="review-count"]').text()).toBe('3')
  // The card names them: each id as its project's key badge.
  expect(w.findAll('[data-testid="review-ids"] [data-testid="project-badge"]').map(b => b.text())).toEqual(['HO-1', 'HO-2', 'HO-3'])
  await w.find('[data-testid="review-open"]').trigger('click')
  await expect.poll(shown).toBe('HO-1')
  // A task to approve: TL;DR, its screenshots, its PR and the verdict in one line.
  expect(sheet()!.querySelector('[data-testid="todo-tldr"]')?.textContent).toContain('What HO-1 changes.')
  expect(sheet()!.querySelectorAll('[data-testid="shot"]').length).toBe(1)
  expect([q('review-pr')?.textContent, q('review-verdict')?.textContent]).toEqual(['PR #4', 'Review passed, 1 send-back'])
  expect([progress(), q('review-skip')]).toEqual(['1 of 3', null]) // the arrows move on, no Skip

  q('review-next')!.click() // passed over, it stays
  await expect.poll(shown).toBe('HO-2')
  expect(q('shot')).toBeNull() // no screenshots
  q('review-prev')!.click()
  await expect.poll(shown).toBe('HO-1')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await expect.poll(shown).toBe('HO-2')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) // A: approve
  await expect.poll(shown).toBe('HO-3') // it leaves the list, the next one shows
  expect(accepted).toEqual(['HO-2'])
  expect(progress()).toBe('2 of 2')
  // The screenshot viewer open over it keeps its keys: no next, no approve behind it.
  lightboxSrc.value = '/shot.png'
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  await new Promise(r => setTimeout(r, 50))
  expect([shown(), accepted.length]).toEqual(['HO-3', 1])
  lightboxSrc.value = null
  // Anything else that waits shows its To do answers: a failed merge, Try again.
  expect([q('review-approve'), !!q('task-todo'), q('review-answer')?.textContent]).toEqual([null, true, 'Open the task'])
  q('todo-retry')!.click()
  await expect.poll(shown).toBe('done') // answered, read again: it left Your turn
  expect(accepted).toEqual(['HO-2', 'HO-3'])
  expect(q('review-done')!.textContent).toContain('1 passed over, still in the list.')
  q('review-restart')!.click()
  await expect.poll(shown).toBe('HO-1')

  // R: Reject, with a note and the screenshots that are wrong, back to its worker.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
  await expect.poll(() => !!q('review-reject')).toBe(true)
  const field = q('review-reject-note')!
  const note = (field.tagName === 'TEXTAREA' ? field : field.querySelector('textarea')!) as HTMLTextAreaElement
  note.value = 'The toggle is cut off'
  note.dispatchEvent(new Event('input'))
  q('task-report-shot')!.click()
  await expect.poll(() => q('review-reject-send')?.hasAttribute('disabled')).toBe(false)
  q('review-reject-send')!.click()
  await expect.poll(shown).toBe('done')
  expect(sentBack).toEqual({ id: 'HO-1', note: 'The toggle is cut off', seen: expect.any(String), shots: ['aaaaaaaaaaaa.png'] })
  expect(q('review-done')!.textContent).toContain('The engine takes over')
  w.unmount()
})

it('shows what to review below the TL;DR of a task to approve, once: one PR link, no screenshots chip above the gallery', async () => {
  const preview = 'https://example.com/preview/4'
  cards = [
    card('HO-1', 'home', { links: [{ label: 'PR', url: 'https://example.com/o/r/pull/4' }, { label: 'Preview', url: preview }] }),
    card('HO-2', 'home', { yourTurn: 'Read the notes, then pick', userLabel: 'Pick', links: [{ label: 'Notes', url: 'https://example.com/notes' }], plan: [plan[0], { id: 'pick', holder: 'user', ends: 'user' }] as Card['plan'], state: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Read the notes, then pick' } } }),
  ]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  const blocks = () => [...sheet()!.querySelectorAll('[data-testid="task-review"]')]
  const labels = () => [...blocks()[0]!.querySelectorAll('.tr-label')].map(l => l.textContent)
  expect(labels()).toEqual(['Preview'])
  expect(sheet()!.querySelectorAll('a[href="https://example.com/o/r/pull/4"]')).toHaveLength(1)
  expect(q('todo-tldr')!.compareDocumentPosition(blocks()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(blocks()[0]!.compareDocumentPosition(q('task-shots')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  // Another step of the user's: TaskTodo's, under its line.
  expect(labels()).toEqual(['Notes'])
  expect(q('task-badge')!.compareDocumentPosition(blocks()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  w.unmount()
})

it('shows what to review on an agent\'s question too: its report\'s address and its screenshots chip, no gallery there', async () => {
  cards = [card('HO-1', 'home', { yourTurn: 'Which port?', asks: { kind: 'question', text: 'Which port?' }, links: [], workReports: [{ at: 1, text: 'Ready on https://preview.example.test/home' }] as Card['workReports'] })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  expect(q('review-question')).not.toBeNull()
  expect(q('task-shots')).toBeNull()
  const rows = [...sheet()!.querySelectorAll('[data-testid="task-review-row"]')].map(r => [r.getAttribute('data-kind'), r.querySelector('.tr-label')!.textContent])
  expect(rows).toEqual([['shots', 'Screenshots (1)'], ['url', 'preview.example.test/home']])
  w.unmount()
})

it('follows the group tab by default, and keeps the filter picked', async () => {
  coordinators.value = [{ project: 'home', name: 'Home', machines: ['laptop'] }, { project: 'work', name: 'Work', machines: ['office'] }]
  machineGroups.value = [{ id: '*group:personal', name: 'Personal', machines: ['laptop'] }, { id: '*group:work', name: 'Work', machines: ['office'] }]
  cards = [card('HO-1', 'home'), card('HO-2', 'home', { userLabel: 'Create these tasks', plan: [plan[0], { id: 'pick', holder: 'user', ends: 'user' }] as Card['plan'], state: { at: 1, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'user', badge: 'Pick the tasks' } } }), card('WK-1', 'work')]
  try {
    machineBarSaved.value = '*group:personal'
    reviewOpen.value = true
    const w = await mountSuspended(Home)
    await expect.poll(() => w.find('[data-testid="review-count"]').exists() && w.find('[data-testid="review-count"]').text()).toBe('2')
    await expect.poll(shown).toBe('HO-1')
    q('review-next')!.click()
    await expect.poll(shown).toBe('HO-2')
    // Another step of the user's keeps its own button: no Approve.
    expect([q('review-approve'), q('review-answer')?.textContent]).toEqual([null, 'Open the task'])
    expect(q('review-more')).toBeNull() // WHR-778: the other projects' line waits for All done
    q('review-next')!.click()
    await expect.poll(() => q('review-more')?.textContent).toBe('1 more in other projectsShow')
    q('review-show-others')!.click() // the other tab's task after the tab's own, marked
    await expect.poll(shown).toBe('WK-1')
    expect(q('review-other-project')?.textContent).toBe('Other project: Work')
    machineBarSaved.value = '*group:work' // the tab changes: the sheet follows it, from its first
    await expect.poll(shown).toBe('WK-1')
    expect(q('review-other-project')).toBeNull()
    reviewFilter.value = 'p:home' // one project, kept like the Board's picker
    await expect.poll(shown).toBe('HO-1')
    reviewFilter.value = '*group:work' // one group, whatever the tab
    machineBarSaved.value = '*group:personal'
    await expect.poll(shown).toBe('WK-1')
    reviewFilter.value = 'all'
    await expect.poll(progress).toBe('1 of 3')
    // WHR-401: each option counts what waits under it, in a grey chip after the name; none at 0,
    // listed after those with tasks (groups still before projects); the closed picker too.
    cards = [...cards, card('WK-2', 'work'), card('OT-1', 'other', { yourTurn: undefined })]
    machineGroups.value = [{ id: '*group:spare', name: 'Spare', machines: ['spare'] }, ...machineGroups.value]
    taskSheetTick.value++
    await expect.poll(() => q('review-filter')?.querySelector('[data-testid="option-count"]')?.textContent).toBe('4')
    q('review-filter')!.click()
    const options = () => [...document.querySelectorAll('[role="option"]')].map(o => [o.querySelector('[data-testid="option-label"]')?.textContent, o.querySelector('[data-testid="option-count"]')?.textContent ?? ''])
    await expect.poll(() => options().length).toBe(7)
    expect(options()).toEqual([['Follow tab', '2'], ['All', '4'], ['Personal', '2'], ['Work', '2'], ['Spare', ''], ['Home', '2'], ['Work', '2']])
    w.unmount()
  } finally { coordinators.value = []; machineGroups.value = []; machineBarSaved.value = null }
})

it('confirms Approve, then slides to the next task; a failure stays put; reduced motion fades', async () => {
  cards = [card('HO-1', 'home'), card('HO-X', 'home'), card('HO-3', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  expect(q('review-stage')!.dataset.motion).toBe('slide')
  q('review-approve')!.click()
  // Approved on its button, the same task still there, then the next one.
  await expect.poll(() => q('review-approve')?.textContent).toBe('Approved')
  expect([shown(), progress()]).toEqual(['HO-1', '1 of 3'])
  await expect.poll(shown).toBe('HO-X')
  expect([progress(), q('review-approve')?.textContent]).toEqual(['1 of 2', 'Approve'])
  q('review-approve')!.click() // refused by the server: the error, the same task, no confirmation
  await expect.poll(() => !!q('review-error')).toBe(true)
  await new Promise(r => setTimeout(r, 500))
  expect([shown(), q('review-approve')?.textContent]).toEqual(['HO-X', 'Approve'])
  w.unmount()

  const mm = vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
  try {
    const r = await mountSuspended(Home)
    await expect.poll(() => q('review-stage')?.dataset.motion).toBe('fade')
    r.unmount()
  } finally { mm.mockRestore() }
})

it('a task merged on GitHub before the user looked: done, its badge and screenshots, only Approve, which takes it off the list', async () => {
  cards = [card('HO-M', 'home', { yourTurn: undefined, userLabel: undefined, column: 'Done', phase: 'done', state: { at: 2, started: true, done: true, unseen: { at: 1 }, proofs: {}, rounds: { review: 1 }, shots: { work: [{ file: 'aaaaaaaaaaaa.png', phase: 'after', at: 1 }] } } })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-M')
  expect(q('review-unseen')?.textContent).toBe('Merged on GitHub before you looked')
  expect(sheet()!.querySelectorAll('[data-testid="shot"]').length).toBe(1)
  expect([!!q('review-approve'), q('review-reject-open'), q('review-answer'), !!q('review-actions')]).toEqual([true, null, null, true])
  q('review-approve')!.click()
  await expect.poll(() => q('review-approve')?.textContent).toBe('Approved')
  await expect.poll(shown).toBe('done')
  expect(seen).toEqual(['HO-M'])
  w.unmount()
})

it('keeps its order while open: a new task goes at the end, the one on screen stays, handled elsewhere with a muted line', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home'), card('HO-3', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  // A task ready meanwhile, first on the board: appended, the task on screen stays.
  cards = [card('HO-0', 'home'), ...cards]
  taskSheetTick.value++
  await expect.poll(progress).toBe('2 of 4')
  expect(shown()).toBe('HO-2')
  // A screenshot opened and closed: the same task.
  lightboxSrc.value = '/shot.png'
  lightboxSrc.value = null
  taskSheetTick.value++
  await new Promise(r => setTimeout(r, 50))
  expect([shown(), progress()]).toEqual(['HO-2', '2 of 4'])
  // Merged elsewhere: it stays with what happened; another one just drops out.
  cards = cards.filter(c => c.id !== 'HO-3').map(c => (c.id === 'HO-2' ? { ...c, yourTurn: undefined, state: { ...c.state!, done: true } } : c))
  taskSheetTick.value++
  await expect.poll(() => q('review-gone')?.textContent).toBe('Handled elsewhere: done')
  expect([shown(), progress(), q('review-approve')]).toEqual(['HO-2', '2 of 3', null])
  q('review-next')!.click() // moved on: it leaves the list
  await expect.poll(shown).toBe('HO-0')
  expect([progress(), q('review-gone')]).toEqual(['2 of 2', null])
  // A merge refused here, then handled elsewhere: still kept, with its line.
  cards = [...cards, card('HO-R', 'home')]
  taskSheetTick.value++
  await expect.poll(progress).toBe('2 of 3')
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-R')
  q('review-approve')!.click()
  await expect.poll(() => !!q('review-refused')).toBe(true)
  cards = cards.filter(c => c.id !== 'HO-R')
  taskSheetTick.value++
  await expect.poll(() => q('review-gone')?.textContent).toBe('Handled elsewhere: removed from the board')
  expect(shown()).toBe('HO-R')
  w.unmount()
  // Closed and opened again: the board's order.
  const again = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-0')
  expect(progress()).toBe('1 of 2')
  again.unmount()
})

it('asks the agent to fix a blocked merge: it leaves at once, and comes back on the agent\'s question', async () => {
  const conflict = 'Merge: The PR conflicts with its target branch'
  const blocked = (badge: string) => card('HO-F', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error: badge } } })
  cards = [blocked(conflict), card('HO-2', 'home')]
  const asked: string[] = []
  registerEndpoint('/api/pm/agent-fix', { method: 'POST', handler: async (e) => { asked.push((await readBody(e) as { id: string }).id); return { task: {} } } })
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-F')
  // Ask the agent to fix it first; Try again stays, secondary.
  expect(q('todo-fix')?.textContent).toBe('Ask the agent to fix it')
  expect(q('todo-retry')?.className).not.toContain('bg-primary')
  q('todo-fix')!.click()
  await expect.poll(() => q('review-fixing')?.textContent).toBe('The agent is fixing it')
  await expect.poll(shown, { timeout: 3000 }).toBe('HO-2') // off the list, even before the board says so
  expect([asked, progress()]).toEqual([['HO-F'], '1 of 1'])
  // The agent asks a question: its badge changed, back at the end of the list.
  cards = [{ ...blocked(conflict), yourTurn: 'Its agent asks a question' }, cards[1]!]
  taskSheetTick.value++
  await expect.poll(progress).toBe('1 of 2')
  w.unmount()
})

// WHR-857: Try again's request lasts as long as the merge (the PR's checks): the button loads
// only until the task is seen to move on, then says Started and the sheet goes on.
it('stops Try again loading once the task moved on, while its merge still runs, goes to All done, and a later failure comes back', async () => {
  const badge = 'Merge: GitHub rate limit exceeded'
  cards = [card('HO-L', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error: 'API rate limit exceeded' } } })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-L')
  q('todo-retry')!.click()
  await expect.poll(() => !!q('step-user-busy') && cards[0]!.column).toBe('Merging')
  // The board reads it at Merging: it went through, though its request is still pending.
  taskSheetTick.value++
  await expect.poll(() => q('todo-retry')?.textContent).toBe('Started')
  expect(q('step-user-busy')).toBeNull()
  await expect.poll(shown).toBe('done')
  w.unmount()
})

it('brings back a retried task whose merge fails again while Started shows, even with the same badge', async () => {
  const badge = 'Merge: GitHub rate limit exceeded'
  const blocked = () => card('HO-L', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error: 'API rate limit exceeded' } } })
  cards = [blocked()]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-L')
  q('todo-retry')!.click()
  await expect.poll(() => cards[0]!.column).toBe('Merging')
  taskSheetTick.value++
  await expect.poll(() => q('todo-retry')?.textContent).toBe('Started')
  // It fails again before the confirmation ends: a new wait, back in the open sheet.
  cards = [blocked()]
  taskSheetTick.value++
  await new Promise(r => setTimeout(r, 600)) // past the confirmation
  taskSheetTick.value++ // read again: still there
  await new Promise(r => setTimeout(r, 100))
  expect([shown(), q('todo-retry')?.textContent]).toEqual(['HO-L', 'Try again'])
  // The merge fails later: the task comes back to the open sheet with its new block.
  const again = 'Merge: GitHub did not answer'
  cards = [card('HO-L', 'home', { yourTurn: again, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: again, error: 'bad gateway' } } })]
  taskSheetTick.value++
  await expect.poll(shown).toBe('HO-L')
  expect(q('todo-retry')?.textContent).toBe('Try again')
  w.unmount()
})

it('a merge refused outside the code (herdr-core, the network) or for an unknown reason has Try again first, and no Ask the agent to fix it', async () => {
  const error = 'merge: herdr-core rejected the request (unavailable)', badge = `Merge: ${error}`
  cards = [card('HO-C', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error } } })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-C')
  expect(q('todo-retry')?.className).toContain('bg-primary')
  expect(q('todo-fix')).toBeNull()
  // Failed for a reason nobody knows: said in words, Try again only, the raw text under Details.
  cards = [card('HO-C', 'home', { yourTurn: 'Merge: merge: exit code 1', state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge: 'Merge: merge: exit code 1', error: 'merge: exit code 1' } } })]
  taskSheetTick.value++
  await expect.poll(() => q('todo-block-detail')?.textContent).toContain('merge: exit code 1')
  expect([q('task-badge')?.textContent?.startsWith('The step\'s action failed'), q('todo-fix'), q('todo-retry')?.className.includes('bg-primary')]).toEqual([true, null, true])
  w.unmount()
})

it('says a block in plain words under a Blocked label, with only the buttons that end it, the recommended one first', async () => {
  const error = "pr: invalid character 'S' looking for beginning of value", badge = `PR: ${error}`
  const why = 'The agent refused model x (codex): start it again with another model.'
  cards = [card('HO-G', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error } } }),
    card('HO-M', 'home', { yourTurn: why, holder: 'reviewer', userLabel: undefined, terminal: 'h/t1', state: { at: 1, started: true, proofs: {}, rounds: {} } })]
  const continued: string[] = []
  registerEndpoint('/api/pm/model-continue', { method: 'POST', handler: async (e) => { continued.push((await readBody(e) as { id: string }).id); return { task: {} } } })
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-G')
  const acts = () => [...document.querySelectorAll<HTMLElement>('[data-act]')].map(b => [b.dataset.act, b.className.includes('bg-primary')])
  // A GitHub hiccup: Try again first, then Open the PR; no Ask the agent to fix it, the raw text under Details.
  expect(q('task-badge')?.textContent).toBe('GitHub did not answer properly: try again in a minute.')
  expect(q('todo-block')?.textContent).toContain('Blocked')
  expect(q('todo-block-detail')?.textContent).toContain(error)
  expect(acts()).toEqual([['retry', true], ['pr', false]])
  // A model refusal: Continue with the same model, first.
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-M')
  expect(acts()).toEqual([['continue', true]])
  q('todo-continue')!.click()
  await expect.poll(() => continued).toEqual(['HO-M'])
  w.unmount()
})

it('copies the task id from its badge, with the Copied toast, and the task stays on screen', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home')]
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  const added: { title: string }[] = []
  setToaster({ add: (x: { title: string }) => added.push(x), clear: () => {} } as unknown as Parameters<typeof setToaster>[0])
  const w = await mountSuspended(Home)
  await expect.poll(() => w.find('[data-testid="review-open"]').exists()).toBe(true)
  await w.find('[data-testid="review-open"]').trigger('click')
  await expect.poll(shown).toBe('HO-1')
  const badge = sheet()!.querySelector<HTMLElement>('.review-head [data-testid="project-badge"]')!
  expect([badge.getAttribute('role'), badge.getAttribute('aria-label')]).toEqual(['button', 'Copy HO-1'])
  badge.click()
  await expect.poll(() => added.map(x => x.title)).toEqual(['Copied: HO-1'])
  expect(writeText).toHaveBeenCalledWith('HO-1')
  expect(shown()).toBe('HO-1')
  setToaster(null as unknown as Parameters<typeof setToaster>[0])
  vi.unstubAllGlobals()
  w.unmount()
})

it('snoozes or dismisses an item for the user only: it leaves the list and the counts, Show brings it back', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home'), card('HO-3', 'home')]
  const w = await mountSuspended(Home)
  await expect.poll(() => w.find('[data-testid="review-count"]').exists() && w.find('[data-testid="review-count"]').text()).toBe('3')
  await w.find('[data-testid="review-open"]').trigger('click')
  await expect.poll(shown).toBe('HO-1')
  expect(q('review-hidden')).toBeNull()
  q('review-dismiss')!.click()
  await expect.poll(shown).toBe('HO-2') // off the list at once
  expect(hid).toEqual([{ id: 'HO-1', dismiss: true }])
  await expect.poll(() => q('review-hidden')?.textContent).toContain('1 hidden')
  expect(progress()).toBe('1 of 2')
  await expect.poll(() => w.find('[data-testid="review-count"]').text()).toBe('2') // Home's count follows

  q('review-snooze')!.click() // a clock: 1 hour, 4 hours, until tomorrow
  await expect.poll(() => menuState.items.map(i => i.label)).toEqual(['1 hour', '4 hours', 'Until tomorrow'])
  const before = Date.now()
  menuState.items[1]!.run!()
  await expect.poll(shown).toBe('HO-3')
  const snoozed = hid[1] as { id: string, until: number }
  expect(snoozed.id).toBe('HO-2')
  expect(snoozed.until).toBeGreaterThanOrEqual(before + 4 * 3_600_000)
  await expect.poll(() => q('review-hidden')?.textContent).toContain('2 hidden')

  q('review-show-hidden')!.click()
  await expect.poll(() => q('review-hidden')).toBeNull()
  expect(hid.slice(2).map(h => h.show)).toEqual([true, true])
  await expect.poll(() => w.find('[data-testid="review-count"]').text()).toBe('3')
  w.unmount()
})

const ended: [string, unknown][] = []
let doneHeld: Promise<void> | undefined
registerEndpoint('/api/pm/task-close', { method: 'POST', handler: async (e) => {
  const b = await readBody(e) as { id: string }
  ended.push(['done', b])
  if (b.id === 'HO-D') await doneHeld
  if (b.id === 'HO-P') throw createError({ statusCode: 409, statusMessage: 'Its PR is open' })
  cards = cards.filter(c => c.id !== b.id)
  return { task: {} }
} })
registerEndpoint('/api/pm/task-stop', { method: 'POST', handler: async (e) => {
  const b = await readBody(e) as { id: string }
  ended.push(['stop', b])
  cards = cards.map(c => (c.id === b.id ? { ...c, terminal: undefined, yourTurn: 'Stopped by you', stopped: { by: 'the user', why: '', at: 1 } } : c))
  return { task: {} }
} })

it('has the task\'s other actions in a ⋯ menu, under the conditions of its sheet: Mark done and Stop ask first', async () => {
  ended.length = 0
  cards = [card('HO-P', 'home'), card('HO-1', 'home', { terminal: 'core-1' }), card('HO-2', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-P')
  const menu = async () => {
    menuState.items = []
    q('review-actions')!.querySelector('button')!.click()
    await expect.poll(() => menuState.items.length).toBeGreaterThan(0)
    return menuState.items.map(i => i.label)
  }
  const pick = (label: string) => { menuState.open = false; menuState.items.find(i => i.label === label)!.run!() }
  // At a merge step no agent runs: no Stop, as on its sheet.
  expect(await menu()).toEqual(['Mark done', 'Open the task'])
  pick('Mark done')
  await expect.poll(() => q('task-done-confirm')?.textContent).toContain('Nothing is merged or landed')
  expect(ended).toEqual([])
  // Neither the button nor its key approves behind the question.
  expect(q('review-approve')!.hasAttribute('disabled')).toBe(true)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  q('task-done-yes')!.click()
  // Refused (its PR is open): said, the question stays.
  await expect.poll(() => q('review-error')?.textContent).toBe('HTTP 409')
  expect([shown(), !!q('task-done-confirm'), accepted]).toEqual(['HO-P', true, []])

  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-1')
  expect(q('task-done-confirm')).toBeNull()
  expect(await menu()).toEqual(['Mark done', 'Open the task', 'Stop'])
  pick('Stop')
  await expect.poll(() => !!q('task-stop-confirm')).toBe(true)
  q('task-stop-yes')!.click()
  // Stopped, it still waits for the user: Continue shows, and only its sheet is left in the menu.
  await expect.poll(() => !!sheet()!.querySelector('[data-resume="continue"]')).toBe(true)
  expect(q('task-stop-confirm')).toBeNull()
  expect(await menu()).toEqual(['Open the task'])

  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  await menu()
  pick('Mark done')
  await expect.poll(() => !!q('task-done-yes')).toBe(true)
  q('task-done-yes')!.click()
  await expect.poll(shown).toBe('done') // off the list, with no Handled elsewhere line
  expect(ended).toEqual([['done', { id: 'HO-P', seen: expect.any(String) }], ['stop', { id: 'HO-1', why: '' }], ['done', { id: 'HO-2', seen: expect.any(String) }]])
  w.unmount()
})

it('drops the Mark done question once the task is stopped elsewhere, and a menu entry picked too late asks nothing', async () => {
  ended.length = 0
  cards = [card('HO-1', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  menuState.items = []
  q('review-actions')!.querySelector('button')!.click()
  await expect.poll(() => menuState.items.length).toBeGreaterThan(0)
  menuState.open = false
  const markDone = menuState.items.find(i => i.label === 'Mark done')!.run!
  markDone()
  await expect.poll(() => !!q('task-done-yes')).toBe(true)
  const yes = q('task-done-yes')!
  // Another client stops it: it stays in the list, with the same id.
  cards = cards.map(c => ({ ...c, yourTurn: 'Stopped by you', stopped: { by: 'the user', why: '', at: 1 } }))
  taskSheetTick.value++
  await expect.poll(() => !!sheet()!.querySelector('[data-resume="continue"]')).toBe(true)
  expect(q('task-done-confirm')).toBeNull()
  yes.click()
  markDone()
  // Going on again does not bring the old question back.
  cards = [card('HO-1', 'home')]
  taskSheetTick.value++
  await expect.poll(() => !!q('review-approve')).toBe(true)
  expect([q('task-done-confirm'), ended]).toEqual([null, []])
  w.unmount()
})

it('Mark done on a pipeline watch past its limit asks first, then ends the task and leaves the list', async () => {
  ended.length = 0
  const error = 'pipeline: still running after 3h.', badge = `Merge: ${error}`
  cards = [card('HO-W', 'home', { yourTurn: badge, state: { at: 2, started: true, proofs: {}, rounds: {}, yourTurn: { reason: 'action', badge, error } } })]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-W')
  expect([...document.querySelectorAll<HTMLElement>('[data-act]')].map(b => b.dataset.act)).toEqual(['done', 'watch'])
  q('todo-done')!.click()
  await expect.poll(() => !!q('task-done-confirm')).toBe(true)
  expect(ended).toEqual([])
  q('task-done-yes')!.click()
  await expect.poll(shown).toBe('done')
  expect(ended).toEqual([['done', { id: 'HO-W', seen: 'merge@0' }]])
  w.unmount()
})

it('a late answer to one task\'s Mark done leaves the confirmation opened on the next task', async () => {
  ended.length = 0
  let release!: () => void
  doneHeld = new Promise(r => { release = r })
  cards = [card('HO-D', 'home'), card('HO-2', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-D')
  const pick = async (label: string) => {
    menuState.items = []
    q('review-actions')!.querySelector('button')!.click()
    await expect.poll(() => menuState.items.length).toBeGreaterThan(0)
    menuState.open = false
    menuState.items.find(i => i.label === label)!.run!()
  }
  await pick('Mark done')
  await expect.poll(() => !!q('task-done-yes')).toBe(true)
  q('task-done-yes')!.click()
  await expect.poll(() => ended.length).toBe(1)
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  await pick('Mark done')
  await expect.poll(() => !!q('task-done-confirm')).toBe(true)
  release()
  await expect.poll(() => q('review-progress')?.textContent).toBe('1 of 1')
  expect([shown(), !!q('task-done-confirm')]).toEqual(['HO-2', true])
  doneHeld = undefined
  w.unmount()
})

it('leaves the keys to its menu open as a sheet: A approves nothing behind it', async () => {
  cards = [card('HO-1', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(defineComponent({ setup: () => () => [h(Home), h(MenuSheet)] }))
  await expect.poll(shown).toBe('HO-1')
  q('review-actions')!.querySelector('button')!.click()
  await expect.poll(() => !!document.querySelector('.menu button')).toBe(true)
  document.querySelector('.menu button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  await new Promise(r => setTimeout(r, 50))
  expect([shown(), accepted]).toEqual(['HO-1', []])
  menuState.open = false
  await nextTick()
  w.unmount()
})

// WHR-901: every card solvable in place: Allow / Deny a permission (a stale one says so, then
// answered, it leaves), Done, go on for a person's ask (no Ask the agent to fix it), Start the
// worker on work whose worker ended at any step, and a reviewer that never started said so.
it('answers a permission, a person\'s ask and an ended worker in place, and says a reviewer never started', async () => {
  const at = (i: number) => ({ at: i, started: true, proofs: {}, rounds: {} })
  const ended = 'Waits for its agent: it ended. The coordinator, or Stop then Resume, continues it'
  const why = 'The reviewer was not started: no room on its machine'
  cards = [
    card('HO-P', 'home', { holder: 'worker', userLabel: undefined, yourTurn: 'approve Bash: npm test', asks: { kind: 'permission', text: 'approve Bash: npm test' }, state: at(0) }),
    card('HO-W', 'home', { holder: 'worker', userLabel: undefined, yourTurn: ended, state: { ...at(0), agent: { kind: 'ci-to-agent', at: 1, waits: ended, told: 'user' } } }),
    card('HO-N', 'home', { holder: 'worker', userLabel: undefined, yourTurn: 'Needs you now: login https://example.com/sign-in', needsHuman: { kind: 'login', url: 'https://example.com/sign-in', at: 1, pushed: 1, step: 0 }, state: at(0) }),
    card('HO-V', 'home', { holder: 'reviewer', userLabel: undefined, yourTurn: why, state: at(1) }),
  ]
  const sent: string[] = []
  let stale = true
  const gone = (path: string) => async (e: Parameters<typeof readBody>[0]) => {
    const b = await readBody(e) as { id: string, allow?: boolean }
    if (path === 'permission' && stale) { stale = false; setResponseStatus(e, 409); return { error: 'No permission prompt on the agent\'s screen: open the agent' } }
    sent.push(`${path} ${b.id}${b.allow === undefined ? '' : ` ${b.allow}`}`)
    cards = cards.filter(c => c.id !== b.id)
    return { task: { id: b.id } }
  }
  for (const p of ['permission', 'needs-human-done', 'worker-start']) registerEndpoint(`/api/pm/${p}`, { method: 'POST', handler: gone(p) })
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  // A person's ask comes first: Done, go on, never Ask the agent to fix it.
  await expect.poll(shown).toBe('HO-N')
  expect([q('todo-fix'), q('todo-human-done')?.textContent]).toEqual([null, 'Done, go on'])
  q('todo-human-done')!.click()
  await expect.poll(shown).toBe('HO-P')
  // A permission: Allow and Deny; a stale request says to open the agent and stays.
  expect([q('todo-allow')?.textContent, q('todo-deny')?.textContent]).toEqual(['Allow', 'Deny'])
  q('todo-allow')!.click()
  await expect.poll(() => q('review-error')?.textContent).toContain('open the agent')
  expect(shown()).toBe('HO-P')
  q('todo-deny')!.click()
  await expect.poll(shown).toBe('HO-W')
  // Handed work whose worker ended, at the work step: Start the worker.
  expect(q('todo-fix')).toBeNull()
  expect(q('task-badge')?.textContent).toBe('Its worker ended before finishing the work handed to it. Start it again to finish; the step then goes on.')
  q('todo-worker-start')!.click()
  await expect.poll(shown).toBe('HO-V')
  expect(sent).toEqual(['needs-human-done HO-N', 'permission HO-P false', 'worker-start HO-W'])
  // A reviewer that never started: said so, the engine's reason under Details, Restart the review.
  expect(q('task-badge')?.textContent).toBe('The reviewer never started. Restart the review once what stopped it is fixed.')
  expect([q('todo-review-detail')?.textContent, !!q('todo-review-restart')]).toEqual([`Details${why}`, true])
  w.unmount()
})

// WHR-1030: a permission says what it asks; one that cannot be read has no Allow, Open the agent first; one
// its agent refuses by itself is not listed.
it('shows what a permission asks, a long command folded, and no Allow on one it cannot read', async () => {
  const ask = (id: string, over: Partial<NonNullable<Card['asks']>>) => card(id, 'home', { holder: 'worker', userLabel: undefined, yourTurn: 'asks', asks: { kind: 'permission', text: 'The agent asks for a permission', ...over }, state: { at: 0, started: true, proofs: {}, rounds: {} } })
  const long = Array.from({ length: 12 }, (_, i) => `rm -rf "$SCRATCH/run-${i}"`).join('\n')
  const bash = (command: string, reason?: string) => ({ prompt: { tool: 'Bash command', command, reason } })
  cards = [
    ask('HO-C', { ...bash('ls /etc'), until: Date.now() + 39_000 }), ask('HO-1', bash('npm test')),
    ask('HO-2', bash(long, 'Dangerous rm operation')), ask('HO-3', { unread: true }), ask('HO-4', { ...bash('ls /usr'), until: Date.now() - 60_000 }),
  ]
  const { default: AgentButton } = await import('~/components/AgentButton.vue')
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  expect(progress()).toBe('1 of 4')
  expect([q('todo-prompt')?.querySelector('pre')?.textContent, !!q('todo-allow'), q('todo-prompt')?.querySelector('.prompt-detail-more')]).toEqual(['npm test', true, null])
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  const code = () => q('todo-prompt')!.querySelector('pre')!
  expect([code().classList.contains('collapsed'), q('prompt-reason')?.textContent]).toEqual([true, 'Dangerous rm operation'])
  q('todo-prompt')!.querySelector<HTMLElement>('.prompt-detail-more')!.click()
  await expect.poll(() => code().classList.contains('collapsed')).toBe(false)
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-3')
  expect([q('todo-unread')?.textContent, q('todo-allow'), !!q('todo-deny'), w.findComponent(AgentButton).props('primary')]).toEqual(['What it asks cannot be read here: open the agent to see it and answer.', null, true, true])
  // Its countdown over and still there: listed as any other.
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-4')
  expect([!!q('todo-allow'), q('ends-itself')]).toEqual([true, null])
  w.unmount()
})

it('folds a command of one line that wraps over many rows', async () => {
  const { default: PromptDetailBlock } = await import('~/components/PromptDetailBlock.vue')
  const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(16 + 12 * 19)
  const w = await mountSuspended(PromptDetailBlock, { props: { detail: { tool: 'Bash command', command: 'x'.repeat(500) } } })
  await expect.poll(() => w.find('pre').classes()).toContain('collapsed')
  expect(w.find('.prompt-detail-more').text()).toBe('Show all')
  await w.find('.prompt-detail-more').trigger('click')
  expect(w.find('pre').classes()).not.toContain('collapsed')
  height.mockRestore()
  w.unmount()
})

// WHR-911: an answer landing late, or failing, belongs to the task it was sent on, never to the one shown now.
const held = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r }); return { p, release } }
const typeIn = (testid: string, text: string) => {
  const f = q(testid)!
  const el = (f.matches('textarea, input') ? f : f.querySelector('textarea, input')!) as HTMLTextAreaElement
  el.value = text
  el.dispatchEvent(new Event('input'))
  return el
}
const question = (id: string) => card(id, 'home', { holder: 'worker', userLabel: undefined, yourTurn: 'Which port?', asks: { kind: 'question', text: 'Which port?' }, state: { at: 0, started: true, proofs: {}, rounds: {} } })

it('a late Approve on a task the user moved away from takes it off the list, never back on screen', async () => {
  const h = held()
  stepHeld = h.p
  cards = [card('HO-S', 'home'), card('HO-2', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-S')
  q('review-approve')!.click()
  await new Promise(r => setTimeout(r, 50))
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  const saw = new Set<string | null>()
  const tick = setInterval(() => saw.add(`${shown()} ${q('review-approve')?.textContent}`), 10)
  h.release()
  await expect.poll(() => accepted).toEqual(['HO-S'])
  await new Promise(r => setTimeout(r, 600))
  clearInterval(tick)
  expect([[...saw], progress()]).toEqual([['HO-2 Approve'], '1 of 1'])
  stepHeld = undefined
  w.unmount()
})

it('a failed answer on a task the user moved away from keeps its error on that task, which stays in the list', async () => {
  const h = held()
  registerEndpoint('/api/pm/answer', { method: 'POST', handler: async () => { await h.p; throw createError({ statusCode: 409, statusMessage: 'Not waiting' }) } })
  cards = [question('HO-A'), question('HO-B')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-A')
  typeIn('review-other-text', '3000')
  await expect.poll(() => q('review-other-send')?.hasAttribute('disabled')).toBe(false)
  q('review-other-send')!.click()
  await new Promise(r => setTimeout(r, 50))
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-B')
  h.release()
  await new Promise(r => setTimeout(r, 600))
  expect([shown(), q('review-error'), progress()]).toEqual(['HO-B', null, '2 of 2'])
  q('review-prev')!.click()
  await expect.poll(() => q('review-error')?.textContent).toBe('HTTP 409')
  expect(shown()).toBe('HO-A')
  w.unmount()
})

it('a task answered here comes back at the end of the open list on its next wait', async () => {
  const ask = (text: string) => card('HO-P', 'home', { holder: 'worker', userLabel: undefined, yourTurn: text, asks: { kind: 'permission', text }, state: { at: 0, started: true, proofs: {}, rounds: {} } })
  registerEndpoint('/api/pm/permission', { method: 'POST', handler: async () => { cards = cards.map(c => ({ ...c, yourTurn: undefined, asks: undefined })); return { task: {} } } })
  cards = [ask('approve Bash: npm test')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-P')
  q('todo-allow')!.click()
  await expect.poll(shown).toBe('done')
  // The agent asks its next permission: back in the open sheet.
  cards = [ask('approve Bash: npm run build')]
  taskSheetTick.value++
  await expect.poll(shown).toBe('HO-P')
  expect(progress()).toBe('1 of 1')
  w.unmount()
})

it('opens the next task at its top: the sheet body scrolled down goes back up', async () => {
  cards = [card('HO-1', 'home'), card('HO-2', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  const body = sheet()!.closest<HTMLElement>('[data-slot="body"]')!
  body.scrollTop = 400
  expect(body.scrollTop).toBe(400)
  q('review-next')!.click()
  await expect.poll(shown).toBe('HO-2')
  await expect.poll(() => body.scrollTop).toBe(0)
  w.unmount()
})

it('keeps the Reject note typed while Mark done asks, and after its Cancel', async () => {
  cards = [card('HO-1', 'home')]
  reviewOpen.value = true
  const w = await mountSuspended(Home)
  await expect.poll(shown).toBe('HO-1')
  q('review-reject-open')!.click()
  await expect.poll(() => !!q('review-reject')).toBe(true)
  typeIn('review-reject-note', 'The toggle is cut off')
  menuState.items = []
  q('review-actions')!.querySelector('button')!.click()
  await expect.poll(() => menuState.items.length).toBeGreaterThan(0)
  menuState.open = false
  menuState.items.find(i => i.label === 'Mark done')!.run!()
  await expect.poll(() => !!q('task-done-confirm')).toBe(true)
  ;[...q('task-done-confirm')!.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!.click()
  await expect.poll(() => q('task-done-confirm')).toBeNull()
  q('review-reject-open')!.click()
  await expect.poll(() => (q('review-reject-note')?.querySelector('textarea') ?? q('review-reject-note') as HTMLTextAreaElement | null)?.value).toBe('The toggle is cut off')
  w.unmount()
})

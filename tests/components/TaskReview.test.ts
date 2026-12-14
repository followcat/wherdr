// The To review block of a task waiting for the user: its links and its screenshots as
// one-tap chips, nothing the page already shows (its PR, a gallery), nothing at all when
// there is nothing to show; and where the task sheet's To do puts it.
import { beforeEach, describe, expect, it } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TaskReview from '~/components/TaskReview.vue'
import TaskTodo from '~/components/TaskTodo.vue'
import { lightboxSet, lightboxSrc } from '~/composables/useUi'
import { initialState } from '#shared/pm/steps'
import type { Card } from '#shared/pm/board'

const plan = [
  { id: 'work', column: 'Working', holder: 'worker', ends: 'report', text: '', screenshots: 'before-after' },
  { id: 'approve', column: 'Review', ends: 'user', userLabel: 'Approve', badge: 'Try https://preview.example.test/home, then approve', text: '' },
] as Card['plan']
const PR = 'https://git.example.test/acme/web/pull/43'
const card = (over: Partial<Card> = {}): Card => ({
  id: 'WHR-1', shown: 'WHR-1', project: 'WHR', title: 'A task', description: '', column: 'Review', phase: 'your-turn', holder: 'user', tags: [], links: [{ label: 'PR', url: PR }], log: [],
  plan, yourTurn: 'Try https://preview.example.test/home, then approve', userLabel: 'Approve',
  state: { ...initialState(), started: true, at: 1, yourTurn: { reason: 'user', badge: 'Approve' } },
  ...over,
})
const ROWS = '[data-testid="task-review-row"]'
const rows = (w: VueWrapper) => w.findAll(ROWS).map(r => [r.attributes('data-kind'), r.find('.tr-label').text()])
const shots = [{ file: 'aaaaaaaaaaaa.png', phase: 'before' as const, at: 1 }, { file: 'bbbbbbbbbbbb.png', phase: 'after' as const, at: 2 }]
const withShots = (over: Partial<Card> = {}) => card({ state: { ...initialState(), started: true, at: 1, shots: { work: shots } }, ...over })

beforeEach(() => { lightboxSrc.value = null; lightboxSet.value = [] })

describe('To review', () => {
  it('lists the step\'s and the report\'s links as new tabs, and never the task\'s PR, shown elsewhere', async () => {
    const w = await mountSuspended(TaskReview, { props: { card: card({ workReports: [{ step: 'work', text: 'Docs: https://docs.example.test/guide. Opened ' + PR }] }) } })
    expect(rows(w)).toEqual([['url', 'preview.example.test/home'], ['url', 'docs.example.test/guide']])
    expect(w.findAll(ROWS).map(a => [a.attributes('href'), a.attributes('target'), a.attributes('rel')])[0]).toEqual(['https://preview.example.test/home', '_blank', 'noopener'])
    w.unmount()
  })

  it('opens the screenshots in the image viewer, unless a gallery shows them beside it', async () => {
    const w = await mountSuspended(TaskReview, { props: { card: withShots() } })
    expect(rows(w)).toEqual([['url', 'preview.example.test/home'], ['shots', 'Screenshots (2)']])
    await w.get('[data-kind="shots"]').trigger('click')
    expect(lightboxSet.value).toEqual(['/api/pm/shot?task=WHR-1&file=aaaaaaaaaaaa.png', '/api/pm/shot?task=WHR-1&file=bbbbbbbbbbbb.png'])
    expect(lightboxSrc.value).toBe(lightboxSet.value[0])
    await w.setProps({ gallery: true })
    expect(rows(w)).toEqual([['url', 'preview.example.test/home']])
    w.unmount()
  })

  it('is not there when there is nothing else to open', async () => {
    const w = await mountSuspended(TaskReview, { props: { card: card({ yourTurn: 'Deploy it', plan: [plan[0]!, { id: 'deploy', ends: 'user', userLabel: 'Deployed', text: '' }] as Card['plan'] }) } })
    expect(w.find('[data-testid="task-review"]').exists()).toBe(false)
    w.unmount()
  })

  it('folds a long list behind Show more, but never to hide a single row', async () => {
    const links = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `L${i}`, url: `https://example.test/p${i}` }))
    const w = await mountSuspended(TaskReview, { props: { card: card({ yourTurn: undefined, plan: [], links: links(6) }) } })
    expect(w.findAll(ROWS)).toHaveLength(6)
    expect(w.find('[data-testid="task-review-more"]').exists()).toBe(false)
    await w.setProps({ card: card({ yourTurn: undefined, plan: [], links: links(9) }) })
    expect(w.findAll(ROWS)).toHaveLength(5)
    const more = w.get('[data-testid="task-review-more"]')
    expect([more.text(), more.attributes('aria-expanded')]).toEqual(['Show 4 more', 'false'])
    await more.trigger('click')
    expect(w.findAll(ROWS)).toHaveLength(9)
    w.unmount()
  })
})

// The task sheet's To do and Tasks to review (TaskTodo): under the step's line and the TL;DR.
describe('To review in the To do tab', () => {
  const todo = (kind: string, over: Partial<Card> = {}) => mountSuspended(TaskTodo, {
    props: { card: card({ tldr: 'What it changes.', ...over }), kind: kind as never, busy: false, pressing: false, refused: '' },
  })
  const holding = { holder: 'coordinator' as const, log: [], state: { ...initialState(), started: true, at: 1, since: 1, waitUser: 2 } }
  it.each([
    ['step', {}], ['blocked', { state: undefined }], ['review', {}], ['coordinator', holding],
    ['ask', { asks: { kind: 'question' as const, text: 'Which port?' } }],
  ])('a %s step shows it right after the step\'s line, below the TL;DR, before the buttons', async (kind, over) => {
    const w = await todo(kind, over)
    const block = w.get('[data-testid="task-review"]').element
    expect(w.get('[data-testid="task-badge"]').element.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const tldr = w.find('[data-testid="todo-tldr"]')
    if (tldr.exists()) expect(tldr.element.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(block.compareDocumentPosition(w.get('.todo-actions').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    w.unmount()
  })

  it('a merge with its gallery has no screenshots chip above it', async () => {
    const w = await todo('merge', { state: withShots().state })
    expect(w.findAll('[data-kind="shots"]')).toHaveLength(0)
    expect(w.findAll(ROWS).map(r => r.text())).toEqual([expect.stringContaining('preview.example.test/home')])
    w.unmount()
  })

  it.each([
    ['stopped', { stopped: { by: 'the user', why: 'wrong way', at: 1 }, yourTurn: 'Stopped by the user: wrong way' }],
    ['decide', { state: { ...initialState(), started: true, at: 1, yourTurn: { reason: 'rounds' as const, badge: 'Decide', advice: { outcome: 'round' as const, why: 'New finding', options: ['round', 'split'], findings: [] } } } }],
  ])('a %s has none', async (kind, over) => {
    const w = await todo(kind, over)
    expect(w.find('[data-testid="task-review"]').exists()).toBe(false)
    w.unmount()
  })
})

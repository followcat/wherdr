// WHR-306: an agent's question in Tasks to review: its summary, its whole
// message folded and drawn as in the chat (never cut), its choices as buttons
// and another answer; each sends the text.
import { expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReviewQuestion from '~/components/ReviewQuestion.vue'
import type { Card } from '#shared/pm/board'
import type { Pane } from '#shared/types'
import { herdrState } from '~/composables/useHerdr'
import { taskSheetTick, watchTaskAgents } from '~/composables/useTaskSheet'

const full = `${'Some context. '.repeat(60)}\n\nShould I go on with \`npm test\`?\n\n\`\`\`wherdr\nchoices "Docker started, go on" | "Write it without testing" | "Stop here"\n\`\`\`\n`
const card = { id: 'HO-1', plan: [], links: [], asks: { kind: 'question', text: '…go on with npm test?', full, tldr: 'The agent needs Docker running to test.' } } as Card

it('sends a choice or another answer; the whole question renders as Markdown, folded under the summary', async () => {
  const w = await mountSuspended(ReviewQuestion, { props: { card, busy: false } })
  expect(w.find('[data-testid="review-question-tldr"]').text()).toBe('The agent needs Docker running to test.')
  const folded = w.find('[data-testid="review-question-full"]')
  expect(folded.attributes('open')).toBeUndefined()
  expect(folded.text().startsWith('Full questionSome context.')).toBe(true) // its start kept
  expect(folded.find('code').text()).toBe('npm test')
  expect(folded.text()).not.toContain('choices "')
  const buttons = w.findAll('[data-testid="review-choice"]')
  expect(buttons.map(b => b.text())).toEqual(['Docker started, go on', 'Write it without testing', 'Stop here'])
  await buttons[2]!.trigger('click')
  await w.find('[data-testid="review-other"] textarea').setValue('  Use the CI instead  ')
  await w.find('[data-testid="review-other"]').trigger('submit')
  expect(w.emitted('send')).toEqual([['Stop here'], ['Use the CI instead']])
  // No summary (held by the pace): the whole question shows open, alone.
  await w.setProps({ card: { ...card, asks: { ...card.asks!, tldr: undefined } } })
  expect([w.find('[data-testid="review-question-tldr"]').exists(), w.find('[data-testid="review-question-full"]').attributes('open')]).toEqual([false, ''])
})

it('reads every task list again as soon as a task\'s agent goes back to work (answered elsewhere)', async () => {
  vi.useFakeTimers()
  watchTaskAgents()
  const pane = (status: string) => ({ id: 'w:1', task: 'HO-1', status }) as unknown as Pane
  herdrState.value = { ok: true, panes: [pane('idle')], workspaces: [] }
  await nextTick()
  const from = taskSheetTick.value
  herdrState.value = { ok: true, panes: [pane('working')], workspaces: [] }
  await nextTick()
  expect(taskSheetTick.value).toBe(from + 1) // at once
  vi.advanceTimersByTime(2000)
  expect(taskSheetTick.value).toBe(from + 2) // and once the answer is saved
  herdrState.value = { ok: true, panes: [pane('working'), { ...pane('working'), id: 'w:2', task: undefined }], workspaces: [] }
  await nextTick()
  expect(taskSheetTick.value).toBe(from + 2) // not a session without a task
  vi.useRealTimers()
})

it('the pressed answer alone loads while it is sent, the others disabled, then it shows sent', async () => {
  const w = await mountSuspended(ReviewQuestion, { props: { card, busy: false } })
  const choice = (i: number) => w.findAll('[data-testid="review-choice"]')[i]!
  const send = () => w.get('[data-testid="review-other-send"]')
  await choice(1).trigger('click')
  await w.setProps({ busy: true }) // the sheet's request on its way
  expect([0, 1, 2].map(i => choice(i).html().includes('animate-spin'))).toEqual([false, true, false])
  expect([0, 1, 2].map(i => choice(i).attributes('disabled'))).toEqual(['', '', ''])
  expect(send().html()).not.toContain('animate-spin')
  await w.setProps({ busy: false, sent: 'Write it without testing' })
  expect([choice(1).classes().includes('confirmed'), choice(1).html().includes('animate-spin')]).toEqual([true, false])
  // Another answer: Send loads, no choice does; then Sent.
  await w.setProps({ sent: undefined })
  await w.find('[data-testid="review-other"] textarea').setValue('Use the CI')
  await w.find('[data-testid="review-other"]').trigger('submit')
  await w.setProps({ busy: true })
  expect([send().html().includes('animate-spin'), choice(1).html().includes('animate-spin')]).toEqual([true, false])
  await w.setProps({ busy: false, sent: 'Use the CI' })
  expect([send().text(), send().classes().includes('confirmed')]).toEqual(['Sent', true])
})

// Codex's request_user_input_async: a question queued mid-turn, under "Queued follow-up inputs".
// Fixtures codex-queued-*: real screens of codex-cli 0.165 (home path replaced); the rollout
// lines below follow the shape it wrote for them.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CODEX_OTHER, completeCodexAsk, parseCodexQueued, pendingCodexAsk } from '../server/utils/codexAsk'
import { keysFor } from '../server/utils/choices'
import { readCoreScreen, withTranscript } from '../server/utils/coreScreen'
import { coreChoose, type CoreChooseDeps } from '../server/utils/coreChoose'
import type { Pane } from '../shared/types'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const call = (id: string, questions: object[]) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'request_user_input_async', arguments: JSON.stringify({ questions }), call_id: id } })
const reply = (id: string, i: number, answer: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<send_user_message_question_reply>\n${JSON.stringify([{ answer, question: 'q', questionItemId: JSON.stringify(['request_user_input_async', id, i]) }])}\n</send_user_message_question_reply>` }] } })
const FRUIT = { title: 'Which fruit do you prefer?', options: ['Apple', 'Pear', 'Banana'] }
const DRINK = { title: 'Which drink do you prefer?', options: ['Tea', 'Coffee'] }

describe('Codex question queued mid-turn', () => {
  it('reads the open question: a digit per option, the free row typed in place', () => {
    const c = parseCodexQueued(fx('codex-queued-question-open.txt'))!
    expect(c).toMatchObject({ question: 'Which fruit do you prefer?', cursor: 0, form: true })
    expect(c.options.map(o => [o.label, o.free])).toEqual([['Apple', undefined], ['Pear', undefined], ['Banana', undefined], [CODEX_OTHER, true]])
    expect(keysFor(c, 1)).toEqual(['2'])
    expect(keysFor(c, 3)).toEqual(['down', 'down', 'down'])
    expect(parseCodexQueued(fx('codex-queued-question-typed.txt'))!.options[3]).toMatchObject({ label: CODEX_OTHER, hint: 'Kiwi', free: true })
    expect(parseCodexQueued(fx('codex-queued-questions-open.txt'))!.question).toBe('Which fruit do you prefer?')
    // A working Codex without one, or another agent's screen: nothing.
    expect(parseCodexQueued(fx('codex-idle.txt'))).toBeNull()
  })

  it('is Your turn while the turn goes on, folded or open', () => {
    for (const name of ['codex-queued-question.txt', 'codex-queued-question-open.txt']) {
      for (const status of ['working', null]) {
        const r = readCoreScreen(fx(name), 'codex', status)
        expect(r).toMatchObject({ status: 'blocked', interaction: 'native' })
        expect(r.choices!.options.length).toBeGreaterThan(0)
      }
    }
  })

  it('keeps the questions not answered yet, from the rollout', () => {
    const lines = [call('c1', [FRUIT, DRINK]), reply('c1', 0, 'Pear'), 'not json', call('c2', [{ title: 'Name?' }])]
    expect(pendingCodexAsk(lines).map(q => [q.call, q.question, q.options.map(o => o.label)])).toEqual([['c1', DRINK.title, DRINK.options], ['c2', 'Name?', []]])
  })

  it('answers a folded question: unfold, then keys from the open question, wherever its cursor reopens', async () => {
    const folded = fx('codex-queued-question.txt')
    const open = fx('codex-queued-question-open.txt')
    const labels = ['Apple', 'Pear', 'Banana', 'Other']
    // The open question as Codex draws it, its cursor on row `at`.
    const draw = (at: number) => open.replace(/^ {2}(?:› | {2})(\d)\. (\w+)$/gm, (_, n, l) => `  ${Number(n) - 1 === at ? '› ' : '  '}${n}. ${l}`)
    expect(draw(0)).toBe(open)
    const run = async (reopenAt: number, index: number, text?: string) => {
      const p = { id: 't1', workspace: 'w', coreAddress: 'm/t1', agent: 'codex', status: 'working' } as Pane
      const calls: [string, any][] = []
      let cursor: number | null = null
      const d: CoreChooseDeps = {
        call: async (m, params: any) => {
          calls.push([m, params])
          for (const k of m === 'terminal.keys' ? params.keys : []) {
            if (k === 'shift+left') cursor = reopenAt
            else if (k === 'down' && cursor !== null) cursor = Math.min(cursor + 1, labels.length - 1)
            else if (k === 'up' && cursor !== null) cursor = Math.max(cursor - 1, 0)
          }
          return {} as never
        },
        pane: () => p, panes: () => [p], refresh: () => {}, sleep: async () => {},
        read: async () => (cursor === null ? folded : draw(cursor)), asked: async () => pendingCodexAsk([call('c1', [FRUIT])]),
      }
      const c = await withTranscript(d, p, readCoreScreen(folded, 'codex', 'working').choices!, folded)
      await coreChoose(d, { pane_id: 't1', index, label: c.options[index]!.label, identity: c.identity, question: c.question, ...(text ? { text } : {}) })
      return { c, calls, cursor }
    }
    const { c, calls } = await run(0, 3, 'Kiwi')
    expect(c.options.map(o => o.label)).toEqual(['Apple', 'Pear', 'Banana', CODEX_OTHER])
    expect(keysFor(c, 1)).toEqual(['shift+left', '2'])
    expect(calls).toEqual([
      ['terminal.keys', { terminal: 'm/t1', keys: ['shift+left'] }],
      ['terminal.keys', { terminal: 'm/t1', keys: ['down', 'down', 'down'] }],
      ['terminal.send', { terminal: 'm/t1', text: 'Kiwi', force: true }],
    ])
    // Reopened on Pear, or on Other itself: the arrows count from there.
    expect((await run(1, 3, 'Kiwi')).calls.map(x => x[1].keys ?? x[1].text)).toEqual([['shift+left'], ['down', 'down'], 'Kiwi'])
    expect((await run(3, 3, 'Kiwi')).calls.map(x => x[1].keys ?? x[1].text)).toEqual([['shift+left'], 'Kiwi'])
    // A fixed option: its digit alone, after the unfold.
    expect((await run(1, 0)).calls.map(x => x[1].keys)).toEqual([['shift+left'], ['1']])
  })
})

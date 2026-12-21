import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { answerOpencode, bindOpencodeTerminal, curlConfig, newOpencodeAccess, opencodeAt, opencodePending, permitOpencode, runSession, type Exec } from '../server/utils/opencodeApi'
import { createCoreScreens } from '../server/utils/coreScreen'
import { coreChoose, type CoreChooseDeps } from '../server/utils/coreChoose'
import type { Pane } from '../shared/types'

describe('opencodeApi', () => {
  it('passes the password and body to curl on stdin, quoted', () => {
    expect(curlConfig({ port: 1, password: 'a"b\\c' }, { text: 'hi "x"' }))
      .toBe('user = "opencode:a\\"b\\\\c"\ndata = "{\\"text\\":\\"hi \\\\\\"x\\\\\\"\\"}"\n')
  })

  it('finds the run\'s own session: its worktree, top level, since it started, newest', () => {
    const rows = [
      { id: 'other-wt', directory: '/x', time: { created: 2000 } },
      { id: 'old', directory: '/w', time: { created: 1 } },
      { id: 'child', directory: '/w', parentID: 'mine', time: { created: 3000 } },
      { id: 'mine', directory: '/w', time: { created: 2500 } },
    ]
    expect(runSession(rows, '/w', 3000)).toBe('mine')
    expect(runSession(undefined, '/w', 0)).toBeUndefined()
  })

  // OpenCode's API on a fake curl: GET answers from `pending`, POSTs are recorded.
  const PERM = { id: 'per_1', permission: 'external_directory', patterns: ['~/project/outside/*'], metadata: {} }
  const QUESTION = { id: 'que_1', questions: [{ question: 'Which color?', header: 'Color', options: [{ label: 'Red', description: 'warm' }, { label: 'Green', description: '' }] }] }
  function fakeApi(pending: { permission?: unknown[], question?: unknown[] } | null, terminal = 'm/o') {
    const posts: { path: string, body: unknown }[] = []
    const exec: Exec = async (_script, [method, , path], input) => {
      if (!pending) return { code: 7, out: '' }
      if (method === 'POST') {
        posts.push({ path: path!, body: JSON.parse(JSON.parse(/^data = (.*)$/m.exec(input!)![1]!)) })
        return { code: 0, out: 'true' }
      }
      return { code: 0, out: JSON.stringify(path === '/permission' ? pending.permission ?? [] : pending.question ?? []) }
    }
    const runId = `run-${terminal}-${Math.random()}`
    newOpencodeAccess(runId)
    bindOpencodeTerminal(runId, terminal, exec)
    return { api: opencodeAt(terminal)!, posts }
  }

  it('makes a card of the waiting request, permissions first', async () => {
    expect(await opencodePending(fakeApi({ permission: [PERM], question: [QUESTION] }).api)).toMatchObject({
      identity: 'opencode:per_1', options: [{ label: 'Allow once' }, { label: 'Allow always' }, { label: 'Reject' }],
      detail: { tool: 'external_directory', command: '~/project/outside/*' },
    })
    expect((await opencodePending(fakeApi({ question: [QUESTION] }).api))?.options).toEqual([
      { label: 'Red', hint: 'warm' }, { label: 'Green', hint: null }, { label: 'Type your own answer', hint: null, free: true },
    ])
    // Checkboxes stay in the terminal; no API, no card.
    expect(await opencodePending(fakeApi({ question: [{ ...QUESTION, questions: [{ ...QUESTION.questions[0], multiple: true }] }] }).api)).toBeNull()
    expect(await opencodePending(fakeApi(null).api)).toBeNull()
  })

  it('answers the request the card was made for, and refuses a gone one', async () => {
    const q = fakeApi({ question: [QUESTION] })
    await answerOpencode(q.api, 'opencode:que_1', 1, 'Green', '')
    await answerOpencode(q.api, 'opencode:que_1', 2, 'Type your own answer', 'Teal')
    await expect(answerOpencode(q.api, 'opencode:que_1', 2, 'Type your own answer', '')).rejects.toMatchObject({ code: 'bad_text' })
    await expect(answerOpencode(q.api, 'opencode:que_0', 0, 'Red', '')).rejects.toMatchObject({ code: 'stale' })
    expect(q.posts).toEqual([
      { path: '/question/que_1/reply', body: { answers: [['Green']] } },
      { path: '/question/que_1/reply', body: { answers: [['Teal']] } },
    ])
    const per = fakeApi({ permission: [PERM] })
    await answerOpencode(per.api, 'opencode:per_1', 1, 'Allow always', '')
    expect(await permitOpencode(per.api, false, 'per_1')).toBe(true)
    expect(per.posts.map(x => x.body)).toEqual([{ reply: 'always' }, { reply: 'reject' }])
    // Only the request the task shows: another one waiting is never answered.
    expect(await permitOpencode(per.api, true, 'per_0')).toBe(false)
    expect(per.posts).toHaveLength(2)
    expect(await permitOpencode(fakeApi(null).api, true, 'per_1')).toBeUndefined()
  })

  it('shows and answers the card through the API, even where the screen hides it', async () => {
    const { posts } = fakeApi({ permission: [PERM] }, 'm/api')
    const text = readFileSync(new URL('./fixtures/opencode-permission.txt', import.meta.url), 'utf8')
    // The colored screen says the selection moved: the screen alone offers no card.
    const screens = createCoreScreens({ call: async () => ({ text }), viewed: () => true, colors: async () => '' })
    const p = { id: 'o', workspace: 'w', coreAddress: 'm/api', agent: 'opencode', status: 'unknown' } as Pane
    await screens.enrich([p])
    expect(p).toMatchObject({ status: 'blocked', interaction: 'native', prompt: { identity: 'opencode:per_1' } })
    const calls: string[] = []
    const deps = { pane: () => p, call: async (m: string) => void calls.push(m), refresh: () => {}, read: async () => text } as unknown as CoreChooseDeps
    expect(await coreChoose(deps, { pane_id: 'o', index: 0, label: 'Allow once', identity: 'opencode:per_1' })).toEqual({ ok: true })
    expect(posts).toEqual([{ path: '/permission/per_1/reply', body: { reply: 'once' } }])
    expect(calls).toEqual([]) // no key reached the terminal
  })
})

// GET /api/chat/out: the whole text of one output a list reply cut
// (server/utils/chatTrim.ts). The view names the item the way it holds it; an
// unknown item, another transcript, or a call whose outcome moved on is refused.
import { afterEach, expect, it, vi } from 'vitest'
import { createChatOut } from '../server/utils/chatOut'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const BIG = `${'line of output\n'.repeat(300)}`

async function setup(opts: { pane?: { id: string } | null, loc?: { file: string } | null, err?: boolean } = {}) {
  const store = createChatOut()
  store.put('w1:p1', 't:c1', '42', BIG)
  store.put('w1:p1', 'j:bg_1', '', 'job output')
  const sent: { status?: number, body?: unknown } = {}
  const run = async (query: Record<string, string>) => {
    for (const [name, value] of Object.entries({
      defineApi: (h: unknown) => h,
      getQuery: () => query,
      findPane: () => (opts.pane === null ? null : opts.pane ?? { id: 'w1:p1' }),
      HerdrError: class extends Error { code: string; constructor(code: string, m: string) { super(m); this.code = code } },
      transcripts: { locate: async () => opts.loc ?? { file: '/x/demo.jsonl' } },
      sendError: (_e: unknown, status: number, body: unknown) => { sent.status = status; sent.body = body; return body },
      chatOut: store,
    })) vi.stubGlobal(name, value)
    const handler = (await import('../server/api/chat/out.get')).default as unknown as (e: unknown) => Promise<unknown>
    return handler({})
  }
  return { run, sent, store }
}

it('serves the whole text of a known output', async () => {
  const { run } = await setup()
  expect(await run({ pane: 'w1:p1', id: 't:c1', rev: '42', file: 'demo.jsonl' })).toEqual({ text: BIG })
  expect(await run({ pane: 'w1:p1', id: 'j:bg_1' })).toEqual({ text: 'job output' })
})

it('refuses an unknown item', async () => {
  const { run } = await setup()
  expect(await run({ pane: 'w1:p1', id: 't:nope', rev: '1' })).toEqual({ error: 'Output not kept', code: 'not_found' })
})

it('refuses a call whose outcome moved on (another revision)', async () => {
  const { run } = await setup()
  expect(await run({ pane: 'w1:p1', id: 't:c1', rev: '99' })).toEqual({ error: 'Output changed', code: 'stale' })
})

it('refuses an output of another transcript', async () => {
  const { run } = await setup({ loc: { file: '/x/other.jsonl' } })
  expect(await run({ pane: 'w1:p1', id: 't:c1', rev: '42', file: 'demo.jsonl' })).toEqual({ error: 'Conversation changed', code: 'stale' })
})

it('refuses a malformed ask and an unknown pane', async () => {
  const { run } = await setup()
  await expect(run({ pane: 'w1:p1', id: 'x1', rev: '' })).rejects.toMatchObject({ code: 'bad_ref' })
  await expect(run({ pane: 'w1:p1', id: 't:c1', rev: 'abc' })).rejects.toMatchObject({ code: 'bad_ref' })
  const gone = await setup({ pane: null })
  await expect(gone.run({ pane: 'w1:p1', id: 't:c1', rev: '42' })).rejects.toMatchObject({ code: 'bad_pane' })
})

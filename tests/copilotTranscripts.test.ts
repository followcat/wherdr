import { appendFileSync, copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import type { ChatResponse } from '../shared/types'
import { type ShellExec, createShellFs } from '../server/utils/fsx'
import { createCopilotTranscripts } from '../server/utils/copilotTranscripts'
import { createTranscripts } from '../server/utils/transcripts'

// The fixture session (a prompt, a shell call and its result, the reply),
// built from the @github/copilot-sdk event types (tests/fixtures/copilot/README.md).
const ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const STATES = path.join(__dirname, 'fixtures/copilot/session-state')
const home = mkdtempSync(path.join(tmpdir(), 'wherdr-copilot-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
let n = 0
const ev = (type: string, data: object, extra: object = {}) =>
  `${JSON.stringify({ type, id: `x${++n}`, parentId: null, timestamp: '2026-01-01T00:11:00.000Z', data, ...extra })}\n`
const texts = (r: ChatResponse) => (r.items || []).map(i => `${i.role}:${i.text}${i.out ? ` → ${i.out}` : ''}${i.error ? ' (error)' : ''}`)

it('shows messages, reasoning and tool steps, follows appends and rewinds', async () => {
  const f = path.join(home, 'events.jsonl')
  copyFileSync(path.join(STATES, ID, 'events.jsonl'), f)
  const reader = createCopilotTranscripts()
  const loc = { file: f, session: ID }
  const first = await reader.chat(loc)
  expect(texts(first)).toEqual(['user:List the files of the project', 'tool:ls → README.md\nsrc', 'assistant:The project holds README.md and src.'])
  expect(await reader.model(loc)).toMatchObject({ id: 'claude-sonnet-4.5' })
  expect((await reader.chat(loc, { since: first.token })).unchanged).toBe(true)

  // Reasoning on the message (its separate copy not shown twice), the edit's
  // diff over its short result, Copilot's report_intent hidden, a failed call,
  // a sub-agent's and a streaming event left out; a line written in two parts
  // is read once whole.
  const ask = ev('user.message', { content: 'Fix the README title' })
  const edit = ev('assistant.message', { messageId: 'm3', apiCallId: 'api3', model: 'gpt-5.2', content: 'Editing.', reasoningText: 'Fix the title.', toolRequests: [
    { toolCallId: 'c2', name: 'report_intent', arguments: { intent: 'Editing' } },
    { toolCallId: 'c3', name: 'edit', arguments: { path: '/work/project/README.md' } },
    { toolCallId: 'c4', name: 'bash', arguments: { command: 'false' } },
  ] })
  appendFileSync(f, ask + edit.slice(0, 30))
  expect(texts(await reader.chat(loc)).at(-1)).toBe('user:Fix the README title')
  appendFileSync(f, edit.slice(30)
    + ev('assistant.reasoning', { reasoningId: 'r1', apiCallId: 'api3', content: 'Fix the title.' })
    + ev('tool.execution_complete', { toolCallId: 'c3', success: true, result: { content: 'File edited.', detailedContent: '-# old\n+# new' } })
    + ev('tool.execution_complete', { toolCallId: 'c4', success: false, error: { message: 'exit code 1' } })
    + ev('assistant.message', { messageId: 's1', content: 'Sub-agent text' }, { agentId: 'sub-1' })
    + ev('assistant.message_delta', { messageId: 'm4', deltaContent: 'Do' }, { ephemeral: true })
    + ev('session.error', { errorType: 'rate_limit', message: 'Rate limited' }))
  const after = await reader.chat(loc, { since: first.token })
  expect(texts(after).slice(3)).toEqual([
    'user:Fix the README title',
    'thinking:Fix the title.',
    'assistant:Editing.',
    'tool:/work/project/README.md → -# old\n+# new',
    'tool:false → exit code 1 (error)',
    'notice:Rate limited (error)',
  ])
  expect(await reader.model(loc)).toMatchObject({ id: 'gpt-5.2' })
  expect((await reader.search(loc, 'readme title', Date.now() + 5000)).hits).toMatchObject([{ role: 'user' }])

  // A rewind rewrites the history in place, maybe keeping its end: a
  // rewrite to a larger size, to the same size, then with an event more all
  // show what the file now holds.
  const head = readFileSync(path.join(STATES, ID, 'events.jsonl'), 'utf8').split('\n')[0]
  const shared = 'Shared output line.\n'.repeat(500)
  const reply = (id: string, text: string) => ev('assistant.message', { messageId: id, content: `${text} ${shared}` }, { id })
  const lead = (r: ChatResponse) => texts(r).map(t => t.split('.')[0])
  writeFileSync(f, `${head}\n${reply('r1', 'Discarded reply.')}`)
  expect(lead(await reader.chat(loc))).toEqual(['assistant:Discarded reply'])
  const size = statSync(f).size
  writeFileSync(f, `${head}\n${reply('r2', 'Corrected reply.')}`)
  expect(statSync(f).size).toBe(size)
  utimesSync(f, new Date(), new Date(Date.now() + 2000))
  expect(lead(await reader.chat(loc))).toEqual(['assistant:Corrected reply'])
  expect((await reader.search(loc, 'corrected', Date.now() + 5000)).hits).toHaveLength(1)
  writeFileSync(f, `${head}\n${reply('r1', 'Discarded reply.')}${ev('user.message', { content: 'Next' })}`)
  expect(lead(await reader.chat(loc))).toEqual(['assistant:Discarded reply', 'user:Next'])
})

it('checks the read prefix when a whole-second mtime cannot tell a rewrite', async () => {
  // A coarse stat (whole seconds) shows the same size and mtime after a
  // rewrite within that second.
  const f = path.join(home, 'coarse.jsonl')
  const second = new Date('2026-01-01T00:12:00Z')
  const write = (text: string) => { writeFileSync(f, ev('assistant.message', { messageId: 'm1', content: text }, { id: 'c1' })); utimesSync(f, second, second) }
  const reader = createCopilotTranscripts()
  const loc = { file: f, session: ID }
  write('Discarded reply.')
  const first = await reader.chat(loc)
  expect(texts(first)).toEqual(['assistant:Discarded reply.'])
  write('Corrected reply.')
  expect(texts(await reader.chat(loc, { since: first.token }))).toEqual(['assistant:Corrected reply.'])
  expect((await reader.chat(loc, { since: (await reader.chat(loc)).token })).unchanged).toBe(true)
})

it('opens the session a Copilot pane of another machine reported', async () => {
  cpSync(STATES, path.join(home, '.copilot/session-state'), { recursive: true })
  const exec: ShellExec = (script, args = [], opts = {}) => new Promise(resolve => {
    const child = execFile('sh', ['-c', script, 'sh', ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr: stderr.toString() }))
    child.stdin!.end(opts.input)
  })
  const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 42, name: 'copilot', argv: ['copilot'], cwd: '/work/project' }] } })
  const reader = createTranscripts({ home, herdr, fs: createShellFs(exec, { statTtlMs: 0 }) })
  const pane = { id: 'p1', agent: 'copilot', cwd: '/work/project', agentSession: ID }
  const r = await reader.chat(pane)
  expect(r.available).toBe(true)
  expect(texts(r).at(-1)).toBe('assistant:The project holds README.md and src.')
  expect(await reader.model(pane)).toMatchObject({ id: 'claude-sonnet-4.5' })
})

import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import type { ChatResponse } from '../shared/types'
import { type ShellExec, createShellFs } from '../server/utils/fsx'
import { createQwenTranscripts } from '../server/utils/qwenTranscripts'
import { createTranscripts } from '../server/utils/transcripts'

// A session Qwen Code 0.32 wrote (a prompt, a reply with a thought and a shell
// call, its result, the final reply), paths replaced by placeholders.
const FIXTURE = path.join(__dirname, 'fixtures/qwen/session.jsonl')
const ID = '11111111-2222-4333-8444-555555555555'
const home = mkdtempSync(path.join(tmpdir(), 'wherdr-qwen-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
const recs = readFileSync(FIXTURE, 'utf8').trim().split('\n').map(l => JSON.parse(l))
const line = (r: object) => `${JSON.stringify(r)}\n`
const rec = (uuid: string, parentUuid: string, r: object) => ({ uuid, parentUuid, sessionId: ID, timestamp: '2026-12-27T08:30:00.000Z', cwd: '/work/project', version: '0.32.0', ...r })
const texts = (r: ChatResponse) => (r.items || []).map(i => `${i.role}:${i.text}${i.out ? ` → ${i.out}` : ''}`)

it('shows the branch that ends the file, with fragments, results and appended lines', async () => {
  const f = path.join(home, 'session.jsonl')
  copyFileSync(FIXTURE, f)
  const reader = createQwenTranscripts()
  const first = await reader.chat({ file: f, session: ID })
  expect(texts(first)).toEqual([
    'user:hello',
    'thinking:Run a command.',
    'assistant:Let me check.',
    'tool:echo hi → hi',
    'assistant:Done: the command printed hi.',
  ])
  expect(await reader.model({ file: f, session: ID })).toMatchObject({ id: 'mock-model' })
  expect((await reader.chat({ file: f, session: ID }, { since: first.token })).unchanged).toBe(true)

  // A retry from the prompt drops the old branch; a uuid seen again adds its
  // parts; a line written in two parts is read once whole.
  const prompt = recs[2].uuid
  const retry = line(rec('r1', prompt, { type: 'assistant', model: 'mock-model', message: { role: 'model', parts: [{ text: 'Editing.' }, { functionCall: { id: 'e1', name: 'edit', args: { file_path: '/work/project/a.txt' } } }] } }))
  appendFileSync(f, retry.slice(0, 20))
  expect(texts(await reader.chat({ file: f, session: ID })).at(-1)).toBe('assistant:Done: the command printed hi.')
  appendFileSync(f, retry.slice(20)
    + line(rec('t1', 'r1', { type: 'tool_result', message: { role: 'user', parts: [{ functionResponse: { id: 'e1', name: 'edit', response: { output: 'ok' } } }] }, toolCallResult: { callId: 'e1', status: 'success', resultDisplay: { fileDiff: '-a\n+b', fileName: 'a.txt' } } }))
    + line(rec('r2', 't1', { type: 'assistant', model: 'mock-model', message: { role: 'model', parts: [{ text: 'Edited' }] } }))
    + line(rec('r2', 't1', { type: 'assistant', message: { role: 'model', parts: [{ text: ' a.txt.' }] } }))
    + line(rec('s1', 'r2', { type: 'system', subtype: 'session_sources_snapshot', systemPayload: {} })))
  const after = await reader.chat({ file: f, session: ID }, { since: first.token })
  expect(texts(after)).toEqual(['user:hello', 'assistant:Editing.', 'tool:/work/project/a.txt → -a\n+b', 'assistant:Edited a.txt.'])
  expect((await reader.search({ file: f, session: ID }, 'edited', Date.now() + 5000)).hits).toMatchObject([{ role: 'assistant' }])
})

it('opens the session a Qwen pane of another machine registered', async () => {
  const chats = path.join(home, '.qwen/projects/-work-project/chats')
  mkdirSync(chats, { recursive: true })
  mkdirSync(path.join(home, '.qwen/sessions'), { recursive: true })
  copyFileSync(FIXTURE, path.join(chats, `${ID}.jsonl`))
  writeFileSync(path.join(home, '.qwen/sessions/42.json'), JSON.stringify({ schemaVersion: 1, pid: 42, sessionId: ID, cwd: '/work/project', projectRoot: '/work/project', name: 'project-ab', startedAt: Date.parse('2026-12-27T08:26:30Z') }))
  const exec: ShellExec = (script, args = [], opts = {}) => new Promise(resolve => {
    const child = execFile('sh', ['-c', script, 'sh', ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr: stderr.toString() }))
    child.stdin!.end(opts.input)
  })
  const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 42, name: 'node', argv: ['node', '/usr/local/bin/qwen'], cwd: '/work/project' }] } })
  const reader = createTranscripts({ home, herdr, fs: createShellFs(exec, { statTtlMs: 0 }) })
  const pane = { id: 'p1', agent: 'qwen', cwd: '/work/project' }
  const r = await reader.chat(pane)
  expect(r.available).toBe(true)
  expect(texts(r).at(-1)).toBe('assistant:Done: the command printed hi.')
  expect(await reader.model(pane)).toMatchObject({ id: 'mock-model' })
})

it('shows what the user typed: display text over hook context, and messages sent mid-turn', async () => {
  const f = path.join(home, 'typed.jsonl')
  const hook = '<qwen:user-prompt-submit-context>\nInjected hook context\n</qwen:user-prompt-submit-context>'
  writeFileSync(f, [
    rec('u1', '', { parentUuid: null, type: 'user', message: { role: 'user', parts: [{ text: 'Hello' }, { text: hook }] }, systemPayload: { displayText: 'Hello', hookContext: 'Injected hook context' } }),
    rec('a1', 'u1', { type: 'assistant', message: { role: 'model', parts: [{ text: 'Working' }] } }),
    rec('u2', 'a1', { type: 'user', subtype: 'mid_turn_user_message', message: { role: 'user', parts: [{ text: 'Also check the tests' }] }, systemPayload: { displayText: 'Also check the tests' } }),
    rec('u3', 'u2', { type: 'user', message: { role: 'user', parts: [{ text: 'Go on' }, { text: hook }] } }),
    rec('n1', 'u3', { type: 'user', subtype: 'notification', message: { role: 'user', parts: [{ text: 'Task done' }] }, systemPayload: { displayText: 'Task done' } }),
  ].map(line).join(''))
  const reader = createQwenTranscripts()
  expect(texts(await reader.chat({ file: f, session: ID }))).toEqual(['user:Hello', 'assistant:Working', 'user:Also check the tests', 'user:Go on'])
  expect((await reader.search({ file: f, session: ID }, 'also check', Date.now() + 5000)).hits).toHaveLength(1)
  expect((await reader.search({ file: f, session: ID }, 'injected', Date.now() + 5000)).hits).toHaveLength(0)
})

import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import type { ChatResponse } from '../shared/types'
import { type ShellExec, createShellFs } from '../server/utils/fsx'
import { createGeminiTranscripts } from '../server/utils/geminiTranscripts'
import { createTranscripts } from '../server/utils/transcripts'

// Records as Gemini CLI 0.74 writes them (chatRecordingService.ts), with
// placeholder paths and ids.
const home = mkdtempSync(path.join(tmpdir(), 'wherdr-gemini-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
const ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const START = '2026-01-01T00:10:00.000Z'
const chats = path.join(home, '.gemini/tmp/project/chats')
mkdirSync(chats, { recursive: true })
writeFileSync(path.join(home, '.gemini/projects.json'), JSON.stringify({ projects: { '/work/project': 'project' } }))
const line = (r: object) => `${JSON.stringify(r)}\n`
const ts = (s: number) => `2026-01-01T00:10:${String(s).padStart(2, '0')}.000Z`
const edit = { id: 'edit_1', name: 'replace', displayName: 'Edit', description: 'note.txt', args: { file_path: '/work/project/note.txt' }, timestamp: ts(4) }
const records = [
  { sessionId: ID, projectHash: 'x', startTime: START, lastUpdated: START, kind: 'main' },
  { id: 'u0', type: 'user', timestamp: ts(1), content: [{ text: '<session_context>\nToday is…' }] },
  { id: 'u1', type: 'user', timestamp: ts(2), content: [{ text: 'Fix the note' }] },
  { id: 'g1', type: 'gemini', timestamp: ts(3), content: '', model: 'gemini-3.8-flash', thoughts: [{ subject: 'Reading', description: 'The note first', timestamp: ts(3) }],
    toolCalls: [{ ...edit, status: 'scheduled' }] },
  { id: 'g1', type: 'gemini', timestamp: ts(3), content: 'Fixed the typo.', model: 'gemini-3.8-flash', thoughts: [{ subject: 'Reading', description: 'The note first', timestamp: ts(3) }],
    toolCalls: [{ ...edit, status: 'success', result: [{ functionResponse: { response: { output: 'ok' } } }], resultDisplay: { fileDiff: '--- note.txt\n+++ note.txt\n-teh\n+the', fileName: 'note.txt', filePath: '/work/project/note.txt', originalContent: 'teh', newContent: 'the' } },
      { id: 'sh_1', name: 'run_shell_command', displayName: 'Shell', description: 'ls', args: { command: 'ls' }, status: 'success', timestamp: ts(4), result: [{ functionResponse: { response: { output: 'note.txt' } } }], resultDisplay: { cells: [[{ text: 'note.txt' }]] } }] },
  { id: 'w1', type: 'warning', timestamp: ts(5), content: 'Quota low' },
  { id: 'u2', type: 'user', timestamp: ts(6), content: 'Dropped by the rewind' },
  { $rewindTo: 'u2' },
  { $set: { lastUpdated: ts(7), summary: 'Note fix' } },
]
const texts = (r: ChatResponse) => (r.items || []).map(i => `${i.role}:${i.text}${i.out ? ` → ${i.out}` : ''}`)

it('replays upserts, rewinds and patches, hides the session context and reads appended lines', async () => {
  const f = path.join(home, 'session.jsonl')
  writeFileSync(f, records.map(line).join(''))
  const reader = createGeminiTranscripts()
  const first = await reader.chat({ file: f, session: ID })
  expect(texts(first)).toEqual([
    'user:Fix the note',
    'thinking:Reading\n\nThe note first',
    'assistant:Fixed the typo.',
    'tool:note.txt → --- note.txt\n+++ note.txt\n-teh\n+the',
    'tool:ls → note.txt',
    'notice:Quota low',
  ])
  expect(await reader.model({ file: f, session: ID })).toMatchObject({ id: 'gemini-3.8-flash' })
  expect((await reader.chat({ file: f, session: ID }, { since: first.token })).unchanged).toBe(true)

  // A line written in two parts is read once whole; a patch and a reorder apply.
  const next = line({ id: 'u3', type: 'user', timestamp: ts(8), content: 'Thanks' })
  appendFileSync(f, next.slice(0, 10))
  expect(texts(await reader.chat({ file: f, session: ID })).at(-1)).toBe('notice:Quota low')
  appendFileSync(f, next.slice(10) + line({ $patch: { updates: [{ id: 'u3', content: 'Thanks!' }], orderIds: ['w1'] } }))
  const after = await reader.chat({ file: f, session: ID }, { since: first.token })
  expect(texts(after).slice(-2)).toEqual(['user:Thanks!', 'notice:Quota low'])
  expect((await reader.search({ file: f, session: ID }, 'typo', Date.now() + 5000)).hits).toMatchObject([{ role: 'assistant', offset: 3 }])
})

it('opens a Gemini pane of another machine through bounded remote reads', async () => {
  const f = path.join(chats, `session-2026-01-01T00-10-${ID.slice(0, 8)}.jsonl`)
  // Three tool outputs of 1.5 MB: a 4.5 MB file, read in replies under 4 MiB.
  const big = Array.from({ length: 3 }, (_, i) => ({ id: `b${i}`, type: 'gemini', timestamp: ts(9), content: `part ${i}`, toolCalls: [{ id: `t${i}`, name: 'read_file', args: { file_path: `/work/project/f${i}` }, status: 'success', timestamp: ts(9), resultDisplay: 'x'.repeat(1_500_000) }] }))
  writeFileSync(f, [...records, ...big].map(line).join(''))
  const replies: number[] = []
  const exec: ShellExec = (script, args = [], opts = {}) => new Promise(resolve => {
    const child = execFile('sh', ['-c', script, 'sh', ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      replies.push(stdout.length)
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr: stderr.toString() })
    })
    if (opts.input) child.stdin!.end(opts.input)
    else child.stdin!.end()
  })
  const herdr = async () => ({ process_info: { foreground_processes: [{ pid: 42, name: 'node', argv: ['node', '--max-old-space-size=8192', '/opt/gemini/bin/gemini', '--session-id', ID], argvExact: true, cwd: '/work/project', startedAt: Date.parse(START) }] } })
  const reader = createTranscripts({ home, herdr, fs: createShellFs(exec, { statTtlMs: 0 }) })
  const pane = { id: 'p1', agent: 'gemini', cwd: '/work/project' }
  const r = await reader.chat(pane)
  expect(r.available).toBe(true)
  expect(texts(r).slice(0, 2)).toEqual(['user:Fix the note', 'thinking:Reading\n\nThe note first'])
  expect(texts(r).at(-1)).toBe(`tool:/work/project/f2 → ${'x'.repeat(20_000)}…`)
  expect(replies.filter(b => b > 1024 * 1024).length).toBeGreaterThanOrEqual(2)
  expect(Math.max(...replies)).toBeLessThan(4 * 1024 * 1024)
  expect(await reader.model(pane)).toMatchObject({ id: 'gemini-3.8-flash' })
})

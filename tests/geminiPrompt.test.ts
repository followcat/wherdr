// Gemini CLI 0.74 prompts read from the screen (WHR-820). Fixtures drawn from its
// source (ToolConfirmationQueue, AskUserDialog, FolderTrustDialog and their snapshots)
// and the study's captures (WHR-789), 100 columns.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { completeGeminiAsk, keysFor, parseGeminiPrompt, pendingGeminiAsk, pickCall, promptIdentity } from '../server/utils/choices'
import { readCoreScreen } from '../server/utils/coreScreen'
import { pendingGeminiCalls } from '../server/utils/promptDetail'
import { permissionKeys } from '../server/utils/pmPermission'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const parse = (name: string) => parseGeminiPrompt(fx(name))!
const row = (r: object) => JSON.stringify(r)
// A session's JSONL: the gemini message appended again as its call progresses.
const ask = (questions: object[], status = 'scheduled') => [
  row({ sessionId: 's1', projectHash: 'p' }),
  row({ id: 'u1', type: 'user', content: [{ text: 'Set up the app' }] }),
  row({ id: 'g1', type: 'gemini', content: '', toolCalls: [{ id: 'call-1', name: 'ask_user', args: { questions }, status: 'validating' }] }),
  row({ id: 'g1', type: 'gemini', content: '', toolCalls: [{ id: 'call-1', name: 'ask_user', args: { questions }, status }] }),
]
const color = { question: 'Which color do you prefer for the new theme?', header: 'Color', type: 'choice', options: ['Red', 'Green', 'Blue', 'Yellow'].map(c => ({ label: c, description: `The color ${c.toLowerCase()}` })) }

describe('parseGeminiPrompt', () => {
  it('reads a scrolled question, each option answered by its digit', () => {
    const c = parse('gemini-ask.txt')
    expect(c).toMatchObject({ question: 'Which color do you prefer for the new theme?', cursor: 0, form: true })
    expect(c.options.map(o => [o.label, o.hint, o.keys, Boolean(o.free)])).toEqual([
      ['Red', 'The color red', ['1'], false], ['Green', 'The color green', ['2'], false], ['Blue', 'The color blue', ['3'], false],
    ])
    expect(readCoreScreen(fx('gemini-ask.txt'), 'gemini', null)).toMatchObject({ status: 'blocked', interaction: 'native' })
  })

  it('completes it from the pending ask_user call: every option, then the free answer', () => {
    const asked = pendingGeminiAsk(ask([color]))
    const c = completeGeminiAsk(parse('gemini-ask.txt'), asked)
    expect(c.options.map(o => [o.label, o.keys, Boolean(o.free)])).toEqual([
      ['Red', ['1'], false], ['Green', ['2'], false], ['Blue', ['3'], false], ['Yellow', ['4'], false], ['Enter a custom value', ['5'], true],
    ])
    expect(c.identity).toMatch(/^call:/)
    // Answered (or cancelled): nothing pending.
    expect(pendingGeminiAsk(ask([color], 'success'))).toEqual([])
  })

  it('reads a checkbox question among tabs: digits toggle, Done is reached with ↓', () => {
    const c = parse('gemini-ask-multi.txt')
    expect(c).toMatchObject({ question: 'Which features should the app have?', multi: true, cursor: 1, tabs: ['DB', 'Feat', 'API', 'Review'] })
    expect(c.options.map(o => [o.label, o.checked, o.keys])).toEqual([
      ['Auth', true, ['1']], ['Search', false, ['2']], ['All of the above', false, ['3']], ['Enter a custom value', false, ['4']],
      ['Done', undefined, ['down', 'down', 'down', 'enter']],
    ])
    // The cursor on the free answer: its field takes every key (a digit would be typed there),
    // so only that answer is offered, its text sent without a key, also once completed.
    const open = parseGeminiPrompt(fx('gemini-ask-multi.txt').replace('● 2.', '  2.').replace('  4. [ ]', '● 4. [ ]'))!
    expect(open).toMatchObject({ typing: true, cursor: 0, options: [{ label: 'Enter a custom value', free: true, keys: [] }] })
    expect(keysFor(open, 0)).toEqual([])
    const single = parseGeminiPrompt(fx('gemini-ask.txt').replace('● 1.', '  1.').replace('  3.  Blue', '● 3.  Enter a custom value').replace('▼', ' '))!
    expect(completeGeminiAsk(single, pendingGeminiAsk(ask([{ ...color, options: color.options.slice(0, 2) }]))).options.map(o => [o.label, o.keys])).toEqual([['Enter a custom value', []]])
    const db = { question: 'Which database?', header: 'DB', type: 'choice', options: [{ label: 'SQLite' }, { label: 'Postgres' }] }
    const feat = { question: 'Which features should the app have?', header: 'Feat', type: 'choice', multiSelect: true, options: [{ label: 'Auth', description: 'Sign-in and accounts, with a password or a passkey' }, { label: 'Search' }] }
    const done = completeGeminiAsk(c, pendingGeminiAsk(ask([db, feat, { question: 'Keep the API?', header: 'API', type: 'yesno' }])))
    expect(done).toMatchObject({ tab: 1, options: [{ hint: 'Sign-in and accounts, with a password or a passkey', checked: true }, { label: 'Search' }, {}, {}, {}] })
  })

  it('submits the Review page with Enter', () => {
    expect(parse('gemini-review.txt')).toMatchObject({
      question: 'Review your answers', tab: 3, options: [{ label: 'Submit', hint: 'DB → SQLite · Feat → Auth, Search · API → No', keys: ['enter'] }],
    })
  })

  it('reads a shell permission: 1 allows once, the No option rejects', () => {
    const c = parse('gemini-shell.txt')
    expect(c).toMatchObject({ question: 'Allow execution of [Shell]?', detail: { tool: 'Shell', description: 'echo hello > out.txt', command: 'echo hello > out.txt' } })
    expect(c.options.map(o => o.label)).toEqual(['Allow once', 'Allow for this session', 'No, suggest changes (esc)'])
    expect(permissionKeys(c, true)).toEqual(['1'])
    expect(permissionKeys(c, false)).toEqual(['3'])
    // The pending call names the request.
    const calls = pendingGeminiCalls([row({ id: 'g2', type: 'gemini', toolCalls: [
      { id: 'call-2', name: 'run_shell_command', displayName: 'Shell', args: { command: 'echo hello > out.txt' }, status: 'scheduled' },
      { id: 'call-0', name: 'read_file', args: { file_path: 'a.md' }, status: 'success' },
    ] })])
    expect(calls).toEqual([{ call: 'call-2', detail: { tool: 'Shell', command: 'echo hello > out.txt' } }])
    expect(pickCall(calls, fx('gemini-shell.txt'), c)?.call).toBe('call-2')
  })

  it('leaves the external editor out of a file change', () => {
    const c = parse('gemini-edit.txt')
    expect(c).toMatchObject({ question: 'Apply this change?', detail: { tool: 'WriteFile', description: 'Writing to notes.md' } })
    expect(c.options.map(o => o.keys)).toEqual([['1'], ['2'], ['4']])
    expect(permissionKeys(c, false)).toEqual(['4'])
  })

  it('reads the folder trust question', () => {
    expect(parse('gemini-trust.txt')).toMatchObject({
      question: 'Do you trust the files in this folder?',
      options: [{ label: 'Trust folder (project)', keys: ['1'] }, { label: 'Trust parent folder (work)', keys: ['2'] }, { label: 'Don\'t trust', keys: ['3'] }],
    })
    expect(promptIdentity(fx('gemini-trust.txt'), 'gemini')).not.toBe(promptIdentity(fx('gemini-shell.txt'), 'gemini'))
  })

  it('leaves an unknown layout to the terminal', () => {
    // A text question (no options), a question without its legend, the input box.
    expect(parseGeminiPrompt(fx('gemini-ask.txt').replace(/│ Enter to select.*│\n/, ''))).toBeNull()
    expect(parseGeminiPrompt(fx('gemini-ask.txt').replace(/[●\s] \d\.  /g, '    '))).toBeNull()
    expect(parseGeminiPrompt('╭────────────╮\n│ > Type     │\n╰────────────╯')).toBeNull()
  })
})

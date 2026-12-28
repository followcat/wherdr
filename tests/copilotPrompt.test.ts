// GitHub Copilot CLI 1.0.129 prompts read from the screen (WHR-1000). Fixtures captured
// from a real copilot run (offline, against a local mock model), 100 columns, from the
// prompt line down; paths replaced by placeholders of the same length.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { keysFor, parseCopilotPrompt } from '../server/utils/choices'
import { readCoreScreen } from '../server/utils/coreScreen'
import { permissionKeys } from '../server/utils/pmPermission'

const fx = (name: string) => readFileSync(new URL(`./fixtures/copilot-screens/${name}`, import.meta.url), 'utf8')
const parse = (name: string) => parseCopilotPrompt(fx(name))!
const DIR = '/home/user/src/example-org/reporting-service/workspaces/main-dev/project'

describe('parseCopilotPrompt', () => {
  it('reads a shell permission: its command, Yes and No by their numbers', () => {
    const c = parse('shell.txt')
    expect(c.question).toBe('Do you want to run this command?')
    expect(c.detail).toEqual({ tool: 'Shell', description: 'Clean the build folder', command: 'rm -rf build && ls' })
    expect(c.options.map(o => o.label)).toEqual(['Yes', 'Yes, and don\'t ask again for `rm` in this repo (/home/user/src/example-org/reporting-api)', 'No, and tell Copilot what to do differently (Esc to stop)'])
    expect(permissionKeys(c, true)).toEqual(['enter'])
    expect(permissionKeys(c, false)).toEqual(['down', 'down', 'enter'])
    expect(readCoreScreen(fx('shell.txt'), 'copilot', null)).toMatchObject({ status: 'blocked', interaction: 'native' })
  })

  it('reads a file write: the file, its diff, the wrapped question and option', () => {
    const c = parse('create.txt')
    expect(c.question).toBe(`Do you want to create ${DIR}/b.txt?`)
    expect(c.detail).toEqual({ tool: 'Create file', file: `${DIR}/b.txt`, added: 2, removed: 0, command: '1 +   one\n2 +   two' })
    expect(c.options[1]!.label).toBe('Yes, and don\'t ask again for file operations when in this repo (/home/user/src/example-org/reporting-api)')
  })

  it('reads the folder trust with its folder', () => {
    const c = parse('trust.txt')
    expect(c.question).toBe('Do you trust the files in this folder?')
    expect(c.detail).toEqual({ tool: 'Confirm folder trust', command: DIR })
    expect(c.options.map(o => o.label)).toEqual(['Yes', 'Yes, and remember this folder for future sessions', 'No (Esc)'])
  })

  it('reads ask_user: unnumbered options, Other typed in the field it opens', () => {
    const c = parse('ask.txt')
    expect(c.question).toBe('Which database should we use for the new reporting service? — Database (Pick one)')
    expect(c.options.map(o => [o.label, o.hint, !!o.free])).toEqual([['Postgres', null, false], ['SQLite', null, false], ['Type your answer', null, true]])
    expect(c.form).toBe(true)
    expect(keysFor(c, 1)).toEqual(['down', 'enter'])
    expect(keysFor(c, 2)).toEqual(['down', 'down'])
    const typed = parse('ask-typed.txt')
    expect([typed.cursor, typed.options[2]!.hint]).toEqual([2, 'Maria'])
    // Its open field below the form is not Copilot's input.
    expect(readCoreScreen(fx('ask-typed.txt'), 'copilot', null).status).toBe('blocked')
  })

  it('reads several questions: tabs, checkboxes toggled with Space, a text field', () => {
    const c = parse('ask-multi.txt')
    expect([c.tabs, c.tab, c.multi]).toEqual([['Database', 'Features', 'Project name'], 1, true])
    expect(c.options.map(o => [o.label, o.checked])).toEqual([['Auth', false], ['Search', true], ['Export', false], ['Type your answer', false], ['Confirm', undefined]])
    expect(keysFor(c, 0)).toEqual(['up', 'space'])
    expect(keysFor(c, 4)).toEqual(['enter'])
    const text = parse('ask-text-typed.txt')
    expect(text).toMatchObject({ question: 'A few choices for the setup. — Project name', tab: 2, cursor: 0, typing: true, options: [{ label: 'Type your answer', hint: 'demo', free: true }] })
  })

  it('reads its input as idle, an unknown box as Terminal', () => {
    expect(readCoreScreen(fx('idle.txt'), 'copilot', null)).toMatchObject({ status: 'idle', interaction: 'input' })
    const unknown = fx('shell.txt').replace('↑/↓ to navigate · enter to select · esc to cancel', 'press any key to continue                        ')
    expect(readCoreScreen(unknown, 'copilot', 'blocked')).toMatchObject({ choices: null, interaction: 'terminal' })
  })
})

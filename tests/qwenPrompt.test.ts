// Qwen Code 0.32 prompts read from the screen (WHR-1004). Fixtures captured from a
// real qwen 0.32.0 run against a local mock model, 100 columns, from the prompt line down.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { keysFor, parseQwenPrompt } from '../server/utils/choices'
import { readCoreScreen } from '../server/utils/coreScreen'
import { permissionKeys } from '../server/utils/pmPermission'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const parse = (name: string) => parseQwenPrompt(fx(name))!
const labels = (name: string) => parse(name).options.map(o => o.label)

describe('parseQwenPrompt', () => {
  it('reads a shell permission with its tool and command, Allow and Deny on its own rows', () => {
    const c = parse('qwen-shell.txt')
    expect(c.question).toBe('Allow execution of: \'rm\'?')
    expect(c.detail).toEqual({ tool: 'Shell', description: 'rm -rf build && ls (Clean the build folder)', command: 'rm -rf build && ls' })
    expect(labels('qwen-shell.txt')).toEqual(['Yes, allow once', 'Always allow run \'rm *\' commands in this project', 'Always allow run \'rm *\' commands for this user', 'No, suggest changes (esc)'])
    expect(permissionKeys(c, true)).toEqual(['enter'])
    expect(permissionKeys(c, false)).toEqual(['down', 'down', 'down', 'enter'])
    // Core reads it while it reports no status (numbered: the strict reading).
    expect(readCoreScreen(fx('qwen-shell.txt'), 'qwen', null).choices?.question).toBe(c.question)
  })

  it('reads a file write with its diff', () => {
    const c = parse('qwen-write.txt')
    expect(c.question).toBe('Apply this change?')
    expect(c.detail).toEqual({ tool: 'WriteFile', description: 'Writing to b.txt', command: '1 one\n2 two' })
  })

  it('reads a question: its free answer is the last row, typed in place', () => {
    const c = parse('qwen-ask.txt')
    expect(c.question).toBe('Which database should we use for the new reporting service that reads the event log?')
    expect(c.options.map(o => [o.label, o.hint, !!o.free])).toEqual([['Postgres', 'Relational database', false], ['SQLite', 'File database', false], ['Type something...', null, true]])
    expect(c.form).toBe(true)
    expect(c.tabs).toBeUndefined()
    expect(keysFor(c, 1)).toEqual(['down', 'enter'])
    expect(keysFor(c, 2)).toEqual(['down', 'down'])
    expect(c.detail).toBeUndefined()
  })

  it('reads several questions: tabs, the text typed in the free answer', () => {
    const c = parse('qwen-ask-tabs.txt')
    expect(c.tabs).toEqual(['Database', 'Features', 'Submit'])
    expect(c.tab).toBe(0)
    const typed = parse('qwen-ask-typed.txt')
    expect(typed.cursor).toBe(2)
    expect(typed.options[2]).toMatchObject({ label: 'Type something...', hint: 'Maria', free: true })
  })

  it('reads checkboxes (box before the number), toggled with Space, confirmed with Enter', () => {
    const c = parse('qwen-ask-multi.txt')
    expect(c.multi).toBe(true)
    expect(c.question).toBe('Which features do you want?')
    expect(c.tab).toBe(1)
    expect(c.options.map(o => [o.label, o.checked, !!o.free])).toEqual([['Auth', false, false], ['Search', true, false], ['Type something...', false, true], ['Confirm', undefined, false]])
    expect(keysFor(c, 0)).toEqual(['up', 'space'])
    expect(keysFor(c, 3)).toEqual(['enter'])
  })

  it('reads the last step: the answers under Submit answers', () => {
    const c = parse('qwen-ask-review.txt')
    expect(c.tab).toBe(2)
    expect(c.options.map(o => [o.label, o.hint, !!o.free])).toEqual([['Submit answers', 'Database: SQLite · Features: Search', false], ['Cancel', null, false]])
  })
})

// OpenCode 1.19.6 prompts read from the screen (WHR-780). Fixtures captured
// from its TUI in tmux, 110 columns (and 70 for the narrow permission).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { keysFor, opencodeAllowLit, parseOpencodePrompt } from '../server/utils/choices'
import { createCoreScreens, readCoreScreen } from '../server/utils/coreScreen'
import { permissionKeys } from '../server/utils/pmPermission'
import type { Pane } from '../shared/types'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

describe('parseOpencodePrompt', () => {
  it('reads a question, each option answered by its digit key', () => {
    const c = parseOpencodePrompt(fx('opencode-question.txt'))!
    expect(c.question).toBe('Which color do you prefer?')
    expect(c.options.map(o => [o.label, o.keys, Boolean(o.free)])).toEqual([
      ['Red', ['1'], false], ['Green', ['2'], false], ['Blue', ['3'], false], ['Type your own answer', ['4'], true],
    ])
    expect(c.options[1]!.hint).toBe('A natural, calming color associated with growth and balance.')
    expect(keysFor({ ...c, cursor: 3 }, 1)).toEqual(['2'])
    expect(readCoreScreen(fx('opencode-question.txt'), 'opencode', 'unknown')).toMatchObject({ status: 'blocked', interaction: 'native' })
  })

  it('leaves the question to the terminal while its free answer field is open', () => {
    expect(parseOpencodePrompt(fx('opencode-question-field.txt'))).toBeNull()
  })

  it.each(['opencode-permission.txt', 'opencode-permission-narrow.txt'])('reads a permission as Allow once / Reject (%s)', (name) => {
    const c = parseOpencodePrompt(fx(name))!
    expect(c).toMatchObject({ question: 'Permission required', unseenCursor: true, detail: { tool: 'Shell command', command: '$ echo hello-from-bash' } })
    expect(permissionKeys(c, true)).toEqual(['enter'])
    expect(permissionKeys(c, false)).toEqual(['esc'])
  })

  it('tells from the colored screen whether Allow once is still the selected button', () => {
    expect(opencodeAllowLit(fx('opencode-permission.ansi'))).toBe(true)
    expect(opencodeAllowLit(fx('opencode-permission-moved.ansi'))).toBe(false)
  })

  it('offers the permission only while the colored screen confirms the selection', async () => {
    const run = async (ansi: string) => {
      const screens = createCoreScreens({ call: async () => ({ text: fx('opencode-permission.txt') }), viewed: () => true, colors: async () => ansi })
      const p = { id: 'o', workspace: 'w', coreAddress: 'm/o', agent: 'opencode', status: 'unknown' } as Pane
      await screens.enrich([p])
      return p
    }
    expect((await run(fx('opencode-permission.ansi'))).prompt?.options).toHaveLength(2)
    const moved = await run(fx('opencode-permission-moved.ansi'))
    expect(moved.prompt).toBeUndefined()
    expect(moved.interaction).not.toBe('native')
  })
})

import { expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { terminalReplies } from '../app/utils/terminalReplies'

it('tells xterm\'s query replies from what the user types', async () => {
  const term = new Terminal({ allowProposedApi: true })
  const isReply = terminalReplies(term)
  const seen: [string, boolean][] = []
  term.onData(d => seen.push([d, isReply()]))
  // Device attributes, cursor position, DECRQSS (a DCS reply).
  await new Promise<void>(resolve => term.write('\x1b[c\x1b[6n\x1bP$q"q\x1b\\', resolve))
  term.input('ls\r')
  expect(seen.map(([, reply]) => reply)).toEqual([true, true, true, false])
  expect(seen.at(-1)![0]).toBe('ls\r')
  expect(seen[2]![0]).toMatch(/^\x1bP1\$r/)
  term.dispose()
})

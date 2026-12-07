// WHR-634: Claude Code's recap renders inline Markdown only, never a block or a control.
import { expect, it, vi } from 'vitest'
import { md } from '../app/utils/markdown'

vi.mock('dompurify', () => ({ default: { sanitize: (s: string) => s, addHook: () => {} } }))
;(globalThis as { t?: (s: string) => string }).t = s => s

it('keeps bold, italic and code inline; a list, a fence or a heading stays text on one line', () => {
  expect(md('Fixing the **parser**, `npm test` next.', { inline: true })).toBe('Fixing the <strong>parser</strong>, <code data-k="cmd">npm test</code> next.')
  const html = md('# Plan\n- one\n- two\n```sh\nnpm run build\n```', { inline: true })
  expect(html).not.toMatch(/<(p|ul|li|h1|pre|button|div)\b/)
  expect(html).not.toContain('\n')
  expect(html).not.toContain('md-cmd')
})

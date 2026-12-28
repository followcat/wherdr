// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { markTaskIds, plainTaskIdParts, taskIdParts } from '../app/utils/taskIds'

const known = (key: string) => key === 'ACME' || key === 'WD2'

describe('task ids in a conversation', () => {
  it('cuts out the ids of a known key, punctuation around them kept as text', () => {
    expect(taskIdParts('See ACME-12, (WD2-3) and **ACME-4**.', known)).toEqual([
      'See ', { id: 'ACME-12', key: 'ACME' }, ', (', { id: 'WD2-3', key: 'WD2' }, ') and **', { id: 'ACME-4', key: 'ACME' }, '**.',
    ])
  })

  it('leaves unknown keys and ids that are part of a longer word as text', () => {
    for (const text of ['OTHER-12', 'ACME-12a', 'x-ACME-12', 'ACME-12-3', 'ACME-12.md', 'acme-12', 'A-12']) {
      expect(taskIdParts(text, known)).toEqual([text])
    }
  })

  it('marks the rendered text, never inside code, a link or a code block', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>Done: <strong>ACME-1</strong>, OTHER-2 and <code>ACME-3</code> <a href="https://example.com">ACME-4</a></p><pre><code>ACME-5</code></pre>'
    const slots = markTaskIds(root, known)
    expect(slots.map(s => s.dataset.task)).toEqual(['ACME-1'])
    expect(root.querySelector('strong .md-task-id')?.textContent).toBe('ACME-1')
    expect(root.textContent).toBe('Done: ACME-1, OTHER-2 and ACME-3 ACME-4ACME-5')
    // A second pass finds nothing new.
    expect(markTaskIds(root, known)).toEqual([])
    // A key ending in a digit, alone in its text.
    root.innerHTML = '<p>WD2-3</p>'
    expect(markTaskIds(root, known).map(s => s.dataset.task)).toEqual(['WD2-3'])
  })

  it('keeps code, links and addresses of the user\'s plain text as text', () => {
    const text = 'Fix ACME-1, not `ACME-2`, ``a `ACME-3` b``, [ACME-4](https://example.com "title"), [ACME-5][ref], https://example.com/ACME-7\n```wherdr\ntask ACME-9\n```\n~~~\nACME-10\n~~~\n\n    ACME-11\n\nthen **ACME-6**\n\n- ```\n  ACME-13\n  ```\n> ```\n> ACME-14\n> ```\n\n[ref]: https://example.com/ACME-12'
    expect(plainTaskIdParts(text, known).filter(p => typeof p !== 'string')).toEqual([{ id: 'ACME-1', key: 'ACME' }, { id: 'ACME-6', key: 'ACME' }])
    expect(plainTaskIdParts(text, known).map(p => (typeof p === 'string' ? p : p.id)).join('')).toBe(text)
    // The same code twice, indented in a list item then not: both stay text.
    expect(plainTaskIdParts('- ```\n  ACME-9\n  ```\n\n```\nACME-9\n```', known).every(p => typeof p === 'string')).toBe(true)
  })
})

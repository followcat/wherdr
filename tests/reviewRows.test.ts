import { describe, expect, it } from 'vitest'
import { reviewRows, type ReviewRow, type ReviewShots } from '../shared/pm/reviewRows'
import { reviewItems } from '../shared/pm/reviewLinks'
import type { Shot } from '../shared/pm/shots'

const shot = (n: number, phase: Shot['phase'] = 'after'): Shot => ({ file: `${String(n).padStart(12, 'a')}.png`, phase, at: n })
const shots = (list: Shot[], mode: ReviewShots['mode'] = 'after'): ReviewShots => ({ task: 'T-1', shots: list, mode })
const labels = (rows: ReviewRow[]) => rows.map(r => (r.kind === 'shots' ? `shots ${r.count}` : r.label))
const PR = 'https://git.example.test/acme/web/pull/43'
const items = reviewItems({
  step: ['Try https://preview.example.test/page, then approve'],
  report: 'Docs at https://docs.example.test/guide',
  links: [{ label: 'PR', url: PR }],
})

describe('the rows of the To review block', () => {
  it('lists the step\'s links, then the screenshots, the report\'s and the task\'s, then its files', () => {
    const rows = reviewRows({ items, shots: shots([shot(1), shot(2)]), files: ['report.md', 'mockups/home.html'] })
    expect(labels(rows)).toEqual(['preview.example.test/page', 'shots 2', 'docs.example.test/guide', 'PR #43', 'report.md', 'home.html'])
    expect(rows[5]).toMatchObject({ kind: 'file', path: 'mockups/home.html', dir: 'mockups', icon: 'i-lucide-file-code' })
    expect(rows[3]).toMatchObject({ host: 'git.example.test', icon: 'i-lucide-git-pull-request' })
    expect(rows[0]).toMatchObject({ host: '', icon: 'i-lucide-link' })
  })

  it('opens the screenshots on the set of the gallery: each row\'s before, then its after', () => {
    const list = [shot(1), shot(2, 'before')]
    const [row] = reviewRows({ items: [], shots: shots(list, 'before-after') })
    expect(row).toMatchObject({ kind: 'shots', count: 2, srcs: [`/api/pm/shot?task=T-1&file=${list[1]!.file}`, `/api/pm/shot?task=T-1&file=${list[0]!.file}`] })
    expect(reviewRows({ items: [], shots: shots([]) })).toEqual([])
  })

  it('hides what the page already shows: the gallery\'s screenshots, the PR however it is written', () => {
    const rows = reviewRows({ items, shots: shots([shot(1)]), hide: { shots: true, url: `${PR}/#discussion` } })
    expect(labels(rows)).toEqual(['preview.example.test/page', 'docs.example.test/guide'])
    expect(reviewRows({ items: reviewItems({ links: [{ label: 'PR', url: PR }] }), hide: { url: PR } })).toEqual([])
  })
})

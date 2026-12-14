import { describe, expect, it } from 'vitest'
import { reviewItems } from '../shared/pm/reviewLinks'

const urls = (text: string) => reviewItems({ report: text }).map(i => i.url)

describe('reviewItems', () => {
  it('finds nothing in nothing, and no file names', () => {
    expect(reviewItems({})).toEqual([])
    expect(reviewItems({ step: ['', 'Read catalogue.md and docs/plan.md'], report: 'Done.' })).toEqual([])
  })

  it('reads markdown links and bare addresses in order, without the sentence\'s punctuation', () => {
    expect(urls('See [the plan](https://example.com/plan), https://example.com/a/b, (https://example.com/c) or https://example.com/d.')).toEqual(['https://example.com/plan', 'https://example.com/a/b', 'https://example.com/c', 'https://example.com/d'])
    // A closing bracket the address opened stays.
    expect(urls('https://en.wikipedia.org/wiki/Foo_(bar).')).toEqual(['https://en.wikipedia.org/wiki/Foo_(bar)'])
    // A Markdown link's destination keeps its balanced brackets too.
    expect(urls('[Reference](https://example.test/Foo_(bar)), then [x](https://example.test/a_(b)_c "t").')).toEqual(['https://example.test/Foo_(bar)', 'https://example.test/a_(b)_c'])
  })

  it('ranks the step before the report before the task links, each address once', () => {
    const items = reviewItems({
      report: 'https://example.com/report and https://example.com/step/#top',
      step: ['Check https://example.com/step'],
      links: [{ label: 'Docs', url: 'https://example.com/docs/guide' }, { label: 'dup', url: 'https://example.com/report' }],
    })
    expect(items.map(i => `${i.source}:${i.url}`)).toEqual(['step:https://example.com/step', 'report:https://example.com/report', 'task:https://example.com/docs/guide'])
  })

  it('labels by markdown text, a task link by its label, a PR as PR #n, else host and page', () => {
    const items = reviewItems({
      step: ['[Design](https://figma.com/file/abc) https://www.example.com/a/very-long-page-name-that-keeps-going-and-going [https://x.test/y](https://x.test/y)'],
      links: [{ label: 'PR', url: 'https://github.com/o/r/pull/12' }, { label: '', url: 'https://example.com/a/b' }, { label: 'ftp', url: 'ftp://example.com/x' }],
    })
    expect(items.map(i => i.label)).toEqual(['Design', 'example.com/very-long-page-name-that-ke…', 'x.test/y', 'PR #12', 'example.com/b'])
  })
})

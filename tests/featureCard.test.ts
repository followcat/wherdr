import { describe, expect, it } from 'vitest'
import { chipState, featureView } from '../shared/pm/featureCard'
import type { Card } from '../shared/pm/board'

const sub = (id: string, more: Partial<Card> = {}) => ({ id, shown: id, title: id, feature: 'WS-1', phase: 'done', ...more }) as Card

describe('feature card chips', () => {
  it('shows a marked-done sub-task as closed, finished but not merged', () => {
    const merged = sub('PA-1', { state: { done: true } as Card['state'] })
    const closed = sub('QA-1', { state: { done: true, markedDone: true } as Card['state'] })
    const next = sub('QA-2', { phase: 'todo', after: ['QA-1'] })
    expect([merged, closed].map(chipState)).toEqual(['done', 'closed'])
    const view = featureView({ id: 'WS-1' }, [merged, closed, next])
    expect(view.merged).toBe(1)
    expect(view.waits).toEqual([]) // what waited on it no longer does
  })
})

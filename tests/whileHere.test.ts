import { describe, expect, it, vi } from 'vitest'
import { stayGuard } from '../app/utils/whileHere'

// A navigation decided after an await runs only while no newer navigation happened.
describe('stayGuard', () => {
  it('runs while on the same navigation, never again once a newer one happened', () => {
    const board = { path: '/board' }
    let route: object = board
    const stay = stayGuard(() => route)
    const go = vi.fn(() => 'went')
    expect(stay(go)).toBe('went')
    route = { path: '/board', query: { section: 'projects' } } // a query change is a navigation too
    expect(stay(go)).toBeUndefined()
    route = board // back where it started: still a newer navigation
    expect(stay(go)).toBeUndefined()
    expect(go).toHaveBeenCalledTimes(1)
  })
})

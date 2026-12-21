import { describe, expect, it } from 'vitest'
import { statStart } from '../app/utils/statNumber'

describe('Home counter start', () => {
  it('shows the first paint at once, then rolls a remounted counter from its last number', () => {
    expect(statStart('blocked', 3)).toBe(3)
    // A new machine panel mounts the counter again with that tab's number.
    expect(statStart('blocked', 5)).toBe(3)
    expect(statStart('blocked', 5)).toBe(5)
    expect(statStart('working', 1)).toBe(1)
  })
})

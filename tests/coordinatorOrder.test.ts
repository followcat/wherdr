import { expect, it } from 'vitest'
import { placeShown } from '../shared/pm/coordinatorOrder'

it('a drop moves the rows shown among their own places; the others keep theirs', () => {
  expect(placeShown(['A', 'B', 'C', 'D', 'E'], ['D', 'A'])).toEqual(['D', 'B', 'C', 'A', 'E'])
})

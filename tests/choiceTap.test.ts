// Which option of a `choices` card a click answers (app/utils/choiceTap.ts);
// the tap in the conversation itself: tests/components/ChatChoices.test.ts.
import { describe, expect, it } from 'vitest'
import { PRESS_MS, tappedChoice } from '../app/utils/choiceTap'

describe('tappedChoice', () => {
  it('never answers an option that moved under a finger pressed elsewhere', () => {
    expect(tappedChoice({ el: null, at: 1000 }, 'Hold it', 1080, true)).toBeNull()
  })

  it('a keyboard, or a press too old, answers the option clicked', () => {
    expect(tappedChoice({ el: 'Ship it', at: 1000 }, 'Hold it', 1080, false)).toBe('Hold it')
    expect(tappedChoice({ el: 'Ship it', at: 1000 }, 'Hold it', 1000 + PRESS_MS, true)).toBe('Hold it')
    expect(tappedChoice(null, 'Hold it', 1080, true)).toBe('Hold it')
  })
})

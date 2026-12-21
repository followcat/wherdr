import { describe, expect, it } from 'vitest'
import { applyPanesFrame, createStateFrames, isPanesFrame } from '../shared/stateFrames'
import type { HerdrState, Pane } from '../shared/types'

const pane = (id: string, status = 'idle', preview = '') => ({ id, workspace: 'w1', status, preview } as unknown as Pane)
const stateOf = (panes: Pane[], session = 's'): HerdrState => ({ ok: true, session, workspaces: [], panes })

describe('state frames', () => {
  it('sends only what changed, and the client rebuilds the same state', () => {
    const panes = Array.from({ length: 40 }, (_, i) => pane(`w1:p${i}`, 'idle', 'x'.repeat(900)))
    const frames = createStateFrames(stateOf(panes))
    let client = JSON.parse(frames.full()) as HerdrState
    expect(client).toEqual(stateOf(panes))
    const steps: HerdrState[] = [
      stateOf(panes.map((p, i) => (i === 3 ? { ...p, status: 'working' } : p))),
      stateOf([...panes.slice(1).map((p, i) => (i === 3 ? { ...p, status: 'working' } : p)), pane('w2:new')]),
      stateOf([pane('w2:new'), ...panes.slice(1)], 'other'),
    ]
    for (const s of steps) {
      const out = frames.next(s)!
      const data = JSON.parse(out.frame)
      expect(isPanesFrame(data)).toBe(true)
      expect(out.frame.length).toBeLessThan(3000)
      client = applyPanesFrame(client, data)
      expect(client).toEqual(s)
      expect(JSON.parse(out.full)).toEqual(s)
    }
    expect(frames.next(steps[2]!)).toBeNull()
  })

  it('sends the whole state when the change is no smaller', () => {
    const frames = createStateFrames(stateOf([pane('w1:a')]))
    const next = stateOf([pane('w1:b')])
    expect(frames.next(next)!.frame).toBe(frames.full())
    expect(JSON.parse(frames.full())).toEqual(next)
  })
})

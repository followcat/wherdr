import { describe, expect, it } from 'vitest'
import { refJump, refTarget, takeRefJump } from '../app/utils/refJump'
import { refParts } from '../shared/reference'

const ref = (line: string) => refParts(line)!.ref
const here = { id: 'w1:p2', agentSession: 'ffff0000-1111-2222-3333-444455556666' }
const source = { id: 'w1:p1', agentSession: '1A2B3C4D-aaaa-bbbb-cccc-ddddeeeeffff', down: false }
const panes = [here, source].map(p => ({ down: false, ...p }))
const offline = (p: { down: boolean }) => p.down

describe('link back of a quote from another conversation', () => {
  it('stays here without a source, or with this conversation as its source', () => {
    expect(refTarget(ref('↳ Quote point 11:37 ~k3f : x —'), here, panes, offline)).toEqual({ kind: 'here' })
    expect(refTarget(ref('↳ Quote point 11:37 ~k3f in me@ffff0000 : x —'), here, panes, offline)).toEqual({ kind: 'here' })
  })

  it('finds the live source pane by its session code, offline when its machine is', () => {
    const r = ref('↳ Quote point 11:37 ~k3f in api-review@1a2b3c4d : x —')
    expect(refTarget(r, here, panes, offline)).toMatchObject({ kind: 'pane', pane: { id: 'w1:p1' } })
    expect(refTarget(r, here, [here, { ...source, down: true }], offline)).toMatchObject({ kind: 'offline', pane: { id: 'w1:p1' } })
  })

  it('says closed when no live pane has that session, even one reusing the pane id', () => {
    const r = ref('↳ Quote point 11:37 ~k3f in api-review@1a2b3c4d : x —')
    expect(refTarget(r, here, [here, { id: 'w1:p1', agentSession: '99999999', down: false }], offline)).toEqual({ kind: 'closed' })
  })

  it('hands the message to the target pane only, once', () => {
    const r = ref('↳ Quote point 11:37 ~k3f in api-review@1a2b3c4d : x —')
    refJump.value = { pane: 'w1:p1', ref: r }
    expect(takeRefJump('w1:p2')).toBeNull()
    expect(takeRefJump('w1:p1')).toEqual(r)
    expect(takeRefJump('w1:p1')).toBeNull()
  })
})

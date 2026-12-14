import { describe, expect, it } from 'vitest'
import { decodeCodexLimits } from '../server/utils/codexLimitsRead'
import { lastCodexLimits } from '../server/utils/quotas'
import { codexTranscript } from './codexTranscript'

const home = '/home/user/.codex'
const at = Date.UTC(2026, 11, 2, 12)
const read = (o: Partial<Parameters<typeof codexTranscript>[0]> = {}) =>
  decodeCodexLimits(codexTranscript({ codexHome: home, before: { id: 'workspace-a' }, ...o }), at, home)

// One test per rule, the cases of a rule as table rows.
describe('decodeCodexLimits', () => {
  it('ok: turns the limits of the one signed-in workspace into a conversation line', () => {
    const r = read()
    expect(r).toMatchObject({ outcome: 'ok', accountId: 'workspace-a' })
    expect(lastCodexLimits((r as { line: string }).line)).toMatchObject({ rl: { primary: { used_percent: 3, window_minutes: 300 } }, at })
    // A trailing slash on the folder is the same folder, and the first answer to an id stands.
    const t = codexTranscript({ codexHome: `${home}/`, before: { id: 'workspace-a' } })
    const forged = codexTranscript({ codexHome: home, before: { id: 'workspace-b' } }).split('\n')[2]!
    expect(decodeCodexLimits(`${t}\n${forged}`, at, home)).toMatchObject({ outcome: 'ok', accountId: 'workspace-a' })
  })

  it.each([
    ['another profile folder', { codexHome: '/home/user/other/.codex' }],
    ['a sub-folder of the profile folder', { codexHome: `${home}/sub` }],
  ] as const)('is unbound with %s', (_label, o) => {
    expect(read(o)).toEqual({ outcome: 'unbound' })
  })

  it.each([
    ['signed out', { before: { type: null, id: null } }],
    ['an API key', { before: { type: 'apiKey', id: 'workspace-a' } }],
    ['a sign-out after the read', { after: { type: null, id: null } }],
    ['a sign-out, whose limits request failed', { before: { type: null, id: null }, limitsError: true }],
  ] as const)('is unbound when signed in nowhere: %s', (_label, o) => {
    expect(read(o as never)).toEqual({ outcome: 'unbound' })
  })

  it.each([
    ['no routing', { before: { id: null } }],
    ['an identifier too long to be one', { before: { id: 'x'.repeat(201) } }],
    ['a limits reply of no account', { quota: null }],
    ['a limits reply of another workspace', { quota: 'workspace-b' }],
    ['another workspace after the read', { after: { id: 'workspace-b' } }],
    ['another user in the same workspace', { before: { id: 'workspace-a', user: 'user-a' }, after: { id: 'workspace-a', user: 'user-b' } }],
    ['a user that appears', { after: { id: 'workspace-a', user: 'user-b' } }],
  ] as const)('is unbound with an id or user mismatch: %s', (_label, o) => {
    expect(read(o as never)).toEqual({ outcome: 'unbound' })
  })

  it('is unbound with an account notice during the read, but not with the routing discovery of the same owner', () => {
    for (const updates of [[{ at: 'between', reason: null }], [{ at: 'between', reason: 'unknown' }], [{ at: 'end', reason: null }]] as const) {
      expect(read({ updates: [...updates] })).toEqual({ outcome: 'unbound' })
    }
    expect(read({ updates: [{ at: 'start', reason: null }, { at: 'between', reason: 'workspaceRoutingReady' }] }).outcome).toBe('ok')
  })

  it.each([
    ['no answer at all', ''],
    ['no last read', codexTranscript({ codexHome: home }).split('\n').slice(0, 3).join('\n')],
    ['an error for the limits', codexTranscript({ codexHome: home, limitsError: true })],
    ['a percentage over 100', codexTranscript({ codexHome: home, used: 101 })],
  ])('fails with %s', (_label, out) => {
    expect(decodeCodexLimits(out, at, home)).toEqual({ outcome: 'failed' })
  })
})

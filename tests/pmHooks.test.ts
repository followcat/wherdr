import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHookStore } from '../server/utils/pmHooks'
import { manualMergeOn } from '../shared/pm/hooks'

let dir: string
let file: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hooks-')); file = path.join(dir, 'hooks.json') })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

describe('project webhooks store', () => {
  it('shows the token once, keeps only its hash, and opens the hook with it until revoked', async () => {
    const s = createHookStore(file)
    const { hook, token } = await s.create('WEB', { name: '  Health   check ', kind: 'message' })
    expect(hook).toMatchObject({ project: 'WEB', name: 'Health check', kind: 'message' })
    expect(manualMergeOn(hook)).toBe(true)
    const raw = await fs.readFile(file, 'utf8')
    expect(raw).not.toContain(token.split('_')[2])
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    expect(await s.list('WEB')).toEqual([hook])
    expect(await s.list('OTHER')).toEqual([])
    expect(await s.byToken(token)).toEqual(hook)
    expect(await s.byToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull()
    expect(await s.byToken('')).toBeNull()
    await s.revoke('WEB', hook.id)
    expect(await s.byToken(token)).toBeNull()
  })

  it('refuses a bad name or kind, a duplicate, and another project\'s hook', async () => {
    const s = createHookStore(file)
    await expect(s.create('WEB', { name: '', kind: 'task' })).rejects.toThrow('name: required')
    await expect(s.create('WEB', { name: 'a "b"', kind: 'task' })).rejects.toThrow('no quotes')
    await expect(s.create('WEB', { name: 'x', kind: 'terminal' })).rejects.toThrow('kind: message or task')
    const { hook } = await s.create('WEB', { name: 'Tracker', kind: 'task' })
    await expect(s.create('WEB', { name: 'tracker', kind: 'message' })).rejects.toThrow('already used')
    await expect(s.revoke('OTHER', hook.id)).rejects.toThrow('Unknown webhook')
    await expect(s.setManualMerge('OTHER', hook.id, false)).rejects.toThrow('Unknown webhook')
  })

  it('turns manual merge approval off and back on', async () => {
    const s = createHookStore(file)
    const { hook } = await s.create('WEB', { name: 'Tracker', kind: 'task' })
    expect(manualMergeOn(await s.setManualMerge('WEB', hook.id, false))).toBe(false)
    expect(manualMergeOn((await s.list('WEB'))[0]!)).toBe(false)
    expect(manualMergeOn(await s.setManualMerge('WEB', hook.id, true))).toBe(true)
  })
})

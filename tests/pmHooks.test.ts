import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHookStore } from '../server/utils/pmHooks'
import { manualMergeOn } from '../shared/pm/hooks'

let dir: string
let file: string
// The projects' identities (addedAt) by key, as the project list would give them.
let projects: Record<string, number>
const store = () => createHookStore(file, async key => projects[key])
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hooks-')); file = path.join(dir, 'hooks.json'); projects = { WEB: 1, OTHER: 2 } })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

describe('project webhooks store', () => {
  it('shows the token once, keeps only its hash, and opens the hook with it until revoked', async () => {
    const s = store()
    const { hook, token } = await s.create('WEB', { name: '  Health   check ', kind: 'message' })
    expect(hook).toMatchObject({ project: 'WEB', name: 'Health check', kind: 'message' })
    expect(manualMergeOn(hook)).toBe(true)
    const raw = await fs.readFile(file, 'utf8')
    // The whole secret after whk_<id>_ (base64url: it may hold a _ itself).
    expect(raw).not.toContain(token.slice('whk_000000000000_'.length))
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
    const s = store()
    await expect(s.create('WEB', { name: '', kind: 'task' })).rejects.toThrow('name: required')
    await expect(s.create('WEB', { name: 'a "b"', kind: 'task' })).rejects.toThrow('no quotes')
    await expect(s.create('WEB', { name: 'x', kind: 'terminal' })).rejects.toThrow('kind: message or task')
    const { hook } = await s.create('WEB', { name: 'Tracker', kind: 'task' })
    await expect(s.create('WEB', { name: 'tracker', kind: 'message' })).rejects.toThrow('already used')
    await expect(s.revoke('OTHER', hook.id)).rejects.toThrow('Unknown webhook')
    await expect(s.setManualMerge('OTHER', hook.id, false)).rejects.toThrow('Unknown webhook')
  })

  it('turns manual merge approval off and back on', async () => {
    const s = store()
    const { hook } = await s.create('WEB', { name: 'Tracker', kind: 'task' })
    expect(manualMergeOn(await s.setManualMerge('WEB', hook.id, false))).toBe(false)
    expect(manualMergeOn((await s.list('WEB'))[0]!)).toBe(false)
    expect(manualMergeOn(await s.setManualMerge('WEB', hook.id, true))).toBe(true)
  })

  it('a project removed and added again under its key starts with no hooks; the old token opens nothing', async () => {
    const s = store()
    const { token } = await s.create('WEB', { name: 'Tracker', kind: 'task' })
    const kept = await s.create('OTHER', { name: 'Tracker', kind: 'task' })
    // Removed: its hooks go, another project's stay.
    await s.removeProject('WEB')
    delete projects.WEB
    expect(await s.byToken(token)).toBeNull()
    expect(await s.list('OTHER')).toEqual([kept.hook])
    // A hook left behind (removed some other way) does not pass to a new project under the key.
    const { token: left } = await s.create('OTHER', { name: 'Left', kind: 'message' })
    projects = { OTHER: 3 }
    expect(await s.list('OTHER')).toEqual([])
    expect(await s.byToken(left)).toBeNull()
    expect(await s.byToken(kept.token)).toBeNull()
    await expect(s.create('WEB', { name: 'x', kind: 'task' })).rejects.toThrow('Unknown project')
  })
})

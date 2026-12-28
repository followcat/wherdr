import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createModelCtl, createModelRefresh, currentModel, geminiModel, opencodeModel, type ModelCtlDeps } from '../server/utils/modelctl'
import { createPaneModels } from '../server/utils/paneModels'
import type { ModelInfo, ModelList, Pane } from '../shared/types'

const pane = (agent: string | null, machine = '') => ({ id: 'w1:p1', agent, machine } as Pane)
const iso = (ms: number) => new Date(ms).toISOString()
const ctl = (over: Partial<ModelCtlDeps> = {}, transcript: ModelInfo | null = null, config: string | null = null) => createModelCtl({
  transcript: async () => transcript,
  codexConfig: async () => config,
  machineKey: p => p.machine || '',
  now: () => 1000,
  ...over,
})

const DEVIN_STATUS = `
❭ Ask Devin to build features, fix bugs, or work on your code
─────────────────────────────────────────────────────────────────────────
SWE-2 Max · bypass                                                See usage and cost: /session-stats
`
const OMP_STATUS = ' π > ◑ Opus 5.5 > 🗑 ~/demo > ▶─1%────'

describe('currentModel merge', () => {
  it('opencode and cmd read the transcript directly', async () => {
    const info = { id: 'm1', label: 'Model 1' }
    const c = ctl({ transcript: async () => info })
    expect(await c.currentModel(pane('opencode'))).toBe(info)
    expect(await c.currentModel(pane('cmd'))).toBe(info)
  })
  it('returns null for agents without a transcript', async () => {
    const c = ctl()
    expect(await c.currentModel(pane(null))).toBeNull()
    expect(await c.currentModel(pane('shell'))).toBeNull()
  })
  it('codex: the status line wins over a lagging transcript', async () => {
    const c = ctl({}, { id: 'gpt-5', label: 'GPT-5', at: iso(500) })
    c.noteScreen('w1:p1', 'codex', '› prompt\n\n  GPT-6-Sol medium · ~/demo')
    expect(await c.currentModel(pane('codex'))).toMatchObject({ label: 'GPT-6-Sol', effort: 'medium', at: iso(1000) })
  })
  it('codex: keeps the transcript id when the footer names the same model', async () => {
    const c = ctl({}, { id: 'gpt-6-sol', label: 'GPT-6-Sol', effort: 'medium', at: '2026-01-01T00:00:00.000Z' })
    c.noteScreen('w1:p1', 'codex', '› prompt\n\n  GPT-6-Sol medium · ~/demo')
    expect(await c.currentModel(pane('codex'))).toMatchObject({ id: 'gpt-6-sol', label: 'GPT-6-Sol' })
  })
  it('codex: config.toml fallback when nothing was seen', async () => {
    const c = ctl({}, null, 'model = "gpt-5.6-terra"\nmodel_reasoning_effort = "high"\n')
    expect(await c.currentModel(pane('codex'))).toMatchObject({ id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', effort: 'high' })
  })
  it('claude: the screen effort merges over the transcript default', async () => {
    const c = ctl({}, { id: 'opus-5-5', label: 'Opus 5.5', effort: 'medium' })
    c.noteScreen('w1:p1', 'claude', ' Opus 5.5 with low effort · Claude Pro')
    expect(await c.currentModel(pane('claude'))).toMatchObject({ label: 'Opus 5.5', effort: 'low' })
  })
  it('claude: header model when there is no transcript yet', async () => {
    const c = ctl()
    c.noteScreen('w1:p1', 'claude', ' ▐▛███▜▌   Claude Code\n▝▜█████▛▘  Sonnet 5 · Claude Max\n────────\n❯ \n────────')
    expect(await c.currentModel(pane('claude'))).toMatchObject({ label: 'Sonnet 5', effort: null })
  })
  it('claude: falls back on the cached list\'s "Default (recommended)" hint', async () => {
    const c = ctl()
    const list: ModelList = { agent: 'claude', at: 1, options: [{ label: 'Default (recommended)', hint: 'Sonnet 5 · Efficient for routine tasks', isDefault: true }] }
    c.noteList(pane('claude'), 'claude', list)
    expect(await c.currentModel(pane('claude'))).toMatchObject({ id: null, label: 'Sonnet 5' })
    // A different machine keeps its own cache.
    expect(await c.currentModel(pane('claude', 'host-b'))).toBeNull()
  })
  it('devin: the status line is authoritative — Fusion stays "Fusion"', async () => {
    const c = ctl({}, { id: 'gpt-6-1-sol', label: 'GPT-6.1 Sol' })
    c.noteScreen('w1:p1', 'devin', DEVIN_STATUS.replace('SWE-2 Max', 'Fusion'))
    expect(await c.currentModel(pane('devin'))).toMatchObject({ id: null, label: 'Fusion', at: iso(1000) })
  })
  it('devin: transcript when no status line was seen', async () => {
    const c = ctl({}, { id: 'swe-2', label: 'SWE-2' })
    expect(await c.currentModel(pane('devin'))).toMatchObject({ id: 'swe-2', label: 'SWE-2' })
  })
  it('omp: the status line gives the effort the transcript lacks', async () => {
    const c = ctl({}, { id: 'anthropic/claude-opus-5-5', label: 'Opus 5.5' })
    c.noteScreen('w1:p1', 'omp', OMP_STATUS)
    expect(await c.currentModel(pane('omp'))).toMatchObject({ label: 'Opus 5.5', effort: 'medium' })
  })
  it('omp: "auto" resolves to the level on screen', async () => {
    const c = ctl({}, { id: 'anthropic/claude-opus-5-5', label: 'Opus 5.5', effort: 'auto' })
    c.noteScreen('w1:p1', 'omp', OMP_STATUS)
    expect(await c.currentModel(pane('omp'))).toMatchObject({ effort: 'auto', effortResolved: 'medium' })
  })
  it('omp: no transcript — the status line alone, matched to a listed id', async () => {
    const c = ctl()
    c.noteScreen('w1:p1', 'omp', OMP_STATUS)
    expect(await c.currentModel(pane('omp'))).toMatchObject({ id: null, label: 'Opus 5.5', effort: 'medium' })
    c.noteList(pane('omp'), 'omp', { agent: 'omp', at: 1, options: [{ label: 'anthropic/claude-opus-5-5', hint: null }] })
    expect(await c.currentModel(pane('omp'))).toMatchObject({ id: 'anthropic/claude-opus-5-5' })
  })
  it('a phone choice wins until the transcript catches it up', async () => {
    const c = ctl({}, { id: 'old', label: 'Old', at: iso(500) })
    c.noteOverride('w1:p1', { id: null, label: 'New' })
    expect(await c.currentModel(pane('claude'))).toMatchObject({ label: 'New' })
    const caught = ctl({ transcript: async () => ({ id: 'new', label: 'New', at: iso(2000) }) })
    caught.noteOverride('w1:p1', { id: null, label: 'New' })
    // Transcript at a later date: the override expires, the id comes back.
    expect(await caught.currentModel(pane('claude'))).toMatchObject({ id: 'new', label: 'New' })
    expect(await caught.currentModel(pane('claude'))).toMatchObject({ id: 'new', label: 'New' })
  })
  it('forgetModel drops every screen cache of the pane', async () => {
    const c = ctl()
    c.noteScreen('w1:p1', 'codex', '› p\n\n  GPT-6-Sol medium · ~/demo')
    expect(await c.currentModel(pane('codex'))).not.toBeNull()
    c.forgetModel('w1:p1')
    expect(await c.currentModel(pane('codex'))).toBeNull()
  })
  it('an observed effort fills a transcript that has none', async () => {
    const c = ctl({}, { id: 'x', label: 'Opus 5.5' })
    c.noteObservedEffort('w1:p1', 'Opus 5.5', 'high')
    expect(await c.currentModel(pane('claude'))).toMatchObject({ effort: 'high' })
    const other = await ctl({}, { id: 'x', label: 'Different' }).currentModel(pane('claude'))
    expect(other?.effort ?? null).toBeNull()
  })
})

describe('createModelRefresh (poll-side p.model)', () => {
  const mpane = (status: string | null = 'idle') => ({ ...pane('claude'), status } as Pane)
  const tick = () => new Promise<void>(r => setTimeout(r, 0))

  it('dedups an in-flight read and puts the answer on p.model', async () => {
    let calls = 0
    const r = createModelRefresh({ currentModel: async () => (calls++, { id: 'm1', label: 'Sonnet 5', at: null }), now: () => 1000 })
    const p = mpane()
    r.apply(p)
    r.apply(p) // busy: no second read
    await tick()
    expect(calls).toBe(1)
    r.apply(p) // resolved entry → assigned
    expect(p.model).toMatchObject({ label: 'Sonnet 5' })
    await tick()
    expect(calls).toBe(1) // fresh entry: no new read
  })

  it('refreshes on a status flip and on staleness, and forget prunes', async () => {
    let t = 1000
    let calls = 0
    const r = createModelRefresh({ currentModel: async () => (calls++, null), now: () => t, staleMs: 5000 })
    const p = mpane()
    r.apply(p)
    await tick()
    expect(calls).toBe(1)
    r.apply(p)
    expect(calls).toBe(1)
    p.status = 'working'
    r.apply(p) // status flip → read again
    await tick()
    expect(calls).toBe(2)
    t += 6000
    r.apply(p) // stale → read again
    await tick()
    expect(calls).toBe(3)
    r.forget(p.id)
    r.apply(p) // pruned → read again
    await tick()
    expect(calls).toBe(4)
    expect([...r.ids()]).toEqual([p.id])
  })

  it('calls changed only when the answer actually differs', async () => {
    let t = 1000
    let next: ModelInfo | null = { id: 'a', label: 'A', at: null }
    let changes = 0
    const r = createModelRefresh({ currentModel: async () => next, changed: () => { changes++ }, now: () => t })
    const p = mpane()
    r.apply(p)
    await tick()
    expect(changes).toBe(1) // nothing → A
    t += 6000
    r.apply(p)
    await tick()
    expect(changes).toBe(1) // A → A again: silent
    next = { id: 'b', label: 'B', at: null }
    t += 6000
    r.apply(p)
    await tick()
    expect(changes).toBe(2) // A → B
    r.apply(p)
    expect(p.model).toMatchObject({ label: 'B' })
  })
})

const ocPane = (id: string, agent: string, cwd: string): Pane =>
  ({ id, workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent, name: null, label: null, status: 'idle', title: null, cwd, agentSession: null, coreAddress: id }) as Pane
const ocModel = (id: string): ModelInfo => ({ id, label: id, effort: null, at: null })

describe('OpenCode config model', () => {
  it('shows the provider/model of the first config that names one, as it is', () => {
    expect(opencodeModel(['{"$schema":"https://opencode.ai/config.json"}', '', '{\n  // default\n  "model": "anthropic/claude-sonnet-4-5",\n}']))
      .toEqual(ocModel('anthropic/claude-sonnet-4-5'))
    expect(opencodeModel(['{"model":"opencode/big-pickle"}', '{"model":"anthropic/claude-sonnet-4-5"}'])!.label).toBe('opencode/big-pickle')
  })

  it('has none when no config names one', () => {
    expect(opencodeModel(['', 'not json', '{"autoupdate":false}'])).toBeNull()
  })
})

describe('Gemini settings model', () => {
  it('takes the folder’s model.name over the user’s, labelled as its session’s', () => {
    expect(geminiModel(['{"model":{"name":"gemini-2.5-flash"}}', '{"model":{"name":"gemini-2.5-pro"}}']))
      .toEqual({ id: 'gemini-2.5-flash', label: 'Gemini 2.5 flash', effort: null, at: null })
    // An older plain "model", in the user's file; a folder's settings without one.
    expect(geminiModel(['{"ui":{"theme":"Default"}}', '{\n  // comment\n  "model": "gemini-3-pro-preview",\n}'])!.id).toBe('gemini-3-pro-preview')
    expect(geminiModel(['', '{"model":{"maxSessionTurns":5}}'])).toBeNull()
  })
})

describe('the model in an OpenCode pane’s state', () => {
  it('reaches the pane from the folder’s opencode.json, with no transcript', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'hw-oc-project-'))
    writeFileSync(path.join(project, 'opencode.json'), '{"model":"opencode/big-pickle"}')
    const changed = vi.fn()
    const models = createPaneModels({ read: p => currentModel(p), changed })
    const first = [ocPane('w1:p1', 'opencode', project), ocPane('w1:p2', 'claude', project)]
    models.apply(first)
    expect(first[0]!.model).toBeUndefined()
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    const next = [ocPane('w1:p1', 'opencode', project), ocPane('w1:p2', 'claude', project)]
    models.apply(next)
    expect(next[0]!.model).toEqual(ocModel('opencode/big-pickle'))
    expect(next[1]!.model).toBeUndefined()
  })

  it('reads again after 30 s, keeps the model on a failed read, starts over in another folder', async () => {
    const clock = { at: 0 }
    const read = vi.fn(async (p: Pane) => ocModel(`opencode/${path.basename(p.cwd!)}`))
    const models = createPaneModels({ read, now: () => clock.at })
    const fill = async (cwd: string) => { const ps = [ocPane('w1:p1', 'opencode', cwd)]; models.apply(ps); await Promise.resolve(); await new Promise(r => setTimeout(r)); return ps[0]!.model }
    await fill('/srv/a')
    expect((await fill('/srv/a'))?.label).toBe('opencode/a')
    expect(read).toHaveBeenCalledTimes(1)
    clock.at += 30_000
    read.mockRejectedValueOnce(new Error('machine asleep'))
    await fill('/srv/a')
    expect(read).toHaveBeenCalledTimes(2)
    expect((await fill('/srv/a'))?.label).toBe('opencode/a')
    expect(await fill('/srv/b')).toBeUndefined()
    expect((await fill('/srv/b'))?.label).toBe('opencode/b')
  })
})

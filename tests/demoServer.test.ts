import { describe, expect, it } from 'vitest'
import { DEMO_REFUSAL, DemoServer } from '../app/demo/server'
import { CLAUDE_WEB, COORD, CODEX, OMP, scriptFor } from '../app/demo/scenario'
import { BACKLOT_WIRE_VERSION } from '../shared/backlot'
import type { ChatResponse } from '../shared/types'
import type { Board, ToHandle } from '../shared/pm/board'
import type { CoordinatorView } from '../shared/pm/coordinator'
import { workChips } from '../app/utils/coordinatorChips'

// Manual clock: timers run only when the test advances time.
function clock() {
  let now = Date.parse('2026-10-09T10:00:00Z')
  let timers: { at: number, fn: () => void }[] = []
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }) },
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const next = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        timers = timers.filter(t => t !== next)
        now = next.at
        next.fn()
      }
      now = end
    },
  }
}

const chat = (s: DemoServer, pane: string, since = '') => s.handle('GET', `/api/chat?pane=${encodeURIComponent(pane)}&since=${since}`).body as ChatResponse

describe('demo server', () => {
  it('opens on a consistent session: every laid-out pane exists, questions only on waiting agents', () => {
    const s = new DemoServer(clock())
    const st = s.state()
    const ids = new Set(st.panes.map(p => p.id))
    for (const t of st.tabs || []) for (const lp of t.layout?.panes || []) expect(ids.has(lp.pane)).toBe(true)
    for (const p of st.panes) expect(Boolean(p.prompt)).toBe(p.status === 'blocked')
    expect(new Set(st.panes.map(p => p.status))).toEqual(new Set(['idle', 'working', 'blocked', 'done', null]))
  })

  it('answers a message with a scripted turn, unread when nobody watches the agent', () => {
    const c = clock()
    const s = new DemoServer(c)
    const before = chat(s, CLAUDE_WEB)
    expect(s.handle('POST', '/api/prompt', { pane_id: CLAUDE_WEB, text: 'Tidy up the README please' }).status).toBe(200)
    expect(s.pane(CLAUDE_WEB)?.status).toBe('working')
    expect(chat(s, CLAUDE_WEB).items!.at(-1)).toMatchObject({ role: 'user', text: 'Tidy up the README please' })
    c.advance(20_000)
    const after = chat(s, CLAUDE_WEB, before.token)
    expect(after.unchanged).toBeUndefined()
    expect(after.items!.at(-1)!.role).toBe('assistant')
    expect(s.pane(CLAUDE_WEB)?.status).toBe('done')
    // Nothing new since: the poll is answered "unchanged".
    expect(chat(s, CLAUDE_WEB, after.token).unchanged).toBe(true)
  })

  it('a finished turn on the agent being watched is already read', () => {
    const c = clock()
    const s = new DemoServer(c)
    s.setViewing(CLAUDE_WEB, true)
    s.handle('POST', '/api/prompt', { pane_id: CLAUDE_WEB, text: 'Tidy up the README please' })
    c.advance(20_000)
    expect(s.pane(CLAUDE_WEB)?.status).toBe('idle')
  })

  it('waits for Approve before running a command, and runs nothing on Deny', () => {
    const c = clock()
    const s = new DemoServer(c)
    s.handle('POST', '/api/prompt', { pane_id: CLAUDE_WEB, text: 'Run the tests' })
    c.advance(5_000)
    const p = s.pane(CLAUDE_WEB)!
    expect(p.status).toBe('blocked')
    expect(p.prompt?.detail?.command).toBe('npm test')
    const yes = p.prompt!.options[0]!
    expect(s.handle('POST', '/api/choose', { pane_id: CLAUDE_WEB, index: 0, label: yes.label }).status).toBe(200)
    c.advance(20_000)
    const items = chat(s, CLAUDE_WEB).items!
    expect(items.some(i => i.role === 'tool' && i.text === 'npm test')).toBe(true)
    expect(items.at(-1)!.text).toMatch(/162 tests/)

    s.handle('POST', '/api/prompt', { pane_id: CLAUDE_WEB, text: 'Run the tests again' })
    c.advance(5_000)
    const no = s.pane(CLAUDE_WEB)!.prompt!.options.length - 1
    s.handle('POST', '/api/choose', { pane_id: CLAUDE_WEB, index: no, label: 'No' })
    c.advance(20_000)
    const after = chat(s, CLAUDE_WEB).items!
    expect(after.filter(i => i.role === 'tool' && i.text === 'npm test')).toHaveLength(1)
    expect(after.at(-1)!.text).toMatch(/did not run/)
    expect(s.pane(CLAUDE_WEB)?.prompt).toBeUndefined()
  })

  it('refuses a stale answer while a question is open', () => {
    const c = clock()
    const s = new DemoServer(c)
    expect(s.handle('POST', '/api/choose', { pane_id: OMP, index: 0, label: 'Deny' }).status).toBe(409)
    expect(s.handle('POST', '/api/choose', { pane_id: OMP, index: 0, label: 'Approve' }).status).toBe(200)
    c.advance(20_000)
    // The command already shown as running gets its result, not a second line.
    const runs = chat(s, OMP).items!.filter(i => i.text === 'npm test -- export.spec.ts --repeat 20')
    expect(runs).toHaveLength(1)
    expect(runs[0]!.omp?.exit).toBe(0)
  })

  it('holds a message typed during an approval, and sends it once the agent rests', () => {
    const c = clock()
    const s = new DemoServer(c)
    const before = chat(s, OMP).items!.length
    const r = s.handle('POST', '/api/prompt', { pane_id: OMP, text: 'Why was it flaky?', client_id: 'w-abc123' })
    expect(r).toEqual({ status: 200, body: { ok: true } })
    // Still waiting on the question, the message is listed, not in the conversation.
    expect(s.pane(OMP)).toMatchObject({ status: 'blocked', queued: [{ id: 'w-abc123', text: 'Why was it flaky?', state: 'held' }] })
    expect(chat(s, OMP).items).toHaveLength(before)
    // A second one waits behind it.
    expect(s.handle('POST', '/api/prompt', { pane_id: OMP, text: 'How do I check it?' }).status).toBe(200)
    expect(s.pane(OMP)?.queued).toHaveLength(2)

    s.handle('POST', '/api/choose', { pane_id: OMP, index: 0, label: 'Approve' })
    c.advance(60_000)
    const users = chat(s, OMP).items!.slice(before).filter(i => i.role === 'user').map(i => i.text)
    expect(users).toEqual(['Why was it flaky?', 'How do I check it?'])
    expect(s.pane(OMP)?.queued).toBeUndefined()
    expect(s.pane(OMP)?.status).toBe('done')
    expect(chat(s, OMP).items!.at(-1)!.role).toBe('assistant')
  })

  it('holds a written reply to a Claude question too, without answering it', () => {
    const c = clock()
    const s = new DemoServer(c)
    s.handle('POST', '/api/prompt', { pane_id: CLAUDE_WEB, text: 'Run the tests' })
    c.advance(5_000)
    expect(s.pane(CLAUDE_WEB)?.status).toBe('blocked')
    // The route the app takes for Claude and Codex questions (shared/sendRoute.ts).
    const r = s.handle('POST', '/api/input', { pane_id: CLAUDE_WEB, text: 'Only the unit tests', keys: ['enter'] })
    expect(r.status).toBe(200)
    expect(s.pane(CLAUDE_WEB)).toMatchObject({ status: 'blocked', queued: [{ text: 'Only the unit tests', state: 'held' }] })
    // Stop closes the question: the held message goes out.
    s.handle('POST', '/api/interrupt', { pane_id: CLAUDE_WEB })
    c.advance(1_000)
    expect(s.pane(CLAUDE_WEB)?.queued).toBeUndefined()
    expect(chat(s, CLAUDE_WEB).items!.filter(i => i.role === 'user').at(-1)!.text).toBe('Only the unit tests')
    // Keys alone are not simulated.
    expect(s.handle('POST', '/api/input', { pane_id: CLAUDE_WEB, keys: ['enter'] }).status).toBe(403)
  })

  it('takes a message while the agent works, and a command while a question is open', () => {
    const c = clock()
    const s = new DemoServer(c)
    s.handle('POST', '/api/prompt', { pane_id: COORD, text: 'Plan the next release' })
    expect(s.pane(COORD)?.status).toBe('working')
    expect(s.handle('POST', '/api/prompt', { pane_id: COORD, text: 'Why this order?' }).status).toBe(200)
    c.advance(30_000)
    expect(chat(s, COORD).items!.at(-1)!.role).toBe('assistant')
    expect(s.handle('POST', '/api/prompt', { pane_id: OMP, text: '/compact' }).status).toBe(200)
    expect(s.pane(OMP)?.queued).toBeUndefined()
  })

  it('the Codex agent finishes its turn by itself', () => {
    const c = clock()
    const s = new DemoServer(c)
    c.advance(60_000)
    expect(s.pane(CODEX)?.status).toBe('done')
  })

  it('refuses everything it does not simulate, with the demo message', () => {
    const s = new DemoServer(clock())
    expect(s.handle('POST', '/api/push/test', {})).toEqual({ status: 403, body: { error: DEMO_REFUSAL, code: 'demo' } })
    expect(s.handle('POST', '/api/space', { op: 'split' }).status).toBe(403)
    expect(s.handle('GET', '/api/machine/awake?key=x').status).toBe(404)
  })

  it('Tasks to review: Approve merges the task, an answer sends its agent back to work', () => {
    const c = clock()
    const s = new DemoServer(c)
    const handle = () => (s.handle('GET', '/api/pm/handle').body as ToHandle[]).map(x => x.id)
    const card = (id: string) => (s.handle('GET', '/api/pm/board').body as Board).cards.find(x => x.id === id)!
    expect(handle()).toEqual(['WEB-7', 'WEB-8'])
    expect(s.handle('POST', '/api/pm/step-user', { id: 'WEB-7' }).status).toBe(200)
    c.advance(5000)
    expect(card('WEB-7').phase).toBe('done')
    expect(s.handle('POST', '/api/pm/answer', { id: 'WEB-8', text: 'Two months free' }).status).toBe(200)
    expect(handle()).toEqual([])
    expect(card('WEB-8').asks).toBeUndefined()
  })

  it('stops a working agent on interrupt', () => {
    const c = clock()
    const s = new DemoServer(c)
    s.handle('POST', '/api/prompt', { pane_id: COORD, text: 'Plan the next release' })
    expect(s.handle('POST', '/api/interrupt', { pane_id: COORD }).body).toMatchObject({ stopped: true })
    c.advance(20_000)
    expect(s.pane(COORD)?.status).toBe('idle')
    expect(chat(s, COORD).items!.at(-1)).toMatchObject({ role: 'system', text: 'Interrupted' })
  })

  it('answers a question, and asks before running what a request asks for', () => {
    expect(scriptFor('claude', 'Why did the export test fail?', 0).approval).toBeUndefined()
    expect(scriptFor('claude', 'Can you run the tests?', 0).approval).toBe('npm test')
    expect(scriptFor('codex', 'Merge it', 0).approval).toBe('git push origin HEAD')
  })

  it('serves backlot CAS documents, async plugin requests and design docs in demo mode', () => {
    const c = clock()
    const s = new DemoServer(c)
    const events: string[] = []
    s.onDoc(ev => events.push(`${ev.name}@${ev.version}`))

    const sess = 's0123456789abcdef'
    expect(s.handle('GET', '/api/backlot').status).toBe(404)
    expect(s.handle('GET', `/api/backlot/docs/backlot?session=`).status).toBe(404)
    expect(s.handle('GET', `/api/backlot/docs/unknown?session=${sess}`).status).toBe(404)

    const bl = s.handle('GET', `/api/backlot/docs/backlot?session=${sess}`)
    expect(bl.status).toBe(200)
    expect(bl.headers).toMatchObject({ etag: '"1"', 'cache-control': 'no-store' })
    expect((bl.body as { value: { schema: string, studios: Array<{ id: string }> } }).value.studios.map(x => x.id)).toEqual(['acme-pay', 'acme-shop'])

    const notModified = s.handle('GET', `/api/backlot/docs/backlot?session=${sess}`, {}, { 'if-none-match': '"1"' })
    expect(notModified.status).toBe(304)
    expect(notModified.body).toBeNull()

    const cat = s.handle('GET', `/api/backlot/docs/backlot-cat?session=${sess}`)
    expect(cat.status).toBe(200)
    expect((cat.body as { value: { schema: string, runners: unknown[] } }).value.runners.length).toBeGreaterThan(0)

    const doc = s.handle('GET', '/api/backlot/doc?studio=acme-pay&file=design%2Fv1.md')
    expect(doc.status).toBe(200)
    expect((doc.body as { text: string }).text).toContain('### §R1.W')
    expect(s.handle('GET', '/api/backlot/doc?studio=acme-pay&file=../secret.md').status).toBe(400)

    const missingValue = s.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
      version: 1,
    })
    expect(missingValue).toEqual({ status: 400, body: { error: 'invalid_body' } })

    const unsafeVersion = s.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
      version: Number.MAX_SAFE_INTEGER + 1,
      value: { schema: 'backlot-req/1', queue: [] },
    })
    expect(unsafeVersion).toEqual({ status: 400, body: { error: 'invalid_version' } })

    const conflict = s.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
      version: 99,
      value: { schema: 'backlot-req/1', queue: [] },
    })
    expect(conflict).toEqual({ status: 409, body: { error: 'version_conflict' } })

    const post = s.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
      version: 1,
      value: {
        schema: 'backlot-req/1',
        queue: [{
          req_id: 'r-sign-1',
          ts_ms: c.now(),
          confirm_token: null,
          as: 'user',
          action: { kind: 'design-sign', studio: 'acme-pay', skip: false },
        }],
      },
    })
    expect(post.status).toBe(200)
    expect(post.body).toEqual({ version: 2, etag: '"2"' })

    c.advance(100)
    expect(events).toEqual(['plugin.backlot.req@2', 'plugin.backlot.req@3', 'backlot@2', 'plugin.backlot.res@2'])
    const drained = s.handle('GET', `/api/backlot/docs/plugin.backlot.req?session=${sess}`).body as {
      value: { queue: unknown[] }
    }
    expect(drained.value.queue).toEqual([])

    const resDoc = s.handle('GET', `/api/backlot/docs/plugin.backlot.res?session=${sess}`)
    expect((resDoc.body as { value: { acks: Array<{ req_id: string, ok: boolean }> } }).value.acks).toMatchObject([
      { req_id: 'r-sign-1', ok: true },
    ])

    const updated = s.handle('GET', `/api/backlot/docs/backlot?session=${sess}`)
    expect(updated.headers?.etag).toBe('"2"')
    const pay = (updated.body as { value: { studios: Array<{ id: string, design?: { phase: string, waiting_user: boolean } }> } }).value.studios.find(x => x.id === 'acme-pay')
    expect(pay?.design).toMatchObject({ phase: 'signed', waiting_user: false })

    const frozen = s.handle('GET', '/api/backlot/doc?studio=acme-pay&file=design%2Fv1-final.md')
    expect(frozen.status).toBe(200)
    expect((frozen.body as { text: string }).text).toContain('### §R1.W')

    s.handle('POST', '/api/settings', { settings: { backlotEnabled: '0' } })
    expect(s.handle('GET', `/api/backlot/docs/backlot?session=${sess}`).status).toBe(404)
  })

  it('supports W5 backlot management actions (repos, studio-new, finish, prune, delete, restore) with confirm tokens', () => {
    const c = clock()
    const s = new DemoServer(c)
    const sess = 's0123456789abcdef'

    const cat = s.handle('GET', `/api/backlot/docs/backlot-cat?session=${sess}`).body as {
      value: {
        default_cast: { producer?: { runner?: string } } | null
        archived: Array<{ name: string, studio: string }>
      }
    }
    expect(cat.value.default_cast?.producer?.runner).toBe('claude')
    expect(cat.value.archived.map(a => a.studio)).toContain('acme-api')

    const enqueue = (reqId: string, action: Record<string, unknown>, confirmToken: string | null = null) => {
      const cur = s.handle('GET', `/api/backlot/docs/plugin.backlot.req?session=${sess}`)
      const curVersion = Number(String(cur.headers?.etag ?? '"0"').replace(/"/g, ''))
      const curQueue = ((cur.body as { value: { queue: Array<Record<string, unknown>> } }).value.queue) ?? []
      const r = s.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
        version: curVersion,
        value: {
          schema: 'backlot-req/1',
          queue: [...curQueue, { req_id: reqId, ts_ms: c.now(), confirm_token: confirmToken, as: 'user', action }],
        },
      })
      expect(r.status).toBe(200)
      c.advance(100)
      const after = s.handle('GET', `/api/backlot/docs/plugin.backlot.req?session=${sess}`).body as {
        value: { queue: unknown[] }
      }
      expect(after.value.queue).toEqual([])
      const res = s.handle('GET', `/api/backlot/docs/plugin.backlot.res?session=${sess}`).body as {
        value: { acks: Array<{ req_id: string, ok: boolean, error?: string, result?: Record<string, unknown> }> }
      }
      return res.value.acks.find(a => a.req_id === reqId)!
    }

    // 1. repos browse
    const reposAck = enqueue('r-repos', { kind: 'repos' })
    expect(reposAck.ok).toBe(true)
    expect((reposAck.result as { entries: Array<{ name: string, kind: string }> }).entries.some(e => e.kind === 'repo')).toBe(true)

    // 2. studio-new dry_run then commit
    const cast = '[producer]\nrunner = "claude"\nmodel = "claude-sonnet-4-5"\neffort = "high"\n[director]\nrunner = "claude"\nmodel = "claude-opus-4-1"\neffort = "high"\n[writer]\nrunner = "codex"\nmodel = "gpt-5-codex"\neffort = "medium"\n[[candidates]]\nname = "actor-a"\nrunner = "claude"\nmodel = "claude-sonnet-4-5"\neffort = "high"\n'
    const newDry = enqueue('r-new-dry', { kind: 'studio-new', id: 'acme-docs', title: 'Acme Docs', repo: '/home/user/code/acme-docs', cast, dry_run: true })
    expect(newDry.ok).toBe(true)
    expect(newDry.result).toMatchObject({ studio: 'acme-docs', dry_run: true })

    const newCommit = enqueue('r-new-ok', { kind: 'studio-new', id: 'acme-docs', title: 'Acme Docs', repo: '/home/user/code/acme-docs', cast })
    expect(newCommit.ok).toBe(true)

    // 3. studio-finish then studio-prune (with confirm_token & PruneReport shape)
    const finAck = enqueue('r-fin', { kind: 'studio-finish', studio: 'acme-docs', force: true })
    expect(finAck.ok).toBe(true)

    const pruneDry = enqueue('r-prune-dry', { kind: 'studio-prune', studio: 'acme-docs', dry_run: true })
    expect(pruneDry.ok).toBe(true)
    expect(pruneDry.result).toMatchObject({
      dry_run: true,
      report: {
        studios: [
          expect.objectContaining({
            studio: 'acme-docs',
            finished: true,
            dry_run: true,
            steps: expect.arrayContaining([expect.any(String)]),
          }),
        ],
      },
    })
    const pruneToken = (pruneDry.result as { confirm_token: string }).confirm_token
    expect(pruneToken).toMatch(/^[a-f0-9]{64}$/)

    const pruneBad = enqueue('r-prune-bad', { kind: 'studio-prune', studio: 'acme-docs' }, 'wrong-token')
    expect(pruneBad.ok).toBe(false)

    const pruneOk = enqueue('r-prune-ok', { kind: 'studio-prune', studio: 'acme-docs' }, pruneToken)
    expect(pruneOk.ok).toBe(true)

    // 4. studio-delete dirty-worktree gate on acme-shop + archive creation
    const delDryDirty = enqueue('r-del-dirty', { kind: 'studio-delete', studio: 'acme-shop', dry_run: true })
    expect(delDryDirty.ok).toBe(true)
    expect(delDryDirty.result).toMatchObject({
      report: {
        dirty: true,
        dirty_worktrees: expect.arrayContaining([expect.stringContaining('acme-shop')]),
        steps: expect.arrayContaining([expect.any(String)]),
      },
    })
    const delDirtyToken = (delDryDirty.result as { confirm_token: string }).confirm_token

    const delRefused = enqueue('r-del-refused', { kind: 'studio-delete', studio: 'acme-shop' }, delDirtyToken)
    expect(delRefused.ok).toBe(false)

    const delDryForce = enqueue('r-del-force-dry', { kind: 'studio-delete', studio: 'acme-shop', dry_run: true, force: true })
    const delForceToken = (delDryForce.result as { confirm_token: string }).confirm_token
    const delForceOk = enqueue('r-del-force-ok', { kind: 'studio-delete', studio: 'acme-shop', force: true }, delForceToken)
    expect(delForceOk.ok).toBe(true)
    const archivedName = (delForceOk.result as { archived: string }).archived

    // 5. studio-restore non-renamed then renamed (confirm_token)
    const restDry = enqueue('r-rest-dry', { kind: 'studio-restore', archived: archivedName, dry_run: true })
    expect(restDry.ok).toBe(true)
    const restOk = enqueue('r-rest-ok', { kind: 'studio-restore', archived: archivedName })
    expect(restOk.ok).toBe(true)

    const renDry = enqueue('r-ren-dry', { kind: 'studio-restore', archived: 'acme-api-20261201', name: 'acme-api-copy', dry_run: true })
    expect(renDry.ok).toBe(true)
    const renToken = (renDry.result as { confirm_token: string }).confirm_token
    expect(renToken).toMatch(/^[a-f0-9]{64}$/)
    const renBad = enqueue('r-ren-bad', { kind: 'studio-restore', archived: 'acme-api-20261201', name: 'acme-api-copy' }, null)
    expect(renBad.ok).toBe(false)
    const renOk = enqueue('r-ren-ok', { kind: 'studio-restore', archived: 'acme-api-20261201', name: 'acme-api-copy' }, renToken)
    expect(renOk.ok).toBe(true)
  })

  it('drains handled reqs past 32 sequential actions and supports W5a, card, runners, version, and terminal task statuses', () => {
    const c = clock()
    const s = new DemoServer(c)
    const sess = 's0123456789abcdef'

    const enqueue = (reqId: string, action: Record<string, unknown>) => {
      const cur = s.handle('GET', `/api/backlot/docs/plugin.backlot.req?session=${sess}`)
      const curVersion = Number(String(cur.headers?.etag ?? '"0"').replace(/"/g, ''))
      const curQueue = ((cur.body as { value: { queue: Array<Record<string, unknown>> } }).value.queue) ?? []
      const post = s.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
        version: curVersion,
        value: {
          schema: 'backlot-req/1',
          queue: [...curQueue, { req_id: reqId, ts_ms: c.now(), confirm_token: null, as: 'user', action }],
        },
      })
      expect(post.status).toBe(200)
      c.advance(100)
      const after = s.handle('GET', `/api/backlot/docs/plugin.backlot.req?session=${sess}`).body as { value: { queue: unknown[] } }
      expect(after.value.queue).toEqual([])
      const res = s.handle('GET', `/api/backlot/docs/plugin.backlot.res?session=${sess}`).body as {
        value: { acks: Array<{ req_id: string, ok: boolean, error?: string, result?: Record<string, unknown> }> }
      }
      return res.value.acks.find(a => a.req_id === reqId)!
    }

    // More than BACKLOT_REQ_QUEUE_MAX (32) sequential actions succeed because flush drains handled items
    for (let i = 0; i < 35; i++) {
      const ack = enqueue(`seq-${i}`, { kind: 'version' })
      expect(ack.ok).toBe(true)
      expect((ack.result as { version: string }).version).toBe(BACKLOT_WIRE_VERSION)
    }

    // Runners list has 'found' status, >4 codex models, and custom-cli w/ empty models
    const runnersAck = enqueue('r-runners', { kind: 'runners' })
    expect(runnersAck.ok).toBe(true)
    const runners = (runnersAck.result as { runners: Array<{ runner: string, status: string, models: string[] }> }).runners
    expect(runners.every(r => r.status === 'found')).toBe(true)
    expect(runners.find(r => r.runner === 'codex')?.models.length).toBeGreaterThan(4)
    expect(runners.find(r => r.runner === 'custom-cli')?.models).toEqual([])

    // Card apply + missing card
    expect(enqueue('c-missing', { kind: 'card-apply', id: 'c999' }).ok).toBe(false)
    const cardApply = enqueue('c-apply', { kind: 'card-apply', id: 'c1' })
    expect(cardApply.ok).toBe(true)
    const summaryAfterCard = s.handle('GET', `/api/backlot/docs/backlot?session=${sess}`).body as {
      value: { hollywood: { cards: unknown[], pending: number, exchange: Array<{ card_id?: string }> } }
    }
    expect(summaryAfterCard.value.hollywood.cards).toEqual([])
    expect(summaryAfterCard.value.hollywood.pending).toBe(0)
    expect(summaryAfterCard.value.hollywood.exchange.some(e => e.card_id === 'c1')).toBe(true)

    // W5a Hollywood & role/task actions
    expect(enqueue('h-setup', { kind: 'hollywood-setup', runner: 'codex', model: 'gpt-5-codex', effort: 'high' }).ok).toBe(true)
    expect(enqueue('h-sw', { kind: 'hollywood-switch', runner: 'claude', model: 'claude-opus-4-1', effort: 'high' }).ok).toBe(true)
    expect((enqueue('h-sw-st', { kind: 'hollywood-switch-status' }).result as { active: boolean }).active).toBe(true)
    expect((enqueue('h-sw-ca', { kind: 'hollywood-switch-cancel' }).result as { handoff: { state: string } }).handoff.state).toBe('cancelled')
    expect(enqueue('h-restart', { kind: 'restart', person: 'hollywood', fresh: false }).ok).toBe(true)
    expect(enqueue('r-recast', { kind: 'recast', studio: 'acme-shop', person: 'writer', runner: 'claude', model: 'claude-sonnet-4-5', effort: 'high' }).ok).toBe(true)
    expect((enqueue('r-reopen', { kind: 'reopen', studio: 'acme-shop', person: 'actor-t1-c1' }).result as { state: string }).state).toBe('live')
    expect((enqueue('r-close', { kind: 'close', studio: 'acme-shop', person: 'actor-t1-c1' }).result as { state: string }).state).toBe('closed')
    expect(enqueue('r-restart', { kind: 'restart', studio: 'acme-shop', person: 'writer', fresh: true }).ok).toBe(true)
    expect(enqueue('t-prio', { kind: 'task-priority', studio: 'acme-shop', task: 't2', level: 'low' }).ok).toBe(true)
    expect((enqueue('t-pause', { kind: 'task-pause', studio: 'acme-shop', task: 't2' }).result as { status: string }).status).toBe('paused')
    expect((enqueue('t-resume', { kind: 'task-resume', studio: 'acme-shop', task: 't2' }).result as { status: string }).status).toBe('running')

    // Unfinished task blocks studio-finish without force, while abandoned (terminal) allows finish without force
    expect(enqueue('f-blocked', { kind: 'studio-finish', studio: 'acme-shop' }).ok).toBe(false)
    expect((enqueue('t-abandon', { kind: 'task-abandon', studio: 'acme-shop', task: 't2', reason: 'done elsewhere' }).result as { status: string }).status).toBe('abandoned')
    expect(enqueue('f-ok', { kind: 'studio-finish', studio: 'acme-shop' }).ok).toBe(true)

    // card-cancel mutates stateful cards + exchange on a fresh server instance
    const s2 = new DemoServer(c)
    const cur2 = s2.handle('GET', `/api/backlot/docs/plugin.backlot.req?session=${sess}`)
    const v2 = Number(String(cur2.headers?.etag ?? '"0"').replace(/"/g, ''))
    expect(s2.handle('POST', `/api/backlot/docs/plugin.backlot.req?session=${sess}`, {
      version: v2,
      value: { schema: 'backlot-req/1', queue: [{ req_id: 'c-cancel', ts_ms: c.now(), confirm_token: null, as: 'user', action: { kind: 'card-cancel', id: 'c1', reason: 'defer' } }] },
    }).status).toBe(200)
    c.advance(100)
    const sum2 = s2.handle('GET', `/api/backlot/docs/backlot?session=${sess}`).body as {
      value: { hollywood: { cards: unknown[], pending: number, exchange: Array<{ card_id?: string, text?: string }> } }
    }
    expect(sum2.value.hollywood.cards).toEqual([])
    expect(sum2.value.hollywood.pending).toBe(0)
    expect(sum2.value.hollywood.exchange.some(e => e.card_id === 'c1' && e.text?.includes('Cancelled card c1'))).toBe(true)
  })

  it('shows the project tabs, the active rows\' chips and an empty Webhooks tab', () => {
    const s = new DemoServer(clock())
    const coords = s.handle('GET', '/api/pm/coordinators').body as CoordinatorView[]
    const api = coords.find(c => c.project === 'API')!
    expect(coords.filter(c => !c.main).every(c => c.machines?.length)).toBe(true)
    expect(api.work?.working).toBeGreaterThan(0)
    const chips = workChips(s.state().panes, new Set(['API']), { agentOf: () => undefined, base: p => p.machine || '', machineLabel: () => '', selection: null })
    expect(chips.map(c => c.key).sort()).toEqual(['API-12', 'API-13'])
    expect(s.handle('GET', '/api/pm/hooks?project=API').body).toEqual({ hooks: [] })
    expect(s.handle('POST', '/api/pm/hooks', { project: 'API', create: { name: 'ci', kind: 'message' } })).toMatchObject({ status: 403, body: { error: DEMO_REFUSAL } })
  })
})

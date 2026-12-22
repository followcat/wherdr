import { describe, expect, it, vi } from 'vitest'
import { codexResumedSession, createTranscripts, parseProcEnv } from '../server/utils/transcripts'
import { createCodexDaemonHistory, createMultiCodexDaemonHistory } from '../server/utils/codexDaemon'
import { transcriptKind } from '../shared/agentKind'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

describe('Codex shared-daemon conversation history', () => {
  it('still displays JSONL history when daemon lookup or history reads fail', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'codex-fallback-'))
    const date = new Date()
    const dir = path.join(home, '.codex/sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
    const thread = { id: 'thread-a', name: 'A task', cwd: '/work/demo', historyMode: 'paginated' }
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'rollout-test-thread-a.jsonl'), [
      { type: 'session_meta', payload: { id: thread.id, cwd: thread.cwd, timestamp: date.toISOString(), thread_source: 'user' } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The existing JSONL reply.' }] } },
    ].map(line => JSON.stringify(line)).join('\n') + '\n')
    try {
      for (const scenario of ['missing', 'duplicate', 'status', 'explicit', 'cwd', 'unsupported', 'timeout']) {
        const daemon = createCodexDaemonHistory({ rpc: async method => {
          if (scenario === 'timeout' || scenario === 'explicit') throw new Error('Daemon read failed')
          if (method === 'thread/read') return { thread }
          if (method === 'thread/list') return { data: scenario === 'missing' ? [] : scenario === 'duplicate' ? [thread, { ...thread, id: 'thread-b' }] : [thread] }
          throw new Error('Unknown method: thread/items/list')
        } })
        const reader = createTranscripts({ home, herdr: vi.fn().mockResolvedValue({}), codexHistory: daemon })
        const reply = await reader.chat({
          id: 'w1:p1', agent: 'codex', cwd: scenario === 'cwd' ? '/work/demo/src' : thread.cwd,
          title: scenario === 'status' ? '⠋ A task | demo' : 'A task | demo',
          ...(['explicit', 'cwd', 'unsupported'].includes(scenario) ? { agentSession: thread.id } : {}),
        })
        expect(reply.available, scenario).toBe(true)
        expect(reply.items, scenario).toMatchObject([{ role: 'assistant', text: 'The existing JSONL reply.', ts: null }])
      }
      let offline = false
      const daemon = createCodexDaemonHistory({ rpc: async method => {
        if (offline) throw new Error('Temporary daemon failure')
        if (method === 'thread/read') return { thread }
        return { data: [{ item: { id: 'reply-a', type: 'agentMessage', text: 'The current daemon reply.' } }] }
      } })
      const reader = createTranscripts({ home, herdr: vi.fn().mockResolvedValue({}), codexHistory: daemon })
      const pane = { id: 'w2:p1', agent: 'codex', cwd: thread.cwd, agentSession: thread.id }
      const first = await reader.chat(pane)
      expect(first.items?.[0]?.text).toBe('The current daemon reply.')
      offline = true
      expect(await reader.chat(pane, { since: first.token, from: first.start })).toMatchObject({ file: first.file, stale: true, unchanged: true })
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
  it('reads paginated history without a JSONL file or inherited Herdr hook context', async () => {
    const daemon = {
      chat: vi.fn().mockResolvedValue({
        available: true, session: 'thread-a', file: 'codex-daemon-thread-a.jsonl',
        items: [{ role: 'assistant', text: 'The current daemon reply.', ts: null }], start: 0,
      }),
    }
    const reader = createTranscripts({
      home: '/home/user', herdr: vi.fn(), codexHistory: daemon,
      fs: { readdir: async () => [], statMany: async () => [] },
    } as unknown as Parameters<typeof createTranscripts>[0])
    const reply = await reader.chat({ id: 'w1:p1', agent: 'codex', cwd: '/work/demo', title: 'A task | demo' })
    expect(reply.available).toBe(true)
    expect(reply.session).toBe('thread-a')
    expect(reply.items).toEqual([{ role: 'assistant', text: 'The current daemon reply.', ts: null }])
  })
  it('routes panes with custom CODEX_HOME and process cwd to the matching daemon and JSONL fallback', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'codex-custom-home-'))
    const proHome = path.join(home, '.codex-pro')
    const uuid = '01a27dc3-4a03-79e0-8be4-81ba57376634'
    const oldDir = path.join(proHome, 'sessions/2026/12/16')
    mkdirSync(oldDir, { recursive: true })
    const rolloutFile = path.join(oldDir, `rollout-2026-12-16T15-31-20-${uuid}.jsonl`)
    writeFileSync(rolloutFile, [
      { type: 'session_meta', payload: { id: uuid, cwd: '/work/bastion100', timestamp: '2026-12-16T15:31:20.000Z', thread_source: 'user' } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Reply from custom CODEX_HOME JSONL.' }] } },
    ].map(line => JSON.stringify(line)).join('\n') + '\n')
    try {
      expect(transcriptKind(rolloutFile)).toBe('codex')
      expect(codexResumedSession(['/usr/bin/codex', 'resume', '-s', 'workspace-write', '-a', 'on-request', uuid])).toBe(uuid)
      expect(parseProcEnv(Buffer.from('HOME=/home/u\0CODEX_HOME=/home/u/.codex-pro\0'), 'CODEX_HOME')).toBe('/home/u/.codex-pro')

      const thread = { id: uuid, name: 'Build baseline', cwd: '/work/bastion100', historyMode: 'paginated' }
      const seenHomes: string[] = []
      const multi = createMultiCodexDaemonHistory({
        defaultHome: path.join(home, '.codex'),
        createRpc: codexHome => {
          seenHomes.push(codexHome)
          return async method => {
            if (codexHome !== path.resolve(proHome)) {
              if (method === 'thread/list') return { data: [] }
              throw new Error('not found in default CODEX_HOME')
            }
            if (method === 'thread/list') return { data: [thread] }
            if (method === 'thread/read') return { thread }
            return { data: [{ item: { id: 'r1', type: 'agentMessage', text: 'Reply from codex-pro daemon.' } }] }
          }
        },
      })
      const herdr = vi.fn().mockResolvedValue({
        process_info: {
          foreground_processes: [{ pid: 4242, name: 'codex', argv: ['codex', 'resume', '-s', 'workspace-write', '-a', 'on-request', uuid] }],
        },
      })
      const reader = createTranscripts({
        home,
        herdr,
        codexHistory: multi,
        codexProcEnv: async () => ({ codexHome: proHome, cwd: '/work/bastion100' }),
      })
      // Pane's stale shell cwd is /work/other, while process cwd is /work/bastion100.
      const daemonReply = await reader.chat({ id: 'w1:p1', agent: 'codex', cwd: '/work/other', title: 'Build baseline | bastion100' })
      expect(daemonReply.available).toBe(true)
      expect(daemonReply.session).toBe(uuid)
      expect(daemonReply.items).toEqual([{ role: 'assistant', text: 'Reply from codex-pro daemon.', ts: null }])
      expect(seenHomes).toEqual([path.resolve(proHome)])

      // When daemon is unavailable, JSONL fallback still finds the resumed rollout under custom CODEX_HOME.
      const offlineReader = createTranscripts({
        home,
        herdr,
        codexHistory: createMultiCodexDaemonHistory({
          defaultHome: path.join(home, '.codex'),
          createRpc: () => async () => { throw new Error('daemon offline') },
        }),
        codexProcEnv: async () => ({ codexHome: proHome, cwd: '/work/bastion100' }),
      })
      const jsonlReply = await offlineReader.chat({ id: 'w1:p2', agent: 'codex', cwd: '/work/other', title: 'Build baseline | bastion100' })
      expect(jsonlReply.available).toBe(true)
      expect(jsonlReply.session).toBe(uuid)
      expect(jsonlReply.items).toMatchObject([{ role: 'assistant', text: 'Reply from custom CODEX_HOME JSONL.', ts: null }])
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

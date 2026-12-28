import { describe, expect, it } from 'vitest'
import { paneAgentKind, transcriptKind } from '../shared/agentKind'
import { availableAgentKinds } from '../shared/launchableAgents'

const session = (agent: string) => ({ agent_session: { agent, kind: 'id', source: `herdr:${agent}`, value: 'x' } })

describe('paneAgentKind', () => {
  it('the process detected by Herdr wins', () => {
    expect(paneAgentKind({ agent: 'claude', ...session('claude') }, { agent: 'claude' })).toBe('claude')
    expect(paneAgentKind({ agent: 'codex' }, { agent: 'claude', ...session('claude') })).toBe('codex')
  })
  it('closed agent: the reported session rather than the launch kind', () => {
    expect(paneAgentKind({ agent_status: 'unknown' }, { agent: 'codex', ...session('claude') })).toBe('claude')
    expect(paneAgentKind({ ...session('claude') }, { agent: 'codex' })).toBe('claude')
  })
  it('without a session: the agents entry, otherwise nothing', () => {
    expect(paneAgentKind({}, { agent: 'codex' })).toBe('codex')
    expect(paneAgentKind({}, null)).toBeNull()
    expect(paneAgentKind({})).toBeNull()
  })
  it('keeps the Herdr kind of other agents', () => {
    expect(paneAgentKind({ agent: 'gemini', agent_status: 'working' }, { agent: 'codex' })).toBe('gemini')
    expect(paneAgentKind({ ...session('opencode') }, { agent: 'claude' })).toBe('opencode')
    expect(paneAgentKind({}, { agent: 'kimi' })).toBe('kimi')
  })
})

describe('availableAgentKinds', () => {
  it('only offers installed and allowed Herdr agents, in a stable order', () => {
    expect(availableAgentKinds(['kimi', 'claude', 'unknown', 'opencode', 'gemini'], ['claude', 'kimi', 'gemini']))
      .toEqual(['claude', 'gemini', 'kimi'])
    expect(availableAgentKinds([], ['claude'])).toEqual([])
  })
})

describe('transcriptKind', () => {
  it('recognizes the kind from the path', () => {
    expect(transcriptKind('/home/user/.claude/projects/-home-user-x/abc.jsonl')).toBe('claude')
    expect(transcriptKind('/Users/a/.codex/sessions/2026/09/26/rollout-x.jsonl')).toBe('codex')
    expect(transcriptKind('/Users/a/.omp/agent/sessions/-x/2026-09-30_abc.jsonl')).toBe('omp')
    expect(transcriptKind('/tmp/x.jsonl')).toBeNull()
  })
})

it('recognizes Devin transcripts and enables the shared conversation view', async () => {
  const { hasTranscript } = await import('../shared/agentKind')
  expect(hasTranscript('devin')).toBe(true)
  expect(transcriptKind('/home/user/.local/share/devin/cli/transcripts/session-a.json')).toBe('devin')
})

it('recognizes Antigravity conversation databases and enables the shared conversation view', async () => {
  const { hasTranscript } = await import('../shared/agentKind')
  expect(hasTranscript('agy')).toBe(true)
  expect(transcriptKind('/home/user/.gemini/antigravity-cli/conversations/11111111-2222-4333-8444-555555555555.db')).toBe('agy')
  expect(transcriptKind('/home/user/.gemini/antigravity-cli/presence/11111111-2222-4333-8444-555555555555.lock')).toBeNull()
  expect(transcriptKind('/home/user/.gemini/tmp/project/chats/session-2026-01-01T00-10-11111111.jsonl')).toBe('gemini')
  expect(transcriptKind('/home/user/.qwen/projects/-work-project/chats/11111111-2222-4333-8444-555555555555.jsonl')).toBe('qwen')
  expect(transcriptKind('/home/user/.copilot/session-state/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa/events.jsonl')).toBe('copilot')
})

it('recognizes Cline sessions and enables the shared conversation view', async () => {
  const { hasTranscript } = await import('../shared/agentKind')
  expect(hasTranscript('cline')).toBe(true)
  expect(transcriptKind('/home/user/.cline/data/sessions/1700000000123_demoa/1700000000123_demoa.messages.json')).toBe('cline')
  expect(transcriptKind('/home/user/.cline/data/sessions/1700000000123_demoa/1700000000123_demoa.json')).toBe('cline')
  expect(transcriptKind('/home/user/projects/cline-probe/src/cline.ts')).toBeNull()
})

it('recognizes pi transcript folders and marks pi as a transcript agent', async () => {
  const { TRANSCRIPT_AGENTS, hasTranscript, transcriptKind } = await import('../shared/agentKind')
  expect(TRANSCRIPT_AGENTS).toContain('pi')
  expect(hasTranscript('pi')).toBe(true)
  expect(transcriptKind('/home/user/.pi/agent/sessions/--work-proj--/2026-01-01T00-00-00-000Z_11111111-2222-4333-8444-555555555555.jsonl')).toBe('pi')
})

import { describe, expect, it } from 'vitest'
import { heldRuns, machineFacts, type IncidentDeps } from '../server/utils/pmIncidents'
import { diagnose } from '../shared/pm/incident'

const NOW = Date.parse('2026-01-10T12:00:00Z')
const deps = (status: 'online' | 'offline') => ({
  call: async () => ({}),
  machines: () => [{ key: 'b', label: 'host-b', local: false, status, error: status === 'offline' ? 'ssh: connection timed out' : null }],
}) as unknown as IncidentDeps

describe('machineFacts: a machine wherdr cannot reach', () => {
  it('terminal not found while the ssh check failed: offline, not unknown', async () => {
    const list = { terminals: [], machines: [{ name: 'host-b', state: 'connected' }] }
    const gone = [{ run: { id: '1', task: 'WEB-1', role: 'worker', program: 'claude', machine: 'b', startedAt: NOW - 3_600_000 } }]
    const [i] = diagnose(gone, await machineFacts(deps('offline'), list, NOW), () => null, NOW)
    expect(i).toMatchObject({ cause: 'offline', label: 'host-b' })
    expect(i!.evidence[0]).toMatch(/connection timed out/)
  })
})

describe('heldRuns (WHR-863)', () => {
  const run = { id: 'r1', task: 'WEB-1', role: 'worker', program: 'claude', machine: 'b', startedAt: Date.now() - 3_600_000, terminal: 'host-b/t1' }
  it('a terminal missing once, then listed again after the grace: held, no incident', async () => {
    const lists = [{ terminals: [{ address: 'host-b/t1', state: 'running', labels: { 'wherdr.run': 'r1' } }] }]
    const d = { ...deps('online'), graceMs: 0, call: async (m: string) => (m === 'terminal.list' ? lists.shift() : { code: 0, stdout: '' }),
      store: { install: async () => 'i', task: async () => null } } as unknown as IncidentDeps
    expect([...await heldRuns(d, [run] as never, { terminals: [] })]).toEqual(['r1'])
  })
})

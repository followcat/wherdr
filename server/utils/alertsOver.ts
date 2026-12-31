// Which of the notifications a device still shows are over: read, or settled.
// What cannot be told for sure (an agent not listed, its machine offline, no status, projects off) stays.
import { createHash } from 'node:crypto'
import { seenTurn, type CoreTerminal } from '../../shared/coreInventory'
import { taggedPane, type ShownAlert } from '../../shared/alertAbout'

export const decisionKey = (id: string) => createHash('sha256').update(id).digest('base64url').slice(0, 12)

export interface AlertsOverDeps {
  // The agent as herdr-core says it now, undefined when that is not sure.
  agent: (pane: string) => Pick<CoreTerminal, 'labels' | 'status'> | undefined
  // The ids of every decision still open, or null when that is not known.
  decisions: () => Promise<string[] | null>
}

export async function alertsOver(alerts: ShownAlert[], deps: AlertsOverDeps): Promise<boolean[]> {
  const ids = alerts.some(a => 'decisions' in a.about) ? await deps.decisions() : null
  const open = ids && new Set(ids.map(decisionKey))
  return alerts.map(({ tag, about }) => {
    if ('decisions' in about) return open !== null && !about.decisions.some(k => open.has(k))
    const agent = deps.agent(taggedPane(tag)!)
    if (!agent) return false
    // A later turn does not read this one: only `herdr.seen` does.
    if (about.kind === 'finished') return (seenTurn(agent) ?? -1) >= about.turn
    return about.kind === 'needs-you' && ['working', 'idle', 'done'].includes(agent.status?.state ?? '')
  })
}

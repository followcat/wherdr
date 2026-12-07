// One row per physical machine when several core sessions know it: the base
// machine wins, then an online one before an offline duplicate.
import type { MachineInfo } from '../../shared/types'

export function uniqueBaseMachines(list: MachineInfo[]): MachineInfo[] {
  const byBase = new Map<string, MachineInfo>()
  for (const m of list) {
    const base = m.baseKey ?? m.key
    const prev = byBase.get(base)
    const mScore = (m.baseKey === undefined ? 2 : 0) + (m.local || m.status === 'online' ? 1 : 0)
    const pScore = prev ? (prev.baseKey === undefined ? 2 : 0) + (prev.local || prev.status === 'online' ? 1 : 0) : -1
    if (!prev || mScore > pScore) byBase.set(base, m)
  }
  return [...byBase.values()]
}

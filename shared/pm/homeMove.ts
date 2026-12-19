// Make Home: when another machine of a project may become its Home (its own
// machine, where its coordinator runs): '' when it may, else why not. Read by
// the Machines block and `wherdr alfred project machine home` (server/utils/pmHomeMove.ts).
// m: the machine as herdr-core knows it; ready: its last readiness check ('' ready, undefined none).
import { allowedMachines, type Project } from './project'

export function homeRefusal(p: Pick<Project, 'machine' | 'machines' | 'kind' | 'workspace'>, machine: string, m: { local?: boolean, status?: string } | undefined, ready: string | undefined) {
  if (p.kind === 'workspace' || p.workspace) return 'A workspace\'s Home cannot move yet'
  if (machine === p.machine) return 'Already its Home'
  if (!allowedMachines(p).includes(machine)) return 'Not one of the project\'s machines: add it first'
  if (!m || (!m.local && m.status !== 'online')) return 'Offline'
  if (ready === undefined) return 'Check it first'
  return ready ? 'Not ready' : ''
}

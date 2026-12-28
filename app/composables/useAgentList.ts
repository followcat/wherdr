// The agents the user offers (Settings › Agents), for every picker: the
// programs installed on the reachable machines, in the user's order, minus
// those unchecked. The first is the default everywhere.
import { MAIN, canRunCoordinator, defaultProjectProgram, isCoordinatorProgram, type CoordinatorAgent, type CoordinatorView } from '#shared/pm/coordinator'
import { offersAgents } from '#shared/agentList'
import { offeredAgents, orderAgents } from '~/utils/agentChoices'

// The reachable machines and what each has installed.
export const agentMachines = computed(() => {
  const configured = appConfig.value.machines
  return configured?.filter((m) => { const info = machineInfo(m.key); return offersAgents(m, info ? info.status === 'online' : !!m.online) })
    || [{ key: '', label: hostLabel.value || t('This machine'), kinds: appConfig.value.kinds }]
})
// Every installed program, in the user's order (Settings lists them all).
export const installedAgents = computed(() => orderAgents(agentMachines.value.flatMap(m => m.kinds || []), agentOrder.value))
// The offered programs among `installed` (one machine's), or among all of them.
export const offerAgents = (installed: readonly string[] = installedAgents.value) => offeredAgents(installed, hiddenAgents.value, agentOrder.value)
// The offered programs that can run Alfred (the main coordinator), or with a
// project key, that project's coordinator (Claude, Codex, omp, OpenCode, Kilo, Gemini, Qwen and Copilot: see canRunCoordinator).
export const offerCoordinators = (installed?: readonly string[], project: string = MAIN) =>
  offerAgents(installed).filter(isCoordinatorProgram).filter(p => canRunCoordinator(p, project))

// The agent a project coordinator picker starts on among its `choices`: a Claude
// or Codex before omp, which is only ever picked on purpose.
export const defaultProjectChoice = (choices: readonly string[]) => defaultProjectProgram(choices) ?? ''

// The offered agents installed on wherdr's own machine, where Alfred runs.
export const alfredPrograms = computed(() => offerCoordinators(appConfig.value.machines?.find(m => m.local)?.kinds ?? appConfig.value.kinds))

// A coordinator's agent: the default the user set for it while still offered,
// else their first agent that can coordinate, a Claude or Codex before omp
// (a project coordinator on omp is the user's explicit choice, never the default).
// Alfred keeps the one the user chose, offered or not: wherdr never moves it to
// another program on its own.
export function coordinatorAgent(c: Pick<CoordinatorView, 'agent' | 'project'>): CoordinatorAgent | undefined {
  if (c.project === MAIN && c.agent) return c.agent
  const offered = offerCoordinators(undefined, c.project)
  if (c.agent && offered.includes(c.agent.program)) return c.agent
  const program = c.project === MAIN ? offered[0] : defaultProjectProgram(offered)
  return program ? { program } : c.agent
}

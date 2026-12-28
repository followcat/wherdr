// Continue with another agent (WHR-944): for a task's worker or reviewer on a
// usage limit, the limit banner (LimitDock), the Home row's menu (AgentCard) and
// the task sheet's ⋯ list the agents that can take its step on its machine (the
// offered programs, the named agents) that the server accepts for it (GET
// /api/pm/agent-switch: the workflow has a model for that program), each with its
// quota left when known, those out of quota disabled with their reset. Picking
// one: POST /api/pm/agent-switch.
import type { Pane, Quota, QuotaWindow } from '#shared/types'
import { PROGRAMS } from '#shared/pm/workflow'
import { machineReadings } from '#shared/usageLimit'
import { limitState } from '#shared/quotaLimit'
import { quotaLeft, resetText } from '~/utils/quotas'
import { language } from '~/utils/i18n'
import type { MenuItem } from '~/composables/useUi'

// Task id → the agent starting in its place: the limited row says "Starting <agent>…" at once.
export const switching = ref<Record<string, string>>({})
const forget = (task: string, name: string) => {
  if (switching.value[task] !== name) return
  const { [task]: _, ...rest } = switching.value
  switching.value = rest
}

// Never Alfred's nor a coordinator's: their agent is chosen in their own settings.
export const canContinueWith = (p?: Pane | null): p is Pane & { task: string } =>
  !!p?.usageLimit && !!p.task && (p.role === 'worker' || p.role === 'reviewer')

const resetAt = (ms: number | null | undefined, now: number) =>
  ms ? resetText({ used: 100, minutes: 0, resetsAt: ms }, now, language) : ''
const outText = (ms: number | null | undefined, now: number) => {
  const at = resetAt(ms, now)
  return at ? tl(`Out of quota · resets ${at}`) : tl('Out of quota')
}

// What a program's account has left on the machine: its tighter window, or out until its reset.
type Left = { text?: string, out?: string }
function quotaOf(program: string, machine: string, now: number): Left {
  if (program !== 'claude' && program !== 'codex') return {}
  const q: Quota | undefined = machineReadings(homeQuotas.value, program, machine)[0]
  if (!q) return {}
  const windows: [string, QuotaWindow | null][] = [['5 h', q.five], ['week', q.week]]
  const low = windows.flatMap(([n, w]) => (w ? [{ n, w, left: quotaLeft(w, now) }] : [])).sort((a, b) => a.left - b.left)[0]
  if (limitState(q, now) === 'reached' || (low && low.left <= 0)) return { out: outText(q.limited?.resetsAt ?? low?.w.resetsAt, now) }
  return low ? { text: tl(`${low.left} % left (${low.n})`) } : {}
}

// accepted: the agents the server accepts for its role (undefined: not known, all offered).
export function continueItems(pane: Pane & { task: string }, now = Date.now(), accepted?: readonly string[]): MenuItem[] {
  const machine = pane.machine ?? ''
  const kinds = agentMachines.value.find(m => m.key === machine)?.kinds ?? []
  const ok = (name: string) => !accepted || accepted.includes(name)
  const offered = offerAgents(kinds).filter(k => (PROGRAMS as readonly string[]).includes(k))
  const programs = offered.filter(ok)
  const named = namedAgents.value.filter(a => a.machines.includes(machine) && offered.includes(a.program) && ok(a.name))
  const limit = pane.usageLimit!
  return [
    ...programs.map((program) => {
      // The limited account is out until the reset its banner gives.
      const q: Left = program === limit.program ? { out: outText(limit.resetsAt, now) } : quotaOf(program, machine, now)
      return { name: program, label: kindLabel(program), q }
    }),
    ...named.map(a => ({ name: a.name, label: a.name, q: { text: kindLabel(a.program) } as Left })),
  ].map(({ name, label, q }) => ({
    label, icon: 'i-lucide-bot', disabled: !!q.out, desc: q.out ?? q.text,
    run: () => void pick(pane, name),
  }))
}

async function pick(pane: Pane & { task: string }, name: string) {
  const task = pane.task
  switching.value = { ...switching.value, [task]: name }
  setTimeout(() => forget(task, name), 90_000)
  try {
    await api('/api/pm/agent-switch', { id: task, role: pane.role, agent: name })
    haptic()
  } catch (e) {
    forget(task, name)
    toast((e as Error).message, true)
  }
}

export async function openContinueWith(pane: Pane & { task: string }) {
  const query = `id=${encodeURIComponent(pane.task)}&role=${encodeURIComponent(pane.role ?? '')}`
  const [accepted] = await Promise.all([
    api<{ agents: string[] }>(`/api/pm/agent-switch?${query}`).then(r => r.agents, () => undefined),
    homeQuotas.value ? undefined : reloadQuotas().catch(() => {}),
  ])
  openMenu(continueItems(pane, Date.now(), accepted), tl('Continue with'))
}

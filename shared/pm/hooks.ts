// A project's inbound webhook (Settings › Projects › KEY › Webhooks): an
// outside service holding its token may only do what its kind allows, in this
// one project. message: a short text to the coordinator; task: proposes a task.
// The token is shown once at creation; only its SHA-256 is kept (server/utils/pmHooks.ts).
export const HOOK_KINDS = ['message', 'task'] as const
export type HookKind = typeof HOOK_KINDS[number]
export const HOOK_NAME_MAX = 60
export const HOOKS_PER_PROJECT_MAX = 20

export interface Hook {
  id: string
  project: string
  name: string
  kind: HookKind
  // Its tasks' merge waits for the user's approval, whatever the workflow says.
  // Missing: on (the safe default); false only when the user turned it off.
  manualMerge?: false
  createdAt: number
}

export const manualMergeOn = (h: Pick<Hook, 'manualMerge'>) => h.manualMerge !== false

// The name, trimmed, or why it is refused.
export function hookName(v: unknown): { name: string } | { error: string } {
  const name = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!name) return { error: 'name: required' }
  if (name.length > HOOK_NAME_MAX) return { error: `name: at most ${HOOK_NAME_MAX} characters` }
  // It is shown inside the framing markers agents read: no quotes or angle brackets.
  if (/["<>`]/.test(name)) return { error: 'name: no quotes or angle brackets' }
  return { name }
}

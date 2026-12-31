// Blocks the engine fixes on its own: a PR in
// conflict with or behind its base (an update, the conflict handed to the
// worker), a push refused because the branch is behind its remote (synced,
// then pushed again), an action interrupted by a restart (run again), a
// stalled agent (nudged, then restarted). Each try is counted per task, step
// and block; after SELF_FIX_TRIES the coordinator is woken once, with what
// was tried (with Task stuck on, it was also woken as the block began). Pure: server/utils/pmMechanic.ts and pmStall.ts make the tries.
import type { Task } from './run'

export type Block = 'conflict' | 'push' | 'interrupted' | 'stall' | 'red'
export const SELF_FIX_TRIES = 2
// After the last try, before the coordinator is woken: the try's result lands
// (a restarted agent gets the time a nudged one had).
export const SELF_FIX_GRACE_MS = 2 * 60_000
const STALL_GRACE_MS = 10 * 60_000
// A block the engine had nothing more to try on for this long: the coordinator's too.
export const SELF_FIX_IDLE_MS = 15 * 60_000

const BLOCK_TEXT: Record<Block, string> = {
  conflict: 'its PR conflicts with or is behind its base',
  push: 'a push was refused: the branch is behind its remote',
  interrupted: 'an action was interrupted before its result was known',
  stall: 'its agent is stalled',
  red: 'its CI is still red after its agent\'s fixes (the engine sends red CI to it twice per step)',
}
// The engine's move that is a try on each block (pmMechanic.ts); the stall's are pmStall.ts's.
export const FIX_MOVE: Partial<Record<Block, string>> = { conflict: 'catch-up', push: 'sync-push', interrupted: 'retry-action' }

// The block the engine fixes that the task is in now, if any.
export function blockOf(t: Pick<Task, 'step' | 'stall' | 'stopped' | 'state'>): Block | undefined {
  const s = t.step
  if (!s?.started || s.done || t.stopped || t.state !== 'working') return
  const err = s.yourTurn?.reason === 'action' ? s.yourTurn.error ?? s.yourTurn.badge : ''
  if (/was interrupted before its result was known/.test(err)) return 'interrupted'
  if (/fast-forward|\(fetch first\)/i.test(err)) return 'push'
  if (/conflicts with|is behind|conflict (?:in|with) /i.test(err)) return 'conflict'
  if (/checks still failing after/.test(err)) return 'red'
  if (t.stall) return 'stall'
}

const stepKey = (t: Pick<Task, 'step'>) => `${t.step?.at ?? 0}:${t.step?.since ?? 0}`
// The record of this block in the task's current step, if any.
export const fixOf = (t: Pick<Task, 'step' | 'selfFix'>, b: Block) =>
  t.selfFix?.step === stepKey(t) && t.selfFix.block === b ? t.selfFix : undefined

// The block seen (what: undefined) or one more try made: the task's record.
export const noteFix = (t: Pick<Task, 'step' | 'selfFix'>, b: Block, now: number, what?: string): NonNullable<Task['selfFix']> => {
  const f = fixOf(t, b)
  return { step: stepKey(t), block: b, tried: [...(f?.tried ?? []), ...(what ? [what] : [])], at: what || !f ? now : f.at }
}
export const mayTry = (t: Pick<Task, 'step' | 'selfFix'>, b: Block) => (fixOf(t, b)?.tried.length ?? 0) < SELF_FIX_TRIES

// The coordinator's wake once the engine gives up, with what it tried; undefined: not now.
// Called only when the engine has no move for the task this tick.
export function escalation(t: Task, now: number): string | undefined {
  const b = blockOf(t), f = b && fixOf(t, b)
  if (!b || !f || f.woke) return
  // A conflict its action sent to the worker as often as it may (steps.ts HAND_BACKS).
  const sent = b === 'conflict' ? Math.max(0, ...Object.values(t.step?.backs ?? {})) : 0
  const grace = b === 'red' || sent ? 0 : f.tried.length < SELF_FIX_TRIES ? SELF_FIX_IDLE_MS : b === 'stall' ? STALL_GRACE_MS : SELF_FIX_GRACE_MS
  if (now - f.at < grace) return
  const tried = sent ? `its agent was asked ${sent} times to solve it, without success` : f.tried.length ? `the engine tried ${f.tried.join('; ')}, without success` : 'the engine had nothing to try on it'
  return `${t.id} (${t.title}): stuck: ${b === 'conflict' && /^land: /.test(t.step?.yourTurn?.error ?? '') ? 'its branch conflicts with the branch it lands on' : BLOCK_TEXT[b]}; ${tried}.`
}

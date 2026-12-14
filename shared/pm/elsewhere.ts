// The user answered a task's agent directly, from its conversation (server/utils/pmReply.ts).
// Kept per coordinator (and Alfred), in its own file apart from its record (pmStore.ts updateReplies),
// until a wake has said it: each entry has its own id, and a
// wake removes only the ids it sent (pmWakes.ts), so one recorded during a wake, or cut by the
// wake's cap, waits for the next one.
export interface Elsewhere { id: string, task: string, shown: string, at: number, role: 'worker' | 'reviewer', said: string }
// Intended caps: a coordinator hears at most the last 50 replies of the last 7 days; older ones stay in the task's log only.
export const ELSEWHERE_KEPT = 50
export const ELSEWHERE_MAX_AGE = 7 * 24 * 3_600_000

// The list with `e` added, the oldest ones past the cap and those past the age dropped.
export function recordElsewhere(list: Elsewhere[], e: Elsewhere, now: number): Elsewhere[] {
  return [...list, e].filter(x => now - x.at <= ELSEWHERE_MAX_AGE).slice(-ELSEWHERE_KEPT)
}

// What a coordinator's next wake says of an entry (hhmm: its time, in UTC).
export const noticeText = (e: Elsewhere, hhmm: string) => `User replied directly to ${e.shown}'s ${e.role} at ${hhmm} UTC: ${e.said}`

// The reply shown on the task until its agent reports, gives a verdict or asks a question:
// the engine drops it when it accepts one of those (signalKept in advance.ts, pmMechanic.ts).
export interface RepliedMark { at: number, role: 'worker' | 'reviewer', said: string }
export const repliedOpen = (t: { replied?: RepliedMark }): RepliedMark | undefined =>
  t.replied ? { at: t.replied.at, role: t.replied.role, said: t.replied.said } : undefined

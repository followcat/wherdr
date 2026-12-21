// A failed step action ("Merge: merge: 2 check(s) failed", see steps.ts) said
// for people, on the card and in the task sheet: what went wrong and what
// happens next, never a command. The raw error stays in the step state: it is
// for the engine, and the commands go to the agent in what the engine sends it.
import { NOT_JSON } from './actions'
import type { TaskLogEntry } from './run'
import type { StepState } from './steps'

// The engine's catch-up asked the agent to bring its PR up to date
// (server/utils/pmMechanic.ts) since the step began: 'updating' while the
// engine still reads the PR in conflict or behind (prNow, every minute),
// 'updated' once it does not, and the user is asked to press again.
export type Told = 'updating' | 'updated'
export interface ToldOf { log?: TaskLogEntry[], state?: { since?: number }, prNow?: string }
export function agentCatchingUp(c: ToldOf): Told | undefined {
  const sent = c.log?.some(e => e.by === 'engine' && e.at >= (c.state?.since ?? 0) && /^catch-up: (sent to the agent|started the worker again)/.test(e.text))
  if (sent) return /^(conflict|behind)/.test(c.prNow ?? '') ? 'updating' : 'updated'
}

// short: the card's status line. long: the sheet, with what to do next.
// told: where the agent's catch-up stands; waits: nothing for the user to do yet.
export interface Said { short: string, long: string, waits?: true }
// An interrupted action (refusalSaid): its name in words, and what the user checks first.
const INTERRUPTED: Record<string, [string, string]> = {
  'github.merge': ['The merge', 'check the PR'],
  'bitbucket.merge': ['The merge', 'check the PR'],
  'github.pr': ['Opening the PR', 'check whether the PR is open'],
  'git.land': ['Landing the branch', 'check whether the branch is in its target'],
  'git.push': ['The push', 'check whether the branch is on the remote'],
  'git.verify-merged': ['The merge check', ''],
}
const KNOWN: [RegExp, (m: RegExpMatchArray, told?: Told) => Said][] = [
  [/the PR head is not the task's commit/, () => ({
    short: 'The PR is not at the task\'s latest commit',
    long: 'The PR on GitHub is not at the task\'s latest commit: its branch moved (often the agent fixing a conflict or a check). Press again once the PR has the new commits.',
  })],
  [/(\d+) check\(s\) failed/, m => ({ short: 'checks failed', long: `${m[1]} check(s) failed on the PR: the agent is asked to fix them. Press again once they are green.` })],
  [/checks still running|waiting for check/, () => ({ short: 'checks still running', long: 'The PR\'s checks have not finished. Press again once they are green.' })],
  // "the PR conflicts with v3" (pmActions.ts), "conflict with v3 in a.ts" (the catch-up), GitHub's own words.
  [/conflicts? with (?!its )([\w./-]+)|conflict|not mergeable|cannot be cleanly created/i, (m, told) => {
    const base = m[1] ?? 'its target branch', short = `The PR conflicts with ${base}`
    if (told === 'updating') return { short: `${short}: the agent is updating it`, long: `${short}: the agent is updating it. Press again once it is done.`, waits: true }
    if (told === 'updated') return { short: `The agent brought the PR up to date with ${base}`, long: `The agent brought the PR up to date with ${base}: press again to merge.` }
    return { short, long: `${short}: the engine brings it up to date, or asks the agent to. Press again once it is.` }
  }],
  [/base branch policy prohibits the merge|review is required|required status check/i, () => ({
    short: 'GitHub\'s branch rules refuse the merge',
    long: 'GitHub\'s rules for the target branch refuse the merge for now (a review or a check they require). Press again once they allow it.',
  })],
  // pmActions.ts: "merge: github.merge was interrupted before its result was known" (a restart mid-action), or "… was interrupted 3 times".
  // Each action kind named in words, with what to check before trying again.
  [/(\S*) was interrupted( \d+ times)?/, (m) => {
    const [what, check] = INTERRUPTED[m[1]!] ?? ['The step\'s action', '']
    const when = m[2] ? m[2].trim() : 'before wherdr knew its result'
    return { short: `${what} was interrupted`, long: `${what} was interrupted ${when}: ${check ? `${check}, then ` : ''}Try again.` }
  }],
  // Outside the code (actionFix): what happened, and that a later try is all it takes.
  [NOT_JSON, () => ({ short: 'GitHub did not answer properly', long: 'GitHub did not answer properly: try again in a minute.' })],
  [/rate limit/i, () => ({ short: 'GitHub asks to slow down', long: 'GitHub asks wherdr to slow down (its rate limit): try again in a few minutes.' })],
  [/HTTP 5\d\d|bad gateway|service unavailable|could not resolve host|connection (reset|refused|timed out|closed)|remote end hung up|RPC failed|early EOF|timed out|did not respond/i, () => ({
    short: 'GitHub or the machine did not answer', long: 'GitHub or the task\'s machine did not answer: try again in a minute.',
  })],
  [/no open PR for this task/, () => ({ short: 'no open PR', long: 'This task has no open PR to merge: the PR step has to open one first.' })],
]
// A shell command in an unknown error (GitHub's "Run the following…" hint): never shown.
const COMMAND = /&&|\b(gh|git) [a-z-]+ /

export function refusalSaid(text: string, told?: Told): Said {
  for (const [re, say] of KNOWN) {
    const m = text.match(re)
    if (m) return say(m, told)
  }
  if (COMMAND.test(text)) {
    const what = /\bmerge: /.test(text) ? 'GitHub refused the merge' : 'The step\'s action failed'
    return { short: what, long: `${what}. Press again, or ask the coordinator to look at the task.` }
  }
  // An engine reason already in words: on the card without its "merge: " prefix.
  return { short: text.replace(/^[\w-]+: /, ''), long: text }
}

// Who can end a failed action, read from its error. code: the branch or PR needs
// work its worker does (a conflict, red checks, a refused push, new commits to
// review). outside: nothing in the code is wrong (herdr-core or a machine refused
// the call, the network, a timeout, the Git host's 5xx or rate limit, a machine
// offline, or a setting only the user's: the working branch): Try again only. unknown: Try again first, the agent second.
export type ActionFix = 'code' | 'outside' | 'unknown'
const CODE_FIX = /conflicts? with|is behind|not mergeable|cannot be cleanly created|check\(s\) failed|refused|rejected\]|fast-forward|\(fetch first\)|since the review|head is not the task's commit|commits the task's worktree never had/i
const OUTSIDE_FIX = /herdr-core|unreachable|offline|machine_unknown|timed out|did not respond|interrupted|(?:HTTP|status|error)[ :]*5\d\d\b|bad gateway|service unavailable|could not resolve host|connection (reset|refused|timed out|closed)|remote end hung up|RPC failed|early EOF|rate limit|unreadable PR details|working branch in Settings|looking for beginning of value|end of JSON input/i
export function actionFix(error: string | undefined): ActionFix {
  if (!error) return 'unknown'
  if (OUTSIDE_FIX.test(error)) return 'outside'
  return CODE_FIX.test(error) ? 'code' : 'unknown'
}

// A thrown error as an action's reason: herdr-core's stable kind and hint kept
// beside its message ("herdr-core rejected the request (unavailable: …)"), so the
// card says a cause, and actionFix reads it as outside the code.
export function thrownReason(e: unknown): string {
  const { message, kind, hint } = (e ?? {}) as { message?: string, kind?: unknown, hint?: unknown }
  const text = message || 'the action failed'
  const why = [typeof kind === 'string' && kind !== 'rpc' ? kind : '', typeof hint === 'string' ? hint : ''].filter(Boolean).join(': ')
  return why && !text.includes(why) ? `${text} (${why})` : text
}

// The card's call to the user, in words (the board, its Your turn lane, the
// decisions): a refused action says what went wrong, and there is none while
// the agent fixes it (back once the PR is clean).
export function turnText(c: ToldOf & { yourTurn?: string, state?: StepState }): string | undefined {
  const y = c.state?.yourTurn
  if (!c.yourTurn || y?.reason !== 'action' || !y.error || !y.badge.endsWith(`: ${y.error}`)) return c.yourTurn
  const said = refusalSaid(y.error, agentCatchingUp(c))
  return said.waits ? undefined : `${y.badge.slice(0, -(y.error.length + 2))}: ${said.short}`
}

// The engine's words when an agent refused its model at start (pmMechanic.ts):
// the task waits, though its agent may well have done its work.
export const modelRefusal = (model: string, program: string) => `The agent refused model ${model} (${program}): start it again with another model.`
export const MODEL_REFUSED = /^The agent refused model /

// A block of a task (a failed engine action, a model refusal) for people: one
// plain sentence, the raw text under Details, and only the buttons that can
// end it, the recommended one first. continue: go on with the same model;
// retry: Try again; fix: Ask the agent to fix it (only when the fix is the
// agent's, `fixable` from the card); pr: Open the PR. undefined: no such block.
const UNKNOWN_SAY = 'The step\'s action failed for a reason wherdr does not recognize: try again. If it fails the same way, look at Details or ask the coordinator.'
export type BlockAct = 'continue' | 'retry' | 'fix' | 'pr'
export interface Block { say: string, detail?: string, acts: BlockAct[] }
export function blockSaid(b: { error?: string, waiting?: string, fixable: boolean, pr: boolean, told?: Told }): Block | undefined {
  if (b.waiting && MODEL_REFUSED.test(b.waiting)) return {
    say: 'The agent stopped on a model refusal. If its work was done, continue with the same model; if not, stop the task and start it with another model.',
    detail: b.waiting, acts: ['continue'],
  }
  if (b.error === undefined) return
  // A failure no pattern knows: a plain sentence, the raw text under Details, and no agent:
  // nothing says the fix is its.
  const fix = actionFix(b.error), said = refusalSaid(b.error, b.told)
  const say = fix === 'unknown' && said.long === b.error ? UNKNOWN_SAY : said.long
  const acts: BlockAct[] = fix === 'code' && b.fixable ? ['fix', 'retry'] : ['retry']
  return { say, ...(say !== b.error ? { detail: b.error } : {}), acts: b.pr ? [...acts, 'pr'] : acts }
}

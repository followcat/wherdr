// Tasks and the agent runs that work on them. A run's terminal carries
// wherdr.* labels on herdr-core, so the engine finds it again after a restart.
import { opencodeLike } from '../agentKind'
import type { NeedsHuman } from './needsHuman'
import type { Project } from './project'
import { SAME_MODEL, checkPrefs, effortArgs, modelMisfit, modelProgram, programName, isPrMerge, reviewerCheck, validModel, type ContextSpec, type Program, type TextPref, type WorkflowError, type Prefs, type Step, type Template, type Weight, type Guards } from './workflow'
import { commandWords, resolveAgent, type AgentRef, type NamedAgent } from './namedAgents'
import type { ContextFolder } from './context'
import { fillBase, planSteps, type PlannedStep, type StepState } from './steps'
import { needsShots, shotMode } from './shots'
import type { Stopped } from './stop'
import type { Move } from './move'
import type { Report } from './report'
import type { TaskTldr } from './summary'
import type { WorkReport } from './history'
import type { Mark } from './times'
import type { Sentinel } from './sentinel'
import { isPublic, publicWorkerSection } from './visibility'
import { CODEX_NO_UPDATE } from '../codexLaunch'
import type { Recovery } from './incident'
import type { Parked } from './park'
import { uiGuide } from './uiGuide'
import type { StateEvent } from './onState'
import type { RepliedMark } from './elsewhere'
import type { ReleaseIdle } from './releaseIdle'
import type { PromptDetail } from '../types'

// Who made a task: the user (the board, their turn), the coordinator in a
// wake, an automation, a mission, a project's webhook.
export type TaskOrigin = 'user' | 'coordinator' | 'automation' | 'mission' | 'webhook'

// origin: the issue or PR the task was added from (githubLink.ts), never the task's own PR.
export interface TaskLink { label: string, url: string, origin?: true }

export interface Task {
  id: string // <project key>-<n>
  project: string
  title: string
  description: string
  type: string // a task type of the project's template
  state: 'todo' | 'working' | 'waiting'
  waiting?: string // why it waits for the user
  needsHuman?: NeedsHuman // its worker cannot go on without a person (needsHuman.ts): a push now and again, its own list
  waitKind?: 'question' | 'permission' | 'auth' // what it waits for
  waitAsk?: string // the OpenCode permission request its wait shows (its id): the one-tap Allow or Deny answers that one only
  perm?: PermissionAsk // the permission request as read on its agent's screen (pmPermission.ts readAsk)
  waitAt?: number // when the engine saw that wait: Tasks to review holds a young one back (decisions.ts)
  answered?: number // when a coordinator's tell answered its question; cleared once the agent's question is gone (no second wake: autopilot.ts)
  mech?: Record<string, number> // the engine's mechanical moves made (key → when): never twice
  stateRan?: Partial<Record<StateEvent, number>> // the state changes seen (onState.ts), each once: when
  ci?: { head: string, red: boolean, running?: true } // its PR's CI at the task's commit, as the engine last read it
  prBase?: { base: string, commits?: number } // its PR's base and commit count, as the engine last read them: kept once done
  queue?: number // its place in its project's merge queue (mergeQueue.ts), 1: merging now
  queueOut?: string // why it stepped out of the queue's line (a conflict, its checks, its agent's work)
  order?: number // its place on the board, set by the coordinator's `task order` (boardOrder.ts): lower first
  idle?: number // since when the agent holding its step sits idle, its report still due (blocked.ts)
  stall?: { cause: string, reason: string, since: number } // its stall as the engine last saw it (blocked.ts)
  stalls?: Record<string, { since: number, nudged?: number, restarted?: number, handled?: number, back?: number }> // each cause seen: when it began, its one nudge, restart and hand-over, when its agent went back to work
  selfFix?: { step: string, block: string, tried: string[], at: number, woke?: number } // the engine's tries on a block in this step (selfFix.ts)
  fixes?: { step: string, n: number } // mechanical fixes the coordinator's wakes made in this step (tell --fix)
  run?: string // the current run
  weight?: Weight // light, standard or heavy, set by the user or the coordinator (weight.ts); else from its type
  machine?: string // where its first start put it, or its last move: it goes back there (none, once started: its project's machine)
  move?: Move // it is moving to another machine (move.ts), or its last move failed
  moves?: { step: string, n: number } // moves the coordinator's wakes made in this step (task move)
  step?: StepState // where the step engine has it
  base?: string // the project's working branch when it started ('' none): a later change leaves it alone
  branch?: string // its branch, named at its first start (branchName.ts), or the one its worker said it pushed
  branchStart?: string // the branch its worktree was made on (none: task/<id>)
  fromBranch?: string // a branch to continue (a v2 task's): its first start takes it when the remote still has it, else starts from the base
  prefs?: Prefs
  tags?: string[] // short texts, shown on the card
  links?: TaskLink[] // the PR, the ticket…
  shotToken?: string // the agent's key for POST /api/pm/shot (never sent to the browser)
  log?: TaskLogEntry[] // who changed what, newest last
  specNotes?: SpecNote[] // spec changes added after its description (task note, tell --spec), newest last
  wsFiles?: { names: string[], hash: string, worker?: string } // the workspace instructions files its agents got last (WS_FILES_SCRIPT); worker: the hash its worker got
  marks?: Mark[] // when its step or turn changed, added by the store (times.ts)
  after?: string // tasks of the same project or workspace, comma-separated: this one starts once they are done
  parked?: Parked // its worker said it is blocked on another task or repository (park.ts): no agent, no stall, until that is done
  mergeAfter?: string // tasks of the same project or workspace, comma-separated: its PR merges once they are done (mergeQueue.ts)
  kind?: 'feature' // a workspace's task: it runs no agent (feature.ts)
  feature?: string // the feature this sub-task of a member belongs to (its <WS-n>)
  plan?: { order: string, file?: string } // a feature's split: the coordinator's one-line reason for its order; file: its plan file (a spec's tasks.md) under the workspace's root, whose lines its sub-tasks' refs name (planRefs.ts)
  refs?: string[] // a sub-task's plan lines (IDs such as T010 in its feature's plan file): ticked once it is done
  planTick?: { at: number, ticked?: string[], skipped?: string } // its refs written to the plan file (pmPlan.ts): when, which lines, or why not (kept: never tried twice)
  planTries?: { n: number, first: number, at: number, why?: string, offline?: true } // the write-back waiting on something that passes (a lock, a merge or rebase under way, a file changed meanwhile): its tries so far, bounded; offline: its machine is unreachable, said once
  closed?: { at: number, by: string, reason?: string } // a feature its coordinator closed: done
  stopped?: Stopped // who stopped it and why (stop.ts): it waits for the user
  autopilot?: true // started or added by the coordinator in a wake: its autopilot's own
  auto?: string // the automation that added it
  origin?: TaskOrigin // who made it: only automatic work is held by the pace (pace.ts)
  // The webhook that added it (shared/pm/hooks.ts): manualMerge, its merge is the user's whatever the
  // workflow says (taken from the hook when added); setAside, why the light check held it for the user;
  // userStart, its hook does not start tasks automatically: only the user's Start does.
  hook?: { id: string, name: string, manualMerge?: true, setAside?: string, userStart?: true }
  addedBy?: string // who added it: 'user', 'automation', or a coordinator's key (MAIN for the main one)
  held?: string // an automatic start waits for memory on its machine (memory.ts): the engine starts it once memory is back
  machineWait?: string // the engine's start found this machine (key) unreachable: held, it starts once a machine that fits is back (startHeld, startChained)
  sentinel?: Sentinel // the liveness sentinel's tries at its current step (sentinel.ts)
  ownInstall?: string // its worktree setup could not share the clone's install: why (sharedInstall.ts installReason), for its card's badge
  fellBack?: number // the step (its since) at which its worker hit its usage limit and the fallback worker took over: once per step
  picked?: number // the step (its since) at which the user picked its worker's agent (Continue with…, task edit --agent): no fallback for the rest of it
  reviewWait?: string // the reviewer account its review waits on, in that account's queue (reviewQueue.ts)
  files?: string[] // the files or folders it plans to change (files.ts)
  context?: ContextSpec // read-only context folders of the workspace's other members for its agents (context.ts); wins over its task type's
  changed?: string[] // what it changed since its branch started, as the engine last read it
  sameFiles?: string // the started task its start waits behind: same files (files.ts)
  cleanup?: { done?: true, skipped?: string } // its worktree removed, or why it stays (cleanup.ts)
  report?: Report // a problem the user reported, open until the coordinator acts (report.ts)
  // Its own commits since its fork from the base (author time and subject, so a
  // rebase or a merge of the base keeps it) and the files they change, read at each report or verdict.
  // reviewed: the commits a verdict last read (a later report on the same ones changes nothing).
  work?: { commits: string, files: { path: string, add: number, del: number }[], reviewed?: string }
  workReports?: WorkReport[] // the worker's reports, each as it arrived, newest last (history.ts)
  tldr?: TaskTldr // a cheap model's few lines for the user to decide, per significant change (summary.ts)
  tldrHeld?: true // a new one waits for the pace of the Claude account
  question?: string // its agent's last message while it waits on a question, whole (Markdown)
  questionAt?: string // when that message was written, as its conversation says
  questionAfter?: string // the message to its agent it came after (pmRead.ts messageKey)
  questionDraft?: true // read while its agent still worked: until the next message to its agent, other words are the same question
  questionTldr?: TaskTldr // that question in a few plain lines, per question (summary.ts)
  replied?: RepliedMark // the user answered its agent from its conversation (pmReply.ts): its sheet says so until the engine accepts the agent's report, verdict or question, which drop it; never moves the task
  recovery?: Recovery // its agent gone with an incident: the engine resumes it (recovery.ts)
  archived?: number // when the engine archived it, done for its project's delay: off the board (archive.ts)
  unarchived?: number // when the user brought it back to Done: its delay runs again from then
  createdAt: number
}

// A task as the browser gets it: the agent's screenshot key stays on the server.
export const publicTask = ({ shotToken: _, ...t }: Task): Task => t

// A PR's address without what follows its number (/files, a slash, an anchor), to compare two.
export const prUrl = (u: string) => /^(.*\/pull\/\d+)(?:[/?#].*)?$/.exec(u)?.[1]
// Of a branch's PRs, the one the task links (another may be open on the same branch).
export const linkedPr = <P extends { url: string }>(prs: P[], link: string | undefined) => (link ? prs.find(x => prUrl(x.url) === link) : undefined)
// A task's PR, when a step or its worker linked one (a worker's report, the PR step's proof): the last linked.
export const prLink = (t: Pick<Task, 'links' | 'step'>) =>
  [...(t.links ?? []).filter(l => !l.origin).map(l => l.url), ...Object.values(t.step?.proofs ?? {}).map(p => p?.link ?? '')].map(prUrl).filter(Boolean).at(-1)

// The task's PR as its steps recorded it: the one its github.pr step opened,
// else the last PR a step gave as its proof (its worker opened it).
const opensPr = (p: PlannedStep) => p.action?.kind === 'github.pr'
export const taskPr = (plan: PlannedStep[], s: Pick<StepState, 'proofs'> | undefined) =>
  plan.filter(opensPr).map(p => s?.proofs[p.id]?.link).findLast(l => !!l)
  ?? plan.map(p => prUrl(s?.proofs[p.id]?.link ?? '')).findLast(l => !!l)
// At a github.merge step no github.pr step comes before: the PR a step linked, which that step merges.
export const linkedMerge = (plan: PlannedStep[], s: Pick<StepState, 'at' | 'proofs'>) =>
  plan[s.at]?.action?.kind === 'github.merge' && !plan.slice(0, s.at).some(opensPr) ? taskPr(plan.slice(0, s.at), s) : undefined
// The engine follows its PR: an earlier step opened it, or it is at the merge of a linked one.
export const followsPr = (plan: PlannedStep[], s: Pick<StepState, 'at' | 'proofs'>) => plan.slice(0, s.at).some(opensPr) || !!linkedMerge(plan, s)

export interface TaskLogEntry { at: number, by: string, text: string }
export type SpecNote = TaskLogEntry

// The rule the worker and the reviewer follow when the spec changed.
export const SPEC_RULE = 'The latest note overrides the description where they disagree.'
// The task's description, then its spec changes, newest last, as the worker's
// and the reviewer's instructions give them.
export function specText(task: Pick<Task, 'description' | 'specNotes'>) {
  const notes = task.specNotes ?? []
  return [task.description.trim() || '(no description)', ...(notes.length
    ? ['', '## Spec changes', '', SPEC_RULE, '', ...notes.map(n => `- Spec change (${new Date(n.at).toISOString().slice(0, 10)}): ${n.text}`)]
    : [])].join('\n')
}

export interface Run {
  id: string
  task: string
  role: 'worker' | 'reviewer'
  program: string // claude, codex, omp, opencode, kilo, gemini, qwen or copilot
  agent?: string // the named agent (Settings › Agents) that started it
  model: string // pinned at launch
  machine: string // herdr-core machine key, '' = the wherdr host
  worktree: string
  branch: string
  instructions: string // file the agent reads first
  terminal?: string // herdr-core address, once started
  attempt: number // 1, or 2 after an agent that exited at once
  state: 'starting' | 'running' | 'ended'
  endedBy?: 'exit' | 'lost' | 'stopped' | 'released' // released: idle while its task waited for the user (release.ts)
  spare?: true // ended while another of its role was the task's: that one is taken up again, never this one (attempts.ts)
  startedAt: number
  endedAt?: number // when the engine released it (release.ts)
  stalled?: true // ended by the stall restart (pmStall.ts): its conversation is never taken up again
  idleLimit?: ReleaseIdle // the limit it was released at (release.ts); absent: the default 10 minutes
  peakMb?: number // the most its worktree's processes took, sampled each tick (peaks.ts)
  session?: string // its conversation, which a resume takes up again: Claude's, Gemini's, Qwen's and Copilot's id, pinned at launch; omp's session file on its machine, once known (pmSession.ts); Codex's and OpenCode's id, once found
  gone?: true // it never started, or was seen ended: no terminal of it is looked for any more
  context?: ContextFolder[] // the read-only context folders it was given (context.ts): cleanup keeps them while its task is not done
}

export const LABEL = { install: 'wherdr.install', task: 'wherdr.task', run: 'wherdr.run', role: 'wherdr.role', report: 'wherdr.report' } as const

export type WaitKind = NonNullable<Task['waitKind']>
// prompt: what is asked, whole. unread: the screen does not say it: no Allow, the user answers in the agent.
// until: when the agent refuses it by itself (Claude's countdown).
export interface PermissionAsk { prompt?: PromptDetail, unread?: true, until?: number }
// A request that ends by itself calls nobody: no push, no count, no wake. LAPSE_MS after its end, still
// there, it calls as any other: the time the engine takes to see it gone, or followed by another one.
export const LAPSE_MS = 45_000
export const endsItself = (p: Pick<PermissionAsk, 'until'> | undefined, now = Date.now()) => p?.until !== undefined && now < p.until + LAPSE_MS
export const waitEndsItself = (t: Pick<Task, 'state' | 'waitKind' | 'perm'>, now?: number) => t.state === 'waiting' && t.waitKind === 'permission' && endsItself(t.perm, now)
// What a running agent waits for: its wherdr.report label (blocked:<kind>),
// else herdr-core's 'blocked' status, a tool's permission prompt.
// What its card shows of what its agent asks (Card.asks.text): a press sent with another is stale.
// A permission request whole (its command may span lines), a question's first line.
export const askText = (t: Pick<Task, 'waiting' | 'waitKind'>) => (t.waitKind === 'permission' ? t.waiting ?? '' : t.waiting?.split('\n')[0] ?? '')

export function waitOf(t: { labels?: Record<string, string>, status?: string | { state?: string } | null } | null | undefined): WaitKind | undefined {
  const m = /^blocked:(question|permission|auth)$/.exec(t?.labels?.[LABEL.report] ?? '')
  if (m) return m[1] as WaitKind
  const s = typeof t?.status === 'string' ? t.status : t?.status?.state
  if (s === 'blocked') return 'permission'
}
// The folder trust dialog (Claude's, Codex's or Gemini's) on a folder wherdr made itself
// (a task's worktree, a coordinator's or Alfred's folder): the keys that pick
// its "trust" option from where the cursor is, then confirm; none for any other screen.
// Gemini names the folder by its last part only: "Trust folder (<name>)".
const TRUST_OPTION = /^\s*(?:[❯›>●]\s*)?(?:\d+\.\s+)?(Yes, I trust this folder|Yes, proceed|Yes, continue|Trust and continue|Trust folder \(|Trust parent folder\b|Don't trust|No, exit|No, quit|Back to\b)/
export function trustKeys(screen: string, folder: string): string[] | undefined {
  // The folder exactly: alone on its line (Claude, Codex's folder access) or
  // Codex's "You are in <folder>"; never a longer path, nor one with spaces ending in it.
  // Gemini draws its dialog in a box: its side borders are not part of a line.
  const lines = screen.split('\n').map(l => l.replace(/^\s*│/, '').replace(/│\s*$/, ''))
  const gemini = `Trust folder (${folder.replace(/\/$/, '').split('/').pop()})`
  const named = lines.some(l => { const t = l.trim(); return t === folder || /^[>›]?\s*You are in$/.test(t.slice(0, -folder.length).trimEnd()) && t.endsWith(` ${folder}`) || t.endsWith(gemini) })
  if (!/trust/i.test(screen) || !named) return undefined
  const options = lines.filter(l => TRUST_OPTION.test(l))
  const yes = options.findIndex(l => !/^(No|Back|Don't)\b/.test(TRUST_OPTION.exec(l)![1]!))
  if (yes < 0 || options.length < 2) return undefined
  const at = Math.max(0, options.findIndex(l => /^\s*[❯›>●]/.test(l)))
  return [...Array<string>(Math.abs(yes - at)).fill(yes > at ? 'down' : 'up'), 'enter']
}
// An agent that stopped because it is not logged in.
// A running agent stopped on its login prompt (Claude's /login, Codex's sign in again): the account's login expired.
export const isLoginPrompt = (text: string) => /please run \/login|login reached its time limit|oauth token has expired|log out and sign in again/i.test(text)
// A running agent that refused its model at start, and sits at its prompt: the model it names, else ''.
// Codex: "The 'sonnet' model is not supported when using Codex with a ChatGPT account." or "model list doesn't include";
// Claude: "There's an issue with the selected model (x). It may not exist or you may not have access to it.";
// omp: 'Model "x" not found'. undefined: no refusal.
// Only the agent's own error line counts: one of the screen's last lines (below
// it, only the prompt and the footer), never a line of a diff, of code or of a
// quote shown above (a `+`/`-`, numbered or comment gutter, or a quote,
// backtick or bracket just before the wording: WHR-831), except Codex's API
// error body ('■ unexpected status 400 Bad Request: {"detail":"The 'x' model…').
const REFUSAL = /The '([^']+)' model is not supported|issue with the selected model \(([^)]+)\)|\bModel "([^"]+)" not found|(model list doesn't include)/i
const REFUSAL_TAIL = 12 // non-empty lines: Claude's error, its prompt box and footer fit
export function refusedModelOf(text: string): string | undefined {
  for (const line of text.split('\n').filter(l => l.trim()).slice(-REFUSAL_TAIL).reverse()) {
    const m = REFUSAL.exec(line)
    if (!m) continue
    const before = line.slice(0, m.index).replace(/^[\s│┃|]*/, '')
    if (/^(?:[+-]|\d+\s*[+-]?\s|\/\/|#|\*)/.test(before) || /[(=,]\s*['"`]|`/.test(before)
      || /['"([{=<:]\s*$/.test(before) && !/(?:error:|\{\s*"(?:detail|message)"\s*:\s*")\s*$/i.test(before)) continue
    return m[1] ?? m[2] ?? m[3] ?? ''
  }
}
export const isAuthFailure = (text: string) => /not logged in|log ?in again|please (run )?\/?login|authenticat|unauthori[sz]ed|invalid api key|\b401\b/i.test(text)
export { effortText, programName } from './workflow'

export const runLabels = (install: string, run: Run) =>
  ({ [LABEL.install]: install, [LABEL.task]: run.task, [LABEL.run]: run.id, [LABEL.role]: run.role })

// Where a task works on its machine, under that machine's home.
// pm: the pm folder under the home (server/utils/pmHome.ts).
export const taskPaths = (home: string, id: string, branch = `task/${id}`, pm = '.wherdr/pm') => ({
  worktree: `${home}/${pm}/worktrees/${id}`,
  instructions: `${home}/${pm}/tasks/${id}/instructions.md`,
  branch,
})

// A task's agents keep their temporary files in its worktree, not in the
// machine's /tmp (often small, in memory, and shared by every agent): ignored
// by git, removed with the worktree, kept when the agents are released.
export const TMP_DIR = '.wherdr-tmp'
// tmp: TMPDIR, the folder's short link (prepareTmp), for sockets made under it.
// CLAUDE_CODE_TMPDIR keeps the real one: it marks the task's processes (procs.ts).
// opencode: an OpenCode (or Kilo) run's local API password (server-side only, never in
// the line, a log or the board) and the folders outside its worktree it may
// write without a permission prompt (outsideDirs).
// gemini: a Gemini run, which reads its trusted folders (geminiTrust) and
// wherdr's settings (geminiSettingsFile) from wherdr's files.
// qwen: a Qwen run, its startup update check skipped (0.32: the variable its own
// relaunch sets; its auto-update runs only after that check).
// copilot: a Copilot run (COPILOT_ENV).
export const agentEnv = (worktree: string, tmpdir: string, opencode?: { password: string, allow: string[], kilo?: boolean }, program?: string) => {
  const gemini = program === 'gemini'
  const tmp = `${worktree}/${TMP_DIR}`
  return { DISABLE_AUTOUPDATER: '1', TMPDIR: tmpdir, CLAUDE_CODE_TMPDIR: tmp, NODE_COMPILE_CACHE: tmp, ...(opencode ? opencodeEnv(opencode.password, opencode.allow, opencode.kilo) : {}),
    ...(gemini ? { GEMINI_CLI_TRUSTED_FOLDERS_PATH: geminiTrustFile(worktree), GEMINI_CLI_SYSTEM_SETTINGS_PATH: geminiSettingsFile(worktree) } : {}), ...(program === 'qwen' ? QWEN_ENV : program === 'copilot' ? COPILOT_ENV : {}) }
}
export const QWEN_ENV = { QWEN_CODE_SKIP_UPDATE_CHECK_ONCE: 'true' }
// Copilot CLI (1.0.129, `copilot help environment`): every tool allowed and, for exactly
// "true", its folder trusted with no dialog; no CLI or plugin update downloaded;
// its own client telemetry off.
export const COPILOT_ENV = { COPILOT_ALLOW_ALL: 'true', COPILOT_AUTO_UPDATE: 'false', COPILOT_TELEMETRY_DISABLED: 'true' }
// Gemini CLI asks whether to trust its folder, and each --include-directories
// one, even in yolo mode; this file (GEMINI_CLI_TRUSTED_FOLDERS_PATH, for that
// process only: the user's own list stays as it is) trusts the worktree and the
// folders it works in beside it (outsideDirs), so no dialog shows.
export const geminiTrustFile = (worktree: string) => `${worktree}/${TMP_DIR}/gemini-trusted.json`
// Gemini's system settings for that process only, with wherdr's keys (GEMINI_SCRIPT).
export const geminiSettingsFile = (worktree: string) => `${worktree}/${TMP_DIR}/gemini/settings.json`
export const geminiTrust = (worktree: string, outside: string[]) =>
  `${JSON.stringify(Object.fromEntries([worktree, ...outside].map(d => [d, 'TRUST_FOLDER'])), null, 2)}\n`
// OpenCode asks before it touches a folder outside its project (external_directory):
// these are allowed up front, each with what is in it. Kilo reads the same
// variables named KILO_ (its API user set to OpenCode's, so opencodeApi.ts
// answers both), and KILO_NO_DAEMON keeps it off a running `kilo daemon`, which
// would serve it instead of its own --port API, without this environment.
const opencodeEnv = (password: string, allow: string[], kilo = false) => {
  const p = kilo ? 'KILO' : 'OPENCODE'
  return { [`${p}_DISABLE_AUTOUPDATE`]: '1', ...(kilo ? { KILO_NO_DAEMON: '1' } : {}), [`${p}_SERVER_USERNAME`]: 'opencode', [`${p}_SERVER_PASSWORD`]: password,
    [`${p}_PERMISSION`]: JSON.stringify({ external_directory: Object.fromEntries(allow.flatMap(d => [[d, 'allow'], [`${d}/*`, 'allow']])) }) }
}
// The folders an OpenCode, Gemini, Qwen or Copilot run works in beside its worktree: its task's
// folder (instructions, files.txt, report.md, the review files) and its context folders.
export const outsideDirs = (instructions: string, dirs: string[] = []) =>
  [instructions.slice(0, instructions.lastIndexOf('/')), ...dirs].filter(Boolean)
// The programs that ask before writing outside their worktree judge the link by
// its own path: it is one more folder they may use (dirArgs, outsideDirs).
export const tmpDirs = (program: string, link: string | undefined) => (link && (program === 'claude' || opencodeLike(program) || geminiLike(program) || program === 'copilot') ? [link] : [])
// Below this, the machine's /tmp would make the agent's shell commands fail.
export const MIN_TMP_FREE_KB = 500 * 1024
// The temp folder script's output: the KB free in /tmp. Unknown: no refusal.
export function tmpRefusal(out: string) {
  const kb = Number(out.trim().split('\n').pop())
  if (!out.trim() || !Number.isFinite(kb) || kb >= MIN_TMP_FREE_KB) return undefined
  return `/tmp on the task's machine has only ${Math.floor(kb / 1024)} MB free (needs ${MIN_TMP_FREE_KB / 1024} MB): free some space, then start the task again`
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
// The shell line that starts the agent: model pinned, first message points at the file.
// session: Claude's conversation id, new (--session-id), or taken up again
// (--resume) with `resume` as its first message; Codex's only taken up again
// (`resume <id>`: its id is never pinned at launch, codexSessionScript finds it);
// omp's too, by its session file. --resume, never omp's --restore: that one takes
// no first message, and runs a cut-off turn's tool calls again by itself.
// then: said after the instructions, in the same first message.
// dirs: read-only context folders (context.ts) the agent may read (see dirArgs).
// agent: a program, or a named agent (Settings › Agents): its command and fixed
// options first, then the program's usual arguments.
// session.resume: the conversation taken up again with that first message,
// or (true) with none, costing no model turn until the user writes.
// extra: options after the program's own (Claude's --settings for its resume reporter, programResume.ts;
// OpenCode's --port for its local API).
// agent.effort: its reasoning effort, passed the way its program takes it (effortArgs).
// OpenCode: its first message goes with --prompt, its conversation is taken up
// again with --session (its id is never pinned at launch: opencodeApi.ts finds it).
// Kilo the same, with --auto: its shell asks for any command off its allowlist.
// Gemini: its id pinned as Claude's (--session-id, then --resume), its first
// message with --prompt-interactive, yolo as Codex and omp (GEMINI_OPTS), and
// its task's folder with the others in its workspace (dirArgs). Qwen the same
// flags (0.32: --session-id does create the session; -i stays interactive).
// Copilot: --session-id both sets a new session's id and takes it up again,
// --yolo (tools, paths and URLs allowed), its first message with -i (stays
// interactive) and its task's folder with --add-dir (dirArgs).
export function agentLine(agent: string | AgentRef & { effort?: string }, model: string, instructions: string, session?: { id: string, resume?: string | true }, then?: string, dirs: string[] = [], extra: string[] = []) {
  const { program, command, effort } = typeof agent === 'string' ? { program: agent, command: undefined, effort: undefined } : agent
  const own = (program === 'claude' || geminiLike(program)) && session ? (session.resume ? ['--resume', session.id] : ['--session-id', session.id])
    : program === 'codex' && session?.resume ? ['resume', session.id]
      : opencodeLike(program) && session?.resume ? ['--session', session.id]
        : program === 'omp' && session?.resume ? [`--resume=${session.id}`]
          : program === 'copilot' && session ? ['--session-id', session.id] : []
  const said = !session?.resume || !own.length ? [`Read ${instructions} and follow it.${then ? ` ${then}` : ''}`] : session.resume === true ? [] : [session.resume]
  const first = said.length && FIRST_FLAG[program] ? [FIRST_FLAG[program], ...said] : said
  const [exe, ...options] = command ? commandWords(command) : [program]
  return ['exec', exe!, ...options, ...(program === 'codex' ? CODEX_NO_UPDATE : geminiLike(program) ? GEMINI_OPTS : program === 'kilo' ? ['--auto'] : program === 'copilot' ? ['--yolo'] : []), ...dirArgs(program, geminiLike(program) || program === 'copilot' ? outsideDirs(instructions, dirs) : dirs), ...extra, '--model', model, ...effortArgs(program, effort), ...own, ...first].map((s, i) => (i < 2 ? s : quote(s))).join(' ')
}

const FIRST_FLAG: Record<string, string> = { opencode: '--prompt', kilo: '--prompt', gemini: '--prompt-interactive', qwen: '--prompt-interactive', copilot: '-i' }
const GEMINI_OPTS = ['--approval-mode', 'yolo']
// Gemini and Qwen, its fork: the same launch flags.
const geminiLike = (program: string) => program === 'gemini' || program === 'qwen'

// How a program gets access to folders beside its worktree: the one place that
// knows each program. Claude: one --add-dir per folder, each followed by an
// option (the flag takes a list: a word after it would be read as a folder, the
// first message included); omp the same (--add-dir, repeatable). Codex: its sandbox
// already reads everywhere, and --add-dir would make the folder writable.
// Gemini: one --include-directories per folder (its file tools refuse any path
// outside its workspace; each folder is trusted too, geminiTrust). Qwen the same.
// Copilot: one --add-dir per folder (repeatable, one folder each).
export function dirArgs(program: string, dirs: string[]): string[] {
  if (geminiLike(program)) return dirs.flatMap(d => ['--include-directories', d])
  return program === 'claude' || program === 'omp' || program === 'copilot' ? dirs.flatMap(d => ['--add-dir', d]) : []
}

// A task's working branch: the one it started with, else its project's now.
export const taskBase = (task: Pick<Task, 'base'>, p?: Pick<Project, 'base'>) =>
  realBase(task.base !== undefined ? task.base : p?.base)
// A branch name, never a placeholder ({base} unresolved: none, the repository's current branch).
const realBase = (b?: string) => (b && !b.includes('{') ? b : undefined)

// The branch a task type's workflow opens its PR to or merges into (github.pr
// base, git.land or git.verify-merged target), when a step names one.
export function workflowBase(t: Template | null | undefined, type: string): string | undefined {
  for (const s of t ? typeSteps(t, type) : []) {
    const a = s.action
    const b = a?.kind === 'github.pr' ? a.base : a?.kind === 'git.land' || a?.kind === 'git.verify-merged' ? a.target : undefined
    if (realBase(b)) return b
  }
}

// Where a task's branch starts and what its files are compared to: its working
// branch (taskBase), else, with no working branch set, its workflow's PR base;
// else undefined (origin's default branch). `fromWorkflow` says the base came from the workflow.
export function startBase(t: Template | null | undefined, task: Pick<Task, 'base' | 'type'>, p?: Pick<Project, 'base'>): { base?: string, fromWorkflow?: true } {
  const own = taskBase(task, p)
  if (own) return { base: own }
  const wf = workflowBase(t, task.type)
  return wf ? { base: wf, fromWorkflow: true } : {}
}

// The project log line when a base comes from the workflow (once per project and branch).
export const workflowBaseNote = (base: string) => `no working branch set: using ${base} from the workflow`
// The task log line when the workspace's working branch is not in a member's repository.
export const missingBaseNote = (base: string, current: string) => `${base} not found in this repository: using ${current || 'its current branch'}`

// Why a task whose type starts from another branch waits at its first start: that branch is not there (why ''), or could not be fetched.
export const startMissing = (start: string, why: string) => why
  ? `Could not fetch branch \`${start}\`, which this task type starts from: ${why}`
  : `Branch \`${start}\`, which this task type starts from, is not on the remote (nor in the clone, without one): push it, then start the task again`

// A task's planned steps, with its working branch.
export const taskPlan = (t: Template, task: Pick<Task, 'type' | 'prefs' | 'base' | 'hook'>, p?: Pick<Project, 'base'>) =>
  planSteps(t, { type: task.type, ...(task.prefs ? { prefs: task.prefs } : {}), ...(hookGuards(task) ? { guards: hookGuards(task) } : {}) }, taskBase(task, p))

// A webhook's task with manual merge approval: only the user merges, into any branch.
export const hookGuards = (task: Pick<Task, 'hook'>): Guards | undefined =>
  task.hook?.manualMerge ? { merge: { protected: 'user', others: 'user' } } : undefined

export const typeSteps = (t: Template, type: string): Step[] =>
  (t.taskTypes[type]?.steps ?? []).map(s => (typeof s === 'string' ? t.steps?.[s] : s)).filter((s): s is Step => !!s)

// The worker's model for `program`: the nearest level's model, unless the agent
// it was set for (that level's, or a broader one's) is another program: then
// prefs.models[program], nearest level first, when one is set.
function workerModel(levels: (Prefs | undefined)[], program: string, named: readonly NamedAgent[]): string {
  const at = Math.max(0, levels.findIndex(p => p?.model))
  const model = levels[at]?.model ?? ''
  const agent = levels.slice(at).find(p => p?.agent)?.agent
  const ref = agent ? resolveAgent(agent, named) : undefined
  const setFor = ref && 'program' in ref ? ref.program : modelProgram(model)
  const other = levels.find(p => p?.models?.[program as Program])?.models?.[program as Program]
  return !other || !setFor || setFor === program ? model : other
}

// Program and model of the worker: the nearest level wins (task, task type,
// template). Returns the reason when the task cannot start (misfit: a model of
// another program's family, refused at task add and task edit too).
// named: the named agents (Settings › Agents) a pref may name; agent and
// command then say which one and how to start it.
export function workerPlan(t: Template, task: Pick<Task, 'type' | 'prefs'>, named: readonly NamedAgent[] = []): AgentRef & { model: string, effort?: string } | { reason: string, misfit?: true } {
  const tt = t.taskTypes[task.type]
  if (!tt) return { reason: `The template has no task type "${task.type}"` }
  if (!typeSteps(t, task.type).some(s => s.holder === 'worker')) return { reason: `Task type "${task.type}" has no worker step` }
  const agent = prefOf(t, task, 'agent')
  if (!agent) return { reason: 'No agent set: add prefs.agent to the template' }
  const ref = resolveAgent(agent, named)
  if (!('program' in ref)) return { reason: 'reason' in ref ? ref.reason : agent }
  const model = workerModel([task.prefs, tt.prefs, t.prefs], ref.program, named)
  if (!validModel(ref.program, model)) return { reason: model ? `Invalid model "${model}"` : 'No model set: add prefs.model to the template (the model is always pinned)' }
  const misfit = modelMisfit(ref.program, model, `--model or prefs.models.${ref.program}`)
  if (misfit) return { reason: misfit, misfit: true }
  const effort = prefOf(t, task, 'effort')
  return { ...ref, model, ...(effort ? { effort } : {}) }
}

// The same agent: program, named agent and model. omp's conversation is only taken up again by the one it was with.
type Who = { program?: string, agent?: string, model?: string }
export const sameAgent = (a: Who, b: Who) => a.program === b.program && a.agent === b.agent && a.model === b.model

// Why a task's prefs give its worker or its reviewer a model of another
// program's family (task add, task edit), or undefined.
export function modelRefusal(t: Template, task: Pick<Task, 'type' | 'prefs'>, named: readonly NamedAgent[] = []): string | undefined {
  const worker = workerPlan(t, task, named)
  for (const p of [worker, reviewerPlan(t, task, undefined, named)]) if ('misfit' in p) return p.reason
  // The task's own fallback (task add --fallback-agent): checked as the workflow's at its save.
  const fallback = 'program' in worker && (task.prefs?.fallbackAgent || task.prefs?.fallbackModel) ? workerFallback(t, task, named) : undefined
  if (fallback && 'reason' in fallback) return fallback.reason
}

// The worker started instead when the worker's account is at its limit (at a
// start, or mid-step): fallbackAgent and fallbackModel, nearest level first,
// under the reviewer's rules against the worker ("same": its model). It thinks
// as hard as the worker. undefined: none set.
export function workerFallback(t: Template, task: Pick<Task, 'type' | 'prefs'>, named: readonly NamedAgent[] = []): AgentRef & { model: string, effort?: string } | { reason: string, misfit?: true } | undefined {
  const agent = prefOf(t, task, 'fallbackAgent'), model = prefOf(t, task, 'fallbackModel')
  if (!agent && !model) return
  if (!agent || !model) return { reason: 'fallbackAgent and fallbackModel go together' }
  const worker = workerPlan(t, task, named)
  if ('reason' in worker) return worker
  const r = reviewerCheck(worker, agent, model, 'fallbackModel', named)
  if ('reason' in r) return r
  // It writes the code the reviewer reviews: another model than the reviewer's, unless the reviewer is the worker's ("same").
  const rv = reviewerPlan(t, task, undefined, named)
  if (prefOf(t, task, 'reviewModel') !== SAME_MODEL && 'model' in rv && rv.model === r.model) return { reason: `The fallback worker must use another model than the reviewer (${r.model})` }
  return worker.effort ? { ...r, effort: worker.effort } : r
}

// The fallback is off for the rest of a step at which the user picked the worker's agent.
export const userPicked = (task: Pick<Task, 'picked' | 'step'>) => task.picked !== undefined && task.picked === task.step?.since

// Continue with another agent (pmSwitch.ts): the task's prefs with `agent` for
// its worker or reviewer and the workflow's model for that program, checked as
// task edit --agent checks them, or why it is refused. The task's own fallback
// is not checked against the pick: a worker picked by the user has none for the
// rest of the step (userPicked), so its fallback's account may be the one picked.
export function switchPrefs(t: Template, task: Pick<Task, 'type' | 'prefs'>, role: 'worker' | 'reviewer', agent: string, named: readonly NamedAgent[]): { prefs?: Prefs } | { reason: string } {
  const [a, m] = role === 'worker' ? ['agent', 'model'] as const : ['reviewAgent', 'reviewModel'] as const
  const r = taskPrefsOf({ ...task.prefs, [a]: agent, [m]: '' }, named)
  if ('errors' in r) return { reason: r.errors.map(e => e.message).join('; ') }
  const { fallbackAgent: _a, fallbackModel: _m, ...rest } = r.prefs ?? {}
  const misfit = modelRefusal(t, { type: task.type, prefs: rest }, named)
  return misfit ? { reason: misfit } : r
}

// Program and model of the reviewer: reviewAgent and reviewModel, nearest
// level first. The reviewer is of another model than the worker, unless the
// template says reviewModel "same": a fresh session of the worker's model.
// out: why the review agent cannot take this review now (its account at its
// limit). With reviewFallbackAgent and reviewFallbackModel set, the fallback
// takes it (`switched` says why); without, nothing changes.
export function reviewerPlan(t: Template, task: Pick<Task, 'type' | 'prefs'>, out?: string, named: readonly NamedAgent[] = []): AgentRef & { model: string, effort?: string, switched?: string } | { reason: string, misfit?: true } {
  const worker = workerPlan(t, task, named)
  if ('reason' in worker) return worker
  if (!typeSteps(t, task.type).some(s => s.holder === 'reviewer')) return { reason: `Task type "${task.type}" has no reviewer step` }
  const pick = (k: TextPref) => prefOf(t, task, k)
  // The fallback reviewer thinks as hard as the main one.
  const effort = pick('reviewEffort')
  const withEffort = <T extends object>(r: T): T & { effort?: string } => (effort && !('reason' in r) ? { ...r, effort } : r)
  const main = withEffort(reviewerCheck(worker, pick('reviewAgent') || worker.agent || worker.program, pick('reviewModel'), 'reviewModel', named))
  const agent = pick('reviewFallbackAgent'), model = pick('reviewFallbackModel')
  if (!out || (!agent && !model) || 'reason' in main) return main
  if (!agent || !model) return { reason: 'reviewFallbackAgent and reviewFallbackModel go together' }
  const fallback = withEffort(reviewerCheck(worker, agent, model, 'reviewFallbackModel', named))
  return 'reason' in fallback ? fallback : { ...fallback, switched: out }
}

// The named agents a task's worker, reviewer and fallback worker use: the machine it runs on needs them.
export function taskAgents(t: Template, task: Task, named: readonly NamedAgent[]): string[] {
  return [workerPlan(t, task, named), reviewerPlan(t, task, undefined, named), workerFallback(t, task, named)].flatMap(p => (p && 'agent' in p && p.agent ? [p.agent] : []))
}

// A task's own prefs (task add --agent), checked as the workflow's: an agent
// names a program or a named agent of Settings › Agents. Empty ones dropped.
export function taskPrefsOf(raw: unknown, named: readonly NamedAgent[]): { prefs?: Prefs } | { errors: WorkflowError[] } {
  const errors: WorkflowError[] = []
  const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => (v === '' || (typeof v === 'string' && !v.trim()) ? [] : [[k, typeof v === 'string' ? v.trim() : v]]))) : raw
  checkPrefs(kept, 'prefs', errors, named)
  if (errors.length) return { errors }
  return kept && Object.keys(kept).length ? { prefs: kept as Prefs } : {}
}

// A pref of a task: the nearest level that sets it (task, task type, template).
export const prefOf = (t: Template, task: Pick<Task, 'type' | 'prefs'>, k: TextPref) =>
  task.prefs?.[k] || t.taskTypes[task.type]?.prefs?.[k] || t.prefs?.[k] || ''

// Why the review agent cannot take a review: its account at its limit until `until` (local time).
export const quotaOut = (program: string, until: number) => `${programName(program)} out of quota until ${new Date(until).toTimeString().slice(0, 5)}`

// The last reviewer start in a task's log, when the fallback took it: why, and by whom.
export function reviewSwitch(log: { text: string }[]) {
  const last = [...log].reverse().find(e => /^review: (started the reviewer|.+, reviewed by )/.test(e.text))
  return last && !last.text.startsWith('review: started') ? last.text.slice('review: '.length) : undefined
}

// The worker's step that asks for screenshots, if any.
export const shotStep = (t: Template, type: string) => typeSteps(t, type).find(s => s.holder === 'worker' && needsShots(s))

// How the worker gives its screenshots: one ready command per image, to wherdr
// at `base`, with the task's key (no browser, no passkey session needed).
export function shotsSection(step: Step, task: Pick<Task, 'id'>, shots: { base: string, token: string }) {
  const both = shotMode(step) === 'before-after'
  const url = (phase: string) => `${shots.base.replace(/\/+$/, '')}/api/pm/shot?task=${task.id}&phase=${phase}`
  const cmd = (phase: string) => `curl -fsS -X POST -H 'Content-Type: image/png' -H 'X-Wherdr-Shot-Token: ${shots.token}' --data-binary @shot.png '${url(phase)}'`
  return [
    '## Screenshots', '',
    both
      ? 'Step "' + step.id + '" needs screenshots before and after your change: take the before ones first, on the unchanged code, then the same screens after.'
      : 'Step "' + step.id + '" needs screenshots of the result.',
    'Take the screenshots of the result last, once the code is finished and committed (after your last fix and the merge of the base branch): each one records the commit it shows, and one taken before your last commit is marked as from an earlier commit.',
    'After a send-back or new commits, retake only the screens your new commits change. To redo one screenshot, add `&replaces=<its file>` to its upload: it takes that one\'s place, the others stay shown.',
    'Upload each one (PNG, JPEG or WebP, 10 MB max; set Content-Type to match) with:', '',
    ...(both ? ['    ' + cmd('before')] : []), '    ' + cmd('after'), '',
  ]
}

// The workspace instructions files (workspace.ts workspaceInstructions), read
// at the root: each one found after a marker line with its path, each missing one named.
export const WS_FILES_SCRIPT = 'root=$1; max=$2; shift 2; for f do if [ -f "$root/$f" ]; then printf "%s\\n" "--wherdr-file-- $f"; head -c "$max" "$root/$f"; printf "\\n"; else printf "%s\\n" "--wherdr-missing-- $f"; fi; done'
export interface WsFiles { files: { path: string, text: string }[], log: string[] }
// first: the default list, where only the first file found counts and a missing one is no news.
export function parseWsFiles(out: string, cap: number, first = false): WsFiles {
  const r: WsFiles = { files: [], log: [] }
  for (const part of out.split(/^(?=--wherdr-(?:file|missing)-- )/m)) {
    const m = /^--wherdr-(file|missing)-- ([^\n]*)\n?([\s\S]*)$/.exec(part)
    if (!m || (first && r.files.length)) continue
    const [, kind, path, body] = m as unknown as [string, string, string, string]
    if (kind === 'missing') { if (!first) r.log.push(`Workspace instructions: ${path} not found at the workspace's root, skipped`); continue }
    const cut = body.length > cap
    if (cut) r.log.push(`Workspace instructions: ${path} is longer than ${cap} characters, cut there`)
    r.files.push({ path, text: (cut ? body.slice(0, cap) : body).trim() })
  }
  return r
}
// Each file under a heading naming it, after the workflow's own instructions.
export const wsFilesSection = (files: WsFiles['files']) => files.flatMap(f => [`## Workspace instructions (${f.path})`, '', f.text || '(empty)', ''])

// A merge step the user ends (Accept, or a merge on their Git host): never the agent's.
const usersMerge = (s: Pick<Step, 'ends' | 'action'>) => s.ends === 'user' && ['github.merge', 'git.verify-merged'].includes(s.action?.kind ?? '')
export const USERS_MERGE = 'The merge is the user\'s: never run `gh pr merge`, nor merge on the Git host, yourself.'
// Who follows the CI of the worker's branch or PR, by the engine's own rule (followsPr) at each later step;
// nothing when the task has no PR, push or watch of its work.
const landsWork = (s: PlannedStep) => isPrMerge(s.action?.kind) || ['git.land', 'git.verify-merged'].includes(s.action?.kind ?? '')
export function checksSection(plan: PlannedStep[]): string[] {
  const work = plan.findIndex(s => s.holder === 'worker')
  if (work < 0) return []
  const later = plan.slice(work + 1)
  // As if each step asked for a link had given its PR's.
  const linking = plan.filter(s => s.evidence?.includes('link'))
  const proofs = Object.fromEntries(linking.map(s => [s.id, { link: 'https://github.com/o/r/pull/1' }]))
  const followed = plan.find((s, at) => at > work && !!s.ends && followsPr(plan, { at, proofs }))
  // A watch of a named branch, or a command after the merge, is a deploy's: not this task's own work.
  const watches = later.filter((s, i) => s.action?.kind === 'pipeline.watch' && !s.action.branch && !(s.action.source === 'command' && later.slice(0, i).some(landsWork)))
  const opens = later.some(opensPr), merge = later.find(s => isPrMerge(s.action?.kind))
  const pushes = linking.some(s => s.holder === 'worker') || later.some(s => ['git.push', 'git.verify-merged'].includes(s.action?.kind ?? ''))
  if (!opens && !merge && !pushes && !watches.length) return []
  const lines = watches.map(s => `At step "${s.id}", wherdr watches the CI of your work: do not wait for it or watch it yourself. A failure there ${s.action!.onFail === 'worker' ? 'comes back to you' : 'goes to the user'}.`)
  if (followed) lines.push(`${opens ? 'wherdr opens the PR after your report, then follows its checks' : `From step "${followed.id}" on, wherdr follows the checks of the linked PR`} and sends failures back to you: do not wait for them or watch them.${opens ? '' : ' Open a PR only when a step asks for it.'}`)
  else if (opens) lines.push('wherdr opens the PR after your report, then stops: it does not follow the checks, and no failure comes back to you. Do not wait for them.')
  else {
    if (merge) lines.push(`wherdr looks at the PR's checks only at step "${merge.id}": it waits for them there, and a failure goes to the user.`)
    else if (!watches.length) lines.push('wherdr does not follow the checks in this workflow.')
    if (!watches.length) lines.push('If you push or open a PR, follow its checks once before you report, with one watch that has a time limit, and fix what fails. If a monitor already runs, use it instead of a second one.')
  }
  return ['## CI checks', '', ...lines, 'The instructions above win over this section. Reading a result or a failed run\'s log once is always fine.', '']
}

// The instructions file: the task, then every level's instructions, broadest
// first, then the workspace's instructions files and the context folders (ws), then who follows the CI (checksSection), then how to upload screenshots when a worker step asks for them, then
// a public repository's rule (leakCheck: its own check, see ownLeakCheck). plan: the path of its
// feature's plan file, when the task names lines of it (refs).
export function instructionsText(p: Project, t: Template, task: Task, run: Pick<Run, 'worktree' | 'branch'>, shots?: { base: string, token: string }, leakCheck?: string, ws: string[] = [], plan?: string) {
  const steps = typeSteps(t, task.type)
  const step = steps.find(s => s.holder === 'worker')
  const parts = [t.instructions, t.taskTypes[task.type]?.instructions, step?.instructions].map(s => s?.trim()).filter(Boolean).map(s => fillBase(s!, taskBase(task, p)))
  const visual = shotStep(t, task.type)
  return [
    `# ${task.id}: ${task.title}`, '', specText(task), '',
    ...(plan && task.refs?.length ? [`Plan lines: ${task.refs.join(', ')} in ${plan}`, `These lines of the workspace's plan file are the part of the plan this task covers. wherdr ticks them itself once the task is done: never edit that file.`, ''] : []),
    '## Instructions', '', ...(parts.length ? parts : ['(none)']), '',
    ...ws,
    ...checksSection(taskPlan(t, task, p)),
    ...(visual && shots ? shotsSection(visual, task, shots) : []),
    ...uiGuide('task', { key: p.key }),
    ...(isPublic(p) ? publicWorkerSection(leakCheck) : []),
    `You work in ${run.worktree} on branch ${run.branch} of project ${p.name}. If you push your work to another branch, add a line \`Branch: <its name>\` to your note: the engine then follows that branch.`, '',
    ...(steps.some(usersMerge) ? [USERS_MERGE, ''] : []),
  ].join('\n')
}

export interface LabelledTerminal { address: string, labels?: Record<string, string>, state?: string }
export type Found = { run: Run, terminal: string, state: 'running' } | { run: Run, state: 'exit' | 'lost' }

// After a restart: each unfinished run finds its terminal by its labels. A run
// still 'starting' may have started before the restart: its labels tell.
export function reconcile(runs: Run[], terminals: LabelledTerminal[], install: string): Found[] {
  return runs.filter(r => r.state !== 'ended').map((run): Found => {
    const t = terminals.find(x => x.labels?.[LABEL.install] === install && x.labels?.[LABEL.run] === run.id)
    if (!t) return { run, state: 'lost' }
    return t.state === 'finished' ? { run, state: 'exit' } : { run, terminal: t.address, state: 'running' }
  })
}

// While wherdr runs: a run still 'starting' this long after its start was never
// confirmed (terminal.run timed out or herdr-core dropped). Found by its labels,
// it goes on; else it is lost (its task's watchdog starts the agent again).
export const STARTING_MS = 60_000
export const staleStarts = (runs: Run[], terminals: LabelledTerminal[], install: string, now: number) =>
  reconcile(runs.filter(r => r.state === 'starting' && now - r.startedAt > STARTING_MS), terminals, install)

// Two live agents of one role on a task (two starts that raced): the one the
// engine tracks stays (the task's run, else its newest unended run), the others end.
export function duplicateAgents(terminals: LabelledTerminal[], runs: Run[], tasks: Pick<Task, 'id' | 'run'>[], install: string) {
  const groups = new Map<string, LabelledTerminal[]>()
  for (const x of terminals) {
    const l = x.labels
    if (x.state === 'finished' || l?.[LABEL.install] !== install || !l[LABEL.task] || !l[LABEL.role]) continue
    const k = `${l[LABEL.task]}\u0000${l[LABEL.role]}`
    groups.set(k, [...(groups.get(k) ?? []), x])
  }
  return [...groups.values()].filter(g => g.length > 1).map(g => {
    const task = g[0]!.labels![LABEL.task]!, role = g[0]!.labels![LABEL.role]! as Run['role']
    const tracked = tasks.find(t => t.id === task)?.run
    const rank = (x: LabelledTerminal) => {
      const id = x.labels![LABEL.run]
      if (id === tracked) return Infinity
      return runs.find(r => r.id === id && r.state !== 'ended')?.startedAt ?? -1
    }
    const keep = g.reduce((a, b) => (rank(b) > rank(a) ? b : a))
    return { task, role, keep, end: g.filter(x => x !== keep) }
  })
}

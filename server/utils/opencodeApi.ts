// OpenCode's local API, for the task workers and reviewers wherdr starts with it
// (agentLine's --port, agentEnv's password). Each run gets a random port and a
// random password, kept here in memory only: never in the run record, the
// launch line, a log or the board. Reached on the run's machine with curl,
// which reads the password from its standard input (never an argument, seen by ps).
import { randomBytes, randomInt } from 'node:crypto'
import type { Choices } from '../../shared/types'
import { HerdrError } from './herdr'
import { OPENCODE_FREE, sameOptionLabel } from './choices'

export interface OpencodeAccess { port: number, password: string }
// The user name OpenCode's basic auth expects (OPENCODE_SERVER_USERNAME, set at launch too).
export const OPENCODE_USER = 'opencode'

// Its terminal and the curl on its machine, once started (bindOpencodeTerminal).
const access = new Map<string, OpencodeAccess & { terminal?: string, exec?: Exec }>() // run id → its API
// A new run's port and password. A port taken meanwhile makes OpenCode exit at
// once: the launch's second attempt (a new run id) draws another.
export function newOpencodeAccess(runId: string): OpencodeAccess {
  const a = { port: randomInt(20000, 60000), password: randomBytes(24).toString('base64url') }
  access.set(runId, a)
  return a
}
export const opencodeAccess = (runId: string) => access.get(runId)
export const forgetOpencodeAccess = (runId: string) => void access.delete(runId)
export function bindOpencodeTerminal(runId: string, terminal: string, exec: Exec) {
  const a = access.get(runId)
  if (a) access.set(runId, { ...a, terminal, exec })
}
// The API of the OpenCode wherdr started in this terminal (the latest one: core reuses addresses).
// A run saved as ended drops its entry (pmStore's saveRun): never an old run's port.
export interface OpencodeApi { access: OpencodeAccess, exec: Exec }
export function opencodeAt(terminal: string | null | undefined): OpencodeApi | undefined {
  const a = terminal ? [...access.values()].findLast(x => x.terminal === terminal) : undefined
  return a?.exec ? { access: a, exec: a.exec } : undefined
}

// $1 method, $2 port, $3 path; curl's config (user, body) on stdin.
export const CURL_SCRIPT = `curl -sS --fail --max-time 5 -K - -X "$1" -H 'content-type: application/json' "http://127.0.0.1:$2$3"`
const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
export const curlConfig = (a: OpencodeAccess, body?: unknown) =>
  [`user = ${q(`${OPENCODE_USER}:${a.password}`)}`, ...(body === undefined ? [] : [`data = ${q(JSON.stringify(body))}`])].join('\n') + '\n'

// machine.exec on the run's machine (pmLaunch's exec, bound to it).
export type Exec = (script: string, args: string[], input?: string) => Promise<{ code: number | null, out: string }>

// The parsed answer, or undefined (not listening yet, refused, not JSON).
export async function opencodeRequest<T>(exec: Exec, a: OpencodeAccess, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T | undefined> {
  const r = await exec(CURL_SCRIPT, [method, String(a.port), path], curlConfig(a, body)).catch(() => undefined)
  if (r?.code !== 0) return undefined
  try { return JSON.parse(r.out) as T } catch { return undefined }
}

interface SessionRow { id: string, directory?: string, parentID?: string, time?: { created?: number } }
// The conversation a run opened: the newest top-level session of its worktree
// created since it started (the project's list holds the other worktrees' too).
export function runSession(rows: SessionRow[] | undefined, worktree: string, since: number): string | undefined {
  return (rows ?? []).filter(s => s.directory === worktree && !s.parentID && (s.time?.created ?? 0) >= since - 5000)
    .sort((x, y) => (y.time?.created ?? 0) - (x.time?.created ?? 0))[0]?.id
}

// Finds the session a run's --prompt opened, asking every few seconds for a
// minute, and hands it to save (the run's record: a later resume takes it up with --session).
export async function trackOpencodeSession(exec: Exec, run: { id: string, worktree: string, startedAt: number }, save: (session: string) => Promise<unknown>, tries = 20, everyMs = 3000) {
  for (let i = 0; i < tries; i++) {
    const a = opencodeAccess(run.id)
    if (!a) return
    const id = runSession(await opencodeRequest<SessionRow[]>(exec, a, 'GET', '/session'), run.worktree, run.startedAt)
    if (id) return void await save(id)
    await new Promise(r => setTimeout(r, everyMs))
  }
}

// Its questions and permission requests (GET /question, GET /permission), as
// wherdr's card: identity `opencode:<request id>`, so an answer goes to that
// request only. A question card is one question with one answer (several
// questions or checkboxes stay in the terminal). A permission offers its three
// replies, "Allow always" with no confirm box (the API takes it directly).
interface QuestionRequest { id: string, questions?: { question: string, options?: { label: string, description?: string }[], multiple?: boolean, custom?: boolean }[] }
interface PermissionRequest { id: string, permission?: string, patterns?: string[], metadata?: Record<string, unknown> }
type Ask = { kind: 'question', r: QuestionRequest } | { kind: 'permission', r: PermissionRequest }
export const OPENCODE_ASK = 'opencode:'
const REPLIES = ['once', 'always', 'reject'] as const

export function askChoices(ask: Ask): Choices | null {
  const identity = OPENCODE_ASK + ask.r.id
  if (ask.kind === 'permission') {
    const { permission, patterns, metadata } = ask.r
    const command = patterns?.length ? patterns.join('\n') : typeof metadata?.filepath === 'string' ? metadata.filepath : undefined
    return { identity, question: 'Permission required', cursor: 0, options: ['Allow once', 'Allow always', 'Reject'].map(label => ({ label, hint: null })),
      detail: { tool: permission || 'permission', ...(command ? { command } : {}) } }
  }
  const q = ask.r.questions?.length === 1 ? ask.r.questions[0]! : undefined
  if (!q?.options?.length || q.multiple) return null
  return { identity, question: q.question, cursor: 0, options: [
    ...q.options.map(o => ({ label: o.label, hint: o.description || null })),
    ...(q.custom === false ? [] : [{ label: OPENCODE_FREE, hint: null, free: true }]),
  ] }
}

// What waits for an answer, permissions first; undefined: the API did not answer.
async function asks(api: OpencodeApi): Promise<Ask[] | undefined> {
  const [perms, questions] = await Promise.all([
    opencodeRequest<PermissionRequest[]>(api.exec, api.access, 'GET', '/permission'),
    opencodeRequest<QuestionRequest[]>(api.exec, api.access, 'GET', '/question'),
  ])
  if (!Array.isArray(perms) || !Array.isArray(questions)) return undefined
  return [...perms.map(r => ({ kind: 'permission' as const, r })), ...questions.map(r => ({ kind: 'question' as const, r }))]
}

// The card for the request waiting; null: none (or none a card can answer), or the API did not answer.
export async function opencodePending(api: OpencodeApi): Promise<Choices | null> {
  const first = (await asks(api))?.[0]
  return first ? askChoices(first) : null
}

// The card's answer, to the request it was made for: refused once that request is gone.
export async function answerOpencode(api: OpencodeApi, identity: string, index: number, label: unknown, text: string) {
  const all = await asks(api)
  if (!all) throw new HerdrError('unreachable', 'OpenCode did not answer: answer in its terminal.')
  const ask = all.find(a => OPENCODE_ASK + a.r.id === identity)
  const option = ask && askChoices(ask)?.options[index]
  if (!ask || !option || !sameOptionLabel(option.label, label)) throw new HerdrError('stale', 'The question has changed — check the current screen.')
  if (option.free && !text) throw new HerdrError('bad_text', 'Write your answer before sending it.')
  const done = ask.kind === 'permission'
    ? await opencodeRequest(api.exec, api.access, 'POST', `/permission/${encodeURIComponent(ask.r.id)}/reply`, { reply: REPLIES[index] })
    : await opencodeRequest(api.exec, api.access, 'POST', `/question/${encodeURIComponent(ask.r.id)}/reply`, { answers: [[option.free ? text : option.label]] })
  if (done === undefined) throw new HerdrError('unreachable', 'OpenCode refused the answer: answer in its terminal.')
}

// The task's one-tap allow or deny, to the request the task shows (Task.waitAsk): once or reject.
// false: that request no longer waits (answered, or another one came); undefined: the API did not answer.
export async function permitOpencode(api: OpencodeApi, allow: boolean, id: string): Promise<boolean | undefined> {
  const perms = await opencodeRequest<PermissionRequest[]>(api.exec, api.access, 'GET', '/permission')
  if (!Array.isArray(perms)) return undefined
  if (!perms.some(r => r.id === id)) return false
  return await opencodeRequest(api.exec, api.access, 'POST', `/permission/${encodeURIComponent(id)}/reply`, { reply: allow ? 'once' : 'reject' }) !== undefined || undefined
}

// A call to a project's inbound webhook (POST /api/pm/hook). The bearer token
// alone picks the project and the kind (pmHooks.ts byToken, constant-time); the
// body must match its kind's schema (shared/pm/hooks.ts). message: a wake of the
// project's coordinator; task: a task that waits for the user's Start, or, its hook's
// "Start tasks automatically" on, the engine starts like any other unless the light
// check sets it aside for the user. Accepted calls count toward daily caps kept on
// disk (pmHookCaps.ts), wrong tokens toward a per-address limit. Every call with a
// valid token is in the project's log (outcome, why refused or set aside), never the token.
import { randomUUID } from 'node:crypto'
import { HOOK_LIMITS, HOOK_PROJECT_PER_DAY, hookFramed, hookPayload, hookPerDay, manualMergeOn, setAsideWhy, type Hook } from '../../shared/pm/hooks'
import type { Wake } from '../../shared/pm/wakes'
import { minuteStamp } from '../../shared/pm/automations'
import { coordinatorKey } from '../../shared/pm/workspace'
import { log as serverLog } from './env'
import type { HookCaps } from './pmHookCaps'
import type { PmStore } from './pmStore'

export interface HookCallDeps {
  store: PmStore
  byToken: (token: string) => Promise<Hook | null>
  caps: HookCaps
  // The client's address (http.ts clientKey), for the wrong-token limit.
  address?: string
  // The user told of a task set aside (a push).
  notify?: (title: string, body: string, project: string) => Promise<unknown>
}
export interface HookAnswer { status: number, body: Record<string, unknown> }

// Per hook: its calls in the last minute, and when each kind of refusal was last logged.
const recent = new Map<string, number[]>()
const refusalLogged = new Map<string, number>()
export const resetHookRates = () => { recent.clear(); refusalLogged.clear() }
// Message calls one at a time from the pending check to the saved wake: two at once never both fit.
let messages: Promise<unknown> = Promise.resolve()
function overRate(id: string, now: number) {
  const calls = (recent.get(id) ?? []).filter(t => now - t < 60_000)
  const over = calls.length >= HOOK_LIMITS.perMinute
  recent.set(id, over ? calls : [...calls, now])
  return over
}

export const SET_ASIDE_WAIT = (why: string) => `Set aside by the webhook check: ${why}. Read it; start it from its card if it is legitimate, or remove it.`
export const START_WAIT = (name: string) => `Waits for your Start: ${name} does not start tasks automatically. Read it; start it from its card if it is legitimate, or remove it.`
const CAP_TEXT = { hook: (n: number) => `This webhook's limit of ${n} calls a day is reached: try again after midnight`, project: () => `The project's webhooks' limit of ${HOOK_PROJECT_PER_DAY} calls a day is reached: try again after midnight` }

// body: the raw body, or null when over HOOK_LIMITS.body.
export async function hookCall(deps: HookCallDeps, authorization: string | undefined, body: Buffer | null, now = Date.now()): Promise<HookAnswer> {
  const { store } = deps
  const token = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? '')?.[1]
  const hook = token ? await deps.byToken(token) : null
  // Missing, malformed, wrong, revoked, or its project gone: one answer for all; past the
  // address's limit a minute, a 429 (in the server's log once a minute).
  if (!hook) {
    if (deps.address !== undefined && await deps.caps.bad(deps.address, HOOK_LIMITS.badPerMinute, now)) {
      if (now - (refusalLogged.get('bad') ?? -Infinity) >= 60_000) { refusalLogged.set('bad', now); serverLog('webhook: too many wrong tokens from one address, refused for a minute') }
      return { status: 429, body: { error: `Over ${HOOK_LIMITS.badPerMinute} calls with a wrong token this minute: wait a minute`, code: 'rate_limited' } }
    }
    return { status: 401, body: { error: 'Missing or invalid webhook token', code: 'unauthorized' } }
  }
  const by = `webhook ${hook.name}`
  const log = (text: string, task?: string) => store.logProject(hook.project, { by, text, ...(task ? { task } : {}) })
  const refuse = async (status: number, code: string, error: string) => {
    // Logged once a minute per code: a flood of refused calls cannot push the
    // hook's earlier calls out of the log (it keeps the last 500 entries).
    const key = `${hook.id} ${code}`
    if (now - (refusalLogged.get(key) ?? -Infinity) >= 60_000) { refusalLogged.set(key, now); await log(`refused (${status}): ${error}`) }
    return { status, body: { error, code } }
  }
  if (overRate(hook.id, now)) return refuse(429, 'rate_limited', `At most ${HOOK_LIMITS.perMinute} calls a minute`)
  if (!body) return refuse(413, 'too_large', `The body is over ${HOOK_LIMITS.body / 1024} KB`)
  let json: unknown
  try { json = JSON.parse(body.toString('utf8')) } catch { return refuse(400, 'bad_json', 'Invalid JSON') }
  const pay = hookPayload(hook.kind, json)
  if ('error' in pay) return refuse(400, 'bad_input', pay.error)

  // The frame is never cut: a framed payload over the store's cap is refused, never truncated.
  const framed = (text: string) => { const f = hookFramed(hook.name, text); return f.length > HOOK_LIMITS.framed ? null : f }
  const tooLong = () => refuse(413, 'too_large', `Once framed for agents (each line quoted), the payload is over ${HOOK_LIMITS.framed} characters: send fewer lines`)
  // The last check before anything is written: one accepted call counted, or over a daily cap.
  const overCap = async () => {
    const over = await deps.caps.take(hook.id, hook.project, hookPerDay(hook), HOOK_PROJECT_PER_DAY, now)
    return over ? refuse(429, `cap_${over}`, CAP_TEXT[over](hookPerDay(hook))) : null
  }

  if (pay.kind === 'message') {
    const reason = framed(pay.text)
    if (!reason) return tooLong()
    // A member's: its workspace's coordinator. Delivered as a wake once it is idle, its autopilot on or
    // not, within the pace, after any other kind of wake; this hook's undelivered messages go as one wake.
    const key = coordinatorKey(hook.project, await store.projects()), c = await store.coordinator(key)
    const run = messages.then(async (): Promise<HookAnswer> => {
      // Its undelivered messages hold up to HOOK_LIMITS.pending characters: past that, dropped.
      const held = (await store.wakes()).filter(w => w.coordinator === key && w.kind === 'webhook' && w.hook === hook.id && w.deliveredAt === undefined && !w.ended)
      if (held.reduce((n, w) => n + w.reasons.join('').length, reason.length) > HOOK_LIMITS.pending) return refuse(429, 'pending_full', `The coordinator has not received this webhook's earlier messages yet (${HOOK_LIMITS.pending} characters wait): this one is dropped, send it later`)
      const capped = await overCap()
      if (capped) return capped
      // Saved as its own record, merged at delivery (wakes.ts tickWakes): a delivery saving
      // the pending wake meanwhile can never drop it.
      const w: Wake = { id: randomUUID().replace(/-/g, '').slice(0, 8), coordinator: key, kind: 'webhook', about: hook.name, hook: hook.id, asked: { [hook.project]: now }, reasons: [reason], createdAt: now, tries: 0 }
      await store.saveWakes([w])
      await log(`message for the coordinator, wake ${w.id}${c?.terminal ? '' : ': the coordinator is not running, the wake waits for it up to an hour'}`)
      return { status: 202, body: { ok: true, wake: w.id, ...(c?.terminal ? {} : { coordinator: 'not running' }) } }
    })
    messages = run.catch(() => {})
    return run
  }

  const types = Object.keys((await store.workflow(hook.project))?.taskTypes ?? {})
  if (!types.length) return refuse(409, 'no_workflow', 'The project has no workflow')
  if (pay.type && !types.includes(pay.type)) return refuse(400, 'bad_input', `type: one of ${types.join(', ')}`)
  const why = setAsideWhy(pay)
  // Everything the service sent, its title too, reaches agents only inside the frame: the
  // task's own title is the webhook's name and the time, as an automation's.
  const description = framed([`Title: ${pay.title}`, '', pay.description, ...(pay.source ? ['', `Source: ${pay.source}`] : [])].join('\n'))
  if (!description) return tooLong()
  const capped = await overCap()
  if (capped) return capped
  // Not started automatically (the default): it waits for the user's Start, the check's why shown as a hint.
  const user = !hook.autoStart
  const mark = { id: hook.id, name: hook.name, ...(manualMergeOn(hook) ? { manualMerge: true as const } : {}), ...(why ? { setAside: why } : {}), ...(user ? { userStart: true as const } : {}) }
  // Its marks, its hold or wait in the task's first write: never startable without them.
  // Started automatically and not set aside: held for the engine's start (pmMechanic.ts startHeld), within the autopilot's limits and pace.
  const waits = why ? SET_ASIDE_WAIT(why) : user ? START_WAIT(hook.name) : undefined
  const task = await store.addTask({ project: hook.project, title: `${hook.name} · ${minuteStamp(now)}`, description, type: pay.type ?? types[0], addedBy: by }, {
    origin: 'webhook', hook: mark, ...(waits ? { state: 'waiting', waiting: waits } : { held: 'Waits for the engine to start it' }),
    log: [{ at: now, by, text: why ? `added, set aside: ${why}` : user ? 'added; waits for your Start' : 'added; the engine starts it' }],
  })
  await log(why ? `added ${task.id}, set aside: ${why}` : user ? `added ${task.id}, waits for your Start` : `added ${task.id}`, task.id)
  if (waits) await deps.notify?.(why ? `${task.id} set aside` : `${task.id} waits for your Start`, `${task.title}${why ? `: ${why}` : ''}`, hook.project).catch(() => {})
  return { status: 202, body: { ok: true, task: task.id, ...(why ? { setAside: why } : {}), ...(user ? { waits: 'start' } : {}) } }
}

// Resume at reset (WHR-750, task 2): the arms of plain conversations, kept in
// DATA_DIR/resume-at-reset.json (restart-safe, like held.json), and the tick
// that applies shared/resumeAtReset.ts's rules every 30 s (server/plugins/pm.ts).
// One arm per terminal; a new one replaces it. A 'resume' arm types its text
// once through the composer's path (coreSend, with its own delivery id): it is
// marked `sending` on disk before the send, so a restart that cut it never
// types it again ('unseen'), and a failed send is never retried.
import fs from 'node:fs'
import path from 'node:path'
import type { Pane, Quotas } from '../../shared/types'
import { accountOf, armRefusal, decide, endPush, restored, type CancelReason, type Identity, type ResumeArm, type ResumeMode } from '../../shared/resumeAtReset'
import { machineReadings } from '../../shared/usageLimit'
import { writeJsonAtomicSync } from './atomicWrite'
import { coreCall } from './core'
import { DATA_DIR, log } from './env'
import { HerdrError } from './herdr'
import { cachedQuotas } from './quotas'

export interface ResumeStore { load: () => unknown, save: (arms: ResumeArm[]) => void }
// How an arm ended: 'fired' (snooze: the limit lifted; resume: typed) or cancelled.
export type ResumeEnd = { arm: ResumeArm, outcome: 'fired' | CancelReason }

export function resumeFile(file: string): ResumeStore {
  let broken = false
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
        broken = (e as NodeJS.ErrnoException).code !== 'ENOENT'
        if (broken) console.error(`[resume-at-reset] ${file} is unreadable: arms not restored, the file is left as it is`)
        return null
      }
    },
    save(arms) {
      if (broken) return
      try { writeJsonAtomicSync(file, arms) } catch { /* only a restart's arms are lost */ }
    },
  }
}

export interface ResumeDeps {
  // Types the text into that pane (the composer's path); rejects when not typed.
  send: (p: Pane, text: string, id: string) => Promise<unknown>
  quotas: () => Quotas | null
  // The terminal's creation time and its program's process now (null: unread).
  identity: (p: Pane) => Promise<Identity | null>
  now?: () => number
  store?: ResumeStore
  // Each arm that ended (the server's: its push, pushEnd).
  ended?: (e: ResumeEnd) => void
}

const REFUSED: Record<string, string> = {
  'no-limit': 'This conversation shows no usage limit',
  'no-reset': 'The limit\'s reset time is unknown',
  'passed': 'The limit\'s reset time has passed',
  'automatic': 'Claude continues by itself at the reset',
  'busy': 'The agent is busy',
  'empty': 'Nothing to send',
  'unknown': 'This conversation could not be identified',
}

export function createResumeAtReset(deps: ResumeDeps) {
  const now = deps.now ?? Date.now
  const arms = new Map<string, ResumeArm>()
  const save = () => deps.store?.save([...arms.values()])
  const end = (arm: ResumeArm, outcome: ResumeEnd['outcome']) => {
    arms.delete(arm.terminal)
    log(`[resume-at-reset] ${arm.mode} on ${arm.terminal}: ${outcome}`)
    deps.ended?.({ arm, outcome })
  }
  const back = restored(deps.store?.load())
  for (const a of back.arms) arms.set(a.terminal, a)
  if (back.unseen.length) {
    for (const a of back.unseen) end({ ...a, sending: undefined }, 'unseen')
    save()
  }
  let ticking = false

  return {
    get: (terminal: string) => arms.get(terminal),
    async arm(p: Pane, mode: ResumeMode, text?: string): Promise<ResumeArm> {
      const id = await deps.identity(p).catch(() => null)
      const t = now()
      const refused = armRefusal(p, mode, text, t, id)
      if (refused || !p.coreAddress || !p.usageLimit) throw new HerdrError(`resume_${refused || 'no-limit'}`, REFUSED[refused || 'no-limit']!)
      if (arms.get(p.coreAddress)?.sending) throw new HerdrError('resume_sending', 'Already being sent')
      const l = p.usageLimit
      const a: ResumeArm = {
        terminal: p.coreAddress, mode, program: l.program, resetsAt: l.resetsAt!, armedAt: t,
        account: accountOf(deps.quotas(), l.program, p.machine ?? ''),
        ...(id?.born !== undefined ? { born: id.born } : {}), ...(id?.pid !== undefined ? { pid: id.pid } : {}),
        ...(mode === 'resume' ? { text } : {}),
      }
      arms.set(a.terminal, a)
      save()
      return a
    },
    // The person's Cancel, or their message or terminal input there ('wrote',
    // at once: saved before a restart could forget it). A send already started is not stopped.
    cancel(terminal: string, reason: 'user' | 'wrote' = 'user'): boolean {
      const a = arms.get(terminal)
      if (!a || a.sending) return false
      end(a, reason)
      save()
      return true
    },
    // With each state: the pane shows its arm.
    apply(panes: Pane[]) {
      for (const p of panes) {
        const a = p.coreAddress ? arms.get(p.coreAddress) : undefined
        if (a) p.resumeAt = { mode: a.mode, resetsAt: a.resetsAt, armedAt: a.armedAt, ...(a.text ? { text: a.text } : {}) }
      }
    },
    // Every 30 s: each arm waits, fires or is cancelled. One pass at a time.
    // herdr-core unreadable (`ok: false`, no panes at startup): nothing is decided.
    async tick(state: { ok?: boolean, panes: Pane[] }) {
      if (ticking || state.ok === false) return
      const panes = state.panes
      ticking = true
      try {
        const q = deps.quotas()
        for (const a of [...arms.values()]) {
          const pane = panes.find(p => p.coreAddress === a.terminal)
          const identity = pane ? await deps.identity(pane).catch(() => null) : null
          if (arms.get(a.terminal) !== a) continue // cancelled or replaced meanwhile
          const d = decide(a, {
            pane, identity, now: now(),
            account: pane ? accountOf(q, a.program, pane.machine ?? '') : null,
            readings: pane ? machineReadings(q, a.program, pane.machine ?? '') : [],
          })
          if (d.do === 'wait') continue
          if (d.do === 'cancel' || a.mode === 'snooze') { end(a, d.do === 'cancel' ? d.reason : 'fired'); save(); continue }
          a.sending = true
          save()
          const ok = await deps.send(pane!, a.text!, `w-r${a.armedAt.toString(36)}`).then(() => true, () => false)
          end(a, ok ? 'fired' : 'failed')
          save()
        }
      } finally { ticking = false }
    },
  }
}

// The push for an arm that ended (endPush), through the notification rules of
// its conversation; none while the person has it open.
async function pushEnd({ arm, outcome }: ResumeEnd) {
  const m = endPush(arm, outcome)
  if (!m) return
  const [{ getState }, { notificationAllowed }, { pushSend }] = await Promise.all([import('./state'), import('./notificationRules'), import('./push')])
  const state = getState(), p = state.panes.find(x => x.coreAddress === arm.terminal)
  if (!await notificationAllowed(m.event, state, p, { machine: p?.machine ?? '' })) return
  const where = (p?.title || '').replace(/^[^\p{L}\p{N}]+/u, '').trim()
  await pushSend({ title: m.title, body: where ? `${where}: ${m.body}` : m.body, tag: `resume-${arm.terminal}`, url: p ? `/#/a/${encodeURIComponent(p.id)}` : '/' })
}

// The server's one store, made on first use (a unit test makes its own).
let one: ReturnType<typeof createResumeAtReset> | null = null
export const resumeAtReset = () => one ??= createResumeAtReset({
  send: async (p, text, id) => {
    const [{ coreInputDeps, coreSend }, { heldMessages }, { userWroteTo }, { pmStore }] = await Promise.all([import('./coreInput'), import('./state'), import('./pmFinish'), import('./pmStore')])
    return coreSend(coreInputDeps(heldMessages), { pane_id: p.id, text, client_id: id, force: true }, { typed: () => userWroteTo(pmStore(), p.coreAddress) })
  },
  quotas: cachedQuotas,
  identity: async (p) => {
    if (!p.coreAddress) return null
    const d = await coreCall(process.env.HC_SOCKET || '', 'terminal.get', { terminal: p.coreAddress }, 3000) as { created_ms?: unknown, pid?: unknown, foreground?: { pid?: unknown } | null }
    const num = (v: unknown) => typeof v === 'number' ? v : undefined
    const born = num(d?.created_ms), pid = num(d?.foreground?.pid) ?? num(d?.pid)
    return { ...(born !== undefined ? { born } : {}), ...(pid !== undefined ? { pid } : {}) }
  },
  store: resumeFile(path.join(DATA_DIR, 'resume-at-reset.json')),
  ended: e => void pushEnd(e).catch(err => log(`[resume-at-reset] push: ${(err as Error).message}`)),
})

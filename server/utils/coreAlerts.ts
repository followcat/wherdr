import type { CoreEvent } from '../../shared/coreEvents'
import type { CoreTerminal } from '../../shared/coreInventory'
import { isBacklotDaemonTerminal } from '../../shared/backlotDaemon'

// Push alerts from herdr-core events, with herdr-app's rules: nothing for a sub-agent
// (a terminal with a parent), nothing before the first snapshot (the session only
// reports events after it, and a reconnect snapshot reports none), nothing while
// someone views that agent (the sender checks), one alert per request and per finished
// turn, and only if the state still holds after a short settle. A wait left for less than
// the settle is the same request (a flicker), unless core words another permission.
export type CoreAlertKind = 'needs-you' | 'finished'
export interface CoreAlertDeps {
  settleMs: number
  current: (address: string) => CoreTerminal | undefined
  // since: when the work that ended began (0: before wherdr saw it).
  send: (address: string, kind: CoreAlertKind, since: number) => void
}
const stateOf = (t?: CoreTerminal) => t?.status?.state
const isBacklotDaemon = (t: CoreTerminal) => isBacklotDaemonTerminal(t)
const waits = (state?: string) => state === 'blocked' || state === 'error'
const moved = (state?: string) => state === 'working' || state === 'idle' || state === 'done'
// Core names a permission ("approve Bash: npm test"); its other words may change for the same request.
const named = (msg?: string) => !!msg && /^approve /i.test(msg)
const another = (a?: string, b?: string) => named(a) && named(b) && a !== b

export function createCoreAlerts(deps: CoreAlertDeps) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const began = new Map<string, number>() // address → when it went to work
  const sent = new Set<string>() // the finished turns told
  const asked = new Map<string, { turn: number, msg?: string, left?: number }>() // address → the request told; left: when its wait ended
  const names = new Map<string, string>() // address → the permission core last named in the wait under way
  const holds = (kind: CoreAlertKind, t?: CoreTerminal) => kind === 'needs-you'
    ? waits(stateOf(t))
    : stateOf(t) === 'idle' || stateOf(t) === 'done'
  return {
    onEvent(event: CoreEvent, before: CoreTerminal | undefined, after: CoreTerminal | undefined) {
      if (event.type !== 'status' || !after || after.parent || isBacklotDaemon(after)) return
      const address = after.address
      const was = stateOf(before)
      const now = stateOf(after)
      const told = asked.get(address), msg = after.status?.msg
      if (moved(now)) names.delete(address)
      else if (waits(now) && named(msg)) {
        if (names.size > 2000) names.clear()
        names.set(address, msg!)
      }
      if (told && moved(now)) told.left ??= Date.now()
      else if (told && waits(now)) {
        // Over since the settle, or while wherdr was not told (a reconnect), or another permission named:
        // another request, whatever words core uses for it by the end of the settle.
        if ((told.left === undefined ? moved(was) : Date.now() - told.left >= deps.settleMs) || another(told.msg, msg)) asked.delete(address)
        else {
          told.left = undefined
          if (!named(told.msg)) told.msg = msg
        }
      }
      // Still waiting on the same request: an alert about to go still goes.
      if (waits(was) && waits(now) && !another(told?.msg, msg)) return
      const kind: CoreAlertKind | null = waits(now) ? 'needs-you'
        : (now === 'idle' || now === 'done') && was === 'working' ? 'finished' : null
      // Back to work before the settle: the same work goes on.
      if (now === 'working' && was !== 'working' && !(timers.has(address) && (was === 'idle' || was === 'done'))) {
        if (began.size > 2000) began.clear()
        began.set(address, Date.now())
      }
      const since = began.get(address) ?? 0
      clearTimeout(timers.get(address))
      timers.delete(address)
      if (!kind) return
      const timer = setTimeout(() => {
        timers.delete(address)
        const latest = deps.current(address)
        if (!latest || latest.parent || isBacklotDaemon(latest) || !holds(kind, latest)) return
        const turn = latest.turn ?? 0
        if (kind === 'needs-you') {
          if (asked.get(address)?.turn === turn) return
          if (asked.size > 2000) asked.clear()
          asked.set(address, { turn, msg: names.get(address) ?? latest.status?.msg })
        } else {
          const key = `${address}:${turn}`
          if (sent.has(key)) return
          if (sent.size > 2000) sent.clear()
          sent.add(key)
        }
        deps.send(address, kind, since)
      }, deps.settleMs)
      timer.unref?.()
      timers.set(address, timer)
    },
    // Its wait ended less than a settle ago: maybe a flicker, its request not over yet.
    justLeft(address: string) {
      const left = asked.get(address)?.left
      return left !== undefined && Date.now() - left < deps.settleMs
    },
    stop() { for (const t of timers.values()) clearTimeout(t); timers.clear(); began.clear(); names.clear() },
  }
}

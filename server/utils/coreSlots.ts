// herdr-core refuses a `machine.exec` while 16 already run on the machine's core,
// and a command holds its slot until it ends, even once its caller gave up.
// wherdr's background reads (coreShell, the process tables) take at most
// BACKGROUND_EXECS of them per machine: pm actions, the user's actions and
// agents' own `hc exec` keep the rest.
import { CoreError } from './core'

export const BACKGROUND_EXECS = 8

const lanes = new Map<string, { busy: number, queue: (() => void)[] }>()

// Runs `fn` in one of the machine's background slots (`on` empty: this core's own
// machine), waiting its turn. A read still waiting after `waitMs` is skipped.
export async function inBackgroundSlot<T>(on: string | null | undefined, waitMs: number, fn: () => Promise<T>): Promise<T> {
  const key = on || ''
  const lane = lanes.get(key) ?? { busy: 0, queue: [] }
  lanes.set(key, lane)
  if (lane.busy < BACKGROUND_EXECS) lane.busy++
  else {
    await new Promise<void>((resolve, reject) => {
      const take = () => { clearTimeout(timer); resolve() }
      const timer = setTimeout(() => {
        lane.queue.splice(lane.queue.indexOf(take), 1)
        reject(new CoreError('busy', 'too many background reads on this machine'))
      }, waitMs)
      lane.queue.push(take)
    })
  }
  try { return await fn() }
  finally {
    // The slot goes straight to the next in line.
    const next = lane.queue.shift()
    if (next) next()
    else lane.busy--
  }
}

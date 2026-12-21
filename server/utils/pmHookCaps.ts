// The webhooks' counters, in DATA_DIR/projects/hook-calls.json (owner-only), so a
// restart resets none: accepted calls today (local day) per hook and per project,
// and wrong tokens this minute per client address. One change at a time.
import path from 'node:path'
import { readJsonOrMissing, writeJsonAtomic } from './atomicWrite'
import { DATA_DIR } from './env'

interface CapsFile { day: string, hooks: Record<string, number>, projects: Record<string, number>, minute: number, bad: Record<string, number> }
const dayOf = (now: number) => { const d = new Date(now); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` }
// Addresses kept per minute: past this many, any new one is refused too (a spread flood).
const BAD_ADDRESSES = 1000

export function createHookCaps(file = path.join(DATA_DIR, 'projects', 'hook-calls.json')) {
  let queue: Promise<unknown> = Promise.resolve()
  const change = <T>(now: number, fn: (f: CapsFile) => T | undefined): Promise<T | undefined> => {
    const run = queue.then(async () => {
      const f = await readJsonOrMissing(file) as Partial<CapsFile> | undefined, day = dayOf(now), minute = Math.floor(now / 60_000)
      const cur: CapsFile = {
        day, minute,
        hooks: f?.day === day ? f.hooks ?? {} : {}, projects: f?.day === day ? f.projects ?? {} : {},
        bad: f?.minute === minute ? f.bad ?? {} : {},
      }
      const out = fn(cur)
      // undefined: nothing counted, nothing written (a refused call costs no write).
      if (out !== undefined) await writeJsonAtomic(file, cur, { dirMode: 0o700 })
      return out
    })
    queue = run.catch(() => {})
    return run
  }
  return {
    // One accepted call counted, or which cap it is over (nothing counted then).
    take: async (hook: string, project: string, perDay: number, projectPerDay: number, now = Date.now()): Promise<'hook' | 'project' | null> =>
      (await change(now, (f) => {
        if ((f.hooks[hook] ?? 0) >= perDay) return 'hook' as const
        if ((f.projects[project] ?? 0) >= projectPerDay) return 'project' as const
        f.hooks[hook] = (f.hooks[hook] ?? 0) + 1
        f.projects[project] = (f.projects[project] ?? 0) + 1
        return null
      })) ?? null,
    // A wrong token from this address: true when it is over the minute's limit (then not counted).
    bad: async (address: string, perMinute: number, now = Date.now()) =>
      (await change(now, (f) => {
        const n = f.bad[address] ?? 0
        if (n >= perMinute || (!n && Object.keys(f.bad).length >= BAD_ADDRESSES)) return undefined
        f.bad[address] = n + 1
        return false
      })) ?? true,
  }
}
export type HookCaps = ReturnType<typeof createHookCaps>

let caps: HookCaps | undefined
export const hookCaps = () => (caps ??= createHookCaps())

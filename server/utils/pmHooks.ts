// Projects' inbound webhooks (shared/pm/hooks.ts), in DATA_DIR/projects/hooks.json
// (owner-only). A hook's token is `whk_<id>_<secret>`: only the SHA-256 of the
// whole token is stored, so a stolen file reveals none, and `byToken` compares
// hashes in constant time. Created, listed, switched and revoked by the user only.
// Each hook keeps its project's identity (its `addedAt`): a project removed and
// another added later with the same key never sees, nor opens, the old hooks.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { HOOK_KINDS, HOOK_PER_DAY, HOOK_PER_DAY_MAX, HOOKS_PER_PROJECT_MAX, hookName, type Hook, type HookKind } from '../../shared/pm/hooks'
import { readJsonOrMissing, writeJsonAtomic } from './atomicWrite'
import { DATA_DIR } from './env'
import { HerdrError } from './herdr'
import { pmStore } from './pmStore'

interface Stored extends Hook { hash: string, projectAt?: number }
interface HooksFile { v: 1, hooks: Stored[] }

const TOKEN_RE = /^whk_([0-9a-f]{12})_[A-Za-z0-9_-]{43}$/
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const pub = ({ hash: _hash, projectAt: _at, ...h }: Stored): Hook => h
// A project's identity (its addedAt), or undefined when it is gone.
type Identity = (project: string) => Promise<number | undefined>
const currentIdentity: Identity = async key => (await pmStore().project(key))?.addedAt

export function createHookStore(file = path.join(DATA_DIR, 'projects', 'hooks.json'), identity: Identity = currentIdentity) {
  let queue: Promise<unknown> = Promise.resolve()
  const read = async (): Promise<HooksFile> => {
    const f = await readJsonOrMissing(file) as HooksFile | undefined
    return { v: 1, hooks: Array.isArray(f?.hooks) ? f.hooks : [] }
  }
  // One change at a time, read and written back whole.
  const change = <T>(fn: (f: HooksFile) => T): Promise<T> => {
    const run = queue.then(async () => {
      const f = await read()
      const out = fn(f)
      await writeJsonAtomic(file, f, { dirMode: 0o700 })
      return out
    })
    queue = run.catch(() => {})
    return run
  }
  const find = (f: HooksFile, project: string, id: string) => {
    const h = f.hooks.find(x => x.project === project && x.id === id)
    if (!h) throw new HerdrError('not_found', 'Unknown webhook')
    return h
  }

  // The hook belongs to the project now under its key, not to an earlier one.
  const live = (h: Stored, at: number | undefined) => at !== undefined && h.projectAt === at

  return {
    list: async (project: string): Promise<Hook[]> => {
      const at = await identity(project)
      return (await read()).hooks.filter(h => h.project === project && live(h, at)).map(pub)
    },
    // The new hook and its token, returned this once.
    create: async (project: string, o: { name: unknown, kind: unknown }) => {
      const projectAt = await identity(project)
      if (projectAt === undefined) throw new HerdrError('not_found', 'Unknown project')
      return change((f) => {
        const n = hookName(o.name)
        if ('error' in n) throw new HerdrError('bad_input', n.error)
        if (!HOOK_KINDS.includes(o.kind as HookKind)) throw new HerdrError('bad_input', `kind: ${HOOK_KINDS.join(' or ')}`)
        // An earlier project's leftovers under this key go now.
        f.hooks = f.hooks.filter(h => h.project !== project || h.projectAt === projectAt)
        const mine = f.hooks.filter(h => h.project === project)
        if (mine.length >= HOOKS_PER_PROJECT_MAX) throw new HerdrError('bad_input', `At most ${HOOKS_PER_PROJECT_MAX} webhooks per project`)
        if (mine.some(h => h.name.toLowerCase() === n.name.toLowerCase())) throw new HerdrError('bad_input', 'name: already used in this project')
        const id = randomBytes(6).toString('hex')
        const token = `whk_${id}_${randomBytes(32).toString('base64url')}`
        const hook: Stored = { id, project, name: n.name, kind: o.kind as HookKind, createdAt: Date.now(), hash: sha(token), projectAt }
        f.hooks.push(hook)
        return { hook: pub(hook), token }
      })
    },
    // The project was removed: its hooks go with it.
    removeProject: (project: string) => change((f) => {
      f.hooks = f.hooks.filter(h => h.project !== project)
    }),
    revoke: (project: string, id: string) => change((f) => {
      find(f, project, id)
      f.hooks = f.hooks.filter(h => !(h.project === project && h.id === id))
    }),
    // Manual merge approval: on is the default; off only by the user's choice.
    setManualMerge: (project: string, id: string, on: boolean) => change((f) => {
      const h = find(f, project, id)
      if (on) delete h.manualMerge
      else h.manualMerge = false
      return pub(h)
    }),
    // Its daily cap (1-HOOK_PER_DAY_MAX; its kind's default is kept as missing).
    setPerDay: (project: string, id: string, n: unknown) => change((f) => {
      if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > HOOK_PER_DAY_MAX) throw new HerdrError('bad_input', `perDay: a whole number, 1-${HOOK_PER_DAY_MAX}`)
      const h = find(f, project, id)
      if (n === HOOK_PER_DAY[h.kind]) delete h.perDay
      else h.perDay = n as number
      return pub(h)
    }),
    // Task kind: its tasks start without the user's Start. Off is the default.
    setAutoStart: (project: string, id: string, on: boolean) => change((f) => {
      const h = find(f, project, id)
      if (h.kind !== 'task') throw new HerdrError('bad_input', 'autoStart: task webhooks only')
      if (on) h.autoStart = true
      else delete h.autoStart
      return pub(h)
    }),
    // The hook a bearer token opens, if any (the inbound endpoint then checks its project and kind).
    byToken: async (token: string): Promise<Hook | null> => {
      const m = TOKEN_RE.exec(token)
      if (!m) return null
      const h = (await read()).hooks.find(x => x.id === m[1])
      if (!h || !/^[0-9a-f]{64}$/.test(h.hash)) return null
      if (!timingSafeEqual(Buffer.from(h.hash, 'hex'), Buffer.from(sha(token), 'hex'))) return null
      return live(h, await identity(h.project)) ? pub(h) : null
    },
  }
}

let store: ReturnType<typeof createHookStore> | undefined
export const hookStore = () => (store ??= createHookStore())

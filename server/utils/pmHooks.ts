// Projects' inbound webhooks (shared/pm/hooks.ts), in DATA_DIR/projects/hooks.json
// (owner-only). A hook's token is `whk_<id>_<secret>`: only the SHA-256 of the
// whole token is stored, so a stolen file reveals none, and `byToken` compares
// hashes in constant time. Created, listed, switched and revoked by the user only.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { HOOK_KINDS, HOOKS_PER_PROJECT_MAX, hookName, type Hook, type HookKind } from '../../shared/pm/hooks'
import { readJsonOrMissing, writeJsonAtomic } from './atomicWrite'
import { DATA_DIR } from './env'
import { HerdrError } from './herdr'

interface Stored extends Hook { hash: string }
interface HooksFile { v: 1, hooks: Stored[] }

const TOKEN_RE = /^whk_([0-9a-f]{12})_[A-Za-z0-9_-]{43}$/
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const pub = ({ hash: _hash, ...h }: Stored): Hook => h

export function createHookStore(file = path.join(DATA_DIR, 'projects', 'hooks.json')) {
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

  return {
    list: async (project: string): Promise<Hook[]> => (await read()).hooks.filter(h => h.project === project).map(pub),
    // The new hook and its token, returned this once.
    create: (project: string, o: { name: unknown, kind: unknown }) => change((f) => {
      const n = hookName(o.name)
      if ('error' in n) throw new HerdrError('bad_input', n.error)
      if (!HOOK_KINDS.includes(o.kind as HookKind)) throw new HerdrError('bad_input', `kind: ${HOOK_KINDS.join(' or ')}`)
      const mine = f.hooks.filter(h => h.project === project)
      if (mine.length >= HOOKS_PER_PROJECT_MAX) throw new HerdrError('bad_input', `At most ${HOOKS_PER_PROJECT_MAX} webhooks per project`)
      if (mine.some(h => h.name.toLowerCase() === n.name.toLowerCase())) throw new HerdrError('bad_input', 'name: already used in this project')
      const id = randomBytes(6).toString('hex')
      const token = `whk_${id}_${randomBytes(32).toString('base64url')}`
      const hook: Stored = { id, project, name: n.name, kind: o.kind as HookKind, createdAt: Date.now(), hash: sha(token) }
      f.hooks.push(hook)
      return { hook: pub(hook), token }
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
    // The hook a bearer token opens, if any (the inbound endpoint then checks its project and kind).
    byToken: async (token: string): Promise<Hook | null> => {
      const m = TOKEN_RE.exec(token)
      if (!m) return null
      const h = (await read()).hooks.find(x => x.id === m[1])
      if (!h || !/^[0-9a-f]{64}$/.test(h.hash)) return null
      return timingSafeEqual(Buffer.from(h.hash, 'hex'), Buffer.from(sha(token), 'hex')) ? pub(h) : null
    },
  }
}

let store: ReturnType<typeof createHookStore> | undefined
export const hookStore = () => (store ??= createHookStore())

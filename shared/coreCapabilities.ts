// What a herdr-core accepts, read from its own `hello` and `rpc.discover`, never
// guessed from its version number.

interface Param { name?: unknown, description?: unknown }
interface Discover { methods?: { name?: unknown, params?: Param[] }[] }

export interface CoreCapabilities {
  // `hc machine add user@host:2222` (core 0.1.17+).
  hostPort: boolean
  // A kept terminal comes back running the command its program reported with
  // OSC 7577 (the Program Resume Protocol, core after 0.1.22).
  programResume: boolean
  // terminal.run's `size`: a new terminal starts at the viewer's grid instead of the
  // headless 200×120 (core 0.1.18+).
  runSize: boolean
}

// An SSH target that ends with a port: `user@host:2222`, `[::1]:22`.
export const hasPort = (target: string) => /:\d{1,5}$/.test(target.trim())

// hc has no hello feature for ports: the contract is machine.add's `target`, whose
// description lists a `user@host:port` example from the version that accepts one.
function documentsPort(discover: Discover | null | undefined) {
  const add = discover?.methods?.find(m => m?.name === 'machine.add')
  const target = add?.params?.find(p => p?.name === 'target')
  return typeof target?.description === 'string' && /`[^`\s]*@[^`\s]+:\d{1,5}`/.test(target.description)
}

// No hello feature either: terminal.run's `keep` says it resumes with OSC 7577
// from the version that does (a shell only, before).
function documentsResume(discover: Discover | null | undefined) {
  const run = discover?.methods?.find(m => m?.name === 'terminal.run')
  const keep = run?.params?.find(p => p?.name === 'keep')
  return typeof keep?.description === 'string' && /\bOSC 7577\b/.test(keep.description)
}

// A param that exists only from the version that accepts it.
const runTakes = (discover: Discover | null | undefined, name: string) =>
  Boolean(discover?.methods?.find(m => m?.name === 'terminal.run')?.params?.some(p => p?.name === name))

export function coreCapabilities(discover: Discover | null | undefined): CoreCapabilities {
  return { hostPort: documentsPort(discover), programResume: documentsResume(discover), runSize: runTakes(discover, 'size') }
}

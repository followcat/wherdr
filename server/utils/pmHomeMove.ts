// Make Home: a project's Home (its own machine, where its coordinator runs)
// moves to another of its machines. The coordinator's folder (memory.md, notes,
// what it keeps) is copied there, its role files written anew; the project's
// machine and folder become that machine and its clone, the old Home an
// ordinary allowed machine; a running coordinator starts there on the same
// agent (a new session) and the old one stops. All or nothing: a failed copy
// changes nothing, a failed start puts the old Home back.
import { HerdrError } from './herdr'
import { homeOf, machineOn } from './coreCreate'
import { exec } from './pmLaunch'
import { pmDir } from './pmHome'
import { lastReadiness } from './pmReady'
import { startCoordinator, writeRoleFiles, type CoordinatorUrls } from './pmCoordinator'
import { homeRefusal } from '../../shared/pm/homeMove'

type Deps = Parameters<typeof startCoordinator>[0]

// tar into a file first: a pipe would give base64's status, hiding a failed read.
export const PACK = '[ -d "$1" ] || exit 0; t=$(mktemp) || exit 1; tar -C "$1" -czf "$t" . || { rm -f "$t"; exit 2; }; base64 < "$t"; c=$?; rm -f "$t"; exit $c'
const UNPACK = 'mkdir -p "$1" && base64 -d | tar -C "$1" -xzf -'

const folderOn = async (deps: Deps, on: string | undefined, key: string) => {
  const home = await homeOf(deps, on)
  if (!home) throw new HerdrError('core', 'Home folder not found on the machine')
  return `${home}/${pmDir()}/coordinators/${key}`
}

// Why the machine cannot be the project's Home now ('' it can).
export async function homeMoveRefusal(deps: Deps, key: unknown, machine: string) {
  const p = await deps.store.project(key)
  if (!p) throw new HerdrError('not_found', 'Unknown project')
  return { p, refused: homeRefusal(p, machine, deps.machines().find(m => m.key === machine), lastReadiness(p.key, machine)) }
}

export async function moveHome(deps: Deps, key: unknown, machine: string, urls: CoordinatorUrls, by: string) {
  const { p, refused } = await homeMoveRefusal(deps, key, machine)
  if (refused) throw new HerdrError('refused', `${machineOn(deps, machine).m.label} cannot be the Home: ${refused}`)
  const old = p.machine
  const from = machineOn(deps, old), to = machineOn(deps, machine)
  const fail = (what: string, e: unknown) => new HerdrError('core', `${what}: ${(e as Error).message ?? e}. ${p.key} keeps its Home on ${from.m.label}`)
  try {
    const pack = await exec(deps, from.on, PACK, [await folderOn(deps, from.on, p.key)], undefined, 60)
    if (pack.code !== 0) throw new Error(pack.err || 'could not read it')
    // None yet (never started): nothing to copy.
    const unpack = !pack.out ? { code: 0, err: '' } : await exec(deps, to.on, UNPACK, [await folderOn(deps, to.on, p.key)], pack.out, 60)
    if (unpack.code !== 0) throw new Error(unpack.err || 'could not write it')
  } catch (e) { throw fail('The coordinator\'s folder was not copied', e) }
  await deps.store.setHome(p.key, machine)
  const rec = await deps.store.coordinator(p.key)
  const running = !!rec?.terminal && deps.panes().some(x => x.coreAddress === rec.terminal && !x.lostToRestart)
  try {
    // Running: a new session on the new Home, the same agent (the old one stops once it is up); else its role files only.
    if (running) await startCoordinator(deps, p.key, rec!.ran ?? {}, urls)
    else await writeRoleFiles(deps, p.key)
  } catch (e) {
    // The start issued a new token and dropped the old session from the record: both come back.
    await deps.store.setHome(p.key, old)
    if (rec) await deps.store.saveCoordinator(rec)
    throw fail(running ? 'The coordinator did not start there' : 'Its role files were not written there', e)
  }
  await deps.store.logProject(p.key, { by, text: `Home moved from ${from.m.label} to ${to.m.label}${running ? ': its coordinator started there' : ''}` })
  return { project: p.key, home: to.m.label, was: from.m.label, started: running }
}

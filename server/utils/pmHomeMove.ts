// Make Home: a project's Home (its own machine, where its coordinator runs)
// moves to another of its machines. A running coordinator is paused first, so
// that nothing it writes after the copy is lost; the coordinator's folder
// (memory.md, notes, what it keeps) is then copied there, its role files written
// anew; the project's machine and folder become that machine and its clone, the
// old Home an ordinary allowed machine; a running coordinator starts there on the
// same agent (a new session) and the paused one ends. All or nothing: a failed
// copy changes nothing, a failed start puts the old Home back; either way the
// paused coordinator goes on. One move at a time per project, and not during a
// coordinator start (coordinatorLock).
import { HerdrError } from './herdr'
import { homeOf, machineOn } from './coreCreate'
import { exec } from './pmLaunch'
import { pmDir } from './pmHome'
import { lastReadiness } from './pmReady'
import { coordinatorLock, startCoordinatorHeld, writeRoleFiles, type CoordinatorUrls } from './pmCoordinator'
import { terminalProcs } from './pmProcs'
import { homeRefusal } from '../../shared/pm/homeMove'

type Deps = Parameters<typeof startCoordinatorHeld>[0]

// tar into a file first: a pipe would give base64's status, hiding a failed read.
export const PACK = '[ -d "$1" ] || exit 0; t=$(mktemp) || exit 1; tar -C "$1" -czf "$t" . || { rm -f "$t"; exit 2; }; base64 < "$t"; c=$?; rm -f "$t"; exit $c'
// Extract beside the target, then swap it in: the old folder is replaced, not merged
// into (a file deleted on the other machine stays deleted), and kept until the swap
// succeeded (a failed extract or move leaves it as it was). Both sibling names are
// this shell's own and must be free: a leftover that cannot be removed stops it.
export const UNPACK = 'd="$1.new.$$"; b="$1.old.$$"; rm -rf "$d" "$b"; [ ! -e "$d" ] && [ ! -e "$b" ] || exit 1; '
  + '{ mkdir -p "$d" && base64 -d | tar -C "$d" -xzf -; } || { c=$?; rm -rf "$d"; exit $c; }; '
  + 'if [ -e "$1" ]; then mv "$1" "$b" || { rm -rf "$d"; exit 1; }; fi; '
  + 'mv "$d" "$1" || { [ ! -e "$b" ] || mv "$b" "$1"; rm -rf "$d"; exit 1; }; rm -rf "$b"; exit 0'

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

// Signals a terminal's processes: STOP pauses them (a write already begun ends
// first), CONT resumes them, KILL ends them, stopped or not. STOP fails when none was paused.
export const SIGNAL = 's=$1; shift; c=1; for p; do kill -"$s" "$p" 2>/dev/null && c=0; done; [ "$s" = STOP ] || exit 0; exit $c'

// The running coordinator paused: resume() or end() it. Throws when it could not be paused.
async function pause(deps: Deps, terminal: string) {
  const { on, pids } = await terminalProcs(deps, terminal)
  const send = (sig: string) => exec(deps, on, SIGNAL, [sig, ...pids.map(String)], undefined, 15)
  const cont = () => send('CONT').catch(() => {})
  if (!pids.length) throw new Error('its coordinator\'s processes could not be read to pause it')
  const r = await send('STOP').catch(e => ({ code: 1, err: (e as Error).message }))
  if (r.code !== 0) { await cont(); throw new Error(`its coordinator could not be paused${r.err ? ` (${r.err})` : ''}`) }
  return { resume: cont, end: () => send('KILL').catch(() => {}) }
}

export function moveHome(deps: Deps, key: unknown, machine: string, urls: CoordinatorUrls, by: string) {
  return coordinatorLock(String(key), () => moveHomeHeld(deps, key, machine, urls, by))
}

// Read and checked again once the project's lock is held: the move before may have changed them.
async function moveHomeHeld(deps: Deps, key: unknown, machine: string, urls: CoordinatorUrls, by: string) {
  const { p, refused } = await homeMoveRefusal(deps, key, machine)
  if (refused) throw new HerdrError('refused', `${machineOn(deps, machine).m.label} cannot be the Home: ${refused}`)
  const old = p.machine
  const from = machineOn(deps, old), to = machineOn(deps, machine)
  const fail = (what: string, e: unknown) => new HerdrError('core', `${what}: ${(e as Error).message ?? e}. ${p.key} keeps its Home on ${from.m.label}`)
  const rec = await deps.store.coordinator(p.key)
  const running = !!rec?.terminal && deps.panes().some(x => x.coreAddress === rec.terminal && !x.lostToRestart)
  let paused: Awaited<ReturnType<typeof pause>> | undefined
  try {
    // Paused before the copy: what it wrote until then is in it, nothing after.
    if (running) paused = await pause(deps, rec!.terminal!)
    const pack = await exec(deps, from.on, PACK, [await folderOn(deps, from.on, p.key)], undefined, 60)
    if (pack.code !== 0) throw new Error(pack.err || 'could not read it')
    // None yet (never started): nothing to copy.
    const unpack = !pack.out ? { code: 0, err: '' } : await exec(deps, to.on, UNPACK, [await folderOn(deps, to.on, p.key)], pack.out, 60)
    if (unpack.code !== 0) throw new Error(unpack.err || 'could not write it')
  } catch (e) {
    await paused?.resume()
    throw fail('The coordinator\'s folder was not copied', e)
  }
  await deps.store.setHome(p.key, machine)
  try {
    // Running: a new session on the new Home, the same agent; else its role files only.
    if (running) await startCoordinatorHeld(deps, p.key, rec!.ran ?? {}, urls)
    else await writeRoleFiles(deps, p.key)
  } catch (e) {
    // What this move changed comes back: the Home (unless something else moved it since),
    // the record (the start issued a new token and dropped the old session), the old session.
    if ((await deps.store.project(p.key))?.machine === machine) await deps.store.setHome(p.key, old)
    if (rec) await deps.store.restoreCoordinator(rec)
    await paused?.resume()
    throw fail(running ? 'The coordinator did not start there' : 'Its role files were not written there', e)
  }
  // The new session is up: the paused one ends without running again.
  await paused?.end()
  await deps.store.logProject(p.key, { by, text: `Home moved from ${from.m.label} to ${to.m.label}${running ? ': its coordinator started there' : ''}` })
  return { project: p.key, home: to.m.label, was: from.m.label, started: running }
}

// A new task worktree's setup (the workflow's `worktree` block), before its
// worker's first start: ignored files copied from the project's clone, big
// rebuildable folders (node_modules) taken from the project's install cache
// for the worktree's lockfile, else from the clone while the lockfile is the
// same in both, else the project's setup command. Its result goes to
// the task's log and to the worker's instructions, so it does not reinstall.
//
// A shared folder is a copy, never a link or hard links: a task that writes
// into it (npm ci, a patch, a tool's cache) leaves the clone's alone. On a
// copy-on-write file system (APFS, btrfs, XFS) the copy shares the blocks;
// elsewhere it is a plain copy, still much lighter than npm ci (no network, no
// resolver, a few MB of memory instead of about 1 GB).
import { SETUP_TIMEOUT, durationSecs, type Template, type WorktreeSetup } from '../../shared/pm/workflow'
import type { InstallOutcome } from '../../shared/pm/sharedInstall'
import { PATH_SETUP, type CoreAdminDeps } from './coreCreate'
import { exec } from './pmLaunch'

// Arguments: clone, worktree, lockfile, the files to copy and the folders to
// share (each list one path per line), then the install cache (INSTALL_CACHE).
// Prints one line per path,
// `copy ok|kept|tracked|missing|nested|failed <path>` (nested: in or holding
// another git repository, such as a workspace member under its root's own) and `share ok|kept <path>` or
// (`cached <path>` first when taken from the install cache), or
// `share no <path> nolock|differs|absent|nested|stale|failed` (differs: first a
// `clone <behind> <branch>` line, the clone's branch and its commits behind the
// worktree's start, - unknown; stale: the clone's folder was not installed for
// its lockfile, see installed below), then `need` when the
// setup command is due: a folder was not shared, or none is listed, and the
// command has not succeeded in this worktree yet (a marker in its git folder).
// A hash of the lockfile a folder was installed for, written in it by wherdr's own installs.
export const LOCK_MARK = '.wherdr-lock-sha256'
// The project's install cache on a machine: <home>/<pm>/deps/<project>/<sha256 of
// a lockfile>/, holding that lockfile, its manifests and the shared folders
// installed for it, ready once CACHE_READY is there. Tried before the clone, it
// never depends on the clone's branch or install; the last CACHE_KEEP used stay.
export const installCache = (home: string, pm: string, project: string) => `${home}/${pm}/deps/${project}`
export const CACHE_READY = '.wherdr-ready'
export const CACHE_KEEP = 3
// npm's hidden lockfile (node_modules/.package-lock.json) against the lockfile,
// by content: every installed package as locked, and every locked one installed
// (optional ones may be left out, such as another platform's). Exit 0 when so.
const LOCK_CMP = 'const f=require("fs"),[a,b]=process.argv.slice(1).map(p=>JSON.parse(f.readFileSync(p,"utf8")).packages||{}),'
  + 's=(x,y)=>["version","resolved","integrity","link"].every(k=>x[k]===y[k]);'
  + 'process.exit(Object.keys(b).every(k=>a[k]&&s(a[k],b[k]))&&Object.keys(a).every(k=>!k.includes("node_modules/")||b[k]||a[k].optional||a[k].devOptional)?0:1)'

const SHA = 'sha() { { sha256sum "$1" || shasum -a 256 "$1"; } 2>/dev/null | cut -c1-64; }'

export const SETUP_SCRIPT = `${PATH_SETUP}
repo=$1 dir=$2 lock=$3 copy=$4 share=$5 cache=$6
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
top=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null)
need= said=; [ -n "$share" ] || need=1
# In or holding another git repository than the clone's (a workspace member under its root's own).
nested() { [ -d "$1" ] && in=$1 || in=$(dirname "$1")
  [ "$(git -C "$in" rev-parse --show-toplevel 2>/dev/null)" != "$top" ] || { [ -d "$1" ] && [ -n "$(find "$1" -mindepth 1 -name .git -print -quit 2>/dev/null)" ]; }; }
${SHA}
# The clone's folder installed for the clone's lockfile, by content: the hash wherdr
# recorded, else npm's hidden lockfile; by date only when neither is there (pnpm, yarn).
installed() { if [ -f "$1/${LOCK_MARK}" ]; then [ "$(cat "$1/${LOCK_MARK}")" = "$(sha "$repo/$lock")" ]
  elif [ -f "$1/.package-lock.json" ] && type node >/dev/null 2>&1; then node -e '${LOCK_CMP}' "$repo/$lock" "$1/.package-lock.json" 2>/dev/null
  else m=$1; [ -f "$1/.package-lock.json" ] && m=$1/.package-lock.json; [ ! "$repo/$lock" -nt "$m" ]; fi; }
# The cache entry for the worktree's lockfile, when ready (the same lockfile, by content); marked used.
hit=; if [ -n "$cache" ] && [ -f "$dir/$lock" ]; then e=$cache/$(sha "$dir/$lock")
  [ -f "$e/${CACHE_READY}" ] && cmp -s "$e/$lock" "$dir/$lock" && touch "$e/${CACHE_READY}" && hit=$e; fi
# A copy of $1 to the worktree's $f, copy-on-write where the disk allows it; fails (why set) when no copy worked.
share() { why=failed tmp=$dir/$f.wherdr-partial
  for how in "-a --reflink=auto" "-cRp" "-Rp"; do
    rm -rf "$tmp"; unset IFS; cp $how "$1" "$tmp" 2>/dev/null && mv "$tmp" "$dir/$f" && { why=; break; }
  done
  IFS='
'; rm -rf "$tmp"; [ -z "$why" ]; }
IFS='
'
for f in $copy; do
  src=$repo/$f
  if git -C "$dir" ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then echo "copy tracked $f"
  elif [ -e "$dir/$f" ]; then echo "copy kept $f"
  elif [ ! -e "$src" ]; then echo "copy missing $f"
  elif nested "$src"; then echo "copy nested $f"
  elif mkdir -p "$(dirname "$dir/$f")" && cp -Rp "$repo/$f" "$dir/$f"; then echo "copy ok $f"
  else echo "copy failed $f"; fi
done
for f in $share; do
  src=$repo/$f
  if [ -e "$dir/$f" ]; then echo "share kept $f"; continue; fi
  if [ ! -f "$dir/$lock" ]; then why=nolock
  elif [ -n "$hit" ] && [ -e "$hit/$f" ] && share "$hit/$f"; then echo "cached $f"
  elif ! cmp -s "$repo/$lock" "$dir/$lock"; then why=differs
    # Once: the clone's branch and its commits behind the worktree's start (read only).
    [ -n "$said" ] || { said=1; echo "clone $(git -C "$repo" rev-list --count "HEAD..$(git -C "$dir" rev-parse HEAD)" 2>/dev/null || echo -) $(git -C "$repo" rev-parse --abbrev-ref HEAD 2>/dev/null)"; }
  elif [ ! -e "$src" ]; then why=absent
  elif nested "$src"; then why=nested
  elif ! installed "$src"; then why=stale
  else share "$src"
  fi
  if [ -z "$why" ]; then echo "share ok $f"; else echo "share no $f $why"; need=1; fi
done
# Only the last ${CACHE_KEEP} cache entries used stay (one being built has no mark yet).
[ -n "$cache" ] && for m in $(ls -t "$cache"/*/${CACHE_READY} 2>/dev/null | tail -n +${CACHE_KEEP + 1}); do rm -rf "\${m%/${CACHE_READY}}"; done
[ -f "$g/wherdr-setup.failed" ] && need=1
[ -f "$g/wherdr-setup" ] && [ ! -f "$g/wherdr-setup.failed" ] && need=
[ -n "$need" ] && echo need
exit 0`

// The setup command, in the worktree: once it succeeds, each shared folder it
// left gets the hash of the lockfile it installed for (LOCK_MARK). Prints `run <code> <seconds>`, then its
// last output lines (`out <line>`) when it fails. Its output stays in the git
// folder (wherdr-setup.log), read back when it runs past its time. PATH_SETUP:
// node and the rest from Homebrew or nvm, as a login shell would find them.
export const RUN_SCRIPT = `${PATH_SETUP}
dir=$1 cmd=$2 lock=$3 share=$4
${SHA}
g=$(git -C "$dir" rev-parse --absolute-git-dir) || exit 1
: > "$g/wherdr-setup.failed"; start=$(date +%s)
(cd "$dir" && sh -c "$cmd") > "$g/wherdr-setup.log" 2>&1 </dev/null; code=$?
echo "run $code $(( $(date +%s) - start ))"
if [ "$code" = 0 ]; then rm -f "$g/wherdr-setup.failed"; : > "$g/wherdr-setup"
  h=$(sha "$dir/$lock"); IFS='
'; for f in $share; do [ -n "$h" ] && [ -d "$dir/$f" ] && echo "$h" > "$dir/$f/${LOCK_MARK}"; done
else tail -n 20 "$g/wherdr-setup.log" | sed 's/^/out /'; fi`
// The install cache's entry for the worktree's lockfile, built once: only for
// the base's own lockfile (the task has not changed it), from the base's
// manifests and lockfile alone (every package.json, for workspaces; never its
// sources, never the clone's checkout), with the project's setup command, under
// a lock so tasks started together wait for one install (up to the time limit,
// after which a lock is a dead one's). Ready only once complete (renamed into
// place); a failure leaves no entry, and a mark that skips that lockfile for a day.
// Prints `build ok <secs>`, `build ready` (built by another), `build skip`,
// `build busy` (waited past the time limit) or `build failed <code|-|late> <secs>`
// with the command's last output lines (`out <line>`).
// (late: its install ran past the time limit, then was ended).
export const BUILD_SCRIPT = `${PATH_SETUP}
dir=$1 cmd=$2 lock=$3 share=$4 cache=$5 base=$6 secs=$7
${SHA}
ref=origin/$base; git -C "$dir" rev-parse -q --verify "$ref^{commit}" >/dev/null || ref=$base
h=$(sha "$dir/$lock"); e=$cache/$h lk=$cache/$h.lock tmp=$cache/$h.wherdr-partial
git -C "$dir" show "$ref:$lock" 2>/dev/null | cmp -s - "$dir/$lock" && [ -n "$h" ] && mkdir -p "$cache" || { echo "build skip"; exit 0; }
failed() { [ -n "$(find "$e.failed" -mmin -1440 2>/dev/null)" ]; }
failed && { echo "build failed - 0"; exit 0; }
start=$(date +%s)
until mkdir "$lk" 2>/dev/null; do
  [ -n "$(find "$lk" -maxdepth 0 -mmin +$(( secs / 60 + 2 )) 2>/dev/null)" ] && { rm -rf "$lk"; continue; }
  [ $(( $(date +%s) - start )) -lt "$secs" ] || { echo "build busy"; exit 0; }
  sleep 2
done
# The install's process and every process under it (one ps snapshot), each pass
# stopping them so none starts another, then killed. No job control needed (dash has none without a tty).
pid=; tree() { ps -A -o pid= -o ppid= | awk -v r="$1" '{p[$1]=$2} END {for (i in p) {x=i; while (x != r && (x in p) && x > 1) x=p[x]; if (x == r) print i}}'; }
stop() { [ -n "$pid" ] || return 0; for i in 1 2 3; do l=$(tree "$pid"); [ -n "$l" ] && kill -STOP $l 2>/dev/null; done
  [ -n "$l" ] && kill -KILL $l 2>/dev/null; wait "$pid" 2>/dev/null; pid=; }
trap 'stop; rm -rf "$tmp" "$lk"' EXIT; trap 'exit 1' INT TERM HUP
[ -f "$e/${CACHE_READY}" ] && { echo "build ready"; exit 0; }
failed && { echo "build failed - 0"; exit 0; }
# Partial builds a dead build left (no lock of theirs any more).
for p in "$cache"/*.wherdr-partial; do [ -d "\${p%.wherdr-partial}.lock" ] || rm -rf "$p"; done
rm -rf "$tmp" "$e"; mkdir -p "$tmp" || exit 1
IFS='
'; set -f
files=$(git -c core.quotePath=false -C "$dir" ls-tree -r --name-only "$ref" | grep -E '(^|/)(package\\.json|\\.npmrc|\\.yarnrc|\\.yarnrc\\.yml|pnpm-workspace\\.yaml)$' | grep -v 'node_modules/')
start=$(date +%s) code=-
# The install, ended with all it started past the time limit (code late), before the lock goes.
if GIT_LITERAL_PATHSPECS=1 git -C "$dir" archive --format=tar "$ref" -- "$lock" $files | tar -xf - -C "$tmp"; then
  (cd "$tmp" && sh -c "$cmd"; echo $? > "$lk/code") > "$lk/log" 2>&1 </dev/null & pid=$!
  n=0; while [ ! -f "$lk/code" ] && [ "$n" -lt "$secs" ]; do sleep 1; n=$((n + 1)); done
  if [ -f "$lk/code" ]; then wait "$pid"; pid=; code=$(cat "$lk/code"); else stop; code=late; fi
fi
ok=; [ "$code" = 0 ] && ok=1; for f in $share; do [ -e "$tmp/$f" ] || ok=; done
[ -n "$ok" ] && : > "$tmp/${CACHE_READY}" && mv "$tmp" "$e" && { echo "build ok $(( $(date +%s) - start ))"; exit 0; }
: > "$e.failed"; echo "build failed $code $(( $(date +%s) - start ))"; tail -n 20 "$lk/log" 2>/dev/null | sed 's/^/out /'`
const TAIL_SCRIPT = 'tail -n 20 "$(git -C "$1" rev-parse --absolute-git-dir)/wherdr-setup.log"'

// No share list: node_modules, said nothing of in a project without the lockfile.
const shareOf = (w: WorktreeSetup) => w.share ?? ['node_modules']
const lockOf = (w: WorktreeSetup) => w.lockfile || 'package-lock.json'
const toSay = (r: SetupResult, w: WorktreeSetup) => (w.share ? r.notShared : r.notShared.filter(x => !x.why.startsWith('no ')))

export interface SetupResult {
  copied: string[], skipped: { path: string, why: string }[], shared: { path: string, kept: boolean, cached?: boolean }[]
  notShared: { path: string, why: string, code: string }[], need: boolean, ran?: { code: number | null, secs: number, tail: string }
  clone?: { branch: string, behind?: number } // the clone's branch when a lockfile differs
  built?: { how: string, code: number | null, secs: number, late?: boolean } // the install cache's build (BUILD_SCRIPT), when tried
}

export function setupOf(out: string, w: WorktreeSetup): SetupResult {
  const r: SetupResult = { copied: [], skipped: [], shared: [], notShared: [], need: false }
  const lock = lockOf(w), cached = new Set<string>()
  const WHY: Record<string, string> = { nolock: `no ${lock}`, differs: `${lock} differs from the clone's`, absent: 'not in the clone', stale: `not installed for its ${lock} in the clone`, failed: 'the copy failed', tracked: 'tracked by git', missing: 'not in the clone', nested: 'another git repository' }
  for (const line of out.split('\n')) {
    const [kind, how, ...rest] = line.trim().split(' ')
    if (kind === 'need') r.need = true
    if (kind === 'cached' && how) cached.add([how, ...rest].join(' '))
    if (kind === 'clone' && how && rest.length) r.clone = { branch: rest.join(' '), ...(/^\d+$/.test(how) ? { behind: Number(how) } : {}) }
    if (kind === 'copy' && how && rest.length) {
      const path = rest.join(' ')
      if (how === 'ok') r.copied.push(path)
      else if (how !== 'kept') r.skipped.push({ path, why: WHY[how] ?? how })
    }
    if (kind === 'share' && how && rest.length) {
      if (how === 'no') r.notShared.push({ path: rest.slice(0, -1).join(' '), why: WHY[rest.at(-1)!] ?? rest.at(-1)!, code: rest.at(-1)! })
      else r.shared.push({ path: rest.join(' '), kept: how === 'kept', ...(cached.has(rest.join(' ')) ? { cached: true } : {}) })
    }
  }
  return r
}

// BUILD_SCRIPT's result; a timed-out run (code null) is past its time limit.
export function builtOf(out: string, code: number | null): SetupResult['built'] {
  const [, how = 'failed', c, secs] = /^build (\w+)(?: (\S+))?(?: (\d+))?$/m.exec(out) ?? []
  return { how: code === null ? 'failed' : how, code: code === null || !c || !/^\d+$/.test(c) ? null : Number(c), secs: Number(secs ?? 0), ...(c === 'late' ? { late: true } : {}) }
}

export function ranOf(out: string): { code: number | null, secs: number, tail: string } {
  const m = /^run (\d+) (\d+)$/m.exec(out)
  const tail = out.split('\n').filter(l => l.startsWith('out ')).map(l => l.slice(4)).join('\n')
  return { code: m ? Number(m[1]) : null, secs: m ? Number(m[2]) : 0, tail }
}

// The task log's line: what was copied, shared or skipped, and the command
// with its time ('' when there was nothing to do).
export function setupLog(r: SetupResult, w: WorktreeSetup): string {
  const quiet = toSay(r, w)
  const parts = [
    ...(r.copied.length ? [`copied ${r.copied.join(', ')}`] : []),
    ...(r.skipped.length ? [`not copied ${r.skipped.map(x => `${x.path} (${x.why})`).join(', ')}`] : []),
    ...[false, true].flatMap((c) => {
      const s = r.shared.filter(x => !x.kept && !!x.cached === c).map(x => x.path)
      return s.length ? [`shared ${s.join(', ')} from ${c ? 'the install cache' : 'the clone'}`] : []
    }),
    ...(r.built?.how === 'ok' ? [`built the install cache with ${w.command} (${r.built.secs} s)`] : []),
    ...(r.built?.how === 'busy' ? ['the install cache was still being built by another task'] : []),
    ...(r.built?.how === 'failed' ? [`install cache not built${r.built.late ? ` (past its ${w.timeout ?? SETUP_TIMEOUT} limit)` : r.built.code ? ` (exit code ${r.built.code})` : ''}`] : []),
    ...(quiet.length ? [`not shared ${quiet.map(x => `${x.path} (${x.why})`).join(', ')}`] : []),
    ...(r.ran ? [`ran ${w.command} (${r.ran.code === 0 ? `${r.ran.secs} s` : r.ran.code === null ? 'past its time limit' : `exit code ${r.ran.code}`})`] : []),
  ]
  return parts.length ? `worktree setup: ${parts.join('; ')}` : ''
}

// What the worker's instructions say was prepared, so it does not reinstall;
// nothing when there was nothing to say.
export function setupNote(r: SetupResult, w: WorktreeSetup): string | undefined {
  const lock = lockOf(w)
  const ready = [...r.copied.map(p => `${p} copied from the clone`), ...r.shared.map(x => `${x.path} ${x.kept ? 'kept from an earlier attempt' : x.cached ? 'shared from the install cache' : 'shared from the clone'}`), ...(r.ran?.code === 0 ? [`\`${w.command}\` ran`] : [])]
  const todo = toSay(r, w)
  const clone = r.clone && todo.some(x => x.code === 'differs') ? ` The project's clone is on \`${r.clone.branch}\`${r.clone.behind ? `, ${r.clone.behind} commits behind this worktree's start` : ''}.` : ''
  const drift = todo.some(x => x.code === 'differs' || x.code === 'stale') ? `${clone} This comes from the clone's install being out of date, not from your work: leave the clone alone.` : ''
  const lines = [
    ...(ready.length ? [`Worktree setup done by wherdr: ${ready.join('; ')}. Do not reinstall: run the install again only if ${lock} changes.`] : []),
    ...(todo.length && !r.ran ? [`Not prepared: ${todo.map(x => `${x.path} (${x.why})`).join(', ')}: ${lock === 'package-lock.json' ? 'run npm ci first' : 'set it up first'}.${drift}`] : []),
    // The command ran instead: still why the clone's could not be shared.
    ...(drift && r.ran ? [`Not shared from the clone: ${todo.map(x => `${x.path} (${x.why})`).join(', ')}.${drift}`] : []),
  ]
  return lines.length ? lines.join('\n') : undefined
}

// What this setup says of the project's shared install on its machine: the
// first folder it could not share (a missing lockfile is the project's set-up,
// not the clone's), ok when it shared one, nothing when it shared none afresh.
export function installOutcome(r: SetupResult, w: WorktreeSetup): InstallOutcome | undefined {
  const off = toSay(r, w).find(x => x.code !== 'nolock')
  if (off) return { why: off.code, ...(off.code === 'differs' && r.clone ? { branch: r.clone.branch, ...(r.clone.behind !== undefined ? { behind: r.clone.behind } : {}) } : {}) }
  return r.shared.some(x => !x.kept) ? {} : undefined
}

// Runs the setup in a task's worktree. failed: why the worker may not start,
// with the command's last output (the task then waits for the user).
// cache: the project's install cache on that machine (installCache), tried first;
// base: the branch the worktree started from, whose lockfile an entry is built for.
export async function prepareWorktree(deps: Pick<CoreAdminDeps, 'call'>, on: string | undefined, repo: string, worktree: string, t: Template, cache = '', base = ''): Promise<{ log: string, note?: string, failed?: string, install?: InstallOutcome }> {
  const w = t.worktree ?? {}
  // A copy of a large node_modules on a cold disk can take minutes.
  const out = await exec(deps, on, SETUP_SCRIPT, [repo, worktree, lockOf(w), (w.copy ?? []).join('\n'), shareOf(w).join('\n'), cache], undefined, 300).catch(() => ({ code: null, out: '' }))
  let r = setupOf(out.out, w)
  // Not shared from the clone: the install cache's entry for this lockfile, built once, then shared from it.
  if (cache && base && w.command?.trim() && r.need && r.notShared.some(x => ['differs', 'stale', 'absent'].includes(x.code))) {
    const secs = durationSecs(w.timeout ?? SETUP_TIMEOUT)
    const b = await exec(deps, on, BUILD_SCRIPT, [worktree, w.command, lockOf(w), shareOf(w).join('\n'), cache, base, String(secs)], undefined, 2 * secs + 60).catch(() => ({ code: null, out: '' }))
    const built = builtOf(b.out, b.code)
    if (built?.how === 'ok' || built?.how === 'ready') {
      const again = await exec(deps, on, SETUP_SCRIPT, [repo, worktree, lockOf(w), '', shareOf(w).join('\n'), cache], undefined, 300).catch(() => ({ code: null, out: '' }))
      r = { ...setupOf(again.out, w), copied: r.copied, skipped: r.skipped }
    }
    if (built?.how !== 'skip' && built?.how !== 'ready') r.built = built
  }
  if (w.command?.trim() && r.need) {
    const secs = durationSecs(w.timeout ?? SETUP_TIMEOUT)
    const ran = await exec(deps, on, RUN_SCRIPT, [worktree, w.command, lockOf(w), shareOf(w).join('\n')], undefined, secs).catch(() => ({ code: null, out: '' }))
    r.ran = ranOf(ran.out)
    if (r.ran.code === null) r.ran.tail = (await exec(deps, on, TAIL_SCRIPT, [worktree]).catch(() => ({ out: '' }))).out
  }
  const failed = r.ran && r.ran.code !== 0
    ? `The worktree setup command failed: \`${w.command}\` ${r.ran.code === null ? `ran past its ${w.timeout ?? SETUP_TIMEOUT} limit` : `exited with code ${r.ran.code}`}. Last output:\n${r.ran.tail || '(none)'}`
    : undefined
  const install = installOutcome(r, w)
  return { log: setupLog(r, w), note: setupNote(r, w), ...(failed ? { failed } : {}), ...(install ? { install } : {}) }
}

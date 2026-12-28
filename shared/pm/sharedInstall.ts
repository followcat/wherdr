// A project's shared install on one machine (issue #1346): whether its last
// worktree setup could share the clone's folders (node_modules) or fell back.
// Kept per project and machine from each setup result (pmDeps.ts), shown on the
// project sheet's Worktree setup, its machine row, and the task card's badge.

// why: the script's reason (differs, stale, absent, nested, failed);
// branch, behind, base: the clone's branch and how far it is behind the task's
// base, read when the lockfiles differ; fallbacks: setups in a row that fell back.
export interface SharedInstall { ok: boolean, at: number, why?: string, branch?: string, behind?: number, base?: string, fallbacks?: number }

// One setup's outcome: undefined when it said nothing about the clone (no
// folder to share, only folders kept from an earlier attempt, no lockfile).
export interface InstallOutcome { why?: string, branch?: string, behind?: number }

export function nextInstall(prev: SharedInstall | undefined, o: InstallOutcome, base: string | undefined, at: number): SharedInstall {
  if (!o.why) return { ok: true, at }
  return {
    ok: false, at, why: o.why, fallbacks: (prev && !prev.ok ? prev.fallbacks ?? 1 : 0) + 1,
    ...(o.branch ? { branch: o.branch } : {}), ...(o.behind !== undefined ? { behind: o.behind } : {}), ...(base ? { base } : {}),
  }
}

// Why the clone could not be shared, in a few words: "clone on preview, 12 behind main".
export function installReason(s: SharedInstall, lock = 'package-lock.json'): string {
  if (s.why === 'differs') {
    const where = s.branch ? [`clone on ${s.branch}`, ...(s.behind ? [`${s.behind} behind ${s.base || 'the base'}`] : [])].join(', ') : 'the clone'
    return `${where}, its ${lock} differs from the base's`
  }
  if (s.why === 'stale') return `the clone's install is older than its ${lock}`
  return { absent: 'the folder is not in the clone', nested: 'another git repository', failed: 'the copy failed' }[s.why ?? ''] ?? (s.why ?? '')
}

// The sheet's and the machine row's line, or nothing while the install is shared.
export function installLine(s: SharedInstall | undefined, machine: string, lock?: string): string | undefined {
  if (!s || s.ok) return undefined
  const n = (s.fallbacks ?? 1) > 1 ? ` (last ${s.fallbacks} setups)` : ''
  return `Shared install out of date on ${machine}: ${installReason(s, lock)}${n}. New tasks install their own.`
}

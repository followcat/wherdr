// A webhook task's worker may not merge nor push to a protected branch (its merge
// is the engine's, after the user's approval). git runs its hooks from a folder
// of the task's own (core.hooksPath, set in the worker's env only: the repository's
// config is untouched), where pre-push refuses a protected branch; every other
// hook, and pre-push after the check, runs the repository's own. A Claude worker
// is also denied `gh pr merge`. A guard against the plain ways, not a wall:
// the Git host's branch protection is the real gate (docs/project-management.md, Webhooks).
import { CLAUDE_HOOK } from './programResume'

// git's client-side hooks: each one in the folder, so the repository's own still run.
const HOOKS = ['applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'post-rewrite', 'pre-auto-gc', 'reference-transaction', 'sendemail-validate', 'post-index-change']

// The repository's own hook of this name ($h), if any: its core.hooksPath (from its
// config file only, not the worker's env) or its hooks folder.
const ORIGINAL = `c=$(git rev-parse --git-common-dir) || exit 1
d=$(git config --file "$c/config" --get core.hooksPath) || d="$c/hooks"
h="$d/$(basename "$0")"`
const DELEGATE = `#!/bin/sh\n# wherdr: the repository's own hook.\n${ORIGINAL}\n[ -x "$h" ] && exec "$h" "$@"\nexit 0\n`

// Any branch name, quoted for the shell (git refuses control characters in one: a name holding
// one is no branch, left out). Compared as a whole, by the shell (no awk -v escapes).
const q = (b: string) => `'${b.replace(/'/g, `'\\''`)}'`
export const prePush = (branches: string[]) => `#!/bin/sh
# wherdr: this task came from a webhook: its worker never pushes to a protected branch.
input=$(cat)
for b in ${[...new Set(branches)].filter(b => b && !/[\x00-\x1f\x7f]/.test(b)).map(q).join(' ') || "''"}; do
  [ -n "$b" ] || continue
  if ! printf '%s\\n' "$input" | while read -r _ _ r _; do [ "$r" != "refs/heads/$b" ] || exit 1; done; then
    echo "wherdr: this task came from a webhook: pushing to the protected branch $b is refused. Push the task's own branch; its merge waits for the user." >&2
    exit 1
  fi
done
${ORIGINAL}
[ -x "$h" ] || exit 0
printf '%s\\n' "$input" | "$h" "$@"
`

// Writes the folder ($1): pre-push from the input, the others delegating.
export const GATE_SCRIPT = `d=$1; mkdir -p "$d" && cat > "$d/pre-push" || exit 1
for n in ${HOOKS.join(' ')}; do printf '%s' "$2" > "$d/$n" || exit 1; done
chmod 700 "$d"/*`
export const gateArgs = (dir: string) => [dir, DELEGATE]

// The worker's env: git reads core.hooksPath from it (git 2.31+), for this agent only.
export const gateEnv = (dir: string) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: dir })

// A Claude worker's --settings: its SessionStart hook, and `gh pr merge` denied.
export const CLAUDE_GATED = JSON.stringify({ ...JSON.parse(CLAUDE_HOOK), permissions: { deny: ['Bash(gh pr merge:*)', 'Bash(gh pr merge)'] } })

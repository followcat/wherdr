// Is a machine ready to take a project's tasks? READY_SCRIPT runs on it
// (machine.exec, after PATH_SETUP) and prints one line per check,
// `<id> ok|fail|warn <detail>`; readyOf turns them into a result and
// readyRefusal into the reason a start is refused. Checks that do not apply
// (no package.json, no PR step, not a visual task, no Playwright in the
// project) print nothing.
//
// Arguments: clone, base branch ('' none), wherdr's base URL ('' skips the
// check), gh (1: the workflow uses GitHub), visual (1: screenshots), relay (1:
// the task drives the omp browser relay), then the
// agent programs the task needs (worker, reviewer).
export const READY_SCRIPT = `export DISABLE_AUTOUPDATER=1
clone=$1 base=$2 wherdr=$3 gh=$4 visual=$5 relay=$6; shift 6
say() { printf '%s %s %s\\n' "$1" "$2" "$(printf %s "$3" | tail -n 1 | cut -c1-200)"; }
check() { id=$1; shift; if out=$("$@" 2>&1 </dev/null); then say "$id" ok "$out"; else say "$id" fail "$out"; fi; }
if ! git -C "$clone" rev-parse --git-dir >/dev/null 2>&1; then say clone fail "no git repository in $clone"; else
  check clone git -C "$clone" remote get-url origin
  check fetch git -C "$clone" fetch -q origin \${base:+"$base"}
  check push git -C "$clone" push -q --dry-run origin HEAD:refs/heads/wherdr-ready-check
fi
[ "$gh" = 1 ] && check gh gh auth status
if [ -f "$clone/package.json" ]; then
  want=$(cat "$clone/.nvmrc" 2>/dev/null || sed -n 's/.*"node" *: *"\\([^"]*\\)".*/\\1/p' "$clone/package.json" | head -n 1)
  if v=$(cd "$clone" && node --version 2>&1); then say node ok "$v want=$want"; else say node fail "$v"; fi
  check npm sh -c 'cd "$1" && npm --version' sh "$clone"
  if [ -f "$clone/package-lock.json" ]; then
    if [ -f "$clone/node_modules/.package-lock.json" ] && [ ! "$clone/package-lock.json" -nt "$clone/node_modules/.package-lock.json" ]; then say deps ok installed
    else say deps warn "not installed in the clone: each task runs npm ci"; fi
  fi
fi
if [ "$relay" = 1 ]; then
  found=; for d in "$HOME/.config/google-chrome" "$HOME/.config/google-chrome-beta" "$HOME/.config/google-chrome-unstable" "$HOME/.config/google-chrome-canary" "$HOME/.config/chromium" "$HOME/.config/BraveSoftware/Brave-Browser" "$HOME/Library/Application Support/Google/Chrome" "$HOME/Library/Application Support/Google/Chrome Beta" "$HOME/Library/Application Support/Google/Chrome Dev" "$HOME/Library/Application Support/Google/Chrome Canary" "$HOME/Library/Application Support/Chromium" "$HOME/Library/Application Support/BraveSoftware/Brave-Browser"; do
    m="$d/NativeMessagingHosts/sh.omp.browser.json"
    [ -f "$m" ] && h=$(sed -n 's/.*"path" *: *"\\([^"]*\\)".*/\\1/p' "$m" | head -n 1) && [ -x "$h" ] && found=1
  done
  if [ -n "$found" ]; then say relay ok ""; else say relay fail "the omp browser relay's native host is not registered in any browser it supports (Chrome, Chromium, Brave): run omp's browser relay setup again (an omp update can unregister it)"; fi
fi
# Gemini has no status command: a key in the environment or its .env, or its
# sign-in's file or macOS keychain item, is enough (only their presence: nothing is read);
# none found is a warning, since a Linux keyring cannot be checked without reading it.
gemini_auth() {
  g=$HOME/.gemini
  if [ -n "$GEMINI_API_KEY$GOOGLE_API_KEY$GOOGLE_APPLICATION_CREDENTIALS" ] || grep -qsE '^(export )?(GEMINI_API_KEY|GOOGLE_API_KEY)=.' "$g/.env" \\
    || [ -s "$g/oauth_creds.json" ] || [ -s "$g/gemini-credentials.json" ] || security find-generic-password -s gemini-cli-oauth >/dev/null 2>&1; then say agent:gemini ok ""
  else say agent:gemini warn "no Gemini login found: run gemini once and sign in, or set GEMINI_API_KEY (a sign-in kept in a Linux keyring is not seen)"; fi
  # Its own auto-update, on unless turned off (wherdr never changes the user's settings).
  grep -qsE '"enableAutoUpdate"[[:space:]]*:[[:space:]]*false|"disableAutoUpdate"[[:space:]]*:[[:space:]]*true' "$g/settings.json" \\
    || say gemini-update warn 'Gemini updates itself: set "general": { "enableAutoUpdate": false } in ~/.gemini/settings.json'
}
# Qwen neither: an auth type chosen in its settings, its sign-in file or a key in the
# environment or its .env (only their presence is checked).
qwen_auth() {
  q=\${QWEN_HOME:-$HOME/.qwen}
  if [ -n "$OPENAI_API_KEY$DASHSCOPE_API_KEY" ] || grep -qs '"selectedType"' "$q/settings.json" || [ -s "$q/oauth_creds.json" ] || grep -qsE '^(export )?[A-Z_]*API_KEY=.' "$q/.env"; then say agent:qwen ok ""
  else say agent:qwen warn "no Qwen sign-in found: run qwen once and choose how to sign in, or set OPENAI_API_KEY"; fi
}
# Copilot neither: a token or a model provider in the environment, a signed-in account in
# its config.json (1.0.129: loggedInUsers; the token is in the system's credential store),
# or the GitHub CLI's token, which it also uses (only their presence is checked).
copilot_auth() {
  if [ -n "$COPILOT_GITHUB_TOKEN$GH_TOKEN$GITHUB_TOKEN$COPILOT_PROVIDER_BASE_URL" ] || grep -qs '"loggedInUsers"' "\${COPILOT_HOME:-$HOME/.copilot}/config.json" \\
    || gh auth token >/dev/null 2>&1; then say agent:copilot ok ""
  else say agent:copilot warn "no Copilot sign-in found: run copilot login, or set COPILOT_GITHUB_TOKEN"; fi
}
for p in "$@"; do
  if ! command -v "$p" >/dev/null 2>&1; then say "agent:$p" fail "$p is not installed"
  else case $p in claude) check "agent:$p" claude auth status;; codex) check "agent:$p" codex login status;; gemini) gemini_auth;; qwen) qwen_auth;; copilot) copilot_auth;; *) say "agent:$p" ok "";; esac; fi
done
pm=$HOME/\${WHERDR_PM_DIR:-.wherdr/pm}
check pm sh -c 'mkdir -p "$1/worktrees" "$1/tasks" && : > "$1/tasks/.ready-check" && rm -f "$1/tasks/.ready-check"' sh "$pm"
say disk ok "$(df -Pk "$pm" 2>/dev/null | awk 'NR==2 { print $4 }')"
[ -n "$wherdr" ] && check reach curl -fsS -m 5 -o /dev/null "$wherdr/api/health"
# Browsers: only for a project that uses Playwright (a dependency or a config file).
pw=; [ -f "$clone/package.json" ] && pw=$(cd "$clone" && node -e 'const p = require(process.argv[1]); const d = { ...p.dependencies, ...p.devDependencies, ...p.optionalDependencies, ...p.peerDependencies }; process.stdout.write(d.playwright || d["@playwright/test"] ? "1" : "")' "$clone/package.json" 2>/dev/null)
for f in "$clone"/playwright.config.*; do [ -f "$f" ] && pw=1; done
if [ "$visual" = 1 ] && [ -n "$pw" ]; then
  bin=; for b in "$clone/node_modules/.bin/playwright" "$(command -v playwright 2>/dev/null)" "\${npm_config_cache:-$HOME/.npm}"/_npx/*/node_modules/.bin/playwright; do
    [ -n "$b" ] && [ -x "$b" ] && { bin=$b; break; }
  done
  if [ -z "$bin" ]; then say browsers fail "Playwright is not installed in the clone: run npm ci (or npx playwright install chromium)"
  elif ! v=$(cd "$clone" && "$bin" --version 2>&1); then say browsers fail "Playwright does not run in the clone: run npm ci"
  else
    found=; for d in "$HOME/.cache/ms-playwright"/chromium* "$HOME/Library/Caches/ms-playwright"/chromium*; do [ -d "$d" ] && found=1; done
    if [ -n "$found" ]; then say browsers ok "$v"; else say browsers fail "no Chromium in the Playwright cache: run npx playwright install chromium"; fi
  fi
fi
exit 0`

export interface ReadyItem { id: string, ok: boolean, warn?: true, detail: string }
export interface Readiness { items: ReadyItem[], at: number }

const NAMES: Record<string, string> = {
  clone: 'clone', fetch: 'git fetch', push: 'push rights', gh: 'gh login', node: 'node', npm: 'npm', deps: 'dependencies',
  pm: 'wherdr folders', disk: 'disk space', reach: 'reaching wherdr', browsers: 'browsers', relay: 'browser relay', 'gemini-update': 'Gemini auto-update',
}
export const readyName = (id: string) => NAMES[id] ?? (id.startsWith('agent:') ? `${id.slice(6)} login` : id)

const MIN_FREE_KB = 5 * 1024 * 1024 // a worktree and a copy of node_modules

// The same repository, whatever the URL's form (https, ssh, scp-like, .git, a user).
export const sameRepo = (a: string, b: string) => {
  const norm = (u: string) => u.trim().replace(/\/+$/, '').replace(/\.git$/, '').replace(/^[a-z+]+:\/\/([^@/]+@)?/i, '').replace(/^[^@/:]+@([^:/]+):/, '$1/').toLowerCase()
  return !!a.trim() && norm(a) === norm(b)
}

// node's major against the wanted one: '22', 'v22.3', '>=20' (anything else: any version).
function nodeFits(version: string, want: string) {
  const major = Number(/^v?(\d+)/.exec(version)?.[1])
  const m = /^\s*(>=)?\s*v?(\d+)/.exec(want)
  if (!m || !major) return true
  return m[1] ? major >= Number(m[2]) : major === Number(m[2])
}

// origin: the home clone's origin, which every other clone must share.
export function readyOf(out: string, origin: string, at = Date.now()): Readiness {
  const items: ReadyItem[] = []
  for (const line of out.split('\n')) {
    const m = /^([a-z]+(?::[a-z0-9_-]+)?) (ok|fail|warn) ?(.*)$/.exec(line.trim())
    if (!m) continue
    const [, id, verdict, raw] = m as unknown as [string, string, string, string]
    let ok = verdict !== 'fail', detail = raw.trim()
    if (id === 'clone' && ok && !sameRepo(detail, origin)) { ok = false; detail = origin ? `its origin is ${detail}, not the project's ${origin}` : 'the project\'s own clone has no origin to share' }
    if (id === 'node' && ok) {
      const [version = '', want = ''] = detail.split(' want=')
      ok = nodeFits(version, want)
      detail = ok ? version : `${version}, the project wants ${want.trim()}`
    }
    if (id === 'disk') {
      const kb = Number(detail)
      ok = !!detail && kb >= MIN_FREE_KB
      detail = detail ? `${(kb / 1024 / 1024).toFixed(1)} GB free${ok ? '' : ', 5 GB needed'}` : 'free space unknown'
    }
    if (!ok && id.startsWith('agent:') && !/not installed/.test(detail)) detail = 'not logged in'
    items.push({ id, ok, ...(verdict === 'warn' ? { warn: true as const } : {}), detail })
  }
  return { items, at }
}

// Why the machine cannot take the task (each failed check, one line), or undefined.
export function readyRefusal(r: Readiness) {
  if (!r.items.length) return 'the check could not run'
  const failed = r.items.filter(i => !i.ok)
  return failed.length ? failed.map(i => `${readyName(i.id)}: ${i.detail}`).join('; ') : undefined
}

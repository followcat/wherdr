// A moved task's conversation (move.ts), copied from one machine to another: which
// files it is made of, where they go there, and which recorded folders change.
// Claude: ~/.claude/projects/<folder>/<id>.jsonl and the folder <id> beside it.
// omp: ~/.omp/agent/sessions/<folder>/<name>.jsonl, the folder <name> beside it, and the
// images it names (blob:sha256:<hash>) in ~/.omp/agent/blobs. Of that folder, only what
// `carried` knows as the conversation's. Pure: server/utils/pmCarry.ts copies.

import { ompDirName } from '../agentKind'

// The programs whose conversation goes across.
export const CARRIED = ['claude', 'omp'] as const

// The folder a program's conversations are in (omp's images too): nothing is read or written out of it.
export const conversationRoot = (program: string, home: string) => (program === 'claude' ? `${home}/.claude/projects` : `${home}/.omp/agent`)

// Where the conversation of a worktree is on a machine (session: Run.session at the source).
export function conversationFile(program: string, home: string, worktree: string, session: string): string {
  if (program === 'claude') return `${conversationRoot(program, home)}/${worktree.replace(/[^A-Za-z0-9]/g, '-')}/${session}.jsonl`
  return `${conversationRoot(program, home)}/sessions/${ompDirName(home, worktree)}/${session.split('/').pop()}`
}

// [folder at the source, the same one there], the longest first.
export type Folders = [string, string][]
const placed = (p: string, folders: Folders) => {
  const at = folders.find(([from]) => p === from || p.startsWith(`${from}/`))
  return at ? at[1] + p.slice(at[0].length) : p
}
// A line of the conversation with its own folder fields (`cwd` on Claude's lines and omp's
// header, the header's additionalDirectories) as they are there. What was said, the tools'
// calls and their results are history: never changed. Any other line comes back as it is.
export function movedLine(line: string, folders: Folders): string {
  if (!line.includes('"cwd":')) return line
  let d: { cwd?: unknown, additionalDirectories?: unknown } | null
  try { d = JSON.parse(line) } catch { return line }
  if (typeof d?.cwd !== 'string') return line
  const cwd = placed(d.cwd, folders)
  const dirs = Array.isArray(d.additionalDirectories) ? d.additionalDirectories.map(x => (typeof x === 'string' ? placed(x, folders) : x)) : undefined
  if (cwd === d.cwd && !dirs?.length) return line
  return JSON.stringify({ ...d, cwd, ...(dirs ? { additionalDirectories: dirs } : {}) })
}

export const imagesOf = (text: string) => [...text.matchAll(/blob:sha256:([0-9a-f]{64})/g)].map(m => m[1]!)

// Is a file (its path in the folder beside the conversation) part of it? Only what the programs
// themselves write there, known by their names for it; anything else (data an agent put there, a
// login, a key) stays, and so does one whose name says it holds keys or a login. agents: the paths,
// without .jsonl, of the sub-agents' own conversations there. What the file holds: PRIVATE_TEXT.
// Claude: its sub-agents, and the tool results it cut out of the conversation (documents and media: no
// key file, nor an archive or .bin, which cannot be looked into).
const RESULT = '(txt|json|csv|html?|md|xml|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|mp3|wav|ogg|mp4|webm)'
const CLAUDE = new RegExp(`^(subagents/(workflows/wf_[\\w-]+/)?agent-[\\w-]+\\.(jsonl|meta\\.json|prefix\\.json)|tool-results/(toolu_\\w+\\.(txt|json)|b[a-z0-9]{8}\\.txt|mcp-[\\w.-]+-\\d{10,}(-[a-z0-9]+)?\\.${RESULT}|webfetch-\\d{10,}-\\w+\\.${RESULT}))$`)
// omp: each agent's folder has its tools' output, its sub-agents (<name>.jsonl, their answer .md
// and .json, their folder <name>), its blobs, and in local/ its long outputs, pasted images and notes.
const OMP = /^(\d+\.[\w-]+\.log|changes\.jsonl|blobs\/[a-z0-9]{1,6}-[a-z0-9]{6,20}|local\/(\d+\.log|pasted-image-[\w-]+\.(png|jpe?g|gif|webp)|[^/.][^/]*\.md))$/
// Names of keys and logins: anywhere in a name (AwsCredentials, my-api-keys-2), or as what the name
// ends on (service-account, prod.env, but not accounts-page-plan). A note too many stays, named in the log.
const PRIVATE_NAME = /credential|creds|secret|passw|passphrase|passkey|token|api-?key|private-?key|key-?(chain|store|ring)|kubeconfig|netrc|npmrc|pypirc|htpasswd|(^|-)(keys?|ssh|rsa|dsa|ecdsa|ed25519|pem|p12|pfx|ppk|jks|kdbx|gpg|pgp)(-|$)/
const PRIVATE_END = /(^|-)(accounts?|settings?|config(uration)?s?|(dot)?envs?|o?auth\d*|logins?|pats?|certs?|certificates?)(-(\d+|v\d+|backup|bak|old|new|copy|final|prod|production|staging|stage|dev|test|local|live|export|dump))*$/
// Login dotfiles, by their whole name (.yarnrc.yml: its extension cut), and Terraform's variables (*.tfvars, *.tfvars.json).
const PRIVATE_WHOLE = /^(env|envrc|pgpass|git-credentials|yarnrc|dockercfg|s3cfg|boto|terraformrc)$/
const PRIVATE_EXT = /\.tfvars(\.json)?$/i
export function privateName(name: string): boolean {
  // A name that starts with a dot and has no other (.npmrc) is all stem: no extension to cut.
  const words = (/^\.[^.]+$/.test(name) ? name.slice(1) : name.replace(/\.[^.]*$/, '')).replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return PRIVATE_WHOLE.test(words) || PRIVATE_NAME.test(words) || PRIVATE_END.test(words) || PRIVATE_EXT.test(name)
}
export function carried(program: string, file: string, agents: ReadonlySet<string> = new Set()): boolean {
  // A toolu_ id is random letters: it says nothing.
  if (program === 'claude') return CLAUDE.test(file) && !file.split('/').some(n => !n.startsWith('toolu_') && privateName(n))
  let at = '' // the folder of the agent it is in
  for (let i = file.indexOf('/'); i > 0 && agents.has(file.slice(0, i)); i = file.indexOf('/', i + 1)) at = file.slice(0, i + 1)
  const own = file.slice(at.length), stem = /^(.+)\.(jsonl|json|md)$/.exec(file)?.[1]
  return (OMP.test(own) && !privateName(own.split('/').pop()!)) || (!own.includes('/') && !!stem && agents.has(stem))
}
// An omp image's file: named by its content, with or without its extension.
export const isImage = (path: string) => /\/[0-9a-f]{64}(\.(png|jpe?g|gif|webp|svg|bmp|heic|avif))?$/.test(path)

// What a key or a login looks like in a file (one per line, read the same by perl and grep -E; quotes may
// be escaped, as in a .jsonl): private keys, the shapes of known tokens, and a secret's field or variable with a value.
export const PRIVATE_TEXT = [
  '-----BEGIN [A-Z0-9 ]*PRIVATE KEY|PuTTY-User-Key-File-|b3BlbnNzaC1rZXktdjE|AGE-SECRET-KEY-1[A-Z0-9]',
  '(^|[^A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|sk-(ant|proj)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|[rs]k_live_[A-Za-z0-9]{16,}|A[KS]IA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{35}|ya29\\.[A-Za-z0-9_-]{20,}|xox[abeprs]-[A-Za-z0-9-]{10,})',
  `[Aa][Ww][Ss]_[A-Za-z_]*([Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn])[A-Za-z_]*[\\\\"']*[ ]*[=:][ ]*[\\\\"']*[A-Za-z0-9/+=]{16,}`,
  '"(private_key|client_secret|refresh_token|access_token|refreshToken|accessToken|clientSecret|[Ss]ecretAccessKey|api_key|apiKey|password)\\\\*"[ ]*:[ ]*\\\\*"[^\\\\" ]{12,}',
  `(^|[^A-Za-z0-9_])[A-Z0-9_]*(API_KEY|SECRET|SECRET_KEY|TOKEN|PASSWORD|PRIVATE_KEY)[\\\\"']*[ ]*[=:][ ]*[\\\\"']*[A-Za-z0-9/+=_.-]{20,}`,
].join('\n')
// The files of its input (one path per line) that hold such text ($1). With perl on macOS, whose grep
// needs minutes for a long conversation. It fails where neither can tell.
export const PRIVATE_FILES_SCRIPT = `export LC_ALL=C
[ "$(uname)" = Darwin ] && exec perl -e '($r = shift) =~ s/\\n/|/g; $r = qr/$r/; while ($f = <STDIN>) { chomp $f; open(F, "<", $f) or next; while (<F>) { if (/$r/) { print "$f\\n"; last } } close F }' -- "$1"
echo '-----BEGIN PRIVATE KEY-----' | grep -qaE -e "$1" || { echo "grep cannot look for keys" >&2; exit 1; }
tr '\\n' '\\0' | xargs -0 grep -laE -e "$1" /dev/null
exit 0`

// `<bytes> <path>` per file: the conversation ($1) and the folder beside it, without links.
// `agent <path>` for each .jsonl there that is an omp conversation itself. Exit 4: there is no such conversation;
// 5: it is a link, or its folder, resolved, is not where it says under $2 (conversationRoot, resolved too).
export const CONVERSATION_FILES_SCRIPT = `[ -L "$1" ] && exit 5
[ -s "$1" ] || exit 4
dir=\${1%/*}
case $dir in "$2"/*) ;; *) exit 5;; esac
d=$(cd -P -- "$dir" 2>/dev/null && pwd) && r=$(cd -P -- "$2" 2>/dev/null && pwd) && [ "$d" = "$r/\${dir#"$2"/}" ] || exit 5
size() { while IFS= read -r f; do echo "$(($(wc -c < "$f"))) $f"; done; }
echo "$1" | size
[ -d "\${1%.jsonl}" ] || exit 0
find "\${1%.jsonl}" -type f | size
find "\${1%.jsonl}" -type f -name '*.jsonl' | while IFS= read -r f; do head -n 5 "$f" | LC_ALL=C grep -aq '^{"type":"session",' && echo "agent $f"; done
exit 0`

// The same for the images $2… (hashes) of the folder $1, links left out: each may have a copy with its extension.
export const IMAGES_SCRIPT = `d=$1; shift
for h; do for f in "$d/$h" "$d/$h".*; do [ -f "$f" ] && [ ! -L "$f" ] && echo "$(($(wc -c < "$f"))) $f"; done; done
exit 0`

// Prints pieces of files: <path> <offset> <bytes>, again and again; never through a link. An empty
// piece is skipped: BSD head refuses -c 0.
export const READ_PIECES_SCRIPT = `while [ $# -gt 0 ]; do
  [ ! -L "$1" ] || { echo "$1 is a link" >&2; exit 1; }
  [ "$3" -eq 0 ] || tail -c "+$(($2 + 1))" "$1" | head -c "$3"; shift 3
done`

// Its input cut into files under the folder $1 (conversationRoot): <path> <new or more> <bytes>, again and
// again. Each folder below $1 is made one by one, none may be a link, nor the file: its folder, resolved,
// must be the same one under $1 resolved.
export const WRITE_PIECES_SCRIPT = `umask 077
root=$1; shift
mkdir -p "$root" && real=$(cd -P -- "$root" && pwd) || exit 1
place() {
  case $1 in "$root"/*) ;; *) echo "$1 is not in $root" >&2; return 1;; esac
  case /$1/ in */../*|*/./*) echo "$1 is not in $root" >&2; return 1;; esac
  rest=\${1#"$root"/} d=$root
  while case $rest in */*) true;; *) false;; esac; do
    d=$d/\${rest%%/*} rest=\${rest#*/}
    [ ! -L "$d" ] || { echo "$d is a link" >&2; return 1; }
    [ -d "$d" ] || mkdir "$d" || return 1
  done
  [ ! -L "$1" ] && [ "$(cd -P -- "$d" && pwd)" = "$real\${d#"$root"}" ] || { echo "$1 is not in $root" >&2; return 1; }
}
t=$(mktemp) || exit 1
trap 'rm -f "$t"' EXIT
cat > "$t" || exit 1
o=1
while [ $# -gt 0 ]; do
  place "$1" || exit 1
  if [ "$2" = new ]; then : > "$1" || exit 1; fi
  [ "$3" -eq 0 ] || tail -c "+$o" "$t" | head -c "$3" >> "$1" || exit 1
  o=$((o + $3)); shift 3
done`

// A copy's record, the folder <conversation>.wherdr-move beside it: `id` (the move's, written once the lists
// below exist), `new` (the files it writes that were not there), `set` (those that were, each listed before it
// is set aside in `was/`) and `dirs` (the folders made for them). Nothing else is ever removed: a file in `set`
// whose copy is not in `was/` was never moved, and stays as it is.
// back <record> <folder of the conversation>: those files as they were, the folders made gone when empty.
const PUT_BACK = `back() {
  [ -f "$1/new" ] && [ -f "$1/set" ] && [ -f "$1/dirs" ] || return 1
  while IFS= read -r p; do [ -d "$p" ] && [ ! -L "$p" ] || rm -f "$p"; done < "$1/new"
  while IFS= read -r p; do
    w=$1/was/\${p#"$2"/}
    [ -e "$w" ] || [ -L "$w" ] || continue
    if [ -d "$p" ] && [ ! -L "$p" ]; then rmdir "$p" || return 1; else rm -f "$p"; fi
    mv "$w" "$p" || return 1
  done < "$1/set"
  dirs=$(sort -ru "$1/dirs")
  rm -rf "$1"
  printf '%s\\n' "$dirs" | while IFS= read -r p; do [ -z "$p" ] || [ ! -d "$p" ] || [ -L "$p" ] || rmdir "$p" 2>/dev/null; done
  return 0
}`
const RECORD = `s=\${1%.jsonl}.wherdr-move d=\${1%/*}
case $1 in *?.jsonl) ;; *) exit 0;; esac`
// Before a copy to the conversation $2 (under $1, conversationRoot) for the move $3: the files it writes
// (its input, one per line, the conversation first) recorded, those already there set aside. Refused, with
// nothing changed, when a folder on the way is a link or something else than a folder. A former record (its
// end not heard) is put back first.
export const SET_ASIDE_SCRIPT = `${PUT_BACK}
umask 077
root=$1; shift
${RECORD}
case $1 in "$root"/*) ;; *) echo "$1 is not in $root" >&2; exit 1;; esac
if [ -e "$s" ] || [ -L "$s" ]; then
  [ -d "$s" ] && [ ! -L "$s" ] && back "$s" "$d" || { echo "what a former move set aside in $s could not be put back" >&2; exit 1; }
fi
t=$(mktemp) || exit 1
trap 'rm -f "$t" "$t.d"' EXIT
cat > "$t" || exit 1
while IFS= read -r p; do
  case $p in "$d"/*) ;; *) echo "$p is not beside $1" >&2; exit 1;; esac
  case /$p/ in */../*|*/./*) echo "$p is not beside $1" >&2; exit 1;; esac
  x=$p
  while [ "$x" != "$root" ]; do
    [ ! -L "$x" ] || { echo "$x is a link" >&2; exit 1; }
    if [ "$x" != "$p" ]; then
      if [ -d "$x" ]; then :; elif [ -e "$x" ]; then echo "$x is not a folder" >&2; exit 1; else echo "$x"; fi
    fi
    x=\${x%/*}
  done
done < "$t" > "$t.d" || exit 1
mkdir -p "$s/was" && cp "$t.d" "$s/dirs" && : > "$s/new" && : > "$s/set" && echo "$2" > "$s/id" || exit 1
while IFS= read -r p; do
  if [ -e "$p" ]; then
    w=$s/was/\${p#"$d"/}
    printf '%s\\n' "$p" >> "$s/set" && mkdir -p "\${w%/*}" && mv "$p" "$w" || exit 1
  else printf '%s\\n' "$p" >> "$s/new" || exit 1; fi
done < "$t"`

// A failed move's copy ($1, the move $2): only what it wrote goes, what was there comes back. The source's goes on.
export const DROP_CONVERSATION_SCRIPT = `${PUT_BACK}
${RECORD}
[ -d "$s" ] && [ ! -L "$s" ] && [ "$(cat "$s/id" 2>/dev/null)" = "$2" ] || exit 0
back "$s" "$d"`

// A move that went through: what its copy set aside is no longer needed.
export const KEEP_CONVERSATION_SCRIPT = `${RECORD}
[ -d "$s" ] && [ ! -L "$s" ] && [ "$(cat "$s/id" 2>/dev/null)" = "$2" ] && rm -rf "$s"
exit 0`

export const parseFiles = (out: string) => out.split('\n').flatMap((l) => {
  const m = /^(\d+) (\/.+)$/.exec(l)
  return m ? [{ path: m[2]!, size: Number(m[1]) }] : []
})

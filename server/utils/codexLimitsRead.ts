// Refresh of stale Codex limits. Codex only writes its
// limits into a conversation while an agent works, so with no Codex agent
// running an old "limit reached" stayed, even after the provider had reset the
// account early. The Codex app-server answers `account/rateLimits/read`: a
// read of the account's current limits, no model turn, no quota spent. It runs
// on the selected machine for an explicit refresh or a stale "limit reached",
// at most once per 15 minutes per account (per machine while no conversation
// names the account).
//
// The answer is bound to an account by the app-server itself, never by the
// conversations on disk: one short-lived app-server session reads the signed-in
// workspace (`account/read`, `workspaceRouting.chatgptAccountId`), then the
// limits (`accountId` of the answer), then the workspace again, and the three
// must be the same. Nothing logs in, out or refreshes a token.
import { USER_PATH_SETUP } from './agentAvailability'
import type { ExecResult } from './fsx'

export const REFRESH_EVERY_MS = 15 * 60_000

// Ask a short-lived app-server, one request after the other, print its answers
// (ids 1 to 4) and the `account/updated` notifications, quit. `experimentalApi`
// makes `account/read` report the workspace routing. Its standard input stays
// open until the last answer is there (25 s at most for all four).
export const CODEX_LIMITS_SCRIPT = `${USER_PATH_SETUP}
command -v codex >/dev/null 2>&1 || exit 3
out=$(mktemp) || exit 4
trap 'rm -f "$out"' EXIT
i=0
waitfor() { while [ $i -lt 50 ] && ! grep -q "\\"id\\":$1[,}]" "$out"; do sleep 0.5; i=$((i+1)); done; }
{
  printf '%s\\n' '{"method":"initialize","id":1,"params":{"clientInfo":{"name":"wherdr","version":"0"},"capabilities":{"experimentalApi":true,"requestAttestation":false}}}' '{"method":"initialized"}' '{"method":"account/read","id":2,"params":{}}'
  waitfor 2
  printf '%s\\n' '{"method":"account/rateLimits/read","id":3,"params":{"excludeResetCreditDetails":true}}'
  waitfor 3
  printf '%s\\n' '{"method":"account/read","id":4,"params":{}}'
  waitfor 4
} | DISABLE_AUTOUPDATER=1 codex app-server 2>/dev/null > "$out"
grep -E '"id":[1-4][,}]|"method":"account/updated"' "$out"; rm -f "$out"
`

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const validWindow = (w: Json) =>
  Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100 &&
  Number.isSafeInteger(w.windowDurationMins) && w.windowDurationMins > 0 &&
  (w.resetsAt == null || (Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0))
const snake = (w: Json | null | undefined) => (w ? { used_percent: w.usedPercent, resets_at: w.resetsAt, window_minutes: w.windowDurationMins } : null)

// Same bound as a conversation's `creator_account_id` (codexAccount).
const workspaceId = (id: unknown) => (typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : null)

// The signed-in ChatGPT workspace of an `account/read` answer: its routing id
// and ChatGPT user. null: signed out, an API key, or no routing reported.
function seat(result: Json | undefined) {
  const id = result?.account?.type === 'chatgpt' ? workspaceId(result.workspaceRouting?.chatgptAccountId) : null
  return id ? { id, user: typeof result?.userId === 'string' ? result.userId : null } : null
}

const trimSlash = (p: string) => p.replace(/\/+$/, '')

// 'unbound': the app-server's own answers do not agree on one signed-in
// workspace of this machine's Codex folder (signed out, an API key, a switch
// during the read, another profile folder). 'failed': no usable answer.
export type CodexLimitsRead =
  | { outcome: 'ok', line: string, accountId: string }
  | { outcome: 'unbound' | 'failed' }

// The answer as the line a conversation would carry (`event_msg` with
// `rate_limits`), so one parser (lastCodexLimits) reads both. `codexHome`: the
// Codex folder of the machine the read is for; the app-server must run in it.
export function decodeCodexLimits(stdout: string, at: number, codexHome: string): CodexLimitsRead {
  const answers = new Map<number, Json>()
  let updated = false // an `account/updated` came after the first workspace read
  for (const l of stdout.split('\n')) {
    let m: Json
    try { m = JSON.parse(l) } catch { continue }
    if (m && typeof m === 'object' && m.method === 'account/updated') {
      // The routing discovery of the same owner is no change of login.
      if (answers.has(2) && m.params?.reason !== 'workspaceRoutingReady') updated = true
    } else if (m && Number.isInteger(m.id) && m.id >= 1 && m.id <= 4 && !answers.has(m.id)) {
      answers.set(m.id, m)
    }
  }
  const [init, first, limits, last] = [1, 2, 3, 4].map(id => answers.get(id))
  // What each answer says, when it came without an error.
  const result = (a: Json | undefined) => (a && !a.error && a.result && typeof a.result === 'object' ? a.result as Json : null)
  const [initR, firstR, limitsR, lastR] = [init, first, limits, last].map(result)
  // Evidence that the account is not the one asked about outranks a missing or
  // failed answer: a sign-out, a switch, another profile folder or a notice
  // must invalidate whatever was known, even if the limits request failed.
  const home = initR?.codexHome
  const before = firstR ? seat(firstR) : undefined // null: signed in nowhere
  const after = lastR ? seat(lastR) : undefined
  const accountId = limitsR ? workspaceId(limitsR.accountId) : undefined
  if (initR && (typeof home !== 'string' || trimSlash(home) !== trimSlash(codexHome))) return { outcome: 'unbound' }
  if (updated || before === null || after === null) return { outcome: 'unbound' }
  const ids = [before?.id, after?.id, accountId].filter(Boolean)
  if (new Set(ids).size > 1 || (before && after && before.user !== after.user)) return { outcome: 'unbound' }
  if (!initR || !firstR || !limitsR || !lastR) return { outcome: 'failed' }
  if (!before || !after || !accountId) return { outcome: 'unbound' }
  const rl = limitsR.rateLimits
  if (!rl || !(rl.primary || rl.secondary)) return { outcome: 'failed' }
  if ([rl.primary, rl.secondary].some(w => w != null && !validWindow(w))) return { outcome: 'failed' }
  if (rl.rateLimitReachedType != null && typeof rl.rateLimitReachedType !== 'string') return { outcome: 'failed' }
  const c = rl.credits
  if (c != null && (typeof c.hasCredits !== 'boolean' || typeof c.unlimited !== 'boolean')) return { outcome: 'failed' }
  const line = JSON.stringify({ timestamp: new Date(at).toISOString(), payload: { rate_limits: {
    primary: snake(rl.primary), secondary: snake(rl.secondary), rate_limit_reached_type: rl.rateLimitReachedType ?? null,
    ...(c ? { credits: { has_credits: c.hasCredits, unlimited: c.unlimited, balance: c.balance } } : {}),
  } } })
  return { outcome: 'ok', line, accountId }
}

// When each key was last asked: an account's fingerprint once a conversation
// or an earlier read names it, else the machine.
const asked = new Map<string, number>()
export function mayRefresh(key: string, now: number) {
  const last = asked.get(key)
  if (last !== undefined && now - last < REFRESH_EVERY_MS) return false
  asked.set(key, now)
  return true
}
// The account a read has just named counts as asked, for every machine.
export function noteAsked(key: string, now: number) {
  asked.set(key, now)
}

export const runCodexLimits = (run: (script: string) => Promise<ExecResult>) =>
  run(CODEX_LIMITS_SCRIPT).then(r => (r.code === 0 ? r.stdout.toString('utf8') : ''), () => '')

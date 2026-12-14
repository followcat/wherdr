// Synthetic app-server transcript of wherdr's Codex limits read (see
// server/utils/codexLimitsRead.ts): initialize (1), account/read before (2),
// account/rateLimits/read (3), account/read after (4), and the
// `account/updated` notifications that may come between them. No real account
// data: the identifiers are invented by each test.
export interface Seat {
  /** `workspaceRouting.chatgptAccountId`; null: no routing reported. */
  id?: string | null
  /** Sign-in kind of `account`; null: signed out. */
  type?: 'chatgpt' | 'apiKey' | null
  user?: string | null
}

export interface TranscriptOptions {
  /** `codexHome` of the initialize reply. */
  codexHome: string
  before?: Seat
  /** `accountId` of the limits reply; null: absent. Defaults to the `before` workspace. */
  quota?: string | null
  /** Defaults to `before`. */
  after?: Seat
  used?: number | null
  resetsAt?: number
  /** `rateLimitReachedType` of the limits. */
  reached?: string | null
  /** The limits request fails with a JSON-RPC error. */
  limitsError?: boolean
  /** `account/updated` notifications, placed before the first read, between
   * the reads or after the last one. */
  updates?: { at: 'start' | 'between' | 'end', reason: string | null }[]
}

const seatReply = (id: number, s: Seat) => {
  const type = s.type === undefined ? 'chatgpt' : s.type
  return JSON.stringify({ id, result: {
    account: type === 'chatgpt' ? { type, email: null, planType: 'plus' } : type ? { type } : null,
    userId: s.user ?? null,
    requiresOpenaiAuth: true,
    workspaceRouting: s.id ? { chatgptAccountId: s.id, backendOrigin: 'https://example.invalid', accountRoutingOverride: 'NO_CONSTRAINT' } : null,
  } })
}

export function codexTranscript(o: TranscriptOptions): string {
  const before = o.before ?? { id: 'synthetic-workspace' }
  const after = o.after ?? before
  const quota = o.quota === undefined ? before.id ?? null : o.quota
  const note = (at: 'start' | 'between' | 'end') => (o.updates ?? []).filter(u => u.at === at)
    .map(u => JSON.stringify({ method: 'account/updated', params: { authMode: 'chatgpt', planType: 'plus', reason: u.reason } }))
  return [
    JSON.stringify({ id: 1, result: { userAgent: 'wherdr/0', codexHome: o.codexHome, platformFamily: 'unix', platformOs: 'linux' } }),
    ...note('start'),
    seatReply(2, before),
    ...note('between'),
    o.limitsError ? JSON.stringify({ id: 3, error: { code: -32000, message: 'synthetic failure' } }) : JSON.stringify({ id: 3, result: { ...(quota ? { accountId: quota } : {}), rateLimits: {
      primary: { usedPercent: o.used === undefined ? 3 : o.used, windowDurationMins: 300, resetsAt: o.resetsAt ?? 1_800_000_000 },
      secondary: null, rateLimitReachedType: o.reached ?? null,
    } } }),
    seatReply(4, after),
    ...note('end'),
  ].join('\n')
}

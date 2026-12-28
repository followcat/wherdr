// The skeleton shared by the per-agent conversation readers (Hermes, OpenCode,
// Gemini, pi): a small LRU cache, a chat page that survives a failed read, the
// backwards search and a model label.
import type { ChatItem, ChatResponse, ModelInfo } from '../../shared/types'
import { isAgentMessage } from '../../shared/agentMessage'
import { excerpt, matchAt } from '../../shared/searchText'
import { rawOf } from './agentMessages'
import { HerdrError } from './herdr'
import { ompModelLabel } from './models'
import { type PageOptions, type PageStep, pageSteps } from './stepPages'

export const CACHE_ENTRIES = 8

// File really missing, as opposed to a failed read (SSH cut,
// timeout): only absence means "no conversation". Remotely,
// Shell reads use an explicit missing-path exit code; retain the message
// fallback for other remote filesystem implementations.
export function isMissing(e: unknown): boolean {
  const err = e as { code?: string, message?: string } | null
  if (!err) return false
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return true
  return err.code === 'remote' && /no such file|not a directory|introuvable/i.test(err.message || '')
}

export const str = (v: unknown) => (typeof v === 'string' ? v : '')
export const firstLine = (s: string) => s.trim().split('\n')[0]!.slice(0, 300)

// Sets `key` as the most recent entry; past `limit`, the oldest goes.
export function remember<T>(cache: Map<string, T>, key: string, value: T, limit = CACHE_ENTRIES) {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > limit) cache.delete(cache.keys().next().value!)
}

export const modelInfo = (id: string | null | undefined): ModelInfo | null => (id ? { id, label: ompModelLabel(id) } : null)

export interface ChatDoc { steps: PageStep[], size: number, gen: string }

// Chat pages that remember the newest token of each conversation (`key`): a
// read that fails later (a busy or moving database, a dropped connection)
// leaves a client that still holds it its view. `known` turns an error into a
// reply (not found, unsupported); null from `read`: no such conversation.
export function createChatReplies(what: string) {
  const lastGood = new Map<string, string>()
  return async (key: string, at: { session: string, file: string }, opts: PageOptions,
    read: () => Promise<ChatDoc | null>, known: (e: unknown) => ChatResponse | undefined): Promise<ChatResponse> => {
    try {
      const doc = await read()
      if (!doc) return { available: false, reason: 'not_found' }
      const reply = { ...pageSteps(doc.steps, { file: at.file, size: doc.size, gen: doc.gen }, opts), session: at.session }
      if (opts.before == null && reply.token) remember(lastGood, key, reply.token)
      return reply
    } catch (e) {
      const r = known(e)
      if (r) return r
      if (opts.before == null && opts.since && lastGood.get(key) === opts.since) {
        return { available: true, session: at.session, file: at.file, token: opts.since, unchanged: true }
      }
      throw new HerdrError('internal', `Unable to read ${what} conversation`)
    }
  }
}

export interface StepHit { role: ChatItem['role'], text: string, excerpt: string, ts: string | null, offset: number, raw?: string }

// The newest user and assistant lines that match, at most 8, newest first;
// `limited` when the deadline or the cap stopped the search before the start.
export function searchSteps(steps: PageStep[], text: string, deadline: number, kind: string) {
  const hits: StepHit[] = []
  for (let i = steps.length - 1; i >= 0; i--) {
    if (Date.now() >= deadline) return { hits, limited: true, kind }
    for (const item of steps[i]!.items) {
      if (item.role !== 'user' && item.role !== 'assistant' && !isAgentMessage(item)) continue
      const at = matchAt(item.text || '', text)
      if (at < 0) continue
      hits.push({ raw: rawOf(item), role: item.role, text: item.text!.slice(0, 180), excerpt: excerpt(item.text!, at, 120, text), ts: item.ts ?? null, offset: steps[i]!.idx })
      if (hits.length === 8) return { hits, limited: i > 0, kind }
    }
  }
  return { hits, limited: false, kind }
}

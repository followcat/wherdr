import { effectScope } from 'vue'
import type { Pane, ChatResponse } from '#shared/types'
import { chatIntentKey, createChatIntentCache, withDeadline } from '~/utils/chatIntent'
import { CHAT_READ_MS, tailQuery } from '~/utils/chatTail'
import { chatIdentityKey, peekKeptChat } from '~/utils/chatKeep'

// The speculative read shares the tail read's deadline (CHAT_READ_MS): the
// caller's abort still wins, and a read that simply never settles cannot hold
// ChatView's one-at-a-time loader behind it.
const cache = createChatIntentCache((pane, query, signal) => {
  const startedAt = performance.now()
  const read = api<ChatResponse>(`/api/chat?${query}&ahead=1`, undefined, withDeadline(signal, CHAT_READ_MS))
  if (import.meta.dev) read.then(() => console.debug(`[chat] preload request: ${Math.round(performance.now() - startedAt)} ms`), () => {})
  return read
})
let watching = false
// Command Code is never guessed: a speculative tail cannot prove it came
// from the live process the pane now shows (its selection is only bound by
// the identity server on a real read). OpenCode is the same: its session
// is selected only by the foreground process's own cwd and start, not by
// a speculative tail.
const allowed = (pane: Pane) => !locked.value && !netDown.value && !offlineView.value && !connecting.value
  && eventsOpen.value && !paneStale(pane) && Boolean(pane.agent) && pane.agent !== 'cmd' && pane.agent !== 'opencode'
const key = (pane: Pane) => chatIntentKey(pane, herdrState.value.session)
const keepKey = (pane: Pane) => chatIdentityKey({
  pane: pane.id, session: herdrState.value.session, agent: pane.agent, coreAddress: pane.coreAddress,
  agentSession: pane.agentSession, machine: pane.machine, bornAt: pane.bornAt,
})
// The read a preload asks for: with a kept conversation (a tab switch back),
// its token and count, so the server answers a delta or "unchanged" instead of
// the whole list — ChatView then restores that same list on mounting.
function preloadQuery(pane: Pane): string {
  const kept = peekKeptChat(keepKey(pane))
  if (!kept || kept.tailStart === null) return tailQuery(pane.id, { token: '', tailStart: null, tail: [] }).toString()
  return tailQuery(pane.id, { token: kept.token, tailStart: kept.tailStart, tail: kept.tail }).toString()
}

export function useChatIntent() {
  if (!watching) {
    watching = true
    effectScope(true).run(() => {
      // Outlive individual cards so lock/reconnect always invalidates pending reads.
      watch([locked, netDown, offlineView, connecting, eventsOpen, () => herdrState.value.session], () => cache.clear(), { flush: 'sync' })
      watch(() => JSON.stringify([herdrState.value.panes.map(key), herdrState.value.machines?.map(m => [m.key, m.status])]), () => cache.clear(), { flush: 'sync' })
    })
  }
  return {
    preload: (pane: Pane) => { if (allowed(pane)) cache.preload(key(pane), pane.id, preloadQuery(pane)) },
    take: async (pane: Pane) => {
      if (!allowed(pane)) return undefined
      const identity = key(pane)
      const response = await cache.take(identity)
      return allowed(pane) && key(pane) === identity ? response : undefined
    },
  }
}

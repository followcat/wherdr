// The link back of a quote taken into another conversation ("in <name>@<code>",
// shared/reference.ts): which live pane it names, and the message to show
// there once its conversation is open (ChatView consumes it).
import { ref } from 'vue'
import type { Reference } from '#shared/reference'

interface PaneLike { id: string, agentSession?: string | null }
export type RefTarget<P extends PaneLike> =
  | { kind: 'here' }
  | { kind: 'pane', pane: P }
  | { kind: 'offline', pane: P }
  | { kind: 'closed' }

// Same reduction as refSource: lower-case hex characters only.
const hex = (s: string | null | undefined) => String(s || '').toLowerCase().replace(/[^0-9a-f]/g, '')

// Where a sent reference points: this conversation (no source, or its own
// session), another live pane (offline when its machine cannot be reached),
// or none (closed, or a session the app no longer knows).
export function refTarget<P extends PaneLike>(r: Reference, here: PaneLike, panes: readonly P[], offline: (p: P) => boolean): RefTarget<P> {
  const code = r.src?.session
  if (!code || hex(here.agentSession).startsWith(code)) return { kind: 'here' }
  const pane = panes.find(p => p.id !== here.id && hex(p.agentSession).startsWith(code))
  if (!pane) return { kind: 'closed' }
  return offline(pane) ? { kind: 'offline', pane } : { kind: 'pane', pane }
}

// The message to show in a pane once its conversation is loaded.
export const refJump = ref<{ pane: string, ref: Reference } | null>(null)
export function takeRefJump(paneId: string): Reference | null {
  const j = refJump.value
  if (!j || j.pane !== paneId) return null
  refJump.value = null
  return j.ref
}

// Whole outputs fetched for cut list replies (server/utils/chatTrim.ts), kept
// for the app session, per pane and identity. Plain state, no imports, so a
// test's setup can start each test empty and composables/useChatOut.ts reads it.
import type { OutRef } from './chatOut'

export const outKey = (pane: string, ref: OutRef) => `${pane}|${ref.rev}|${ref.key}`

// `${pane}|${rev}|${key}` -> the whole text fetched for it.
export const fullTexts = new Map<string, string>()
export const busyOuts = new Set<string>()
// A refusal (the transcript moved on, the server forgot it): the list is due to
// be reloaded. Kept so the control does not retry on every render.
export const refusedOuts = new Set<string>()

export function clearOutStore(): void {
  fullTexts.clear()
  busyOuts.clear()
  refusedOuts.clear()
}

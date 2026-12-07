// A `choices` card in the conversation (utils/markdown.ts, ChatView.vue).
import { refsIn, sameRef, type Reference } from '../../shared/reference'

// The answer a message gives to `ref`: its words after that reference line, or null.
export function answerTo(text: string, ref: Reference): string | null {
  const refs = refsIn(text)
  const i = refs.findIndex(r => sameRef(r, ref))
  return i < 0 ? null : text.slice(refs[i]!.end, refs[i + 1]?.start ?? text.length).trim()
}

// The answer the card shows as given: the first message of `texts` that answers
// `ref` (sent ones first, then the ones still on their way). One on its way
// counts too, so a second tap cannot send another; cancelled, it is gone from
// `texts` and the card is live again.
export function givenAnswer(texts: string[], ref: Reference): string | null {
  for (const text of texts) {
    const a = answerTo(text, ref)
    if (a !== null) return a
  }
  return null
}

// How long after the finger went down on an option its click still belongs to it.
export const PRESS_MS = 1500

// The option a click answers. A finger's click comes after the press, and on a
// phone the page may move in between (the message field folding when it loses
// focus, a scroll): the click then lands beside the option touched, or on
// another one. So a pointer's click answers the option it went down on, if
// any, never the one it lands on; a keyboard's click (no press) answers the
// option it is on.
export function tappedChoice<T>(pressed: { el: T | null, at: number } | null, clicked: T | null, now: number, pointer: boolean): T | null {
  if (!pointer) return clicked
  return pressed && now - pressed.at >= 0 && now - pressed.at < PRESS_MS ? pressed.el : clicked
}

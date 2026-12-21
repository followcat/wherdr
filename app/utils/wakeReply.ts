// A coordinator's reply to a wake is a message to the user. Only a routine
// one-liner may fold under its wake row ("Nothing new, …"): a single short
// line, with no link and no question. A reply with a `wherdr` block (choices,
// task, status, ui action), a link or more than one line always shows in full.
const SHORT = 160
const LINK = /https?:\/\/|\]\(|#\/\w/
// A question: a `?` that ends a sentence, its Markdown emphasis left out
// (`**Retry it?**`, `Retry it? It failed twice.`, `(retry it?)`).
export const asksQuestion = (text: string) => /\?(?=[\s)"»]|$)/.test(text.replace(/[*_`#>]+/g, ''))
export function foldableReply(text: string): boolean {
  const t = text.trim()
  return !!t && t.length <= SHORT && !t.includes('\n') && !t.includes('```') && !LINK.test(t) && !asksQuestion(t)
}

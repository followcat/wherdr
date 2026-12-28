// Text helpers of the references (shared/reference.ts), and the marker that
// replies to a whole agent message used before them:
//   ↳ En réponse à ton message de 14:32 (« Je propose deux options : … »)
//   <empty line>
//   the reply
// Nothing writes it any more; a message already sent still shows it as a
// small clickable quote box.

export interface ReplyTarget {
  time: string // displayed time of the original message ("14:32")
  excerpt: string // readable excerpt, already truncated
}

// Readable text of a markdown message: without code tags, links, headings,
// emphasis (markers at a word's edge only: `max_retry_count` stays), table
// rules and cell bars, and on a single line.
export function plainText(md: string): string {
  return String(md || '')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/`/g, '')
    .replace(/(^|[^\w*~])(\*\*|__|\*|_|~~)(?=[^\s*_~])/g, '$1')
    .replace(/([^\s*_~])(\*\*|__|\*|_|~~)(?=$|[^\w*~])/g, '$1')
    .replace(/[«»“”"]/g, '\'')
    .replace(/\s+/g, ' ')
    .trim()
}

// A cut never splits an emoji (a surrogate pair): half of one comes back from
// the terminal as U+FFFD, and the excerpt then no longer matches its source.
const low = (s: string, i: number) => /[\uDC00-\uDFFF]/.test(s[i] || '')
export const sliceStart = (s: string, end: number) => s.slice(0, low(s, end) ? end - 1 : end)
export const sliceEnd = (s: string, start: number) => s.slice(low(s, start) ? start + 1 : start)

// Cuts at `max` characters at most, on a word end if possible, with "…".
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  const cut = sliceStart(s, Math.max(1, max - 1))
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`
}

// Keeps the start and the end, cut at words: "<start>… <end>" in `max`
// characters at most, so the agent knows exactly which passage is meant.
export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s
  const room = max - 2 // "… "
  const startLen = Math.ceil(room / 2)
  const start = truncate(s, startLen + 1).replace(/…$/, '')
  let end = sliceEnd(s, s.length - (room - start.length))
  const space = end.indexOf(' ')
  if (space >= 0 && space < end.length * 0.4) end = end.slice(space + 1)
  return `${start}… ${end.replace(/^[\s,;:.]+/, '')}`
}

// Both languages are recognized (the app language may have changed since).
const MARKER_RE = /^↳ (?:En réponse à ton message de|Replying to your message from) (\d{1,2}[:h.]\d{2}(?:\s?[AaPp][Mm])?) \((?:« (.*) »|"(.*)")\)[ \t]*(?:\r?\n|$)/

// User message starting with a marker: quote + body.
export function parseReply(text: string): { reply: ReplyTarget, body: string } | null {
  const m = MARKER_RE.exec(String(text || ''))
  if (!m) return null
  const excerpt = m[2] ?? m[3] ?? ''
  return { reply: { time: m[1]!, excerpt }, body: text.slice(m[0].length).replace(/^\s*\n/, '').trim() }
}

const norm = (s: string) => plainText(s).toLowerCase()

// Original message of a quote, among the agent replies shown: the one with
// the code the reference carries (`id`, `rid` of a reply: shared/reference.ts
// messageId);
// without a code, or with one no reply shown has, same time and text
// containing the excerpt; failing that the excerpt alone, then the time
// alone. The most recent before the reply (index `before`) wins.
export function findReplyOrigin<T extends { time: string | null, text: string, rid?: string }>(list: T[], r: ReplyTarget & { id?: string | null }, before = list.length): T | null {
  // Part before the first "…": start of the message, or of a "start… end" passage.
  const bit = norm(r.excerpt.split('…')[0]!).slice(0, 60)
  const cands = list.slice(0, before).reverse()
  const hasBit = (x: T) => Boolean(bit) && norm(x.text).includes(bit)
  const coded = r.id ? cands.filter(x => x.rid === r.id) : []
  return coded.find(x => x.time === r.time) || coded[0]
    || cands.find(x => x.time === r.time && hasBit(x))
    || cands.find(hasBit)
    || cands.find(x => x.time === r.time)
    || null
}

// The marker at the start of an already normalized text (one line, lowercase).
export const OLD_MARKER_START = /^↳ (?:en réponse à ton message de|replying to your message from) .*?(?: »|")\)\s*/

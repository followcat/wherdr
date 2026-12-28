import type { ChatItem, MessageSender } from './types'

// A message another terminal sent with `hc send`: herdr-core types it into the
// agent as <hc from="t7 review" reach="…">…</hc> (any attributes, in any order;
// `from` is an address, `machine/t7` from another machine, with the terminal's
// name when it has one). In the conversation it is another agent's message
// (a notice, ChatView.vue), never the user's. omp's own notices may have the
// same name, without a `from`.
export const AGENT_MESSAGE = 'hc'
export const isAgentMessage = <T extends Pick<ChatItem, 'role' | 'name' | 'from'>>(i: T): i is T & { from: string } => i.role === 'notice' && i.name === AGENT_MESSAGE && Boolean(i.from)

const OPEN = /\s*<hc((?:\s+[\w-]+="[^"]*")+)\s*>/y
const ADDRESS = /^(?:[^\s/]+\/)?t[0-9a-z]+(?: \S.*)?$/
const TAGS = /<hc\s[^>]*>|<\/hc>/g
const CLOSE = '</hc>'
// What omp puts before a message that arrives while it works.
const OMP_NOTE = /^<system-notice>\s*User interjection during work[^<]*<\/system-notice>\s*(?=<hc\s)/
// Claude Code's paste wrapper (a long send is a paste), and the image tags before the text.
const PASTE = /<pasted_content(?:\s[^>]*)?>\n?|\n?<\/pasted_content(?:\s[^>]*)?>/g
const IMAGE_TAGS = /^(?:\s*\[Image #\d+(?:, \d+x\d+)?\])+/

// What was typed, without what the agent put around it.
export const typedText = (raw: string) => raw.replace(PASTE, '').replace(IMAGE_TAGS, '').trim().replace(OMP_NOTE, '')

// The opening tag at `at` (spaces before it skipped): its sender, and where its text starts.
function openAt(text: string, at: number): { from: string, start: number } | null {
  OPEN.lastIndex = at
  const from = /\sfrom="([^"]*)"/.exec(OPEN.exec(text)?.[1] ?? '')?.[1]?.trim()
  return from && ADDRESS.test(from) ? { from, start: OPEN.lastIndex } : null
}

// Where the message opened just before `start` closes, -1 when it does not. A
// closing tag ends it only when nothing, or another message, follows: a message
// may quote whole wrappers, or one tag alone.
function closeOf(text: string, start: number): number {
  let depth = 1, early = false, unclosed = -1
  TAGS.lastIndex = start
  for (let m = TAGS.exec(text); m; m = TAGS.exec(text)) {
    if (m[0] !== CLOSE) { depth++; continue }
    depth--
    const end = m.index + CLOSE.length
    if (end !== text.length && !openAt(text, end)) { early ||= depth <= 0; continue }
    // Words after a first closing tag, then a whole wrapper: the user's own text.
    if (early ? depth < 0 : depth === 0) return m.index
    if (unclosed < 0) unclosed = m.index
  }
  return early ? -1 : unclosed
}

// The agent message `raw` is; null when it holds anything else: the user may quote a
// wrapper in their own words, and a broken or unknown one stays as it is.
// herdr-core does not escape what it wraps: several wrappers in one text are one
// message from the first one's sender (a body may close its wrapper and open one
// "from" another), unless Claude's queue shows them apart (transcripts.ts).
export function agentMessage(raw: string): { from: string, text: string } | null {
  if (!raw.includes('<hc ')) return null
  const text = typedText(raw)
  let first: { from: string, start: number } | undefined, last = -1
  for (let at = 0; at < text.length;) {
    const open = openAt(text, at), end = open ? closeOf(text, open.start) : -1
    if (!open || end < 0) return null
    first ??= open
    last = end
    at = end + CLOSE.length
  }
  return first ? { from: first.from, text: text.slice(first.start, last).trim() } : null
}

// Markdown drops HTML it does not know: an `<hc …>` or `</hc>` left in an agent message's
// body (several wrappers in one text, or one written as an example) goes in inline code,
// so the open notice reads as its folded line does. Those already in code stay as they are.
export const showWrappers = (text: string) =>
  text.replace(/(`+)[\s\S]*?\1|<\/?hc\b[^>\n]*>/g, m => (m.startsWith('`') ? m : `\`${m}\``))

// The address in `from`, without the terminal's name.
export const senderAddress = (from: string) => from.split(' ')[0]!
// Who sent it, before the server names it (server/utils/agentSenders.ts).
export const senderOf = (i: Pick<ChatItem, 'from' | 'sender'>): MessageSender => i.sender ?? { name: i.from ?? '' }

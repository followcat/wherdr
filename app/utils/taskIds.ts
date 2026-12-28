// Task ids written in a conversation (WHR-861, **WHR-855**): each one whose key
// is a known project's shows as that project's key badge, a tap opening the
// task's sheet (NoteBadge.vue, as a note's [[KEY-12]]). Agent replies are
// marked in their rendered HTML (ChatMarkdown.vue), the user's own words as
// text parts (QuotedText.vue). The text itself never changes: copy, quote and
// read-aloud keep the plain id.

import { marked } from 'marked'

// KEY-<number>: KEY 2 to 8 capitals or digits, a capital first, standing alone
// (not WHR-12a, x-WHR-12, WHR-12-3 or a file name like WHR-12.md).
const TASK_ID = /(?<![\w-])([A-Z][A-Z0-9]{1,7})-\d+(?![\w-]|\.\w)/g

export type TaskIdPart = string | { id: string, key: string }

// The text cut around its task ids of a known key; unknown keys stay text.
export function taskIdParts(text: string, known: (key: string) => boolean): TaskIdPart[] {
  const parts: TaskIdPart[] = []
  let at = 0
  for (const m of text.matchAll(TASK_ID)) {
    if (!known(m[1]!)) continue
    if (m.index > at) parts.push(text.slice(at, m.index))
    parts.push({ id: m[0], key: m[1]! })
    at = m.index + m[0].length
  }
  if (at < text.length) parts.push(text.slice(at))
  return parts
}

// Plain text as the user typed it (Markdown not rendered): the same parts,
// what Markdown would make code or a link kept whole as text. marked's own
// lexer finds them (every fence, code span, link and autolink form, raw HTML);
// a reference definition (`[ref]: https://…`) it does not hand back.
const LITERAL_TOKENS = new Set(['code', 'codespan', 'link', 'html'])
const DEFINITION = /^[ \t>]*\[[^\]\n]+\]:[^\n]*/gm
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Where a token's raw text stands in `text`, from `from`: inside a list item or
// a quote marked hands it back without the indent or `>` of its lines. The
// first match wins, indented or not: an exact copy further on is another token.
function findRaw(text: string, raw: string, from: number): [number, number] | null {
  const re = new RegExp(raw.split('\n').map(escapeRe).join('\\n[ \\t>]*'), 'g')
  re.lastIndex = from
  const m = re.exec(text)
  return m ? [m.index, m.index + m[0].length] : null
}
export function plainTaskIdParts(text: string, known: (key: string) => boolean): TaskIdPart[] {
  if (!/[A-Z0-9]-\d/.test(text)) return text ? [text] : []
  const ranges: [number, number][] = [...text.matchAll(DEFINITION)].map(m => [m.index, m.index + m[0].length])
  let cursor = 0
  marked.walkTokens(marked.lexer(text, { gfm: true }), (t) => {
    if (!LITERAL_TOKENS.has(t.type) || !t.raw) return
    const found = findRaw(text, t.raw, cursor)
    if (!found) return
    ranges.push(found)
    cursor = found[1]
  })
  ranges.sort((a, b) => a[0] - b[0])
  const parts: TaskIdPart[] = []
  const add = (p: TaskIdPart) => {
    if (typeof p === 'string' && typeof parts.at(-1) === 'string') parts[parts.length - 1] += p
    else if (p) parts.push(p)
  }
  let at = 0
  for (const [from, to] of [...ranges, [text.length, text.length] as [number, number]]) {
    if (from > at) taskIdParts(text.slice(at, from), known).forEach(add)
    if (to > at) add(text.slice(Math.max(at, from), to))
    at = Math.max(at, to)
  }
  return parts
}

// Never inside code, a link or a control, nor a `wherdr` block's cards.
const SKIP = 'code, pre, a, button, .wherdr-block, .w-choices, .w-questions, .code-block, .md-task-id'

// Replaces each task id of a known key in `root`'s text by an empty
// `span.md-task-id` (data-task, data-key) that the caller fills with its badge.
// Returns the new slots; ids already marked are left alone, so it can run again
// once more keys are known.
export function markTaskIds(root: HTMLElement, known: (key: string) => boolean): HTMLElement[] {
  const doc = root.ownerDocument
  const texts: Text[] = []
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/[A-Z0-9]-\d/.test(n.nodeValue || '') && !n.parentElement?.closest(SKIP)) texts.push(n as Text)
  }
  const slots: HTMLElement[] = []
  for (const text of texts) {
    const parts = taskIdParts(text.nodeValue || '', known)
    if (parts.length === 1 && typeof parts[0] === 'string') continue
    text.replaceWith(...parts.map((p) => {
      if (typeof p === 'string') return p
      const slot = doc.createElement('span')
      slot.className = 'md-task-id'
      slot.dataset.task = p.id
      slot.dataset.key = p.key
      slot.textContent = p.id
      slots.push(slot)
      return slot
    }))
  }
  return slots
}

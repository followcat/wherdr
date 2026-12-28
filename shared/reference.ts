// One syntax for everything a message of the user refers to: an agent message,
// a point of it (a question, a list item, a selected passage), a row of a
// decision table, or a task (older messages). A reference is one whole
// line, the answer goes on the lines below it:
//   ↳ Quote message 11:37 : I can merge the PR —
//   Go ahead.
//   ↳ Quote decision 11:37 #3 : Publish the release notes on the site? —
//   No
// - It starts with "↳ " in the first column and ends with " —" at the end of
//   the line, and only there: an excerpt may hold dashes of its own.
// - `<type> <reference> : <excerpt>`: the types below, in English whatever the
//   language of the interface (the agent reads them, and one spelling is one
//   thing to recognize); the time shown on the message, then "#" and the
//   number of the row (or rows, "#1-4", "#1,4") for a decision table (for a
//   message, the rank of the card answered, from the second one), then
//   "~" and a short code (messageId): what tells apart two messages of the same
//   minute, or two tables of one message; a point cut in its middle adds "."
//   and a code of its whole text, so two points with the same start and end
//   stay two. The app reads it, nobody else has to.
// - Then, for a quote taken into another conversation (a new agent), "in
//   <name>@<code>": the source pane's name, for the reader and the agent, and
//   8 hex characters of its agent session, what the app follows (pane ids are
//   positional and reused after a close). A line without it is of the same
//   conversation, as every line written before.
// - The excerpt is plain text on one line, cut with "…" when long: the time
//   and the number find the message, the excerpt says which part of it.
// - Task references keep their own labels, in both languages ("↳ Decision:
//   <task> —", "↳ Décision : <task> —"): herdr-projects 0.2's task actions
//   wrote them, and messages sent then still show them as references.
// Any other line is the user's own text, a "↳" typed by hand included.
import { OLD_MARKER_START, plainText, sliceStart, truncate, truncateMiddle } from './replyQuote'

export type RefKind = 'message' | 'point' | 'decision' | 'decisions' | 'task'
export interface Reference {
  kind: RefKind
  // Task action as written ("Decision:", "Retour sur"); '' for a quote.
  label: string
  time: string | null
  // Row of a decision table ("3"), or its rows ("1-4", "1,4").
  n: string | null
  // Which message, and which of its decision tables (messageId, tableId).
  // Null for a task, and for a line written without one.
  id: string | null
  excerpt: string
  // Conversation the quote was taken from, when it is another one.
  src?: RefSource
}
// The source conversation: its pane's name and the first 8 hex characters
// of its agent session.
export interface RefSource { name: string, session: string }

// Longest excerpt of a whole message or of a whole decision table (its
// start), and of a point, a passage or a row (its start and its end). Short:
// on a phone a reference should stay two or three lines of the field.
export const MESSAGE_MAX = 80
export const POINT_MAX = 120
// Longest passage a quote carries into a new agent, which cannot read the
// source conversation, and longest source name.
export const PASSAGE_MAX = 2000
export const SOURCE_NAME_MAX = 32

const TIME = String.raw`\d{1,2}[:h.]\d{2}(?:\s?[AaPp][Mm])?`
// Characters of a message's code; a table after the first adds its rank ("k3f2").
const ID_CHARS = 3
const SESSION_CHARS = 8
// Groups: 1 = head up to the excerpt, 2 = kind, 3 = time, 4 = number, 5 = code,
// 6 = source name, 7 = source session, 8 = excerpt, 9 = tail.
const QUOTE_RE = new RegExp(`^(↳ Quote (message|point|decisions?)(?: (${TIME}))?(?: #(\\S+))?(?: ~([0-9a-z]{${ID_CHARS}}\\d*(?:\\.[0-9a-z]{${ID_CHARS}})?))?(?: in ([^@:\\s](?:[^@:]*?[^@:\\s])?)@([0-9a-f]{${SESSION_CHARS}}))? : )(\\S.*?)( —[ \\t]*)$`)
export const TASK_LABELS = ['Decision:', 'Décision :', 'Problem:', 'Problème :', 'Question:', 'Question :', 'Detail on', 'Précision sur', 'Feedback on', 'Retour sur'] as const
// Groups: 1 = head, 2 = label, 3 = task, 4 = tail.
const TASK_RE = new RegExp(`^(↳ (${TASK_LABELS.join('|')}) )(\\S.*?)( —[ \\t]*)$`)

const oneLine = (s: string) => String(s || '').replace(/\s+/g, ' ').trim()
const clean = (time: string | null | undefined) => oneLine(time || '') || null

// Code of an agent message: three characters from its time stamp and its
// first words, so the same on every device, whatever the excerpt shows and
// whatever the agent writes after them.
function code(stamp: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < stamp.length; i++) h = Math.imul(h ^ stamp.charCodeAt(i), 0x01000193)
  return ((h >>> 0) % 36 ** ID_CHARS).toString(36).padStart(ID_CHARS, '0')
}
export const messageId = (m: { ts: string | null, text: string }) => code(`${m.ts || ''}|${m.text.slice(0, 32)}`)
// Code of the decision table of rank `table` (from 1) in its message: the
// first one keeps the code of the message, a table added later changes nothing.
export const tableId = (id: string | null | undefined, table = 1) => (id && table > 1 ? `${id}${table}` : id || null)
// The message a code belongs to.
export const messageOf = (id: string) => id.slice(0, ID_CHARS)

// Source of a quote taken into another conversation; null without a session
// to follow. The name loses what would end it early ("@", ":") and stays short.
export function refSource(name: string | null | undefined, agentSession: string | null | undefined): RefSource | null {
  const session = String(agentSession || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, SESSION_CHARS)
  if (session.length < SESSION_CHARS) return null
  const label = truncate(oneLine(String(name || '').replace(/[@:—↳]/g, ' ')), SOURCE_NAME_MAX)
  return { name: label || 'agent', session }
}

// Whole agent message: the start of its readable text.
// Its cards (```wherdr blocks) are not words of it.
export function messageRef(markdown: string, time?: string | null, id?: string | null): Reference {
  const text = String(markdown || '').replace(/^```wherdr[ \t]*\n[\s\S]*?^```[ \t]*$/gm, '')
  return { kind: 'message', label: '', time: clean(time), n: null, id: id || null, excerpt: truncate(plainText(text), MESSAGE_MAX) || '…' }
}
// A question, a point or a selected passage, as the reader sees it.
export function pointRef(text: string, time?: string | null, id?: string | null): Reference {
  const whole = oneLine(text)
  const excerpt = truncateMiddle(whole, POINT_MAX)
  return { kind: 'point', label: '', time: clean(time), n: null, id: id && excerpt !== whole ? `${id}.${code(whole)}` : id || null, excerpt }
}
// Row `n` of a decision table, or the whole table (`n`: "1-4", `text`: its questions).
export function decisionRef(n: string, text: string, time?: string | null, all = false, id?: string | null): Reference {
  // The row numbers already say which rows: the first questions are enough.
  const excerpt = all ? truncate(oneLine(text), MESSAGE_MAX) : truncateMiddle(oneLine(text), POINT_MAX)
  return { kind: all ? 'decisions' : 'decision', label: '', time: clean(time), n: n.replace(/\s+/g, ''), id: id || null, excerpt }
}
export function taskRef(label: typeof TASK_LABELS[number], task: string): Reference {
  return { kind: 'task', label, time: null, n: null, id: null, excerpt: oneLine(task) }
}

// The line as sent. '' when there is nothing to quote.
export function refLine(r: Reference): string {
  if (!r.excerpt) return ''
  if (r.kind === 'task') return `↳ ${r.label} ${r.excerpt} —`
  return `↳ Quote ${r.kind}${r.time ? ` ${r.time}` : ''}${r.n ? ` #${r.n}` : ''}${r.id ? ` ~${r.id}` : ''}${r.src ? ` in ${r.src.name}@${r.src.session}` : ''} : ${r.excerpt} —`
}

// First message of a new agent asked about a passage of another conversation:
// the reference with its source, the whole passage as "> " lines (capped,
// since the new agent cannot read the source), and an empty line for the
// question. '' when there is nothing to quote. Without a source (a pane with no
// agent session yet) the line names none: the passage still carries the quote.
export function quoteForNewAgent(ref: Reference, src: RefSource | null, passage: string): string {
  const line = refLine(src ? { ...ref, src } : ref)
  if (!line) return ''
  const body = String(passage || '').replace(/\r\n?/g, '\n').trim()
  const capped = body.length > PASSAGE_MAX ? `${sliceStart(body, PASSAGE_MAX - 1).trimEnd()}…` : body
  const quoted = capped ? capped.split('\n').map(l => (l.trim() ? `> ${l}` : '>')).join('\n') : ''
  return quoted ? `${line}\n${quoted}\n\n` : `${line}\n\n`
}

// A line cut where a field draws it: what introduces the excerpt, the
// excerpt, and the closing dash.
export interface RefParts { ref: Reference, head: string, tail: string }
export function refParts(line: string): RefParts | null {
  const q = QUOTE_RE.exec(line)
  if (q) {
    const kind = q[2] as RefKind
    // A row number belongs to a decision, and a decision has one; a message
    // may carry the rank of the card answered (ChatView.vue choiceRef), a point none.
    const table = kind === 'decision' || kind === 'decisions'
    if (table ? !q[4] : q[4] && (kind !== 'message' || !/^\d+$/.test(q[4]))) return null
    const ref: Reference = { kind, label: '', time: clean(q[3]), n: q[4] ?? null, id: q[5] ?? null, excerpt: q[8]! }
    if (q[6] && q[7]) ref.src = { name: q[6], session: q[7] }
    return { ref, head: q[1]!, tail: q[9]! }
  }
  const t = TASK_RE.exec(line)
  return t ? { ref: { kind: 'task', label: t[2]!, time: null, n: null, id: null, excerpt: t[3]! }, head: t[1]!, tail: t[4]! } : null
}
export const parseRef = (line: string): Reference | null => refParts(line)?.ref ?? null
export const isRefLine = (line: string) => refParts(line) !== null

// The same thing referred to. The codes say whether it is the same message
// and table; a reference written without one is told by its time, and one
// written without a time (a message that has none) matches any. A quote of
// another conversation is never the same as one of this conversation.
// A point's code of its whole text counts only when both have one (a line
// sent before it existed has none).
const norm = (s: string | null) => oneLine(s || '').toLowerCase()
function sameId(a: string, b: string): boolean {
  const [x, px] = a.split('.')
  const [y, py] = b.split('.')
  return x === y && (!px || !py || px === py)
}
export function sameRef(a: Reference, b: Reference): boolean {
  return a.kind === b.kind && (a.src?.session ?? '') === (b.src?.session ?? '') && norm(a.label) === norm(b.label) && norm(a.n) === norm(b.n) && norm(a.excerpt) === norm(b.excerpt)
    && (a.id && b.id ? sameId(a.id, b.id) : !a.time || !b.time || a.time === b.time)
}

// References of a text, with their place: `end` includes the line break.
export interface TextRef extends Reference { start: number, end: number }
export function refsIn(text: string): TextRef[] {
  const out: TextRef[] = []
  let pos = 0
  const all = String(text || '')
  for (const line of all.split('\n')) {
    const ref = line.startsWith('↳') ? parseRef(line) : null
    if (ref) out.push({ ...ref, start: pos, end: Math.min(all.length, pos + line.length + 1) })
    pos += line.length + 1
  }
  return out
}

// Text that came from elsewhere (pasted, dropped): a line of it that reads as
// a reference gets a "\" before its "↳", so it stays the plain text it is.
// Only what wherdr's own buttons write is a reference. A character that
// shows, not a space: sending and the agents' transcripts trim a message.
export function unreference(text: string): string {
  if (!text.includes('↳')) return text
  // An indented line too: sending trims the message, its first line included.
  return text.split('\n').map((l) => {
    const line = l.trimStart()
    return line.startsWith('↳') && isRefLine(line.replace(/\r$/, '')) ? `${l.slice(0, l.length - line.length)}\\${line}` : l
  }).join('\n')
}

// Two texts already normalized (one line, lowercase) that are one message:
// the reference each starts with is the same one, and `sameWords` holds for
// what follows it. Without this, "Yes" under one reference would pass for
// "Yes" under another, and two answers to one message for each other (a
// comparison only looks at the first characters). A text cut short (a line
// of the agent's screen) may have lost the end of its reference: it is then
// compared as it is.
const LEAD_RE = new RegExp(`^↳ (?:quote (?:message|point|decisions?)|${TASK_LABELS.join('|').toLowerCase()}) .*? —(?:\\s+|$)`)
function lead(normed: string): { ref: string, words: string } {
  const m = LEAD_RE.exec(normed) || OLD_MARKER_START.exec(normed)
  return m ? { ref: m[0].replace(/\s+/g, ''), words: normed.slice(m[0].length) } : { ref: '', words: normed }
}
export function sameSent(a: string, b: string, sameWords: (a: string, b: string) => boolean): boolean {
  const x = lead(a)
  const y = lead(b)
  if (!x.ref || !y.ref) return sameWords(a, b)
  return x.ref === y.ref && (x.words || y.words ? sameWords(x.words, y.words) : true)
}

// Message display: its references apart from the words under them. A run of
// "> " lines is a quote too: that is how quotes were written before.
export const OLD_QUOTE_LINE = /^>(?:\s|$)(.*)$/
export type Segment = { kind: 'ref', ref: Reference } | { kind: 'quote', text: string } | { kind: 'text', text: string }
export function refSegments(text: string): Segment[] {
  const out: Segment[] = []
  for (const line of String(text || '').split('\n')) {
    const ref = line.startsWith('↳') ? parseRef(line) : null
    if (ref) { out.push({ kind: 'ref', ref }); continue }
    const old = OLD_QUOTE_LINE.exec(line)
    const kind = old ? 'quote' : 'text'
    const body = old ? old[1]! : line
    const last = out.at(-1)
    if (last && last.kind === kind) last.text += `\n${body}`
    else out.push({ kind, text: body })
  }
  return out
}

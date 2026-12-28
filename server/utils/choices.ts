// Reading agents' blocking prompts (tool approval, AskUserQuestion,
// folder trust…) from Herdr's "detection" text, to offer them
// as buttons on the phone.
//
// Two forms seen in Claude Code:
//
//   What is your favourite colour?            Security guide
//
//   ❯ 1. Red                                  ❯ No, exit
//        The colour red                         Yes, I trust this folder
//     2. Green
//        The colour green                     Enter to confirm · Esc to cancel
//
// The ❯ cursor marks the selected option. We answer by moving the
// cursor (↑/↓) then Enter, which works for both forms.
//
// Claude Code's AskUserQuestion box (v2.1.x), with a "│" bar before the
// question and descriptions wrapped over several lines:
//
//   ☐ Storage                                  tab header (☐ A  ☐ B  ✔ Submit
//                                              with several questions)
//   │ Which approach should the next thread take for the storage layer,
//   │ given that the cache already holds most of the data?
//
//   ❯ 1. Keep the current cache (Recommended)
//        Smallest change: the cache stays the single source of truth and
//        the sync job only fills the gaps.
//     2. Move everything to the database
//        …
//     3. Type something.                        free answer: typed in place
//   ──────────────────────────────────────
//     4. Chat about this
//
//   Enter to select · ↑/↓ to navigate · Esc to cancel
//
// In a short pane only a window of the options is shown, with ↑/↓ before the
// first/last one when more are hidden ("↑ 2.", "↓ 3."), the numbering then has
// gaps ("❯ 1." … "5. Chat about this"). The full question and options come
// from the transcript (pendingClaudeAsk, completeClaudeAsk).
//
// Claude Code 2.1.339+ draws it under an "Ask" header, with no "│" bar, no
// separator and no "Chat about this": the free answer is the last option,
// typed in place (Enter on it empty does nothing), and a multiSelect question
// in a form of several ends with "Next" instead of "Submit":
//
//   Ask · Fruit                                 Ask  Colour ✔   Drinks   Submit
//                                               (several questions: the tabs)
//   Which fruit do you prefer?
//   ❯ 1. Apple
//        Crisp and refreshing
//     2. Pear
//        …
//     4. Type something else
//
//   ↑/↓ to navigate · enter to select · esc to cancel
//
// Its last step lists the answers ("Colour:  Red") above "1. Submit answers".
import { opencodeLike } from '../../shared/agentKind'
import { createHash } from 'node:crypto'
import type { ChoiceOption, Choices, PromptDetail } from '../../shared/types'
import { geminiPendingTools, isPermissionQuestion, screenDetail, type PendingCall } from './promptDetail'
import { OMP_CURSOR, OMP_UP_DOWN, ompAlt } from '../../shared/ompSymbols'
import { parseClineApproval } from '../../shared/clineScreen'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

// ❯ in Claude Code, › in Codex; > on Codex's login screen, only taken
// before a numbered option (otherwise a "> …" quote would count).
const CURSOR = /^(\s*)(?:[❯›]|>(?=\s+\d{1,2}\.\s))\s+(\S.*?)\s*$/
// Antigravity 1.5.14's unnumbered picker: an ASCII `>` before the option. Only
// accepted when the screen announces its keyboard navigation (see agyCursorOk)
// and it is not the `>` input field framed by rules; a `>` markdown blockquote
// never has that legend.
const GT_CURSOR = /^(\s*)>\s+(\S.*?)\s*$/
const AGY_NAV = /(?:↑\/↓\s*Navigate\s*·\s*enter\s*(?:Confirm|Select)|\benter\s+to\s+(?:confirm|select)\b.*\besc)/i
const NUMBERED = /^(\s*)(?:[❯›>↑↓]\s+)?(\d{1,2})\.\s+(\S.*?)\s*$/
const RULE = /^[\s─━═—-]+$/
// Start of a neighbouring column: at least 3 spaces or a vertical bar │.
const GAP = /\S(?: {3,}| *│ *)(?=\S)/g

// Columns where text resumes after a gap, on a line.
function gapColumns(line: string): number[] {
  const cols: number[] = []
  for (const m of line.matchAll(GAP)) {
    const bar = m[0].indexOf('│')
    cols.push(m.index! + (bar >= 0 ? bar : m[0].length))
  }
  return cols
}

// Claude Code may show a panel to the right of the dialog box (diff
// view "N files changed"): each screen line then carries both
// columns. The neighbouring column is recognized by a gap on a text line
// outside the options (the question), at the same position as a blank followed by text
// on the cursor line; the aligned descriptions of a list (/model)
// only appear on option lines. We then cut the screen at that
// column.
function dropSidePanel(lines: string[], c: number): string[] {
  const cursor = lines[c]!
  const splitsCursor = (x: number) => x < cursor.length && /[\s│]/.test(cursor[x - 1]!) && /\S/.test(cursor[x]!)
  // Only the two text lines just above the options count:
  // further up, a boxed header (Codex) may line up by chance.
  let split = -1
  let seen = 0
  for (let i = c - 1; i >= Math.max(0, c - 40) && split < 0 && seen < 2; i--) {
    const line = lines[i]!
    if (!line.trim() || NUMBERED.test(line) || CURSOR.test(line)) continue
    seen++
    split = gapColumns(line).find(splitsCursor) ?? -1
  }
  if (split < 0) return lines
  return lines.map((line) => {
    if (line.length <= split || !/[\s│]/.test(line[split - 1]!)) return line
    return line.slice(0, split).replace(/[\s│]+$/, '')
  })
}

// Column (in characters) where the text of an option line starts. `gt` also
// counts an ASCII `>` cursor (Antigravity's unnumbered picker).
function textColumn(line: string, gt = false): number {
  const m = line.match(gt
    ? /^(\s*)(?:(?:[❯›>]|[↑↓](?=\s+\d))\s+)?/
    : /^(\s*)(?:(?:[❯›]|[>↑↓](?=\s+\d))\s+)?/)
  return m ? m[0].length : 0
}

// Antigravity's unnumbered `>` option is only a cursor when the keyboard
// legend is below, and it is not the `>` input field framed between rules.
function agyCursorOk(lines: string[], at: number): boolean {
  if (!AGY_NAV.test(lines.slice(at + 1).join('\n'))) return false
  return !(at > 0 && at < lines.length - 1
    && /^\s*─{3,}/.test(lines[at - 1]!) && /^\s*─{3,}/.test(lines[at + 1]!))
}

interface RawOption { n: number | null, label: string, hint: string | null, line: number, end: number }
// Claude's AskUserQuestion: free answer typed in place of its label, and the
// option below the separator.
export const CLAUDE_FREE = 'Type something.'
export const CLAUDE_CHAT = 'Chat about this'
// Claude's multiSelect questions: "[ ] Cat", "[✔] Dog", then Submit (Next in
// a 2.1.339+ form of several questions).
const CHECKBOX = /^\[([ ✔✓x×])\]\s+/
const SUBMIT = 'Submit'
const SUBMIT_ROW = /^(?:Submit|Next)$/
// Free answer among checkboxes: no final dot there.
const CLAUDE_FREE_BOX = 'Type something'
// Claude Code 2.1.339+: the free answer's placeholder and the box's header
// ("Ask · Fruit", or the tabs "Ask  Colour   Drinks   Submit").
const CLAUDE_FREE_ELSE = 'Type something else'
const CLAUDE_ASK_HEAD = /^\s*Ask(?: · \S| {2,}\S.*\sSubmit\s*$)/
// Its footer (the older box's reads "Enter to select · ↑/↓ to navigate").
const CLAUDE_ASK_FOOT = /^\s*↑\/↓ to navigate · /
// Its plan approval: "Tell Claude what to change", a free answer typed in place.
const PLAN_CHANGE = 'Tell Claude what to change'
const PLAN_CHANGE_HINT = 'shift+tab to approve with this feedback'

// `strict`: only accept numbered lists. Used when Herdr does not see
// the agent as blocked (Codex's trust screen passes for "idle"):
// an unnumbered list could then just be the input field
// ("› Ask Codex…" followed by the model line, aligned the same way).
export function parseChoices(text: string | null | undefined, { strict = false, full = false, agent = null }: { strict?: boolean, full?: boolean, agent?: string | null } = {}): Choices | null {
  if (!text) return null
  const gt = agent === 'agy'
  let lines = text.replace(/\s+$/, '').split('\n').slice(-60)

  // The last cursor on screen: the previous ones are history (prompts
  // sent), the active prompt is always at the bottom. An ASCII `>` only counts
  // for Antigravity, with its navigation legend below it and outside the `>`
  // input field's rules.
  let c = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (CURSOR.test(line)) { c = i; break }
    if (gt && GT_CURSOR.test(line) && agyCursorOk(lines, i)) { c = i; break }
  }
  if (c < 0) return null
  lines = dropSidePanel(lines, c)

  const cursorLine = lines[c]!
  const cursorMatch = CURSOR.exec(cursorLine) ?? (gt ? GT_CURSOR.exec(cursorLine) : null)
  const cursorText = cursorMatch![2]!
  // Cursor on the "Submit" line of Claude's checkboxes: the list is read from
  // the numbered option just above.
  let anchor = c
  if (SUBMIT_ROW.test(cursorText)) {
    for (let i = c - 1; i >= Math.max(0, c - 40) && anchor === c; i--) if (NUMBERED.test(lines[i]!)) anchor = i
  }
  const col = textColumn(lines[anchor]!, gt)
  const options: RawOption[] = []
  let submit: RawOption | null = null

  if (/^\d{1,2}\.\s/.test(cursorText) || anchor !== c) {
    // Numbered options: we take all those aligned on the same column,
    // on both sides of the cursor (a ─── separator may cut them).
    // Upwards, the list ends at the first line that cannot be part of it
    // (the question, a tab header, the agent's previous reply): a numbered
    // list in that reply, at the same column, is not one of the options.
    let first = anchor
    for (let i = anchor - 1; i >= Math.max(0, anchor - 40); i--) {
      const line = lines[i]!
      if (NUMBERED.test(line) && textColumn(line, gt) === col) first = i
      else if (line.trim() && !RULE.test(line) && textColumn(line, gt) <= col) break
    }
    for (let i = first; i < lines.length; i++) {
      const line = lines[i]!
      const m = line.match(NUMBERED)
      if (m && textColumn(line, gt) === col) {
        options.push({ n: Number(m[2]), label: m[3]!, hint: null, line: i, end: i })
      } else if (options.length && !submit && /^\s*(?:❯\s+)?(?:Submit|Next)$/.test(line) && textColumn(line, gt) > col) {
        // Claude's checkboxes: "Submit" (or "Next") below them, unnumbered.
        submit = { n: null, label: line.replace(/^\s*(?:❯\s+)?/, ''), hint: null, line: i, end: i }
      } else if (options.length && line.trim() && !RULE.test(line) && textColumn(line, gt) > col) {
        // More indented lines just below an option: its description.
        const o = options[options.length - 1]!
        if (i === o.end + 1) {
          o.hint = o.hint ? `${o.hint} ${line.trim()}` : line.trim()
          o.end = i
        }
      }
    }
    // Safeguard: a real list is numbered 1, 2, 3… without gaps. A window on a
    // longer list (short pane) skips some: then a ↑/↓ marker shows, or the jump
    // crosses the separator above "Chat about this".
    const windowed = options.some(o => /^\s*[↑↓]/.test(lines[o.line]!))
    if (submit && !options.some(o => CHECKBOX.test(o.label))) {
      // Not a list of checkboxes after all: a description.
      const o = [...options].reverse().find(x => x.line < submit!.line)
      if (o && o.end === submit.line - 1 && !o.hint) o.hint = submit.label
      submit = null
    }
    for (let i = 0; i < options.length; i++) {
      const o = options[i]!
      const prev = i ? options[i - 1]! : null
      const want = prev ? prev.n! + 1 : 1
      if (o.n === want) continue
      const crossed = prev && lines.slice(prev.end + 1, o.line).some(l => RULE.test(l) && l.trim())
      if (o.n! < want || !(windowed || crossed)) return null
    }
  } else {
    if (strict) return null
    // Unnumbered options: lines adjacent to the cursor, same text column.
    const sameCol = (l: string) => Boolean(l.trim()) && !RULE.test(l) && !/^\s*[❯›]/.test(l)
      && !(gt && /^\s*>/.test(l)) && textColumn(l, gt) === col
    let first = c
    while (first - 1 >= 0 && sameCol(lines[first - 1]!)) first--
    let last = c
    while (last + 1 < lines.length && sameCol(lines[last + 1]!)) last++
    for (let i = first; i <= last; i++) {
      const label = i === c ? cursorText : lines[i]!.trim()
      options.push({ n: null, label, hint: null, line: i, end: i })
    }
  }

  // Checkboxes: Submit takes its place in the order of the list (↑/↓ go
  // through it), the options below it one place further.
  // In a window (short pane) the options hidden above Submit leave a gap: it
  // then takes the number of the option shown below it (Chat about this).
  if (submit) {
    const at = options.findIndex(o => o.line > submit!.line)
    const before = at < 0 ? options[options.length - 1]! : options[at - 1]!
    submit.n = at < 0 ? before.n! + 1 : options[at]!.n!
    for (const o of at < 0 ? [] : options.slice(at)) o.n = o.n! + 1
    options.splice(at < 0 ? options.length : at, 0, submit)
  }
  if (options.length < 2 || options.length > 12) return null
  if (agent === 'codex') splitCodexHints(options)
  const cursor = options.findIndex(o => o.line === c)
  if (cursor < 0) return null

  // The question: the closest non-empty line above the options,
  // preferably one ending with "?".
  // Failing that, a line containing a "?", then the closest one.
  let question: { t: string, i: number } | null = null
  let asks: { t: string, i: number } | null = null
  let nearest: { t: string, i: number } | null = null
  const top = options[0]!.line
  for (let i = top - 1; i >= Math.max(0, top - 12); i--) {
    const t = lines[i]!.trim()
    if (!t || RULE.test(t)) continue
    if (/\?\s*$/.test(t)) { question = { t, i }; break }
    if (!asks && t.includes('?')) asks = { t, i }
    if (!nearest) nearest = { t, i }
  }
  question = question || asks || nearest
  // Claude Code 2.1.339+'s question box, and its last step (the answers, then Submit answers).
  const head = lastMatch(lines.slice(0, top), CLAUDE_ASK_HEAD)
  // A short pane may scroll the header out: its free row's placeholder, or its footer
  // with no "Chat about this" row, still tells the 2.1.339+ box.
  const below = lines.slice(Math.max(...options.map(o => o.end)) + 1)
  const ask = (head >= 0 && top - head <= 12)
    || options.some(o => o.label.replace(CHECKBOX, '') === CLAUDE_FREE_ELSE)
    || ((!agent || agent === 'claude') && !options.some(o => o.label === CLAUDE_CHAT) && below.some(l => CLAUDE_ASK_FOOT.test(l)))
  const answers = ask && head >= 0 && options[0]!.label === 'Submit answers'
    ? lines.slice(head + 1, top).map(l => l.match(/^\s*([^\s:][^:]*):\s+(\S.*?)\s*$/)).filter(Boolean).map(m => `${m![1]}: ${m![2]}`)
    : []
  if (answers.length) question = null

  const out: Choices = {
    question: question ? (/\?\s*$/.test(question.t) ? joinQuestion(lines, question.i) : question.t).replace(/^[☐☒✔●◆▸•│\s]+/, '').slice(0, full ? undefined : 300) : null,
    cursor,
    options: options.map(o => ({
      label: o.label.slice(0, full ? undefined : 200),
      hint: o.hint ? o.hint.slice(0, full ? undefined : 300) : null,
      ...(o.n !== null ? { n: o.n } : {}),
    })),
  }
  if (out.options.some(o => CHECKBOX.test(o.label))) {
    out.multi = true
    // The last box, just above Submit, is "Type something" (or the text typed
    // in its place, which ticks it).
    const free = submit ? submit.n! - 1 : 0
    out.options = out.options.map((o) => {
      const m = o.label.match(CHECKBOX)
      if (!m) return o
      const label = o.label.slice(m[0].length)
      if (o.n !== free) return { ...o, label, checked: m[1] !== ' ' }
      const typed = label === CLAUDE_FREE_BOX || label === CLAUDE_FREE_ELSE ? null : [label, o.hint].filter(Boolean).join(' ')
      return { ...o, label: CLAUDE_FREE, hint: typed, checked: m[1] !== ' ', free: true }
    })
  } else markClaudeFree(out.options, ask && !answers.length && !options.some(o => /^\s*↓/.test(lines[o.line]!)))
  // 2.1.339+: the free answer takes its text where the cursor stands.
  if (ask && out.options.some(o => o.free)) out.form = true
  if (answers.length) out.options[0] = { ...out.options[0]!, hint: answers.join(' · ').slice(0, full ? undefined : 300) }
  // Plan approval (2.1.339+): its last option is a feedback typed in place.
  // A feedback too long for its row wraps in front of the hint: the rest of it is typed text too.
  // Checked on the whole hint: a long feedback would push the phrase past the 300-character cut.
  const change = out.options.findIndex((o, i) => o.n && options[i]!.hint?.endsWith(PLAN_CHANGE_HINT))
  if (change >= 0) {
    const o = out.options[change]!
    const raw = options[change]!
    const typed = [raw.label, raw.hint!.slice(0, -PLAN_CHANGE_HINT.length).trim()].filter(Boolean).join(' ')
    out.options[change] = { ...o, label: PLAN_CHANGE, hint: typed === PLAN_CHANGE ? null : typed.slice(0, full ? undefined : 300), free: true }
    out.form = true
  }
  // Last step of several questions ("Review your answers", "● question",
  // "→ answer", then "Ready to submit your answers?"): the answers under Submit.
  const review = lastMatch(lines.slice(0, top), /^\s*Review your answers\s*$/)
  if (review >= 0 && out.options[0] && /^Submit answers$/.test(out.options[0].label)) {
    const answers = lines.slice(review + 1, top).map(l => l.match(/^\s*→\s+(.+?)\s*$/)).filter(Boolean).map(m => m![1]!)
    if (answers.length) out.options[0] = { ...out.options[0], hint: answers.join(' · ').slice(0, full ? undefined : 300) }
  }
  // Permission request: what is requested (tool, command, file).
  if (question && isPermissionQuestion(out.question)) {
    const detail = screenDetail(lines, question.i, top)
    if (detail) out.detail = detail
  }
  // Claude's trust box for a folder it adds (--add-dir) or moves to (/cd): which folder.
  const dir = lastMatch(lines.slice(0, top), /^\s*(?:Adding a new|Moving to a new|Now in a new) directory:\s*$/)
  const folder = dir >= 0 && top - dir < 30 ? lines.slice(dir + 1, top).find(l => l.trim())?.trim() : undefined
  if (folder && !out.detail) out.detail = { tool: lines[dir]!.trim().slice(0, -1), command: folder }
  return out
}

// Codex draws an option's description on its own line, in a column aligned
// after the longest label ("Allow   Run the tool and continue" above
// "Cancel  Cancel this tool call"): the first run of 3+ spaces gives that
// column, and every label with 2+ spaces just before it is split there.
function splitCodexHints(options: RawOption[]) {
  const at = options.map(o => o.label.match(/^(.*?\S) {3,}(?=\S)/)).find(Boolean)
  if (!at) return
  const col = at[0].length
  for (const o of options) {
    if (o.hint || o.label.length <= col || !/\S {2,}$/.test(o.label.slice(0, col)) || o.label[col] === ' ') continue
    o.hint = o.label.slice(col).trim()
    o.label = o.label.slice(0, col).trim()
  }
}

// Question wrapped over several lines: the lines just above in the same
// paragraph, with the same indentation (Claude's "│" bar included), that do not
// end a sentence ("Bash command" above "Do you want to proceed?" stays apart).
const BAR = /^(\s*)(│ ?)?/
const FIELD_HEAD = /^Field \d+\/\d+$/
function joinQuestion(lines: string[], at: number): string {
  const lead = (l: string) => l.match(BAR)![0]
  const text = (l: string) => l.slice(lead(l).length).trim()
  const parts = [text(lines[at]!)]
  for (let i = at - 1; i >= Math.max(0, at - 6); i--) {
    const l = lines[i]!
    const t = text(l)
    // Codex's form header ("Field 1/1") is not part of the question.
    if (!t || RULE.test(l) || lead(l) !== lead(lines[at]!) || /[.?!:)]$/.test(t) || FIELD_HEAD.test(t)) break
    parts.unshift(t)
  }
  return parts.join(' ')
}

// AskUserQuestion: "Type something." (or the text already typed there, which
// replaces its label) is the free answer, just above "Chat about this".
// 2.1.339+ (`last`: its box, every option shown): "Type something else", the last option.
function markClaudeFree(options: ChoiceOption[], last = false) {
  const chat = options.findIndex(o => o.label === CLAUDE_CHAT && o.n)
  for (let i = 0; i < options.length; i++) {
    const o = options[i]!
    if (!o.n) continue
    const typed = (chat >= 0 && o.n === options[chat]!.n! - 1) || (last && i === options.length - 1)
    const placeholder = o.label === CLAUDE_FREE || o.label === CLAUDE_FREE_ELSE
    if (!placeholder && !typed) continue
    options[i] = { ...o, label: CLAUDE_FREE, hint: placeholder ? null : [o.label, o.hint].filter(Boolean).join(' '), free: true }
  }
}

// Keys to send to choose option `index` when the cursor is on `cursor`
// (counted on their numbers when the list shown is only a window on it).
// Checkboxes: Space checks or unchecks, without confirming; among them, an
// option without a box (Claude's Submit, Chat about this) is confirmed by Enter.
export function keysFor(choices: Choices, index: number): string[] {
  // Cline's permission box answers with the letter beside the option (`[y]`).
  const key = choices.options[index]?.key
  if (key) return [key]
  const own = choices.options[index]?.keys
  if (own) return [...own]
  const from = choices.options[choices.cursor]?.n
  const to = choices.options[index]?.n
  const d = from && to ? to - from : index - choices.cursor
  const keys: string[] = []
  for (let i = 0; i < Math.abs(d); i++) keys.push(d > 0 ? 'down' : 'up')
  // A form's free row (Other, a text field) takes its text where the cursor stands: no Enter before it.
  if (choices.form && choices.options[index]?.free) return keys
  keys.push(choices.multi && choices.options[index]?.checked !== undefined ? 'space' : 'enter')
  return keys
}

// omp "Ask" box (ask tool), one question at a time:
//
//   ╭─ Ask ───────────────────────────╮
//   │  color    size    Submit        │   tabs (several questions only)
//   │ Favourite colour?               │
//   ├─────────────────────────────────┤
//   │ ❯ ○ Red                         │   ○ ◉ single choice, ☐ ☑ checkboxes
//   │       warm                      │   description
//   │   ○ Other (type your own)       │   free answer (always the last one)
//   │       Teal                      │   … and the text already given
//   ├─────────────────────────────────┤
//   │ ⏎ select · ↑/↓ move · ⎋ cancel  │
//   ╰─────────────────────────────────╯
//
// Last step with several questions: "Review answers", the numbered
// answers then "❯ Submit".
// Glyphs of omp's three symbol sets (unicode, nerd font, ascii; see
// shared/ompSymbols.ts): cursor, radio buttons, checkboxes, box borders.
const OMP_RADIO = ['○', '◉', '\uf10c', '\uf192', '( )', '(o)']
const OMP_CHECK = ['☐', '☑', '\uf096', '\uf14a', '[ ]', '[x]']
const OMP_CHECKED = new Set(['☑', '\uf14a', '[x]'])
const OMP_OPTION = new RegExp(`^(?:(${ompAlt(OMP_CURSOR)}) | {2})(${ompAlt([...OMP_RADIO, ...OMP_CHECK])}) (.+)$`)
const OMP_RULE = /^\s*[├╰+][─-]{3,}/
const OMP_ASK = /^\s*[╭+][─-]+ Ask\b/
const OMP_OTHER = 'Other (type your own)'
// Enter on "Other" replaces the box with the free-answer field:
//
//   ╭─ Custom answer: Favourite colour? ────────╮
//   │                                            │
//   │ > Teal                                     │   typed text, continued with a 2-space indent
//   │   with a hint of grey                      │
//   │                                            │
//   │ ⏎ or ⌃Q submit  ⎋ cancel  ⌃G external editor │
//   │                                            │
//   ╰────────────────────────────────────────────╯
const OMP_FIELD = /^\s*[╭+][─-]+ Custom answer: (.*?)\s*[─-]*[╮+]\s*$/
// Content of a box line, without its borders ("│ text   │").
function ompBoxText(line: string): string | null {
  let s = line.trimStart()
  if (s[0] !== '│' && s[0] !== '|') return null
  s = s.slice(s[1] === ' ' ? 2 : 1).trimEnd()
  if (s.endsWith('│') || s.endsWith('|')) s = s.slice(0, -1).trimEnd()
  return s
}
const lastMatch = (lines: string[], re: RegExp) => {
  for (let i = lines.length - 1; i >= 0; i--) if (re.test(lines[i]!)) return i
  return -1
}

// Free-answer field on screen (below any "Ask" box: the ones in the
// conversation are higher up): its question, its text, its rows on screen
// (wrapping included). Empty: `value` === ''.
export interface OmpField { question: string | null, value: string, rows: number }
function readOmpField(lines: string[]): OmpField | null {
  const top = lastMatch(lines, OMP_FIELD)
  if (top < 0 || top < lastMatch(lines, OMP_ASK)) return null
  const body: string[] = []
  for (const line of lines.slice(top + 1)) {
    const s = ompBoxText(line)
    if (s === null) break
    body.push(s)
  }
  const start = body.findIndex(l => /^>(?: |$)/.test(l))
  if (start < 0) return null
  // From the bottom: margin, legend (⏎ submit · ⎋ cancel, on two rows in a
  // narrow pane), a blank row, then the text, blank lines included.
  let end = body.length
  while (end > start && !body[end - 1]!.trim()) end--
  const legend = end
  while (end > start && body[end - 1]!.trim()) end--
  if (end === legend || end - 1 <= start) return null
  const rows = body.slice(start, end - 1)
  return {
    question: lines[top]!.match(OMP_FIELD)![1]!.trim() || null,
    value: rows.map((l, i) => (i ? l.replace(/^ {2}/, '') : l.replace(/^> ?/, ''))).join('\n'),
    rows: rows.length,
  }
}

export function parseOmpAsk(text: string | null | undefined, full = false): Choices | null {
  if (!text) return null
  const lines = text.replace(/\s+$/, '').split('\n')
  const field = readOmpField(lines)
  if (field) {
    const hint = field.value.replace(/\s+/g, ' ').trim().slice(0, full ? undefined : 200) || null
    return { question: field.question, cursor: 0, options: [{ label: OMP_OTHER, hint, free: true }], typing: true }
  }
  const top = lastMatch(lines, OMP_ASK)
  if (top < 0) return null
  // Header, options, legend: separated by rules (the last one closes the box).
  const sections: string[][] = [[]]
  for (const line of lines.slice(top + 1)) {
    if (OMP_RULE.test(line)) { sections.push([]); continue }
    const s = ompBoxText(line)
    if (s === null) break
    sections[sections.length - 1]!.push(s)
  }
  if (sections.length < 3) return readOmpForm(lines, top, full)
  const header = sections[0]!.filter(l => l.trim())
  // Tabs (several questions, or checkboxes): "color    size    Submit", on
  // several rows in a narrow pane, always ending with Submit.
  const bar = header.slice(0, 3).findIndex(l => /(?:^| {2,})Submit$/.test(l.trim()))
  const tabs = bar >= 0 ? header.splice(0, bar + 1).join('  ').trim().split(/ {2,}/) : null
  const question = header.map(l => l.trim()).join(' ').slice(0, full ? undefined : 300) || null
  const list = sections[1]!
  const options: ChoiceOption[] = []
  let cursor = -1
  let multi = false
  for (const line of list) {
    const m = OMP_OPTION.exec(line)
    if (m) {
      if (m[1]) cursor = options.length
      multi ||= OMP_CHECK.includes(m[2]!)
      options.push({ label: m[3]!.slice(0, full ? undefined : 200), hint: null, ...(OMP_CHECKED.has(m[2]!) ? { checked: true } : {}), ...(m[3] === OMP_OTHER ? { free: true } : {}) })
    } else if (options.length && line.trim() && !options[options.length - 1]!.hint) {
      options[options.length - 1]!.hint = line.trim().replace(/^↳\s*/, '').slice(0, full ? undefined : 200)
    }
  }
  if (!options.length) {
    // "Review answers" step: the answers as Submit's description.
    if (!list.some(l => OMP_CURSOR.some(c => l.trim() === `${c} Submit`))) return null
    const answers = list.map(l => l.trim()).filter(l => /^\d+\.\s/.test(l)).map(l => l.replace(/^\d+\.\s+/, ''))
    return { question, cursor: 0, options: [{ label: 'Submit', hint: answers.join(' · ').slice(0, full ? undefined : 200) || null }], ...(tabs ? { tabs, tab: tabs.length - 1 } : {}) }
  }
  if (cursor < 0) return null
  const shown = multi ? options.map(o => ({ ...o, checked: Boolean(o.checked) })) : options
  // Tab shown: only the ANSI screen tells (see ompActiveTab).
  return { question, cursor, options: shown, ...(multi ? { multi: true } : {}), ...(tabs ? { tabs } : {}) }
}

// omp 19.1+ asks with one HTML <form> (its `html` argument), drawn in a box with no rules and no key
// legend: the question (intro paragraph, blank row, legend), then the options of the field the
// cursor is in, then "Submit". The other fields are folded to a title with their answers:
//
//   ╭─ Ask · 1 of 3 answered ──────────╮
//   │ Intro paragraph of the form      │   <p> before the first fieldset
//   │                                  │
//   │ ✓ Which database?                │   a field already answered, folded
//   │    ✓ Postgres   SQLite           │
//   │                                  │
//   │ Which auth flows?                │   the field the cursor is in: <legend>
//   │   ☑ Email + password             │   ○ ◉ radios, ☐ ☑ checkboxes
//   │ ❯ ☐ Other:  type your own        │   free answer, typed where the cursor is
//   │                                  │
//   │ ○ Name                           │   a field not answered yet
//   │   your name                      │
//   │                                  │
//   │   Submit                         │   ❯ Submit once every field has been through
//   ╰──────────────────────────────────╯
//
// Enter on a radio chooses it and goes to the next field (or submits a form of one field); Space
// checks a box; Enter with a box checked goes on. A text field has the cursor on its title.
const OMP_FORM_CURSOR = new RegExp(`^${ompAlt(OMP_CURSOR)} (\\S.*)$`)
const OMP_FORM_DONE = /^[✓✔] (\S.*)$/
const OMP_FORM_OTHER = /^Other:\s+(.*)$/
const OMP_FORM_PLACEHOLDER = 'type your own'
const OMP_FORM_TEXT = 'Your answer'
function readOmpForm(lines: string[], top: number, full: boolean): Choices | null {
  const body: string[] = []
  for (const line of lines.slice(top + 1)) {
    const s = ompBoxText(line)
    if (s === null) break
    body.push(s)
  }
  while (body.length && !body[body.length - 1]!.trim()) body.pop()
  const rows = body.map(l => OMP_OPTION.exec(l))
  const cut = (s: string, n: number) => full ? s : s.slice(0, n)
  // The question: the form's intro (its first paragraph, unless that is a folded field) and the
  // legend lines [from, to].
  const questionOf = (from: number, to: number) => {
    const parts: string[] = []
    let end = 0
    while (end < body.length && body[end]!.trim()) end++
    if (end > 0 && from > 0 && !/^[✓✔○] /.test(body[0]!)) parts.push(...body.slice(0, end))
    if (to >= from) parts.push(...body.slice(from, to + 1))
    return cut(parts.map(l => l.trim()).join(' '), 300) || null
  }
  const at = rows.findIndex(m => m && m[1])
  if (at < 0) {
    const h = body.findIndex(l => OMP_FORM_CURSOR.test(l))
    if (h < 0) return null
    const title = OMP_FORM_CURSOR.exec(body[h]!)![1]!
    if (title === 'Submit') {
      // Every field went through: their answers as Submit's description.
      const answers: string[] = []
      body.forEach((l, i) => {
        const done = OMP_FORM_DONE.exec(l)
        if (!done) return
        const chips = (body[i + 1] ?? '').trim().split(/ {3,}/)
        const chosen = chips.filter(c => /^[✓✔] /.test(c)).map(c => c.slice(2))
        answers.push(`${done[1]}: ${chosen.length ? chosen.join(', ') : chips.join(' ')}`)
      })
      return { question: null, cursor: 0, options: [{ label: 'Submit', hint: answers.join(' · ').slice(0, full ? undefined : 200) || null }], form: true }
    }
    // A text field: its title has the cursor, its box (│) is under it.
    if (!/^ {2}[│|]/.test(body[h + 1] ?? '')) return null
    body[h] = title
    return { question: questionOf(h, h), cursor: 0, options: [{ label: OMP_FORM_TEXT, hint: null, free: true }], form: true }
  }
  const cont = (i: number) => i < body.length && !rows[i] && /^ {4,}\S/.test(body[i]!)
  let start = at
  while (start > 0 && (rows[start - 1] || cont(start - 1))) start--
  let end = at
  while (end + 1 < body.length && (rows[end + 1] || cont(end + 1))) end++
  const options: ChoiceOption[] = []
  let cursor = -1
  let multi = false
  for (let i = start; i <= end; i++) {
    const m = rows[i]
    if (!m) {
      const o = options[options.length - 1]!
      o.label = cut(`${o.label} ${body[i]!.trim()}`, 200)
      continue
    }
    if (m[1]) cursor = options.length
    multi ||= OMP_CHECK.includes(m[2]!)
    const checked = OMP_CHECKED.has(m[2]!) ? { checked: true } : {}
    const other = OMP_FORM_OTHER.exec(m[3]!)
    if (other) {
      const typed = other[1]!.trim()
      options.push({ label: OMP_OTHER, hint: typed && typed !== OMP_FORM_PLACEHOLDER ? cut(typed, 200) : null, free: true, ...checked })
    } else options.push({ label: cut(m[3]!, 200), hint: null, ...checked })
  }
  // The legend: the paragraph just above the options.
  const legendEnd = start - 1
  let legendStart = start
  if (legendEnd >= 0 && body[legendEnd]!.trim()) {
    legendStart = legendEnd
    while (legendStart > 0 && body[legendStart - 1]!.trim()) legendStart--
  }
  return {
    question: questionOf(legendStart, legendEnd),
    cursor,
    options: multi ? options.map(o => ({ ...o, checked: Boolean(o.checked) })) : options,
    form: true,
    ...(multi ? { multi: true } : {}),
  }
}

// omp's select dialog (tool approval, "Always for this session"…), a box
// whose title is the question, then the details, then the options:
//
//   ╭─ Allow tool: eval ──────────────╮
//   │                                 │
//   │ Language: python                │   details (the tool's input), cut by omp
//   │ Code:                           │   past 2000 characters; a long one scrolls
//   │ print(6*7)                      │   the title off the top of the screen
//   │                                 │
//   │  ❯ Approve                      │   options, cursor on the selected one
//   │    Deny                         │
//   │                                 │
//   │ ↑/↓ navigate  ⏎ select  ⎋ cancel│
//   ╰─────────────────────────────────╯
//
// Answered with ↑/↓ then Enter (keysFor). Never typed into: Enter would pick
// the selected option (Approve) in the user's place.
const OMP_SELECT_TOP = /^\s*[╭+][─-] (.+?) [─-]+[╮+]\s*$/
const OMP_SELECT_LEGEND = new RegExp(`^\\s*[│|] ${ompAlt(OMP_UP_DOWN)} navigate\\b.*\\bselect\\b`)
const OMP_SELECT_OPTION = new RegExp(`^ (?:(${ompAlt(OMP_CURSOR)})|\\s)\\s(\\S.*)$`)
export function parseOmpSelect(text: string | null | undefined, full = false): Choices | null {
  if (!text) return null
  const lines = text.replace(/\s+$/, '').split('\n')
  return readOmpSelect(lines, full) || readOmpApproval(lines, full)
}
function readOmpSelect(lines: string[], full: boolean): Choices | null {
  const legend = lastMatch(lines, OMP_SELECT_LEGEND)
  if (legend < 0) return null
  // Only the box's margin and bottom below the legend: the dialog is open.
  const below = lines.slice(legend + 1).filter(l => l.trim() && ompBoxText(l) !== '').map(l => l.trim())
  if (!below.length || !/^[╰+]/.test(below[0]!) || below.slice(1).some(l => /^[│|╭]/.test(l))) return null
  let i = legend - 1
  while (i >= 0 && ompBoxText(lines[i]!) === '') i--
  const options: ChoiceOption[] = []
  let cursor = -1
  for (; i >= 0; i--) {
    const s = ompBoxText(lines[i]!)
    const m = s ? OMP_SELECT_OPTION.exec(s) : null
    if (!m) break
    if (m[1]) cursor = options.length
    options.unshift({ label: m[2]!.trim().slice(0, full ? undefined : 200), hint: null })
  }
  if (cursor < 0) return null
  cursor = options.length - 1 - cursor
  // Details up to the title (or the top of the screen).
  const body: string[] = []
  let title: string | null = null
  for (; i >= 0; i--) {
    const top = OMP_SELECT_TOP.exec(lines[i]!)
    if (top) { title = top[1]!.trim(); break }
    const s = ompBoxText(lines[i]!)
    if (s === null) break
    body.unshift(s)
  }
  while (body.length && !body[0]!.trim()) body.shift()
  while (body.length && !body[body.length - 1]!.trim()) body.pop()
  const tool = title ? /^Allow tool: (\S+)/.exec(title)?.[1] : undefined
  // Title scrolled off: still a tool approval (omp's only select with details).
  const detail: PromptDetail | undefined = tool || (!title && body.length)
    ? { tool: tool || 'tool', ...(body.length ? { command: body.join('\n') } : {}) }
    : undefined
  return { question: title, cursor, options, ...(detail ? { detail } : {}) }
}

// omp 18.14+: the approval prompt takes the composer's place (the composer
// stays below it), one row per detail, a rule, then a footer:
//
//   ╭─ Allow tool: eval ─────────────────────────────╮   " (12s)" while a timeout runs
//   │ Language: python · Code: import os …           │   details summarized (Ctrl+O: in full, scrolled)
//   │ ❯ Approve                                      │   choices: Approve, "Approve eval for this
//   │   Approve eval for this session                │   session", Deny ("Approve Once" under the
//   │   Deny                                         │   grants and their "Remember" toggle)
//   ├────────────────────────────────────────────────┤
//   │ ↑/↓ choose · ⏎ select · Ctrl+⏎/Ctrl+Q approve · ⎋ deny · Ctrl+O details · … │
//   ╰────────────────────────────────────────────────╯
//    π > Opus > ~/demo ▶──────────────────────────────
//   ╰─
//
// Also read without the frame (title, details, choices and footer at the
// same indent). Only at the bottom of the screen: the footer is among its
// last rows, with only the frame's bottom and the composer below it.
// While the composer holds a draft, the arrows and Enter edit and send it:
// the only choice then is the highlighted "Deny and send message".
const OMP_APPROVAL_FOOTER = /^\S+ choose · \S+ select\b|^\S+ deny and send\b/
const OMP_APPROVAL_DRAFT = /^\S+ deny and send\b/
const OMP_APPROVAL_TITLE = /^(Allow tool: (\S+))(?: \(\d+s\))?$/
const OMP_APPROVAL_OPTION = new RegExp(`^(?:(${ompAlt([...OMP_CURSOR, '›'])}) | {2})(\\S.*)$`)
const OMP_APPROVAL_RULE = /^\s*[├+][─-]+[┤+]\s*$/
const OMP_APPROVAL_BOTTOM = /^\s*[╰+][─-]+[╯+]\s*$/
const OMP_APPROVAL_SCROLLBAR = /\s[█│|▐▌]$/
function ompApprovalFooter(lines: string[]): { at: number, boxed: boolean } | null {
  let rows = 0
  for (let i = lines.length - 1; i >= 0 && rows < 8; i--) {
    if (!lines[i]!.trim()) continue
    rows++
    const boxed = ompBoxText(lines[i]!)
    if (!OMP_APPROVAL_FOOTER.test(boxed ?? lines[i]!.trim())) continue
    const below = lines.slice(i + 1).filter(l => l.trim())
    if (boxed !== null && !OMP_APPROVAL_BOTTOM.test(below.shift() || '')) return null
    return below.length <= 6 ? { at: i, boxed: boxed !== null } : null
  }
  return null
}
function readOmpApproval(lines: string[], full: boolean): Choices | null {
  const footer = ompApprovalFooter(lines)
  if (!footer) return null
  let i = footer.at - 1
  if (footer.boxed) {
    if (!OMP_APPROVAL_RULE.test(lines[i] || '')) return null
    i--
  } else {
    while (i >= 0 && (!lines[i]!.trim() || /^\s*[─-]{3,}\s*$/.test(lines[i]!))) i--
  }
  // Unframed: rows at the footer's indent.
  const pad = /^\s*/.exec(lines[footer.at]!)![0]
  const row = (line: string) => footer.boxed ? ompBoxText(line) : line.startsWith(pad) ? line.slice(pad.length).trimEnd() : null
  // Choices, up from Deny to Approve (or to the grants' "Remember" toggle
  // above "Approve Once"): detail rows above may look like choices ("  - src/").
  const options: ChoiceOption[] = []
  let cursor = -1
  let once = false
  for (; i >= 0; i--) {
    const s = row(lines[i]!)
    const m = s === null ? null : OMP_APPROVAL_OPTION.exec(s)
    if (!m) break
    const label = m[2]!.trim()
    if (m[1]) cursor = options.length
    options.unshift({ label: label.slice(0, full ? undefined : 200), hint: null })
    once ||= label === 'Approve Once'
    if (once ? / Remember across sessions$/.test(label) : label === 'Approve') { i--; break }
  }
  if (cursor < 0 || !/^Deny\b/.test(options[options.length - 1]!.label) || !options.some(o => /^Approve\b/.test(o.label))) return null
  cursor = options.length - 1 - cursor
  // Details up to the title (framed: in the top border).
  const body: string[] = []
  let title: RegExpExecArray | null = null
  for (; i >= 0 && body.length < 40; i--) {
    const top = footer.boxed ? OMP_SELECT_TOP.exec(lines[i]!) : null
    const s = top ? top[1]!.trim() : row(lines[i]!)
    if (s === null) break
    title = OMP_APPROVAL_TITLE.exec(s)
    if (title || top) break
    body.unshift(s)
  }
  // Unframed, the title is the only sign this is omp's dialog.
  if (!footer.boxed && !title) return null
  while (body.length && !body[0]!.trim()) body.shift()
  while (body.length && !body[body.length - 1]!.trim()) body.pop()
  // Details scrolled (Ctrl+O): the scrollbar's column ends every row.
  const details = body.length > 1 && body.every(l => OMP_APPROVAL_SCROLLBAR.test(l)) ? body.map(l => l.slice(0, -1).trimEnd()) : body
  const tool = title?.[2]
  const detail: PromptDetail = { tool: tool || 'tool', ...(details.length ? { command: details.join('\n') } : {}) }
  const drafting = OMP_APPROVAL_DRAFT.test(row(lines[footer.at]!) ?? '')
  return drafting
    ? { question: title?.[1] ?? null, cursor: 0, options: [options[cursor]!], detail }
    : { question: title?.[1] ?? null, cursor, options, detail }
}

// omp's blocking prompt on screen: an open select dialog (its legend is at the
// bottom of the screen), otherwise its "Ask" box.
export function parseOmpPrompt(text: string | null | undefined, full = false): Choices | null {
  return parseOmpSelect(text, full) || parseOmpAsk(text, full)
}

// Tab shown in the "Ask" box (ANSI screen): the only one of the bar on a
// different background from the box border (or in reverse video). null if the
// bar does not have exactly these tabs, or without a single highlighted tab.
export function ompActiveTab(ansi: string | null | undefined, tabs: string[]): number | null {
  const rows = String(ansi || '').split('\n').map(ansiCells)
  const top = lastMatch(rows.map(r => r.text), OMP_ASK)
  if (top < 0) return null
  const end = rows.slice(top + 1, top + 4).findIndex(r => /(?:^| {2,})Submit$/.test((ompBoxText(r.text) || '').trim()))
  const bar = rows.slice(top + 1, top + 2 + end)
  if (end < 0 || bar.map(r => ompBoxText(r.text)).join('  ').trim().split(/ {2,}/).join('\n') !== tabs.join('\n')) return null
  const lit: number[] = []
  let k = 0
  for (const row of bar) {
    for (let at = 0; k < tabs.length; k++) {
      const i = row.text.indexOf(tabs[k]!, at)
      if (i < 0) break
      if (row.marks[i] !== row.marks[0]) lit.push(k)
      at = i + tabs[k]!.length
    }
  }
  return lit.length === 1 ? lit[0]! : null
}

// Text of an ANSI line and, for each character (UTF-16 unit), its background:
// a color (SGR 40-47, 100-107, 48;5;n, 48;2;r;g;b) or "inv" (SGR 7).
function ansiCells(line: string): { text: string, marks: string[] } {
  let text = ''
  const marks: string[] = []
  let bg = ''
  let inv = false
  let last = 0
  // eslint-disable-next-line no-control-regex
  const re = /\x1b\[([0-9;:]*)m|\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])|\r/g
  const plain = (s: string) => {
    text += s
    for (let i = 0; i < s.length; i++) marks.push(inv ? 'inv' : bg)
  }
  for (let m = re.exec(line); m; m = re.exec(line)) {
    plain(line.slice(last, m.index))
    last = re.lastIndex
    if (m[1] === undefined) continue
    const p = m[1] ? m[1].split(/[;:]/).map(Number) : [0]
    for (let i = 0; i < p.length; i++) {
      const n = p[i]!
      if (n === 0) { bg = ''; inv = false }
      else if (n === 7) inv = true
      else if (n === 27) inv = false
      else if (n === 49) bg = ''
      else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) bg = String(n)
      else if (n === 38 || n === 48) {
        const len = p[i + 1] === 5 ? 2 : p[i + 1] === 2 ? 4 : 0
        if (n === 48) bg = p.slice(i + 1, i + 1 + len).join(';')
        i += len
      }
    }
  }
  plain(line.slice(last))
  return { text, marks }
}

// OpenCode 1.19 started by hand (no API port, WHR-748): its prompt takes the
// input box's place at the bottom of the screen, behind a "┃" bar.
//
//   ┃  Which color do you prefer?               ┃  △ Permission required
//   ┃                                           ┃    # Shell command
//   ┃  1. Red                                   ┃
//   ┃     The color red                         ┃  $ echo hello
//   ┃  2. Green                                 ┃
//   ┃  3. Type your own answer                  ┃   Allow once   Allow always   Reject   … enter confirm
//   ┃
//   ┃  ↑↓ select  enter submit  esc dismiss
//
// Neither draws its cursor as a glyph. A question's digit key picks its option
// whatever the cursor: only a single question with one answer is read (several
// questions, checkboxes or the free answer's open field stay in the terminal).
// A permission offers Allow once (Enter, right only while the first button is
// the highlighted one: opencodeAllowLit on the colored screen) and Reject (Esc;
// a subagent's then asks for a reason, left to the terminal). "Allow always"
// asks to confirm in a second box: not offered.
const OC_ROW = /^\s*┃(.*)$/
const OC_QUESTION_FOOTER = /^↑↓ select {2}enter submit {2}esc dismiss$/
const OC_BUTTONS = /^Allow once {3}Allow always {3}Reject(?: {2,}.*\benter confirm)?$/
const OC_OPTION = /^ {2}(\d)\. (\S.*)$/
const OC_HINT = /^ {5}(\S.*)$/
export const OPENCODE_FREE = 'Type your own answer'
export function parseOpencodePrompt(text: string | null | undefined, full = false): Choices | null {
  if (!text) return null
  const all = text.replace(/\s+$/, '').split('\n')
  // The prompt's rows: the bar's run at the bottom (blank rows inside it kept).
  let top = all.length
  while (top > 0 && OC_ROW.test(all[top - 1]!)) top--
  const rows = all.slice(top).map(l => OC_ROW.exec(l)![1]!.trimEnd())
  while (rows.length && !rows[rows.length - 1]!.trim()) rows.pop()
  const cut = (s: string) => s.slice(0, full ? undefined : 200)
  const last = rows.length - 1
  if (last < 0) return null
  // Narrow (under 80 columns): the key hints wrap below the buttons.
  const above = rows.findLastIndex((r, i) => i < last && r.trim())
  const buttons = OC_BUTTONS.test(rows[last]!.trim()) ? last
    : /\benter confirm$/.test(rows[last]!) && OC_BUTTONS.test(rows[above]?.trim() ?? '') ? above : -1
  if (buttons >= 0) {
    const title = rows.findLastIndex((r, i) => i < buttons && /^ {2}△ \S/.test(r))
    if (title < 0) return null
    const body = rows.slice(title + 1, buttons).map(r => r.trim()).filter(Boolean)
    const tool = body.length && /^[#←→] /.test(body[0]!) ? body.shift()!.slice(2) : 'permission'
    return {
      question: rows[title]!.trim().slice(2),
      cursor: 0,
      options: [{ label: 'Allow once', hint: null, keys: ['enter'] }, { label: 'Reject', hint: null, keys: ['esc'] }],
      detail: { tool, ...(body.length ? { command: cut(body.join('\n')) } : {}) },
      unseenCursor: true,
    }
  }
  if (!OC_QUESTION_FOOTER.test(rows[last]!.trim())) return null
  let i = last - 1
  while (i >= 0 && !rows[i]!.trim()) i--
  // Up from the last option; a description (over one row or more) belongs to the option above it.
  const options: ChoiceOption[] = []
  let hint: string[] = []
  for (; i >= 0; i--) {
    const h = OC_HINT.exec(rows[i]!)
    if (h) { hint.unshift(h[1]!); continue }
    const o = OC_OPTION.exec(rows[i]!)
    if (!o) break
    options.unshift({ label: cut(o[2]!), hint: hint.length ? cut(hint.join(' ')) : null, n: Number(o[1]) })
    hint = []
  }
  if (hint.length) return null
  // Numbered 1…n with no gap (every option has its digit key), the question above after a blank row.
  if (!options.length || options.some((o, k) => o.n !== k + 1)) return null
  if (i < 0 || rows[i]!.trim()) return null
  let q = i
  while (q > 0 && rows[q - 1]!.trim()) q--
  const question = rows.slice(q, i).map(r => r.trim()).join(' ')
  if (!question) return null
  const free = options[options.length - 1]!
  if (free.label === OPENCODE_FREE) {
    // Its field open (or holding an answer): a row under it, and digits would be typed there.
    if (free.hint) return null
    free.free = true
  }
  return { question: cut(question), cursor: 0, options: options.map(o => ({ ...o, keys: [String(o.n)] })) }
}

// Colored screen: OpenCode's first permission button (Allow once) is the
// highlighted one, its background differing from both others'. Pure.
export function opencodeAllowLit(ansi: string | null | undefined): boolean {
  const rows = String(ansi || '').split('\n').map(ansiCells)
  const row = rows.findLast(r => OC_BUTTONS.test(OC_ROW.exec(r.text)?.[1]?.trim() ?? ''))
  if (!row) return false
  const bg = (label: string) => row.marks[row.text.indexOf(label)]
  return bg('Allow always') === bg('Reject') && bg('Allow once') !== bg('Reject')
}

// Gemini CLI 0.74 (WHR-820): its question, permission and folder-trust prompts are
// a rounded box at the bottom of the screen, its ● cursor on one option:
//
//   ╭─────────────────────────────────────╮   ╭─────────────────────────────────╮
//   │ Answer Questions                    │   │ ? Shell  list files      1 of 3 │
//   │ ← ✓ DB │ □ API │ ≡ Review →         │   │ ╭─────────────────────────────╮ │
//   │                                     │   │ │ ls                          │ │
//   │ Which database?                     │   │ ╰─────────────────────────────╯ │
//   │ ▲                                   │   │ Allow execution of [Shell]?     │
//   │ ● 1.  PostgreSQL                    │   │                                 │
//   │       Relational database           │   │ ● 1. Allow once                 │
//   │   2.  Enter a custom value          │   │   2. Allow for this session     │
//   │ ▼                                   │   │   3. No, suggest changes (esc)  │
//   │ Enter to select · ←/→ to switch …   │   ╰─────────────────────────────────╯
//   ╰─────────────────────────────────────╯
//
// A digit picks its option wherever the cursor stands (a question's list scrolls: ▲ ▼),
// so every numbered option is answered by its digit. A checkbox question ("(Select all
// that apply)", [ ] / [x]) toggles with digits and ends on its unnumbered Done row,
// reached with ↓ from the cursor. The last numbered option of a question is its free
// answer, typed where the cursor stands (`form`). Several questions: tabs, then a
// Review page submitted with Enter. "Modify with external editor" is not offered.
const GM_TOP = /^\s*╭─*╮\s*$/
const GM_BOTTOM = /^\s*╰─*╯\s*$/
const GM_ROW = /^\s*│(.*)│\s*$/
const GM_OPTION = /^\s*([●\s])\s*(\d{1,2})\.\s+(?:\[([ x])\]\s+)?(\S.*)$/
const GM_DONE = /^\s*([●\s])\s+Done$/
const GM_ASK = /^(?:Answer Questions|Ready to start implementation\?)$/
const GM_TABS = /^← (.+) →$/
const GM_MULTI = '(Select all that apply)'
const GM_EDITOR = 'Modify with external editor'
export const GEMINI_FREE = 'Enter a custom value'
// The rows of the last boxes on screen (Gemini's own input box may sit below the prompt),
// the side borders and their padding stripped.
function geminiBoxes(lines: string[]): string[][] {
  const boxes: string[][] = []
  for (let b = lines.length - 1; b >= Math.max(0, lines.length - 80) && boxes.length < 2; b--) {
    if (!GM_BOTTOM.test(lines[b]!)) continue
    let t = b - 1
    while (t >= 0 && GM_ROW.test(lines[t]!)) t--
    if (t < 0 || !GM_TOP.test(lines[t]!)) continue
    boxes.push(lines.slice(t + 1, b).map(l => GM_ROW.exec(l)![1]!.replace(/^ /, '').trimEnd()))
    b = t
  }
  return boxes
}
export function parseGeminiPrompt(text: string | null | undefined, full = false): Choices | null {
  if (!text) return null
  for (const rows of geminiBoxes(text.replace(/\s+$/, '').split('\n'))) {
    const c = readGeminiBox(rows, full)
    if (c) return c
  }
  return null
}
function readGeminiBox(rows: string[], full: boolean): Choices | null {
  const cut = (s: string) => s.slice(0, full ? undefined : 200)
  const first = rows.findIndex(r => r.trim())
  if (first < 0) return null
  const head = rows[first]!.trim().replace(/\s{2,}\d+ of \d+$/, '')
  const ask = GM_ASK.test(head)
  let i = first + 1
  while (ask && i < rows.length && !rows[i]!.trim()) i++
  const bar = ask ? GM_TABS.exec(rows[i]?.trim() ?? '') : null
  const tabs = bar ? bar[1]!.split(' │ ').map(t => t.replace(/^\S+ /, '')) : undefined
  if (bar) i++
  const body = rows.slice(i).map(r => r.trim()).filter(Boolean)
  if (ask && body[0] === 'Review your answers:' && /^Enter to submit\b/.test(body[body.length - 1]!)) {
    const answers = body.filter(r => / → /.test(r))
    return { question: 'Review your answers', cursor: 0, options: [{ label: 'Submit', hint: cut(answers.join(' · ')) || null, keys: ['enter'] }], ...(tabs ? { tabs, tab: tabs.length - 1 } : {}) }
  }
  // The options, each with the description rows under it; ▲ ▼ mark hidden ones.
  const options: ChoiceOption[] = []
  let cursor = -1
  let top = -1
  let end = -1
  let more = false
  for (let k = i; k < rows.length; k++) {
    const r = rows[k]!
    const o = GM_OPTION.exec(r)
    const done = options.length ? GM_DONE.exec(r) : null
    if (o || done) {
      if (top < 0) top = k
      if ((o || done)![1] === '●') cursor = options.length
      options.push(o ? { label: cut(o[4]!), hint: null, n: Number(o[2]), ...(o[3] ? { checked: o[3] === 'x' } : {}) } : { label: 'Done', hint: null })
      end = k
    } else if (options.length && end === k - 1 && /^\s{3,}\S/.test(r)) {
      const last = options[options.length - 1]!
      if (last.n) last.hint = cut(last.hint ? `${last.hint} ${r.trim()}` : r.trim())
      end = k
    } else if (/^[▲▼]$/.test(r.trim())) {
      if (options.length) { end = k; more = true }
    } else if (options.length) break
  }
  const numbered = options.filter(o => o.n)
  if (cursor < 0 || !numbered.length || numbered.some((o, k) => o.n !== numbered[0]!.n! + k || o.n! > 9)) return null
  if (options.findIndex(o => !o.n) >= 0 && options.findIndex(o => !o.n) !== options.length - 1) return null
  const above = rows.slice(i, top).map(r => r.trim())
  let question: string
  let detail: PromptDetail | undefined
  if (ask) {
    // A question needs its legend under the options.
    if (!rows.slice(end + 1).some(r => /^Enter to /.test(r.trim()))) return null
    question = above.filter(r => r && !/^[▲▼]$/.test(r) && r !== GM_MULTI).join(' ')
    // The free answer is the last one, unless more options are hidden below.
    if (!more) numbered[numbered.length - 1]!.free = true
  } else {
    // A permission (or the folder trust): its question is the last line ending in "?".
    const q = rows.findLastIndex((r, k) => k < top && /\?$/.test(r.trim()))
    if (q < first) return null
    question = rows[q]!.trim()
    const tool = /^\? (\S.*?)(?: {2}(\S.*))?$/.exec(head)
    const box = rows.slice(first + 1, q).map(r => /^│ ?(.*?) ?│$/.exec(r)?.[1]).filter((r): r is string => r !== undefined).map(r => r.trimEnd())
    if (tool) detail = { tool: tool[1]!, ...(tool[2] ? { description: tool[2] } : {}), ...(box.length ? { command: cut(box.join('\n').trimEnd()) } : {}) }
  }
  if (!question) return null
  const cur = options[cursor]!
  const last = numbered[numbered.length - 1]!.n!
  for (const o of options) {
    // The cursor already on the free answer: its field is open, a digit would be typed there.
    o.keys = o.n ? (o.free && o === cur ? [] : [String(o.n)])
      : o === cur ? ['enter'] : cur.n ? [...Array(last - cur.n + 1).fill('down'), 'enter'] : []
  }
  // The cursor on the free answer: its field has the keys (digits, arrows are typed or
  // kept there), so it alone is offered, an open field (`typing`).
  const shown = cur.free ? [cur] : options.filter(o => o.label !== GM_EDITOR)
  return {
    question: cut(question),
    cursor: Math.max(0, shown.indexOf(cur)),
    options: shown,
    ...(numbered.some(o => o.checked !== undefined) || above.includes(GM_MULTI) ? { multi: true } : {}),
    ...(ask ? { form: true } : {}),
    ...(cur.free ? { typing: true } : {}),
    ...(tabs ? { tabs } : {}),
    ...(detail ? { detail } : {}),
  }
}

// Qwen Code 0.32 (WHR-1004): not Gemini's boxes but Claude's numbered list (› or ❯
// cursor), so parseChoices reads it, with a few differences of its own:
//
//   ? Shell rm -rf build && ls (Clean the build folder) ←     ? AskUserQuestion Ask user 2 questions ←
//                                                              ▸ Database   Features  Submit     (tabs)
//     rm -rf build && ls                                       Which features do you want?
//   Allow execution of: 'rm'?                                  ❯ [ ] 1. Auth                     (box first)
//   › 1. Yes, allow once                                            Sign in
//     2. Always allow run 'rm *' commands in this project        [ ] 3. Type something...
//     4. No, suggest changes (esc)                             ↑/↓: Navigate | … | Space: Toggle | Enter: Confirm
//
// The free answer is the last option, typed where the cursor stands ("❯ 3. > Maria");
// checkboxes toggle with Space and Enter confirms the question from any row (no
// Submit row: one is added). Its last step lists "Database: SQLite" above
// "1. Submit answers". A permission's tool and command are the lines under its "? " title.
const QW_TITLE = /^\s*\? (\S+) (.*?)\s*←?\s*$/
const QW_FOOT = /^\s*↑\/↓: Navigate \|/
const QW_FREE = 'Type something...'
export function parseQwenPrompt(text: string | null | undefined, full = false, strict = false): Choices | null {
  if (!text) return null
  // Its checkbox goes before the number: "[ ] 1. Auth" read as Claude's "1. [ ] Auth"; the
  // free answer's field marker ("3. > Maria") dropped.
  const lines = text.replace(/\s+$/, '').split('\n').slice(-60)
    .map(l => l.replace(/^(\s*(?:❯\s+)?)\[([ ✓])\] (\d{1,2}\.\s+)/, '$1$3[$2] ').replace(/^(\s*(?:[❯›]\s+)?\d{1,2}\.\s+(?:\[[ ✓]\] )?)> /, '$1'))
  const c = parseChoices(lines.join('\n'), { full, strict, agent: 'qwen' })
  if (!c) return null
  const cut = (s: string) => s.slice(0, full ? undefined : 300)
  const title = lines.findLastIndex(l => QW_TITLE.test(l))
  const t = title >= 0 ? QW_TITLE.exec(lines[title]!)! : null
  if (!lines.slice(title + 1).some(l => QW_FOOT.test(l))) {
    // A permission: the tool, its description and what the box shows under them.
    const q = lines.findLastIndex(l => l.trim() === c.question)
    if (t && q > title) {
      const shown = lines.slice(title + 1, q).map(l => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '')
      const box = shown.split('\n').map(l => l.replace(/^ {1,5}/, '')).join('\n')
      c.detail = { tool: t[1]!, ...(t[2] ? { description: t[2] } : {}), ...(box ? { command: cut(box) } : {}) }
    }
    return c
  }
  // A question: its tabs (several questions), the one shown marked ▸.
  const bar = lines.slice(title + 1).find(l => /(?:\S {2,}|▸ )Submit$/.test(l))?.trim()
  if (bar) {
    const parts = bar.replace(/▸ /, '\u0000').split(/ {2,}|(?=\u0000)/).map(p => p.trim()).filter(Boolean)
    c.tabs = parts.map(p => p.replace('\u0000', '').replace(/ ✓$/, ''))
    const at = parts.findIndex(p => p.startsWith('\u0000'))
    if (at >= 0) c.tab = at
  }
  const answers = lines.slice(title + 1).filter(l => !QW_FOOT.test(l)).map(l => /^\s{3,}([^\s:][^:]*):\s+(\S.*?)\s*$/.exec(l)).filter(Boolean).map(m => `${m![1]}: ${m![2]}`)
  if (c.options[0]?.label === 'Submit answers' && answers.length) c.options[0] = { ...c.options[0], hint: cut(answers.join(' · ')) }
  // The free answer: the last option, its placeholder or the text typed there.
  const free = c.options[c.options.length - 1]!
  if (c.options[0]?.label !== 'Submit answers' && free.n) {
    Object.assign(free, { label: QW_FREE, hint: free.label === QW_FREE ? null : [free.label, free.hint].filter(Boolean).join(' '), free: true })
    c.form = true
  }
  if (c.multi) c.options.push({ label: 'Confirm', hint: null, keys: ['enter'] })
  return c
}

// GitHub Copilot CLI 1.0 (WHR-1000). A permission or the folder trust is a box at the
// bottom of the screen, its numbered options under the question (a long one wraps
// under its number), the shell command or folder in an inner box, a file's diff above:
//
//   ╭──────────────────────────────╮       ask_user: no box, between rules
//   │ Clean the build folder       │       Copilot needs information.
//   │ ──────────────────────────── │       A few choices for the setup.
//   │ ╭──────────────────────────╮ │
//   │ │ rm -rf build && ls       │ │        Database  [Features]  Project name   (tabs)
//   │ ╰──────────────────────────╯ │       Features:
//   │ Do you want to run this      │         • Auth                             (• ✓ checkboxes)
//   │ command?                     │       ❯ ✓ Search
//   │ ❯ 1. Yes                     │         • Other (type your answer)
//   │   2. Yes, and don't ask again│       ↑/↓ select · space toggle · enter accept · …
//   │   3. No, and tell Copilot …  │       ──────────────────────────────────
//   │ ↑/↓ to navigate · enter to … │
//   ╰──────────────────────────────╯
//
// ask_user's Other opens a field under the form (typed there, Enter sends); a text
// question is that field alone, between rules in the form.
const CP_TOP = /^╭─+╮$/
const CP_BOTTOM = /^╰─+╯$/
const CP_ROW = /^│ (.*?) ?│$/
const CP_OPTION = /^([❯ ]) (\d{1,2})\. (\S.*)$/
const CP_BOX_FOOT = /^↑\/↓ to navigate · enter to select\b/
const CP_FILE = /^(\S.*) \+(\d+) -(\d+)$/
const CP_ASK = 'Copilot needs information.'
const CP_ASK_FOOT = /\benter accept\b.*\bctrl\+d decline\b/
const CP_ASK_OPTION = /^ ([❯ ]) (\S.*)$/
const CP_ASK_FIELD = /^\s*❯(?: (.*))?$/
const CP_OTHER = /^(?:([•✓]) )?Other \(type your answer(?: below)?\)$/
const CP_PLACEHOLDER = 'Type your answer...'
export const COPILOT_FREE = 'Type your answer'
const copilotJoin = (rows: string[]) => rows.map(r => r.trim()).reduce((a, r) => (a && !a.endsWith('/') ? `${a} ${r}` : a + r), '')
export function parseCopilotPrompt(text: string | null | undefined, full = false): Choices | null {
  if (!text) return null
  // Its diff rows indent with no-break spaces.
  const lines = text.replace(/\s+$/, '').split('\n').slice(-60).map(l => l.replace(/\u00a0/g, ' ').trimEnd())
  const cut = (s: string, n = 300) => s.slice(0, full ? undefined : n)
  return readCopilotBox(lines, cut) ?? readCopilotAsk(lines, cut)
}
function readCopilotBox(lines: string[], cut: (s: string, n?: number) => string): Choices | null {
  if (!CP_BOTTOM.test(lines[lines.length - 1]!)) return null
  const top = lines.findLastIndex(l => CP_TOP.test(l))
  const rows = lines.slice(top + 1, -1).map(l => CP_ROW.exec(l)?.[1]?.trimEnd())
  if (top < 0 || rows.length < 4 || rows.some(r => r === undefined) || !CP_BOX_FOOT.test(rows[rows.length - 1]!)) return null
  const body = rows as string[]
  const options: (ChoiceOption & { line: number })[] = []
  let cursor = -1
  body.forEach((r, i) => {
    const m = CP_OPTION.exec(r)
    if (m) {
      if (m[1] === '❯') cursor = options.length
      options.push({ label: m[3]!, hint: null, n: Number(m[2]), line: i })
    } else if (options.length && /^ {2}\S/.test(r) && options[options.length - 1]!.line === i - 1) {
      const o = options[options.length - 1]!
      Object.assign(o, { label: `${o.label} ${r.trim()}`, line: i })
    }
  })
  if (options.length < 2 || cursor < 0 || options.some((o, i) => o.n !== i + 1)) return null
  // The question: the paragraph just above the options.
  let end = body.findIndex(r => CP_OPTION.test(r))
  while (end > 0 && !body[end - 1]!.trim()) end--
  let start = end
  while (start > 2 && body[start - 1]!.trim()) start--
  const question = copilotJoin(body.slice(start, end))
  if (!question) return null
  const title = body[0]!.trim()
  const shown = body.slice(2, start)
  const inner = shown.map(r => CP_ROW.exec(r)?.[1]?.trimEnd()).filter((r): r is string => r !== undefined)
  const file = CP_FILE.exec(shown[0] || '')
  const block = (rows: string[]) => cut(rows.join('\n').replace(/^\n+|\n+$/g, ''), 4000)
  const detail: PromptDetail = inner.length
    ? (/\brun this command\b/.test(question) ? { tool: 'Shell', description: title, command: block(inner) } : { tool: title, command: block(inner) })
    : file && shown[1]?.trim()
      ? { tool: title, file: `${shown[1].trim()}/${file[1]}`, added: Number(file[2]), removed: Number(file[3]), ...(shown.length > 2 ? { command: block(shown.slice(2)) } : {}) }
      : { tool: title, ...(shown.some(r => r.trim()) ? { command: block(shown) } : {}) }
  return { question: cut(question), cursor, options: options.map(({ line: _, ...o }) => ({ ...o, label: cut(o.label, 200) })), detail }
}
function readCopilotAsk(lines: string[], cut: (s: string, n?: number) => string): Choices | null {
  const head = lines.findLastIndex(l => l.trim() === CP_ASK)
  const foot = lines.findLastIndex(l => CP_ASK_FOOT.test(l))
  if (head < 1 || foot < head || !RULE.test(lines[head - 1]!) || !RULE.test(lines[foot + 1] || '')) return null
  // Below the form: nothing, or the field its Other opened (rule, ❯ text, rule).
  const after = lines.slice(foot + 2)
  if (after.length && !(after.length === 3 && RULE.test(after[0]!) && CP_ASK_FIELD.test(after[1]!) && RULE.test(after[2]!))) return null
  const typed = (l: string | undefined) => {
    const v = CP_ASK_FIELD.exec(l || '')?.[1]?.trim()
    return v && v !== CP_PLACEHOLDER ? v : null
  }
  const rows = lines.slice(head + 1, foot)
  let i = 0
  const message: string[] = []
  while (i < rows.length && rows[i]!.trim()) message.push(rows[i++]!)
  while (i < rows.length && !rows[i]!.trim()) i++
  // Several questions: their tabs, the one shown in brackets.
  let tabs: string[] | undefined
  let tab: number | undefined
  if (/\[[^\]]+\]/.test(rows[i] || '')) {
    const parts = rows[i++]!.trim().split(/ {2,}|(?<=\]) +| +(?=\[)/)
    tabs = parts.map(p => p.replace(/^\[(.*)\]$/, '$1'))
    tab = parts.findIndex(p => p.startsWith('['))
    while (i < rows.length && !rows[i]!.trim()) i++
  }
  const field = rows[i++]?.trim().replace(/:$/, '')
  if (!field || !message.length) return null
  const described = rows[i] && !CP_ASK_OPTION.test(rows[i]!) && !RULE.test(rows[i]!) && rows[i]!.trim() ? rows[i++]!.trim() : null
  // The field asked for stays in the question: a text field's card shows no tabs.
  const question = cut(`${copilotJoin(message)} — ${field}` + (described ? ` (${described})` : ''))
  const base = { question, form: true, ...(tabs ? { tabs, tab } : {}) }
  // A text question: its field alone.
  if (RULE.test(rows[i] || '') && CP_ASK_FIELD.test(rows[i + 1] || '')) {
    return { ...base, cursor: 0, options: [{ label: COPILOT_FREE, hint: typed(rows[i + 1]), free: true }], typing: true }
  }
  const options: ChoiceOption[] = []
  let cursor = -1
  for (; i < rows.length && rows[i]!.trim(); i++) {
    const m = CP_ASK_OPTION.exec(rows[i]!)
    if (!m) return null
    if (m[1] === '❯') cursor = options.length
    const box = /^([•✓]) (\S.*)$/.exec(m[2]!)
    const other = CP_OTHER.exec(m[2]!)
    if (other) options.push({ label: COPILOT_FREE, hint: m[1] === '❯' ? typed(after[1]) : null, free: true, ...(other[1] ? { checked: other[1] === '✓' } : {}) })
    else options.push({ label: cut(box ? box[2]! : m[2]!, 200), hint: null, ...(box ? { checked: box[1] === '✓' } : {}) })
  }
  if (options.length < 2 || cursor < 0) return null
  const multi = options.some(o => o.checked !== undefined)
  if (multi) options.push({ label: 'Confirm', hint: null, keys: ['enter'] })
  return { ...base, cursor, options, ...(multi ? { multi: true } : {}) }
}

// omp's "ask" call still unanswered (JSON lines of its transcript):
// its full questions and descriptions. The box folds a long question
// ("…", ^O to unfold) and only the 1st line of a description can be read there.
export interface OmpAsked { question: string, options: { label: string, description: string | null }[] }
export function pendingOmpAsk(lines: string[]): OmpAsked[] {
  const pending = new Map<string, OmpAsked[]>()
  for (const line of lines) {
    if (!line || !line.includes('"message"')) continue
    let d: Json
    try { d = JSON.parse(line) }
    catch { continue }
    const m = d && d.type === 'message' && d.message
    if (!m) continue
    if (m.role === 'toolResult') pending.delete(m.toolCallId)
    else if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || part.type !== 'toolCall' || part.name !== 'ask' || !part.id) continue
        const args = part.arguments
        const qs: Json[] = args && Array.isArray(args.questions) ? args.questions : []
        pending.set(part.id, args && typeof args.html === 'string' ? askedFromHtml(args.html) : qs.filter(q => q && typeof q.question === 'string').map(q => ({
          question: q.question.trim(),
          options: (Array.isArray(q.options) ? q.options : []).filter((o: Json) => o && typeof o.label === 'string')
            .map((o: Json) => ({ label: o.label, description: typeof o.description === 'string' && o.description.trim() ? o.description.trim() : null })),
        })))
      }
    }
  }
  return [...pending.values()].pop() || []
}

// omp 19.1+ passes one HTML <form> (`html`) instead of `questions`: a question per fieldset
// (the <legend> after the form's first <p>, as the box shows them, options are the <label>s of
// its radios and checkboxes) and per text field outside a fieldset (its label, no options).
const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' }
function htmlText(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec, hex, name) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : HTML_ENTITIES[String(name).toLowerCase()] ?? m).replace(/\s+/g, ' ').trim()
}
export function askedFromHtml(html: string): OmpAsked[] {
  const form = html.replace(/<!--[\s\S]*?-->/g, '')
  const intro = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(form.split(/<fieldset\b/i)[0]!)
  const lead = intro ? htmlText(intro[1]!) : ''
  const asked = (title: string, options: OmpAsked['options']) => ({ question: [lead, title].filter(Boolean).join(' '), options })
  const out: OmpAsked[] = []
  for (const f of form.matchAll(/<fieldset\b[^>]*>([\s\S]*?)<\/fieldset>/gi)) {
    const legend = /<legend\b[^>]*>([\s\S]*?)<\/legend>/i.exec(f[1]!)
    const options = [...f[1]!.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)]
      .filter(l => /<input\b[^>]*\btype\s*=\s*["']?(?:radio|checkbox)\b/i.test(l[1]!))
      .map(l => ({ label: htmlText(l[1]!), description: null }))
    out.push(asked(legend ? htmlText(legend[1]!) : '', options))
  }
  for (const l of form.replace(/<fieldset\b[\s\S]*?<\/fieldset>/gi, '').matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)) {
    if (/<(?:input\b(?![^>]*\btype\s*=\s*["']?(?:radio|checkbox|hidden|submit|button)\b)|textarea\b|select\b)/i.test(l[1]!)) out.push(asked(htmlText(l[1]!.replace(/<(textarea|select)\b[\s\S]*?<\/\1>/gi, '')), []))
  }
  return out
}

// Question recognized by its start, ignoring whitespace: omp joins the
// question's lines on display, and cuts a long question ("…").
const questionKey = (s: string | null | undefined) => (s || '').replace(/…$/, '').replace(/\s+/g, '')

// On-screen question completed by the call.
export function completeOmpAsk(choices: Choices, asked: OmpAsked[]): Choices {
  const shown = questionKey(choices.question)
  const q = shown && asked.find(a => questionKey(a.question).startsWith(shown))
  if (!q) return choices
  const desc = new Map(q.options.map(o => [o.label, o.description]))
  return {
    ...choices,
    question: q.question,
    options: choices.options.map((o) => {
      const d = desc.get(o.label.replace(/ \(Recommended\)$/, ''))
      return d ? { ...o, hint: d } : o
    }),
  }
}

// Claude's AskUserQuestion call still unanswered (JSON lines of its
// transcript): its questions, in full, with every option. The box may show
// only a window of the options (short pane) and wraps the question.
export interface ClaudeAsked extends OmpAsked { multi: boolean, call?: string }
export function pendingClaudeAsk(lines: string[]): ClaudeAsked[] {
  const pending = new Map<string, ClaudeAsked[]>()
  for (const line of lines) {
    if (!line || !line.includes('"type"')) continue
    let d: Json
    try { d = JSON.parse(line) }
    catch { continue }
    if (!d || d.isSidechain) continue
    const content = d.message && d.message.content
    if (d.type === 'user') {
      if (typeof content === 'string') { pending.clear(); continue }
      if (Array.isArray(content)) for (const part of content) if (part && part.type === 'tool_result') pending.delete(part.tool_use_id)
    } else if (d.type === 'assistant' && Array.isArray(content)) {
      for (const part of content) {
        if (!part || part.type !== 'tool_use' || part.name !== 'AskUserQuestion' || !part.id) continue
        const qs: Json[] = part.input && Array.isArray(part.input.questions) ? part.input.questions : []
        pending.set(part.id, qs.filter(q => q && typeof q.question === 'string').map(q => ({
          call: part.id,
          question: q.question.trim(),
          multi: Boolean(q.multiSelect),
          options: (Array.isArray(q.options) ? q.options : []).filter((o: Json) => o && typeof o.label === 'string')
            .map((o: Json) => ({ label: o.label, description: typeof o.description === 'string' && o.description.trim() ? o.description.trim() : null })),
        })))
      }
    }
  }
  return [...pending.values()].pop() || []
}

// On-screen AskUserQuestion box completed by the call: full question, every
// option with its whole description, then "Type something." and "Chat about
// this" (checkboxes: "Type something", Submit, then "Chat about this"). Only
// when the options shown are those of one of its questions.
const sameLabel = (shown: string, full: string) => {
  const a = shown.replace(/\s+/g, '')
  const b = full.replace(/\s+/g, '')
  return a === b || b.startsWith(a)
}
// Boxes of a checkbox question last seen ticked, by question then label: a
// window (short pane) hides some of them. Kept by the caller per pane, and
// forgotten when the question goes away.
export type AskChecks = Map<string, { checked: boolean, hint: string | null }>
export function completeClaudeAsk(choices: Choices, asked: ClaudeAsked[], checks?: AskChecks): Choices {
  if (!asked.length || choices.options.some(o => !o.n)) return choices
  const cur = choices.options[choices.cursor]!
  const multi = Boolean(choices.multi)
  // 2.1.339+ (`form`): no "Chat about this", and Submit may read Next.
  const submit = choices.options.find(o => SUBMIT_ROW.test(o.label) && !o.free && o.checked === undefined)?.label ?? SUBMIT
  const after = choices.form ? [] : [CLAUDE_CHAT]
  const fits = (q: ClaudeAsked) => {
    const k = q.options.length
    if (q.multi !== multi || !k) return false
    const tail = multi ? [submit, ...after] : after
    return choices.options.every(o => (o.n! <= k
      ? !o.free && sameLabel(o.label, q.options[o.n! - 1]!.label)
      : o.n === k + 1 ? Boolean(o.free) : o.label === tail[o.n! - k - 2] && !o.free && o.checked === undefined))
  }
  const q = asked.find(a => sameQuestion(choices.question, a.question) && fits(a)) || asked.find(fits)
  if (!q) return choices
  // The pending call names the request; each of its questions is its own card.
  if (q.call) choices = { ...choices, identity: callIdentity(q.call, q.question) }
  const k = q.options.length
  const free = choices.options.find(o => o.free)
  if (!multi) {
    const options: ChoiceOption[] = [
      ...q.options.map((o, i) => ({ label: o.label.slice(0, 200), hint: o.description ? o.description.slice(0, 600) : null, n: i + 1 })),
      { label: CLAUDE_FREE, hint: free ? free.hint : null, free: true, n: k + 1 },
      ...after.map(label => ({ label, hint: null, n: k + 2 })),
    ]
    return { ...choices, question: q.question, cursor: cur.n! - 1, options }
  }
  // Checkboxes: those on screen as read (and remembered), the hidden ones as last seen.
  const key = (label: string) => `${q.question}\n${label}`
  for (const o of choices.options) if (o.checked !== undefined) checks?.set(key(o.label), { checked: o.checked, hint: o.free ? o.hint : null })
  const seen = (label: string) => checks?.get(key(label))
  const box = (label: string) => Boolean(choices.options.find(o => o.label === label && o.checked !== undefined)?.checked ?? seen(label)?.checked)
  const options: ChoiceOption[] = [
    ...q.options.map((o, i) => ({ label: o.label.slice(0, 200), hint: o.description ? o.description.slice(0, 600) : null, n: i + 1, checked: box(choices.options.find(s => s.n === i + 1)?.label ?? o.label) })),
    { label: CLAUDE_FREE, hint: free ? free.hint : seen(CLAUDE_FREE)?.hint ?? null, free: true, n: k + 1, checked: free ? Boolean(free.checked) : Boolean(seen(CLAUDE_FREE)?.checked) },
    { label: submit, hint: null, n: k + 2 },
    ...after.map(label => ({ label, hint: null, n: k + 3 })),
  ]
  return { ...choices, question: q.question, cursor: cur.n! - 1, options }
}

// Gemini's ask_user call still unanswered (geminiPendingTools), its questions in order.
export function pendingGeminiAsk(lines: string[]): ClaudeAsked[] {
  const call = geminiPendingTools(lines).findLast(t => t.name === 'ask_user')
  const qs: Json[] = call && Array.isArray(call.args.questions) ? call.args.questions : []
  return qs.filter(q => q && typeof q.question === 'string').map(q => ({
    call: call!.id,
    question: q.question.trim(),
    multi: Boolean(q.multiSelect),
    options: (q.type === 'choice' || !q.type) && Array.isArray(q.options) ? q.options.filter((o: Json) => o && typeof o.label === 'string')
      .map((o: Json) => ({ label: o.label, description: typeof o.description === 'string' && o.description.trim() ? o.description.trim() : null })) : [],
  }))
}
// Gemini's question box completed by its call: the full question, which tab it is,
// every option with its whole description (the list scrolls). A checkbox question
// only gets its descriptions: the hidden boxes' state is not known.
export function completeGeminiAsk(choices: Choices, asked: ClaudeAsked[]): Choices {
  const at = asked.findIndex(a => sameQuestion(choices.question, a.question))
  const q = asked[at]
  if (!q || !choices.form) return choices
  const out: Choices = { ...choices, question: q.question, identity: callIdentity(q.call!, q.question), ...(choices.tabs?.length === asked.length + 1 ? { tab: at } : {}) }
  const k = q.options.length
  if (!k || choices.typing || choices.options.some(o => o.n && o.n <= k && (o.free || !sameLabel(o.label, q.options[o.n - 1]!.label)))) return out
  const hint = (i: number) => q.options[i]!.description?.slice(0, 600) ?? null
  if (q.multi) return { ...out, options: choices.options.map(o => (o.n && o.n <= k ? { ...o, hint: hint(o.n - 1) } : o)) }
  const free = choices.options.find(o => o.free)
  if (free && free.n !== k + 1) return out
  const cur = choices.options[choices.cursor]!
  const options: ChoiceOption[] = [
    ...q.options.map((o, i) => ({ label: o.label.slice(0, 200), hint: hint(i), n: i + 1, keys: [String(i + 1)] })),
    free ?? { label: GEMINI_FREE, hint: null, free: true, n: k + 1, keys: [String(k + 1)] },
  ]
  return { ...out, options, cursor: Math.max(0, options.findIndex(o => o.n === cur.n)) }
}

// Same question on the re-read screen and on the phone: either one may be
// cut, or completed from the transcript (completeOmpAsk).
export function sameQuestion(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = questionKey(a)
  const y = questionKey(b)
  return x && y ? x.startsWith(y) || y.startsWith(x) : x === y
}

// Claude's auto-block countdown, a windowed body's "↑ 3 more lines".
const VOLATILE = /will automatically block this request in|^\s*[↑↓]\s*\d+\s+more\b/i
// Exact screen identity: any byte of the question, options or detail, but for
// lines that change on their own (VOLATILE). Only used to see that an answer
// field opened (coreChoose).
const identity = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function promptIdentity(screen: string | null | undefined, agent?: string | null): string {
  const text = screen?.split('\n').filter(l => !VOLATILE.test(l)).join('\n')
  const c = agent === 'omp' ? parseOmpPrompt(text, true)
    : agent === 'cline' ? parseClineApproval(text)
      : opencodeLike(agent) ? parseOpencodePrompt(text, true)
        : agent === 'gemini' ? parseGeminiPrompt(text, true)
          : agent === 'qwen' ? parseQwenPrompt(text, true)
            : agent === 'copilot' ? parseCopilotPrompt(text, true)
              : agent ? parseChoices(text, { full: true, agent }) : parseChoices(text, { full: true }) || parseOmpPrompt(text, true)
  return identity(c ? { question: c.question, options: c.options.map(({ label, hint, n, free, key }) => ({ label, hint, n, free, key })), detail: c.detail, multi: c.multi, tabs: c.tabs } : null)
}

// Card identity (WHR-607): what the answer is about, not how the screen draws it.
// The pending tool call's id when the transcript names it (callIdentity), else a
// loose key of the screen: question, option numbers and the start of each
// option's text, the detail without whitespace (wrapping and terminal size move
// none of them), VOLATILE lines left out. Cursor and checkboxes never count.
const squash = (s: string | null | undefined) => (s || '').replace(/\s+/g, '').replace(/…/g, '')
const LABEL_KEY = 24
export function looseIdentity(c: Choices): string {
  const d = c.detail
  const body = d && [d.file, d.command].filter(Boolean).join('\n').split('\n').filter(l => !VOLATILE.test(l)).join('')
  return 'screen:' + identity({
    q: squash(c.question).slice(0, 200),
    o: c.options.map((o, i) => [o.n ?? i, Boolean(o.free), squash(o.label + (o.hint || '')).slice(0, LABEL_KEY)]),
    d: d ? squash(d.tool) + squash(body) : null,
    multi: Boolean(c.multi),
    tabs: c.tabs?.map(squash),
  })
}
export const callIdentity = (call: string, question?: string | null) => 'call:' + identity({ call, q: squash(question) })

// The option tapped and the one on screen now: one label starts the other
// (the screen may wrap it, or the card hold its full text).
export function sameOptionLabel(a: string | null | undefined, b: unknown): boolean {
  const x = squash(a)
  const y = typeof b === 'string' ? squash(b) : ''
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x))
}

// Among the pending tool calls, the one this permission prompt asks for. Only
// the dialog counts, not the output above it: its detail as read from the
// screen, else (a short pane scrolled it away) what follows the last rule. A
// call is named by its file, its whole command, or failing that the start of
// its command; it is taken only when it alone is named (parallel calls, a
// lagging transcript): otherwise the screen's own key stays the identity.
export function pickCall(calls: PendingCall[], text: string, c: Choices): PendingCall | null {
  if (!calls.length || !(c.detail || isPermissionQuestion(c.question))) return null
  const lines = text.split('\n')
  const rule = lines.findLastIndex(l => /^\s*[─━═]{8,}\s*$/.test(l))
  const dialog = squash(c.detail ? [c.detail.file, c.detail.command].join('') : lines.slice(rule + 1).join(''))
  const only = (key: (d: PromptDetail) => string) => {
    const named = calls.filter((k) => { const s = key(k.detail); return Boolean(s) && dialog.includes(s) })
    return named.length === 1 ? named[0]! : named.length ? undefined : null
  }
  const whole = only(d => (d.file ? squash(d.file.split('/').pop()) : squash(d.command)))
  return whole !== null ? whole ?? null : only(d => (d.file ? '' : squash(d.command).slice(0, LABEL_KEY))) ?? null
}

// On-screen prompt re-read before choose/nav; Claude questions can be
// completed by the pending transcript call after their screen identity is set.
export function screenChoices(text: string | null | undefined, agent: string | null | undefined, asked: ClaudeAsked[] = []): Choices | null {
  const c = agent === 'omp' ? parseOmpPrompt(text) : opencodeLike(agent) ? parseOpencodePrompt(text) : agent === 'gemini' ? parseGeminiPrompt(text) : agent === 'qwen' ? parseQwenPrompt(text) : agent === 'copilot' ? parseCopilotPrompt(text) : parseChoices(text, { agent }) || parseChoices(text, { strict: true, agent })
  if (c) c.identity = looseIdentity(c)
  return c && agent === 'claude' ? completeClaudeAsk(c, asked) : c
}

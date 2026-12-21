// Codex's request_user_input_async (codex-cli 0.165): a question asked during
// the turn, which goes on. It waits under "Queued follow-up inputs" while the
// turn still shows "esc to interrupt", folded:
//
//   • Working (12s • esc to interrupt)
//
//   • Queued follow-up inputs
//     ? 1 question · 12s                         "? 2 questions" for several
//       ⇧← to answer
//
// or open (⇧← unfolds it; several questions show "1 of 2" above, one at a time):
//
//   • Queued follow-up inputs
//     Which fruit do you prefer?
//     › 1. Apple
//       2. Pear
//       3. Other                                  free answer, typed in place
//
//     enter submit   ⌃] skip   ⇧→ main prompt
//
// A digit answers at once; "Other" takes the text typed on its row, then Enter.
// The answer goes back as a user message (<send_user_message_question_reply>)
// naming the question as ["request_user_input_async", call_id, index].
import type { ChoiceOption, Choices } from '../../shared/types'
import { callIdentity, parseChoices, sameQuestion, type ClaudeAsked } from './choices'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

const QUEUED = /^\s*•\s+Queued follow-up inputs\s*$/
const FOLDED = /^\s*\?\s+\d+\s+questions?\b/
const OPEN_FOOT = /^\s*enter submit\b.*\bskip\b/
const UNFOLD = /(⇧|shift\+|⌥|alt\+)\s*([←→↑↓])\s+to answer\b/
const ARROWS: Record<string, string> = { '←': 'left', '→': 'right', '↑': 'up', '↓': 'down' }
export const CODEX_OTHER = 'Other'
export const CODEX_UNFOLD = 'Open the question'

// The question under "Queued follow-up inputs", folded (a single option that
// unfolds it, until the transcript gives its options) or open. Pure.
export function parseCodexQueued(text: string | null | undefined): Choices | null {
  const lines = String(text || '').trimEnd().split('\n').slice(-40)
  const at = lines.findLastIndex(l => QUEUED.test(l))
  if (at < 0) return null
  const block = lines.slice(at + 1)
  const foot = block.findIndex(l => OPEN_FOOT.test(l))
  if (foot < 0) {
    // Queued messages ("↳ …") may share the block.
    const q = block.findIndex(l => FOLDED.test(l))
    if (q < 0) return null
    const m = UNFOLD.exec(block.slice(q, q + 3).join(' '))
    const key = m ? `${/⇧|shift/.test(m[1]!) ? 'shift' : 'alt'}+${ARROWS[m[2]!]}` : 'shift+left'
    return { question: null, cursor: 0, options: [{ label: CODEX_UNFOLD, hint: null, keys: [key] }], form: true }
  }
  // "1 of 2" (several questions) is not part of the question.
  const c = parseChoices(block.slice(0, foot).map(l => (/^\s*\d+ of \d+\s*$/.test(l) ? '' : l)).join('\n'), { agent: 'codex', strict: true })
  if (!c || c.options.some(o => !o.n)) return null
  const last = c.options.length - 1
  c.options = c.options.map((o, i) => i === last
    ? { ...o, label: CODEX_OTHER, hint: o.label === CODEX_OTHER ? null : [o.label, o.hint].filter(Boolean).join(' '), free: true }
    : o.n! <= 9 ? { ...o, keys: [String(o.n)] } : o)
  return { ...c, form: true }
}

// The key that unfolds a folded question, on its card (completed or not).
export function unfoldKey(c: Choices): string | null {
  const k = c.options[0]?.keys?.[0]
  return k && /^(?:shift|alt)\+(?:left|right|up|down)$/.test(k) ? k : null
}

// request_user_input_async questions not answered yet (JSON lines of the rollout), in order.
export function pendingCodexAsk(lines: string[]): ClaudeAsked[] {
  const pending = new Map<string, ClaudeAsked>()
  for (const line of lines) {
    if (!line || !(line.includes('request_user_input_async'))) continue
    let d: Json
    try { d = JSON.parse(line) }
    catch { continue }
    const p = d?.type === 'response_item' && d.payload
    if (p?.type === 'function_call' && p.name === 'request_user_input_async' && p.call_id) {
      let args: Json
      try { args = JSON.parse(p.arguments) }
      catch { continue }
      const qs: Json[] = Array.isArray(args?.questions) ? args.questions : []
      qs.forEach((q, i) => {
        if (q && typeof q.title === 'string') pending.set(JSON.stringify([p.call_id, i]), {
          call: p.call_id, question: q.title.trim(), multi: false,
          options: (Array.isArray(q.options) ? q.options : []).filter((o: Json) => typeof o === 'string').map((label: string) => ({ label, description: null })),
        })
      })
    } else if (p?.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
      for (const part of p.content) {
        const reply = typeof part?.text === 'string' && /<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>/.exec(part.text)
        let answers: Json
        try { answers = reply ? JSON.parse(reply[1]!) : [] }
        catch { answers = [] }
        for (const a of Array.isArray(answers) ? answers : []) {
          try {
            const [, call, i] = JSON.parse(a.questionItemId)
            pending.delete(JSON.stringify([call, i]))
          } catch { /* not ours */ }
        }
      }
    }
  }
  return [...pending.values()]
}

// The queued question completed by its call: options for a folded one (each first
// unfolds it), the full question and the call's identity for an open one.
export function completeCodexAsk(choices: Choices, asked: ClaudeAsked[]): Choices {
  const unfold = choices.options.length === 1 && choices.options[0]!.label === CODEX_UNFOLD ? choices.options[0]!.keys! : null
  if (unfold) {
    const q = asked[0]
    if (!q) return choices
    const k = q.options.length
    const options: ChoiceOption[] = [
      ...q.options.map((o, i) => ({ label: o.label, hint: null, n: i + 1, keys: [...unfold, String(i + 1)] })),
      { label: CODEX_OTHER, hint: null, n: k + 1, free: true, keys: [...unfold, ...Array<string>(k).fill('down')] },
    ]
    return { ...choices, question: q.question, options, identity: callIdentity(q.call!, q.question) }
  }
  const fits = (q: ClaudeAsked) => q.options.length === choices.options.length - 1
    && q.options.every((o, i) => o.label.replace(/\s+/g, '').startsWith(choices.options[i]!.label.replace(/\s+/g, '')))
  const q = asked.find(a => sameQuestion(choices.question, a.question) && fits(a))
  return q ? { ...choices, question: q.question, identity: callIdentity(q.call!, q.question) } : choices
}

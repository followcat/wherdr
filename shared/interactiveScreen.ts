// Native recognizers own presentation; the live quota footer also rules out
// a choice list misread from scrollback above Claude's still-visible input.
import type { Choices } from './types'
import { parseUsageLimit } from './usageLimit'
import { hasTranscript, opencodeLike } from './agentKind'

export type ScreenInteraction = 'input' | 'native' | 'terminal' | 'working' | 'unknown' | 'managed'

// Deliberately short exception list: these screens are either unrecognized or
// misread as choices by the existing recognizers. Do not generalize this into
// stricter rules for native questions (descriptions, tabs and checkboxes work).
export function terminalException(text: string): boolean {
  // Match the active menu through its final legend. A title or a full old menu
  // quoted above a newer approval must not override that native approval.
  const lines = text.trimEnd().split('\n')
  const at = lines.findLastIndex(l => /^\s*(?:Agent Command Center|Usage)\s*$/.test(l))
  if (at < 0) return false
  const body = lines.slice(at + 1).filter(l => l.trim())
  // Current Codex includes a subtitle before the two-column entries.
  if (lines[at]!.trim() === 'Usage' && body[0]?.trim() === 'Account usage and resets.') body.shift()
  const legend = body.pop()?.trim()
  if (lines[at]!.trim() === 'Agent Command Center') {
    return legend === 'Use arrows to navigate, Enter to open, Escape to return.'
      && body.some(l => /^\s*›\s+\S/.test(l))
      && body.every(l => /^(?:›\s+)?\S.* {2,}\S/.test(l.trim()))
  }
  return legend === 'enter open · esc back' && body.length === 2
    && /^[ \t›]*1\. View analytics {2,}Usage history[ \t]*$/.test(body[0]!)
    && /^[ \t›]*2\. Redeem reset {2,}Check availability[ \t]*$/.test(body[1]!)
}

// Shared by classification and the last-moment native-answer validation.
export function usesTerminalException(o: { text: string, agent?: string | null, status?: string | null }): boolean {
  return o.agent === 'codex' && o.status !== 'unknown' && o.status !== 'working' && terminalException(o.text)
}

const PI_STATS = /(?:\d+(?:\.\d+)?%|\?)\/(?:[\d.]+[kM]?|0)\b|\(auto\)|↑\d+(?:\.\d+)?[kM]?\s+↓\d+/
const PI_SELECTOR_HINT = /\b(?:enter|esc|escape)\b[^\n]*\b(?:select|open|back|cancel|confirm|close|collapse|save|submit|change|finish|skip setup)\b|\btab\s+scope\b|\bsort\s+·\s+[^\n]*\bnamed\b|\bspace\s+(?:toggle|cycle)\b|^\s*↑↓\s+navigate\b/im

function confirmedPiInput(lines: string[]): boolean {
  const bottom = lines.findLastIndex(l => /^\s*─{3,}/.test(l))
  const footer = bottom >= 1 ? lines.slice(bottom + 1) : []
  if (footer.length < 2 || footer.length > 10 || !footer[0]?.trim() || !footer.slice(1).some(l => PI_STATS.test(l))) return false
  const top = lines.findLastIndex((l, i) => i < bottom && /^\s*─{3,}/.test(l))
  if (top < 0) return false
  if (PI_SELECTOR_HINT.test(lines.slice(top + 1, bottom).join('\n'))) return false
  // `/tree` puts its banner above an inner divider rather than inside the bottom rules.
  if (/^\s*Session Tree\b/m.test(lines.slice(Math.max(0, top - 6), top).join('\n'))) return false
  return true
}

// OpenCode 1.19.6's field: `┃` lines closed by a `╹▀▀▀…` rule, its last line
// the agent and model (`Build · Big Pickle`). A permission or question dialog
// takes its place.
function confirmedOpencodeInput(lines: string[]): boolean {
  const at = lines.findLastIndex(l => /^\s*╹▀{8,}\s*$/.test(l))
  return at >= 2 && /^\s*┃\s+\S.*\s·\s\S/.test(lines[at - 1]!) && /^\s*┃/.test(lines[at - 2]!)
}

// Gemini CLI 0.74's field: a `▄▄▄…` row, the prompt (`>`, `!` in shell mode,
// `*` in YOLO mode) and its draft lines, a `▀▀▀…` row. A dialog takes its place.
function confirmedGeminiInput(lines: string[]): boolean {
  const end = lines.findLastIndex(l => /^\s*▀{8,}\s*$/.test(l))
  const top = lines.findLastIndex((l, i) => i < end && /^\s*▄{8,}\s*$/.test(l))
  return top >= 0 && end > top + 1 && /^\s*[>!*]\s/.test(lines[top + 1]!)
}

// Qwen Code 0.32's field: a `───…` row, the prompt (`>`, `!` in shell mode,
// `*` in YOLO mode) and its draft lines, a `───…` row that may end in the mode.
function confirmedQwenInput(lines: string[]): boolean {
  const end = lines.findLastIndex(l => /^\s*─{8,}/.test(l))
  const top = lines.findLastIndex((l, i) => i < end && /^\s*─{8,}\s*$/.test(l))
  return top >= 0 && end > top + 1 && /^\s*[>!*]\s/.test(lines[top + 1]!)
}

// Copilot CLI 1.0's field: `❯` between full-width rules, its footer below
// (`… · / commands · ? help …`, shortened by the width). The field an ask_user
// "Other" opens has no footer; the form's own text field ends in "enter accept".
function confirmedCopilotInput(lines: string[]): boolean {
  const end = lines.findLastIndex(l => /^─{8,}\s*$/.test(l))
  const top = lines.findLastIndex((l, i) => i < end && /^─{8,}\s*$/.test(l))
  const footer = lines.slice(end + 1).filter(l => l.trim())
  return top >= 0 && end > top + 1 && /^❯(?:\s|$)/.test(lines[top + 1]!)
    && footer.length > 0 && footer.length <= 2 && !footer.some(l => /\benter accept\b/.test(l))
}

// Search the full field, including long drafts and wrapped status bars. Native
// recognition runs first, so a recognized menu cursor never becomes a field.
export function confirmedInput(text: string, agent?: string | null): boolean {
  const lines = text.trimEnd().split('\n')
  if (agent === 'pi') return confirmedPiInput(lines)
  if (opencodeLike(agent)) return confirmedOpencodeInput(lines)
  if (agent === 'gemini') return confirmedGeminiInput(lines)
  if (agent === 'qwen') return confirmedQwenInput(lines)
  if (agent === 'copilot') return confirmedCopilotInput(lines)
  const at = lines.findLastIndex(l => /^\s*[❯›](?:\s|$)/.test(l) || /^!(?:\s|$)/.test(l) || /^╰─(?:\s|$)/.test(l)
    || (agent === 'devin' && /^\s*❭(?:\s|$)/.test(l)) || (agent === 'agy' && /^\s*>(?:\s|$)/.test(l)))
  if (at < 0) return false
  const line = lines[at]!
  const below = lines.slice(at + 1).join('\n')
  if (/\b(?:enter|esc|escape)\s+(?:to\s+)?(?:select|open|back|cancel|confirm|close|collapse)\b/i.test(below)) return false
  if (/^\s*[❯›❭]\s+\d{1,2}\.\s/.test(line)) return false
  // Cline's field: `❯ Ask anything...` between full-width rules, above the
  // status footer (`ClinePass: …`, the workspace, `Auto-approve all …`).
  if (agent === 'cline') return /^\s*─{3,}/.test(lines[at - 1] || '') && /^\s*─{3,}/m.test(below)
    && /\bAuto-approve all (?:enabled|disabled)\b/i.test(below)
  // Antigravity's prompt is a plain `>` between rules. Its footer varies:
  // `? for shortcuts` at rest, the mode/status line (`auto · Gemini … · high`)
  // on a narrow phone, `Press up to edit queued messages` while a message is
  // queued, or the left hint truncated away by the width.
  if (agent === 'agy' && /^\s*>(?:\s|$)/.test(line)) return /^\s*─{3,}/.test(lines[at - 1] || '')
    && /^\s*─{3,}/m.test(below)
    && (/\?\s+for shortcuts/i.test(below)
      || /\b(?:accept-edits|auto|plan)\s*·/i.test(below)
      || /\bPress up to edit queued messages\b/i.test(below))
  // Devin's field: a rule above (it may carry the session title), a rule
  // below, then the footer. The footer's words change with the mode, the
  // session and the width (model only, `· smart`, `ctrl+o …`, a quota or
  // `/session-stats`, cut short on a phone), so only its presence counts:
  // a frame still being painted has none.
  if (/^\s*❭(?:\s|$)/.test(line)) {
    const rule = lines.findIndex((l, i) => i > at && /^\s*─{3,}/.test(l))
    return /^\s*─/.test(lines[at - 1] || '') && rule !== -1 && Boolean(lines[rule + 1]?.trim())
  }
  if (/^╰─(?:\s|$)/.test(line)) return true
  if (/^\s*›(?:\s|$)/.test(line)) return /for shortcuts|context left|\b(?:gpt-[\w.-]+|o[1-9](?:-[\w.-]+)?)\b.*·/i.test(below)
  return /^\s*─{3,}/.test(lines[at - 1] || '')
}

export function classifyScreen(o: {
  text: string, agent?: string | null, choices?: Choices | null,
  menu?: unknown, screen?: unknown, settings?: boolean, status?: string | null,
}): ScreenInteraction {
  if (o.status === 'working') return 'working'
  // Only the two active Codex menus override a mistaken list recognition.
  // A completed/closed agent may retain its kind while showing a shell.
  if (usesTerminalException(o)) return 'terminal'
  // The live input and quota footer distinguish this wait from old reply lists.
  if (o.status !== 'unknown' && parseUsageLimit(o.text, o.agent)) return 'native'
  if (o.choices || o.menu || o.screen || o.settings) return 'native'
  // Unsupported agents already have their permanent Terminal view. An absent
  // transcript/input recognizer is not evidence of an interactive screen.
  if (o.status === 'unknown' || !hasTranscript(o.agent) || !o.text.trim()) return 'unknown'
  if (confirmedInput(o.text, o.agent)) return 'input'
  return 'terminal'
}

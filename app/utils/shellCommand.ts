// Commands an agent proposes in its reply, for the Copy and Run buttons: a
// shell code block (```bash, ```console, or no language but command lines)
// and inline code that reads as a command (`! gh pr merge 5`, `$ make`,
// `npm test`). The command is returned without the prompt the agent wrote
// in front of it ("! " for Claude Code's shell mode, "$ ", "❯ ", "% " in a
// shell block, and root's "# " in a console transcript with no other prompt,
// where it is no comment), and a console transcript keeps its prompted lines
// only (the rest is output). "% " elsewhere is a LaTeX or MATLAB comment.
import { pathCommand } from '../../shared/filePaths'
import { codeKind } from './codeKind'

const SHELL_LANGS: Record<string, true> = { bash: true, sh: true, zsh: true, shell: true, console: true, shellsession: true }
// "! cmd", "!cmd", "$ cmd", "❯ cmd"; never "$VAR" or "!=". "% cmd" in a shell block only.
const PROMPT = /^\s*(?:!(?=\s*[^\s=])\s*|\$\s+|❯\s+)/
const SHELL_PROMPT = /^\s*(?:!(?=\s*[^\s=])\s*|[$%]\s+|❯\s+)/
const ROOT_PROMPT = /^\s*#\s+/
const TRANSCRIPT_LANGS: Record<string, true> = { console: true, shellsession: true }

// The quote a line of a command leaves open, from `quote` open at its start
// (a comment left out). A backslash escapes the next character outside
// quotes and in double quotes; in single quotes it is literal, as in sh.
function openQuote(line: string, quote: string | null): string | null {
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (c === '\\' && quote !== '\'') i++
    else if (quote) { if (c === quote) quote = null }
    else if (c === '"' || c === '\'') quote = c
    else if (c === '#' && (!i || /\s/.test(line[i - 1]!))) break
  }
  return quote
}

// Prompted lines and the lines they continue (trailing "\", a string left
// open); every line when none is prompted, a "$ " inside a string included.
// Blank lines around the command are dropped.
function commandLines(lines: string[], prompt = PROMPT): string | null {
  let quote: string | null = null
  const prompted = lines.some((l) => {
    if (!quote && prompt.test(l)) return true
    quote = openQuote(l, quote)
    return false
  })
  const out: string[] = []
  let cont = false
  quote = null
  for (const line of lines) {
    if (!prompted || cont) out.push(line)
    else if (prompt.test(line)) out.push(line.replace(prompt, ''))
    else continue
    quote = openQuote(line, quote)
    cont = prompted && (/\\\s*$/.test(line) || quote !== null)
  }
  const text = out.join('\n').replace(/^\s*\n|\s+$/g, '')
  return text.trim() ? text : null
}

// Command of a fenced code block, or null when it is not a shell command.
export function blockCommand(code: string, lang?: string | null): string | null {
  const l = String(lang || '').trim().split(/\s/)[0]!.toLowerCase()
  const lines = String(code || '').split('\n')
  // Root's "# " only in a transcript whose lines carry no other prompt: next to one, "# " is a comment or output.
  if (SHELL_LANGS[l]) return commandLines(lines, TRANSCRIPT_LANGS[l] && !lines.some(line => SHELL_PROMPT.test(line)) ? ROOT_PROMPT : SHELL_PROMPT)
  if (l) return null
  // No language: every logical line (continuations joined, comments left
  // out) must read as a command, unless the lines carry a prompt.
  const text = commandLines(lines)
  if (!text) return null
  if (lines.some(line => PROMPT.test(line))) return text
  const cmds = text.replace(/\\\s*\n/g, ' ').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  return cmds.length && cmds.every(c => codeKind(c) === 'cmd' && !c.startsWith('/')) ? text : null
}

// Command of an inline code span, or null.
export function inlineCommand(code: string): string | null {
  const s = String(code || '').trim()
  if (!s || s.includes('\n')) return null
  const m = s.match(/^([!$❯]|%(?=\s))(\s*)(.+)$/)
  if (m) {
    const rest = m[3]!.trim()
    // "! cmd" / "$ cmd" are commands as written; "!cmd" and "% cmd" (a comment in LaTeX) only when cmd reads as one.
    if (m[2] && m[1] !== '%') return rest
    return (m[1] === '!' || m[1] === '%') && codeKind(rest) === 'cmd' && !rest.startsWith('/') ? rest : null
  }
  // Slash commands (`/compact`) are the agent's, not the shell's.
  return codeKind(s) === 'cmd' && (!s.startsWith('/') || pathCommand(s)) ? s : null
}

// Agents whose input runs "!"-prefixed text as a shell command in their own
// terminal: Claude Code (bash mode), Codex, omp ("$" is omp's Python) and pi.
const BANG_AGENTS: Record<string, true> = { claude: true, codex: true, omp: true, pi: true }
export const canRunCommands = (agent: string | null | undefined) => Boolean(BANG_AGENTS[agent || ''])

// Message that runs the command in the agent's shell mode, or null when the
// agent has none.
export function runMessage(agent: string | null | undefined, cmd: string): string | null {
  const c = cmd.trim()
  return c && canRunCommands(agent) ? `! ${c}` : null
}

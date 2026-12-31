// One tap on an agent's permission request: the agent's screen
// is read again and its prompt's own Yes or No option is chosen through
// herdr-core, as when the user answers in the agent's terminal.
import { opencodeLike } from '../../shared/agentKind'
import { askText, type Task } from '../../shared/pm/run'
import type { Choices, PromptDetail } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { keysFor, opencodeAllowLit } from './choices'
import { asksTrust, readCoreScreen } from './coreScreen'
import { claudeNotes } from './promptDetail'
import { HerdrError } from './herdr'
import type { PmStore } from './pmStore'
import { opencodeAt, permitOpencode } from './opencodeApi'

// The keys that pick Yes (allow) or No (deny); No falls back to Esc, which
// Claude and Codex both read as a refusal. null: no permission prompt shown.
export function permissionKeys(choices: Choices | null, allow: boolean): string[] | null {
  if (!choices?.options.length) return null
  const i = choices.options.findIndex(o => (allow ? /^(yes|allow|approve)\b/i : /^(no|deny|reject)\b/i).test(o.label.trim()))
  return i >= 0 ? keysFor(choices, i) : allow ? null : ['esc']
}

const CHANGED = 'The agent\'s permission request changed: open the agent'

// A command as written, a leading "$ " left out, to compare whole: its spaces and lines count (quoted arguments, one command or two).
const commandOf = (s: string) => s.trim().replace(/^\$ /, '')
// What the task's wait names: the tool, and the command or file after its colon
// ("approve Bash: npm test", "approve Edit: app/title.ts"). undefined: no permission wait.
export interface AskedFor { tool: string, target?: string }
function askedFor(task: Pick<Task, 'waiting' | 'waitKind'>): AskedFor | undefined {
  const m = task.waitKind === 'permission' ? /^approve ([^:\n]+?)\s*(?::\s*([\s\S]*))?$/i.exec(task.waiting?.trim() ?? '') : null
  return m ? { tool: m[1]!, target: commandOf(m[2] ?? '') || undefined } : undefined
}
// The same file, one path absolute or longer than the other ("/w/app/a.ts" and "app/a.ts").
const pathOf = (s: string) => s.trim().replace(/^\.\//, '')
function sameFile(a: string, b: string): boolean {
  const [x, y] = [pathOf(a), pathOf(b)]
  return !!x && !!y && (x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`))
}
// Claude's and the other agents' file tools (Edit, Write, MultiEdit, NotebookEdit…).
const FILE_TOOL = /edit|write|create|notebook|patch/i
// An Allow goes only to a prompt known to be the one the task names: the same whole command,
// the same file (any file prompt for a file tool's wait that names none), or a folder trust
// prompt for a wait that names nothing. Anything else (another command or file, one cut short,
// a prompt whose command and file cannot be read) is refused: the user answers in the agent.
export function allowsSame(choices: Choices | null, text: string, named: AskedFor | undefined): boolean {
  const file = choices?.detail?.file
  if (file) return !!named && (named.target ? sameFile(file, named.target) : FILE_TOOL.test(named.tool))
  const shown = choices?.detail?.command
  if (shown) return !!named?.target && commandOf(shown) === named.target
  return !named && asksTrust(text)
}

// What the agent's screen asks. prompt: only when it is there whole (a command or a file); one cut
// short, scrolled partly away ("↑ 3 more lines") or under a title that is none is not read.
// left: milliseconds before Claude refuses it by itself.
const HIDDEN = /^\s*(?:[↑↓]\s*\d+\s+more\b|…\s*\+?\d+\s+(?:more\s+)?lines\b)/
export function readAsk(text: string, program: string): { choices: Choices | null, prompt?: PromptDetail, left?: number } {
  const claude = program === 'claude', notes: ReturnType<typeof claudeNotes> = claude ? claudeNotes(text) : { text }
  const choices = readCoreScreen(notes.text, program, 'blocked').choices, d = choices?.detail
  const dialog = text.split('\n').slice(-60)
  const whole = !!d && !!(d.command || d.file) && !d.truncated && !(claude && (!/^[A-Z][\w -]*$/.test(d.tool) || dialog.some(l => HIDDEN.test(l))))
  // Claude's tip above the description is no part of the request.
  const description = d?.description?.replace(/^Tip: .*?" below\s*/, '')
  return { choices, ...(whole ? { prompt: { ...d, description, ...(notes.reason ? { reason: notes.reason } : {}) } } : {}), ...(notes.left !== undefined ? { left: notes.left } : {}) }
}
// The request in one text, as herdr-core words one: "approve Bash: npm test", its command whole.
export const promptText = (p: PromptDetail) => `approve ${p.tool.replace(/ command$/i, '')}: ${p.file || p.command}`
// The same tool, file and whole command (or diff), to the space: what Allow needs. A screen resized since wraps
// the command elsewhere and is refused, until the engine's next read shows it so.
export const samePrompt = (a: PromptDetail | undefined, b: PromptDetail | undefined) =>
  !!a && !!b && a.tool === b.tool && (a.file ?? '') === (b.file ?? '') && (a.command ?? '') === (b.command ?? '')
// Likely the same request, only wrapped elsewhere: it begins no new wait. Never enough for an Allow.
export const rewrapped = (a: PromptDetail | undefined, b: PromptDetail | undefined) => {
  const flat = (p: PromptDetail) => ({ ...p, command: p.command?.replace(/\s+/g, ' ') })
  return !!a && !!b && samePrompt(flat(a), flat(b))
}

// `paint`: a terminal's colored screen (corePaint), for a prompt whose cursor only shows in color.
// asked, prompt: the request as the user saw it (askText, PermissionAsk.prompt): answered or another one asked since, refused as stale.
export async function answerPermission(deps: CoreAdminDeps & { store: PmStore, paint?: (terminal: string) => Promise<string> }, id: unknown, allow: unknown, asked?: unknown, prompt?: unknown) {
  const { store } = deps
  const task = await store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  const seen = prompt && typeof prompt === 'object' ? samePrompt(prompt as PromptDetail, task.perm?.prompt) : typeof asked !== 'string' || asked === askText(task)
  if (!seen || (typeof asked === 'string' && task.waitKind !== 'permission')) throw new HerdrError('stale', CHANGED)
  if (allow === true && task.waitKind === 'permission' && task.perm?.unread) throw new HerdrError('stale', 'What the agent asks cannot be read: open the agent')
  const run = (await store.runs()).find(r => r.id === task.run)
  if (!run?.terminal || run.state === 'ended') throw new HerdrError('not_found', 'The task\'s agent is not running')
  // An OpenCode wherdr started: the request the task shows, through its local API (the screen if that does not answer).
  const api = opencodeLike(run.program) && task.waitAsk ? opencodeAt(run.terminal) : undefined
  const sent = api && await permitOpencode(api, allow === true, task.waitAsk!)
  if (sent === false) throw new HerdrError('stale', CHANGED)
  if (!sent) await answerOnScreen(deps, run.terminal, run.program, allow === true, task)
  const saved = task.waitKind === 'permission' ? { ...task, state: 'working' as const, waiting: undefined, waitKind: undefined, waitAsk: undefined, perm: undefined } : task
  return store.logTask(saved, 'user', allow === true ? 'allowed the agent\'s permission request' : 'denied the agent\'s permission request')
}

// An Allow on a prompt not known to be the one the task shows is refused: its request as read (samePrompt), else what its wait names (allowsSame).
async function answerOnScreen(deps: CoreAdminDeps & { paint?: (terminal: string) => Promise<string> }, terminal: string, program: string, allow: boolean, task: Task) {
  // The screen only (lines: 0), as every Claude screen read: herdr-core does not answer a history read of a Claude terminal.
  const text = String((await deps.call<{ text?: string }>('terminal.read', { terminal, lines: 0 }, 3000))?.text || '')
  const { choices, prompt } = readAsk(text, program), shown = task.waitKind === 'permission' ? task.perm?.prompt : undefined
  const keys = permissionKeys(choices, allow)
  if (keys && allow && !(shown ? samePrompt(prompt, shown) : allowsSame(choices, text, askedFor(task)))) throw new HerdrError('stale', CHANGED)
  // OpenCode's Allow once is Enter on the highlighted button: only while that is still the first one.
  if (keys && allow && choices?.unseenCursor && !(deps.paint && opencodeAllowLit(await deps.paint(terminal).catch(() => '')))) {
    throw new HerdrError('stale', 'The selection moved in the agent\'s terminal: answer there')
  }
  if (!keys) throw new HerdrError('stale', 'No permission prompt on the agent\'s screen: open the agent')
  await deps.call('terminal.keys', { terminal, keys }, 10000)
}

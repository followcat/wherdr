// One tap on an agent's permission request: the agent's screen
// is read again and its prompt's own Yes or No option is chosen through
// herdr-core, as when the user answers in the agent's terminal.
import type { Choices } from '../../shared/types'
import type { CoreAdminDeps } from './coreCreate'
import { keysFor, opencodeAllowLit } from './choices'
import { readCoreScreen } from './coreScreen'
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

// `paint`: a terminal's colored screen (corePaint), for a prompt whose cursor only shows in color.
export async function answerPermission(deps: CoreAdminDeps & { store: PmStore, paint?: (terminal: string) => Promise<string> }, id: unknown, allow: unknown) {
  const { store } = deps
  const task = await store.task(id)
  if (!task) throw new HerdrError('not_found', 'Unknown task')
  const run = (await store.runs()).find(r => r.id === task.run)
  if (!run?.terminal || run.state === 'ended') throw new HerdrError('not_found', 'The task\'s agent is not running')
  // An OpenCode wherdr started: the request the task shows, through its local API (the screen if that does not answer).
  const api = run.program === 'opencode' && task.waitAsk ? opencodeAt(run.terminal) : undefined
  const sent = api && await permitOpencode(api, allow === true, task.waitAsk!)
  if (sent === false) throw new HerdrError('stale', 'The agent\'s permission request changed: open the agent')
  if (!sent) await answerOnScreen(deps, run.terminal, run.program, allow === true)
  const saved = task.waitKind === 'permission' ? { ...task, state: 'working' as const, waiting: undefined, waitKind: undefined, waitAsk: undefined } : task
  return store.logTask(saved, 'user', allow === true ? 'allowed the agent\'s permission request' : 'denied the agent\'s permission request')
}

async function answerOnScreen(deps: CoreAdminDeps & { paint?: (terminal: string) => Promise<string> }, terminal: string, program: string, allow: boolean) {
  // The screen only (lines: 0), as every Claude screen read: herdr-core does not answer a history read of a Claude terminal.
  const screen = await deps.call<{ text?: string }>('terminal.read', { terminal, lines: 0 }, 3000)
  const choices = readCoreScreen(String(screen?.text || ''), program, 'blocked').choices
  const keys = permissionKeys(choices, allow)
  // OpenCode's Allow once is Enter on the highlighted button: only while that is still the first one.
  if (keys && allow && choices?.unseenCursor && !(deps.paint && opencodeAllowLit(await deps.paint(terminal).catch(() => '')))) {
    throw new HerdrError('stale', 'The selection moved in the agent\'s terminal: answer there')
  }
  if (!keys) throw new HerdrError('stale', 'No permission prompt on the agent\'s screen: open the agent')
  await deps.call('terminal.keys', { terminal, keys }, 10000)
}

// Agent kind of a pane (claude, codex…), pure, without Nuxt.
type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const sessionAgent = (x: Json | null | undefined): string | null =>
  (x && x.agent_session && typeof x.agent_session.agent === 'string' && x.agent_session.agent) || null

// `raw`: the pane from `session.snapshot`; `entry`: its entry in `agents`
// (named agent). The process detected by Herdr wins while it runs. A
// closed agent has none: we then trust the session that the agent's integration
// reported (`agent_session.agent`), and only then the `agents`
// entry, which keeps the launch kind (a thread launched as Codex then resumed
// under Claude would stay "codex" there).
export function paneAgentKind(raw: Json, entry?: Json | null): string | null {
  return raw.agent || sessionAgent(raw) || sessionAgent(entry) || (entry && entry.agent) || null
}

// Agents whose transcript wherdr reads ("Conversation" view, previews, search).
export const TRANSCRIPT_AGENTS = ['claude', 'codex', 'omp', 'pi', 'devin', 'cmd', 'agy', 'cline', 'hermes', 'opencode', 'kilo', 'gemini', 'qwen', 'copilot'] as const
export type TranscriptAgent = typeof TRANSCRIPT_AGENTS[number]
// OpenCode and its fork Kilo Code: one storage, API and launch flags, renamed (opencodeSessions.ts).
export const opencodeLike = (kind: string | null | undefined): kind is 'opencode' | 'kilo' => kind === 'opencode' || kind === 'kilo'
export const hasTranscript = (kind: string | null | undefined): kind is TranscriptAgent =>
  (TRANSCRIPT_AGENTS as readonly string[]).includes(kind || '')

// Agents whose active session only a session id from the agent's integration names: a daemon pin,
// launch arguments or a folder match do not.
const GUESSED_SESSION = ['codex', 'pi', 'opencode', 'kilo', 'gemini', 'copilot']
// The server can say which conversation the pane is in right now (/api/chat?identity=1): a message
// sent while connecting may wait for it (Composer.vue); otherwise it is not offered. Command Code
// never: its census lookup is always a guess (coreTranscripts.ts), whatever the session id.
export const confirmsConversation = (p: { agent?: string | null, agentSession?: string | null }) =>
  hasTranscript(p.agent) && p.agent !== 'cmd' && (Boolean(p.agentSession) || !GUESSED_SESSION.includes(p.agent))

// Kind from the transcript path (~/.claude/projects, ~/.codex/sessions,
// ~/.omp/agent/sessions, ~/.pi/agent/sessions, ~/.commandcode/projects,
// ~/.gemini/antigravity-cli/conversations, ~/.cline/data/sessions, ~/.gemini/tmp/<project>/chats,
// ~/.qwen/projects/<project>/chats, ~/.copilot/session-state/<id>).
export function transcriptKind(file: string): TranscriptAgent | null {
  if (/\/\.claude\/projects\//.test(file)) return 'claude'
  if (/\/\.codex\/(?:archived_)?sessions\//.test(file) || /\/(?:archived_)?sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[^/]+\.jsonl$/.test(file)) return 'codex'
  if (/\/\.omp\/agent\/sessions\//.test(file)) return 'omp'
  if (/\/\.pi\/agent\/sessions\//.test(file)) return 'pi'
  if (/\/devin\/cli\/transcripts\//.test(file)) return 'devin'
  if (/\/\.commandcode\/projects\//.test(file)) return 'cmd'
  if (/\/\.gemini\/antigravity-cli\/conversations\//.test(file)) return 'agy'
  if (/\/\.cline\/data\/sessions\//.test(file)) return 'cline'
  if (/\/\.gemini\/tmp\/[^/]+\/chats\//.test(file)) return 'gemini'
  if (/\/\.qwen\/projects\/[^/]+\/chats\//.test(file)) return 'qwen'
  if (/\/\.copilot\/session-state\//.test(file)) return 'copilot'
  return null
}

// omp keeps a session folder per working directory: `-<path under home>` or
// `--<absolute path>--`, separators and drive colons as dashes. The one rule for it.
export const ompDirName = (home: string, cwd: string) => {
  const rel = cwd === home || cwd.startsWith(`${home}/`) ? cwd.slice(home.length).replace(/^\/+/, '') : null
  return rel !== null ? `-${rel.replace(/[/\\:]/g, '-')}` : `--${cwd.replace(/^\/+/, '').replace(/[/\\:]/g, '-')}--`
}

// Copilot is a native executable `copilot`, started directly or by the npm
// package's node loader (`node …/bin/copilot` or `…/@github/copilot/npm-loader.js`),
// which passes its arguments on to the binary. The index of the `copilot`
// entry in argv, or -1.
const NODE = /^(?:node|nodejs)(?:\d+)?(?:\.exe)?$/
const base = (s: string | undefined) => (s || '').split('/').pop() || ''
const isCopilot = (s: string | undefined) => /^copilot(?:\.exe)?$/.test(base(s)) || /\/@github\/copilot\/npm-loader\.js$/.test(s || '')
export function copilotArgvIndex(argv: readonly string[] | undefined): number {
  if (!argv?.length) return -1
  if (isCopilot(argv[0])) return 0
  if (!NODE.test(base(argv[0]))) return -1
  let i = 1
  while (i < argv.length && argv[i]!.startsWith('-')) i++
  return isCopilot(argv[i]) ? i : -1
}

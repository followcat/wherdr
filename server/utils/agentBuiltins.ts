// The built-ins an agent keeps to its own screen, which no agent's command listing
// reports (see agentCommands.ts): a short, hand-kept list of the ones people actually use, merged
// after the agent's own list. Not parsed from the installed program: a new version's commands
// appear in the agent's own list; this one is only reviewed when an agent renames one of these.
// A Codex list would be another entry here (its built-ins, not its saved prompts).
import type { SlashAgent, SlashCommand } from '../../shared/slashCommands'

const command = (name: string, desc: string, hint?: string, aliases?: string[]): SlashCommand => ({ name, kind: 'command', desc, hint, ...(aliases ? { aliases } : {}) })

export const BUILTIN_COMMANDS: Record<SlashAgent, SlashCommand[]> = {
  // Names checked against omp 19's docs (session-operations-export-share-fork-resume.md for
  // /new /clear /resume /restart, compaction.md for /compact, collab.md for /help /hotkeys
  // /settings /exit).
  omp: [
    command('clear', 'Clear the conversation context'),
    command('new', 'Start a new conversation'),
    command('resume', 'Resume an earlier conversation', '[id]'),
    command('restart', 'Relaunch omp, keeping the session'),
    command('compact', 'Compact the conversation', '[focus]'),
    command('settings', 'Open the settings'),
    command('help', 'Show help and the available commands'),
    command('hotkeys', 'Show the keyboard shortcuts'),
    command('exit', 'Exit omp'),
  ],
  // Names and descriptions checked against https://code.claude.com/docs/en/commands (Claude Code 2.1).
  claude: [
    command('clear', 'Start a new conversation with empty context'),
    command('resume', 'Resume an earlier conversation', '[session]'),
    command('compact', 'Summarize the conversation to free up context', '[instructions]'),
    command('help', 'Show help and the available commands'),
    command('permissions', 'Manage the allow, ask and deny rules for tools'),
    command('config', 'Open the settings'),
    command('rewind', 'Rewind the conversation or the code to an earlier point'),
    command('status', 'Show the version, model, account and connectivity'),
    command('exit', 'Exit Claude Code'),
  ],
  // The TUI's own commands in OpenCode 1.19.6 (packages/tui: app.tsx, routes/session/index.tsx,
  // component/prompt/index.tsx); /init and /review are in its own listing.
  opencode: [
    command('new', 'Start a new session'),
    command('sessions', 'Switch to an earlier session'),
    command('models', 'Switch the model'),
    command('variants', 'Switch the model variant (reasoning effort)'),
    command('agents', 'Switch the agent (build, plan…)'),
    command('compact', 'Compact the session', undefined, ['summarize']),
    command('undo', 'Undo the previous message'),
    command('redo', 'Redo the undone message'),
    command('fork', 'Fork the session'),
    command('rename', 'Rename the session'),
    command('timeline', 'Jump to a message'),
    command('copy', 'Copy the session transcript'),
    command('export', 'Export the session transcript'),
    command('mcps', 'Show the MCP servers'),
    command('status', 'Show the status'),
    command('help', 'Show help'),
    command('exit', 'Exit OpenCode', undefined, ['quit', 'q']),
  ],
  // Names and descriptions checked against pi 1.8.0 (core slash-commands + /debug).
  pi: [
    command('settings', 'Open settings menu'),
    command('model', 'Select model (opens selector UI)', '<provider/model>'),
    command('tree', 'Navigate session tree (switch branches)'),
    command('thinking', 'Set thinking level', '<level>'),
    command('scoped-models', 'Enable/disable models for Ctrl+P cycling'),
    command('export', 'Export session (HTML default, or specify path: .html/.jsonl)'),
    command('import', 'Import a JSONL session, preserving its ID and working directory'),
    command('share', 'Upload the session and return a viewer link'),
    command('bug', 'Prepare a private bug report for the Pi developers', '<description>'),
    command('copy', 'Copy last agent message to clipboard'),
    command('name', 'Set session display name'),
    command('session', 'Show session info and stats'),
    command('changelog', 'Show changelog entries'),
    command('hotkeys', 'Show all keyboard shortcuts'),
    command('fork', 'Create a new fork from a previous user message'),
    command('clone', 'Duplicate the current session at the current position'),
    command('trust', 'Save project trust decision for future sessions'),
    command('login', 'Configure provider authentication', '<provider>'),
    command('logout', 'Remove provider authentication'),
    command('new', 'Start a new session'),
    command('compact', 'Manually compact the session context'),
    command('resume', 'Resume another session'),
    command('reload', 'Reload keybindings, extensions, skills, prompts, themes, and context files'),
    command('quit', 'Quit Pi'),
    command('debug', 'Write a debug log'),
  ],
}

// The agent's own entries come first and win: a built-in is added only when no entry of the
// agent has its name, or one of its aliases.
export function withBuiltins(agent: SlashAgent, own: SlashCommand[]): SlashCommand[] {
  const taken = new Set(own.flatMap(c => [c.name, ...(c.aliases ?? [])]))
  return [...own, ...BUILTIN_COMMANDS[agent].filter(c => !taken.has(c.name))]
}

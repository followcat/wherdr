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
  // Gemini CLI has no listing at all (its command files are read instead): its top-level
  // built-ins, names, aliases and descriptions checked against 0.74.1 (BuiltinCommandLoader).
  gemini: [
    command('help', 'For help on gemini-cli'),
    command('clear', 'Clear the screen and start a new session', undefined, ['new']),
    command('resume', 'Browse auto-saved conversations and manage chat checkpoints'),
    command('chat', 'Browse auto-saved conversations and manage chat checkpoints'),
    command('rewind', 'Jump back to a specific message and restart the conversation'),
    command('compress', 'Compresses the context by replacing it with a summary', undefined, ['summarize', 'compact']),
    command('model', 'Manage model configuration', '[set <model-name>|manage]'),
    command('plan', 'Switch to Plan Mode and view current plan'),
    command('memory', 'Commands for interacting with memory', '[show|reload|list]'),
    command('init', 'Analyzes the project and creates a tailored GEMINI.md file'),
    command('directory', 'Manage workspace directories', '[add|show]', ['dir']),
    command('restore', 'Restore a tool call'),
    command('copy', 'Copy the last result or code snippet to clipboard'),
    command('export-session', 'Export the current session to a JSON file'),
    command('stats', 'Check session stats', '[session|model|tools|heatmap]', ['usage']),
    command('tools', 'List available Gemini CLI tools', '[desc]'),
    command('mcp', 'Manage configured Model Context Protocol (MCP) servers', '[list|desc|reload…]'),
    command('skills', 'List, enable, disable, or reload Gemini CLI agent skills', '[list|enable|disable|reload]'),
    command('commands', 'Manage custom slash commands', '[list|reload]'),
    command('extensions', 'Manage extensions'),
    command('agents', 'Manage agents'),
    command('hooks', 'Manage hooks'),
    command('permissions', 'Manage folder trust settings and other permissions'),
    command('settings', 'View and edit Gemini CLI settings'),
    command('theme', 'Change the theme'),
    command('auth', 'Manage authentication'),
    command('about', 'Show version info'),
    command('bug', 'Submit a bug report'),
    command('quit', 'Exit the cli', undefined, ['exit']),
  ],
  // Copilot CLI lists only its skills: the built-ins people use most, names and descriptions
  // checked against 1.0.129 (`copilot help commands`).
  copilot: [
    command('help', 'Show help for interactive commands'),
    command('new', 'Start a new conversation'),
    command('clear', 'Abandon this session and start fresh'),
    command('resume', 'Switch sessions by history ID, task ID or name', '[session]'),
    command('compact', 'Summarize conversation history to reduce context window usage', '[focus]'),
    command('context', 'Show context window token usage'),
    command('model', 'Select the AI model for this session', '[model]'),
    command('plan', 'Create an implementation plan before coding'),
    command('agent', 'Browse and select agents', '[name]'),
    command('skills', 'Manage skills'),
    command('mcp', 'Manage MCP server configuration'),
    command('init', 'Initialize instructions'),
    command('diff', 'Review the changes made in the current directory'),
    command('review', 'Run code review agent to analyze changes'),
    command('permissions', 'Switch between permission modes'),
    command('add-dir', 'Allow file access to a directory', '<directory>'),
    command('rewind', 'Pick an earlier turn to rewind to'),
    command('usage', 'Display session usage metrics and statistics'),
    command('settings', 'Open the settings UI'),
    command('login', 'Log in to Copilot'),
    command('exit', 'Exit the CLI'),
  ],
}

// The agent's own entries come first and win: a built-in is added only when no entry of the
// agent has its name, or one of its aliases.
export function withBuiltins(agent: SlashAgent, own: SlashCommand[]): SlashCommand[] {
  const taken = new Set(own.flatMap(c => [c.name, ...(c.aliases ?? [])]))
  return [...own, ...BUILTIN_COMMANDS[agent].filter(c => !taken.has(c.name))]
}

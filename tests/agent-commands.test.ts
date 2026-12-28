import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAgentCommands, parseClaudeCommands, parseOmpCommands, parseGeminiCommands, parseCopilotCommands, parseOpencodeCommands, parsePiCommands } from '../server/utils/agentCommands'
import { BUILTIN_COMMANDS, withBuiltins } from '../server/utils/agentBuiltins'
import { CoreError } from '../server/utils/core'
import { HerdrError } from '../server/utils/herdr'
import type { Pane } from '../shared/types'

const jsonl = (...rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n'

// omp --mode rpc 19: startup frames, then the answer to get_available_commands.
const OMP_COMMANDS = [
  { name: 'compact', description: 'Compact the conversation', input: { hint: '[focus]' }, source: 'builtin' },
  { name: 'model', aliases: ['models', 'model'], description: '  Show   the current\nmodel selection ', source: 'builtin' },
  { name: 'skill:release-notes', description: 'Draft release notes from merged pull requests.', input: { hint: 'arguments' }, source: 'skill' },
  { name: 'deploy', description: 'Ship the current branch', input: { hint: 'arguments' }, source: 'custom' },
  { name: 'acme:lint_report', description: 'Summarize lint findings', source: 'mcp_prompt' },
  { name: 'init', description: 'Generate AGENTS.md', source: 'file' },
  { name: 'two words', description: 'not a command name', source: 'custom' },
  { name: '/etc/passwd', source: 'custom' },
  { name: 'compact', description: 'a duplicate', source: 'builtin' },
]
const ompOutput = jsonl(
  { type: 'ready' },
  { type: 'extension_ui_request', method: 'setStatus', statusKey: 'x' },
  { type: 'available_commands_update', commands: [] },
  { id: 'cmds', type: 'response', command: 'get_available_commands', success: true, data: { commands: OMP_COMMANDS } },
)

// Claude Code 2.1: hook lines, then the answer to the initialize control request.
const CLAUDE_COMMANDS = [
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>', builtin: true },
  { name: 'release-notes', description: 'Draft release notes from merged pull requests. (user)', argumentHint: '' },
  { name: 'acme:review-api', description: '(acme) **Review** an `API` change before it ships', argumentHint: '[pr]', aliases: ['review-api', 'acme:review-api'] },
  { name: 'wrap-up', description: 'Close the session (project)', argumentHint: '' },
  { name: 'sync-docs', description: 'Pull the shared docs (claude.ai sync)', argumentHint: '' },
  { name: 'fast', description: 'Toggle fast mode (Opus 5.5)', argumentHint: '', builtin: true },
  { name: '__remote-workflow', description: 'Run the workflow script of this environment', builtin: true },
  { name: 'agents', description: '(removed) Manage subagents', builtin: true },
  { name: 'workflow-launch-exec', description: 'Run it (workflow_launch event sessions only)', builtin: true },
]
const claudeOutput = jsonl(
  { type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' },
  { type: 'control_response', response: { subtype: 'success', request_id: 'cmds', response: { commands: CLAUDE_COMMANDS, agents: [] } } },
  { type: 'system', subtype: 'hook_response', outcome: 'cancelled' },
)

// OpenCode 1.19.6: `GET /command` of `opencode serve`, run in a folder with a command file and a
// skill (templates shortened, the MCP prompt in the shape its source gives).
const OPENCODE_COMMANDS = [
  { name: 'init', description: 'guided AGENTS.md setup', source: 'command', template: 'Create or update `AGENTS.md`…\n$ARGUMENTS', hints: ['$ARGUMENTS'] },
  { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted', source: 'command', template: '…', subtask: true, hints: ['$ARGUMENTS'] },
  { name: 'deploy', description: 'Ship the current branch', agent: 'build', model: null, source: 'command', template: 'Deploy $ARGUMENTS', subtask: null, hints: ['$ARGUMENTS'] },
  { name: 'pick', description: 'Pick between two', source: 'command', template: 'Pick $1 or $2', hints: ['$1', '$2'] },
  { name: 'customize-opencode', description: 'Use ONLY when the user is editing or creating opencode\'s own configuration.', source: 'skill', template: '…', hints: [] },
  { name: 'release-notes', description: 'Draft release notes from merged pull requests.', source: 'skill', template: 'Write notes.', hints: [] },
  { name: 'acme:lint_report', description: 'Summarize lint findings', source: 'mcp', template: '', hints: [] },
  { name: 'two words', source: 'command', template: '' },
]
const opencodeOutput = `${JSON.stringify(OPENCODE_COMMANDS)}\n`

const PI_COMMANDS = [
  { name: 'deploy', description: 'Ship  the **branch**', source: 'extension', sourceInfo: { path: '/home/user/.pi/agent/extensions/deploy.ts', source: 'local', scope: 'user', origin: 'top-level' } },
  { name: 'fix-tests', description: 'Fix failing tests', source: 'prompt', sourceInfo: { path: '/home/user/acme-shop/.pi/prompts/fix-tests.md', source: 'local', scope: 'project', origin: 'top-level' } },
  { name: 'skill:release-notes', description: 'Draft release notes', source: 'skill', sourceInfo: { path: '/home/user/.pi/agent/skills/release-notes/SKILL.md', source: 'local', scope: 'user', origin: 'top-level' } },
  { name: 'no-desc', source: 'extension' },
  { name: 'two words', description: 'invalid', source: 'extension' },
  { name: '/etc/passwd', description: 'invalid', source: 'prompt' },
  { name: 'deploy', description: 'duplicate', source: 'extension' },
]
const piOutput = jsonl(
  { type: 'extension_ui_request', id: 'ui-1', method: 'setStatus', statusKey: 'x', statusText: 'ok' },
  { id: 'cmds', type: 'response', command: 'get_commands', success: true, data: { commands: PI_COMMANDS } },
)

const PI_BUILTINS = [
  'settings', 'model', 'tree', 'thinking', 'scoped-models', 'export', 'import', 'share', 'bug', 'copy',
  'name', 'session', 'changelog', 'hotkeys', 'fork', 'clone', 'trust', 'login', 'logout', 'new',
  'compact', 'resume', 'reload', 'quit', 'debug',
]

// The hand-kept built-ins (agentBuiltins.ts) that follow the stand-in's own list: /compact is in it.
const OMP_SCREEN_ONLY = ['clear', 'new', 'resume', 'restart', 'settings', 'help', 'hotkeys', 'exit']
const CLAUDE_SCREEN_ONLY = ['clear', 'resume', 'help', 'permissions', 'config', 'rewind', 'status', 'exit']
const OPENCODE_SCREEN_ONLY = ['new', 'sessions', 'models', 'variants', 'agents', 'compact', 'undo', 'redo', 'fork', 'rename', 'timeline', 'copy', 'export', 'mcps', 'status', 'help', 'exit']

describe('omp command listing', () => {
  it('reads the answer to get_available_commands', () => {
    expect(parseOmpCommands(ompOutput)).toEqual([
      { name: 'compact', kind: 'command', desc: 'Compact the conversation', hint: '[focus]', aliases: undefined },
      { name: 'model', kind: 'command', desc: 'Show the current model selection', hint: undefined, aliases: ['models'] },
      { name: 'skill:release-notes', kind: 'skill', desc: 'Draft release notes from merged pull requests.', hint: undefined, aliases: undefined },
      { name: 'deploy', kind: 'command', desc: 'Ship the current branch', hint: undefined, aliases: undefined },
      { name: 'acme:lint_report', kind: 'prompt', desc: 'Summarize lint findings', hint: undefined, aliases: undefined },
      { name: 'init', kind: 'command', desc: 'Generate AGENTS.md', hint: undefined, aliases: undefined },
    ])
  })

  it('has nothing without an answer to this request, or when omp refused it', () => {
    expect(parseOmpCommands('')).toBeNull()
    expect(parseOmpCommands('not json\n{"type":"ready"}\n')).toBeNull()
    expect(parseOmpCommands(jsonl({ id: 'other', type: 'response', success: true, data: { commands: [] } }))).toBeNull()
    expect(parseOmpCommands(jsonl({ id: 'cmds', type: 'response', success: false, error: 'Unknown command' }))).toBeNull()
    expect(parseOmpCommands(jsonl({ id: 'cmds', type: 'response', success: true, data: {} }))).toBeNull()
  })

  it('keeps long descriptions to a line', () => {
    const [c] = parseOmpCommands(jsonl({ id: 'cmds', type: 'response', success: true, data: { commands: [{ name: 'long', description: 'word '.repeat(200), source: 'custom' }] } }))!
    expect(c!.desc!.length).toBeLessThanOrEqual(240)
    expect(c!.desc!.endsWith('…')).toBe(true)
  })
})

describe('Claude Code command listing', () => {
  it('reads the answer to the initialize control request', () => {
    expect(parseClaudeCommands(claudeOutput)).toEqual([
      { name: 'compact', kind: 'command', desc: 'Free up context by summarizing the conversation so far', hint: '<optional custom summarization instructions>', aliases: undefined },
      { name: 'release-notes', kind: 'skill', desc: 'Draft release notes from merged pull requests.', hint: undefined, aliases: undefined },
      { name: 'acme:review-api', kind: 'skill', desc: 'Review an API change before it ships', hint: '[pr]', aliases: ['review-api'] },
      { name: 'wrap-up', kind: 'skill', desc: 'Close the session', hint: undefined, aliases: undefined },
      { name: 'sync-docs', kind: 'skill', desc: 'Pull the shared docs', hint: undefined, aliases: undefined },
      { name: 'fast', kind: 'command', desc: 'Toggle fast mode (Opus 5.5)', hint: undefined, aliases: undefined },
    ])
  })

  it('has nothing without an answer to this request, or when Claude refused it', () => {
    expect(parseClaudeCommands('')).toBeNull()
    expect(parseClaudeCommands(jsonl({ type: 'system', subtype: 'init' }))).toBeNull()
    expect(parseClaudeCommands(jsonl({ type: 'control_response', response: { subtype: 'success', request_id: 'other', response: { commands: [] } } }))).toBeNull()
    expect(parseClaudeCommands(jsonl({ type: 'control_response', response: { subtype: 'error', request_id: 'cmds', error: 'nope' } }))).toBeNull()
  })
})

describe('OpenCode command listing', () => {
  it('reads the answer to GET /command', () => {
    expect(parseOpencodeCommands(opencodeOutput)).toEqual([
      { name: 'init', kind: 'command', desc: 'guided AGENTS.md setup', hint: undefined, aliases: undefined },
      { name: 'review', kind: 'command', desc: 'review changes [commit|branch|pr], defaults to uncommitted', hint: undefined, aliases: undefined },
      { name: 'deploy', kind: 'command', desc: 'Ship the current branch', hint: undefined, aliases: undefined },
      { name: 'pick', kind: 'command', desc: 'Pick between two', hint: '$1 $2', aliases: undefined },
      { name: 'customize-opencode', kind: 'skill', desc: 'Use ONLY when the user is editing or creating opencode\'s own configuration.', hint: undefined, aliases: undefined },
      { name: 'release-notes', kind: 'skill', desc: 'Draft release notes from merged pull requests.', hint: undefined, aliases: undefined },
      { name: 'acme:lint_report', kind: 'prompt', desc: 'Summarize lint findings', hint: undefined, aliases: undefined },
    ])
  })

  it('has nothing without a list', () => {
    expect(parseOpencodeCommands('\n')).toBeNull()
    expect(parseOpencodeCommands('[not json\n')).toBeNull()
    expect(parseOpencodeCommands('{"name":"UnauthorizedError"}\n')).toBeNull()
  })
})

describe('pi command listing', () => {
  it('reads the answer to get_commands', () => {
    expect(parsePiCommands(piOutput)).toEqual([
      { name: 'deploy', kind: 'command', desc: 'Ship the branch', hint: undefined, aliases: undefined },
      { name: 'fix-tests', kind: 'prompt', desc: 'Fix failing tests', hint: undefined, aliases: undefined },
      { name: 'skill:release-notes', kind: 'skill', desc: 'Draft release notes', hint: undefined, aliases: undefined },
      { name: 'no-desc', kind: 'command', desc: undefined, hint: undefined, aliases: undefined },
    ])
  })

  it('has nothing without an answer to this request, or when pi refused it', () => {
    expect(parsePiCommands('')).toBeNull()
    expect(parsePiCommands('not json\n{"type":"extension_ui_request"}\n')).toBeNull()
    expect(parsePiCommands(jsonl({ id: 'other', type: 'response', command: 'get_commands', success: true, data: { commands: [] } }))).toBeNull()
    expect(parsePiCommands(jsonl({ id: 'cmds', type: 'response', command: 'get_commands', success: false, error: 'failed' }))).toBeNull()
    expect(parsePiCommands(jsonl({ id: 'cmds', type: 'response', command: 'get_commands', success: false, data: { commands: [{ name: 'ignored', source: 'prompt' }] } }))).toBeNull()
    expect(parsePiCommands(jsonl({ id: 'cmds', type: 'response', command: 'get_commands', success: true, data: {} }))).toBeNull()
  })

  it('keeps long descriptions to a line', () => {
    const [c] = parsePiCommands(jsonl({ id: 'cmds', type: 'response', command: 'get_commands', success: true, data: { commands: [{ name: 'long', description: 'word '.repeat(200), source: 'prompt' }] } }))!
    expect(c!.desc!.length).toBeLessThanOrEqual(240)
    expect(c!.desc!.endsWith('…')).toBe(true)
  })
})

interface ExecParams { argv: string[], on?: string, input?: string, timeout: number }
interface ExecReply { code: number, stdout: string, stderr: string }

// A "core" whose machine.exec really runs the command here, its input on the command's standard
// input, in a home folder of its own that holds the stand-in agents a test installs.
function fakeCore() {
  const home = mkdtempSync(path.join(tmpdir(), 'hw-cmds-home-'))
  const bin = path.join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  const calls: { method: string, params: ExecParams }[] = []
  // What the stand-in saw: its folder, arguments, standard input and herdr/Claude environment.
  const ran = (agent: string) => {
    const read = (ext: string) => readFileSync(path.join(home, `${agent}.${ext}`), 'utf8')
    return { folder: read('folder').trim(), args: read('args').trim(), argv: read('argv').split('\0').slice(0, -1), input: read('input'), env: read('env').trim().split('\n').filter(Boolean) }
  }
  const install = (agent: string, output: string) => {
    writeFileSync(path.join(home, `${agent}.out`), output)
    writeFileSync(path.join(bin, agent), `#!/bin/sh
pwd > "$HOME/${agent}.folder"
echo "$*" > "$HOME/${agent}.args"
if [ $# -gt 0 ]; then printf '%s\\0' "$@"; fi > "$HOME/${agent}.argv"
env | grep -E '^(HERDR|HC)_|^CLAUDECODE=|^DISABLE_AUTOUPDATER=|^PI_OFFLINE=|^OPENCODE_DISABLE_AUTOUPDATE=' | sort > "$HOME/${agent}.env"
cat > "$HOME/${agent}.input"
cat "$HOME/${agent}.out"
`, { mode: 0o755 })
  }
  // The terminal's identity is in the environment of the core that runs the command.
  const env = { PATH: '/usr/bin:/bin', HOME: home, HERDR_PANE_ID: 'p1', HERDR_ENV: '1', HC_TERMINAL_ID: 't1', CLAUDECODE: '1' }
  const call = async <T>(method: string, params: object): Promise<T> => {
    const p = params as ExecParams
    calls.push({ method, params: p })
    if (method !== 'machine.exec') throw new CoreError('rpc', method)
    if (p.on === 'offline') throw new CoreError('unreachable', 'x')
    const { promise, resolve } = Promise.withResolvers<ExecReply>()
    const child = spawn(p.argv[0]!, p.argv.slice(1), { env })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (b: Buffer) => out.push(b))
    child.stderr.on('data', (b: Buffer) => err.push(b))
    child.on('close', code => resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString('base64'), stderr: Buffer.concat(err).toString('base64') }))
    child.stdin.end(Buffer.from(p.input || '', 'base64'))
    return await promise as T
  }
  return { home, call, calls, install, ran, execs: () => calls.filter(c => c.method === 'machine.exec') }
}

const pane = (id: string, address: string, agent: string | null, cwd: string | null) =>
  ({ id, coreAddress: address, agent, cwd, machine: '', agentSession: null, status: 'idle' }) as Pane
const folder = () => realpathSync(mkdtempSync(path.join(tmpdir(), 'hw-cmds-project-')))

function setup(panes: Pane[]) {
  const core = fakeCore()
  const clock = { at: 1_000_000 }
  const commands = createAgentCommands({ call: core.call, pane: id => panes.find(p => p.id === id), now: () => clock.at })
  return { core, clock, commands }
}

describe('what a terminal’s agent offers after "/"', () => {
  it('asks pi on this machine, in the terminal’s folder, merging all 25 built-in commands', async () => {
    const project = folder()
    const { core, commands } = setup([pane('w1:p1', 't1', 'pi', project)])
    core.install('pi', piOutput)
    const list = await commands.list('w1:p1')
    expect(list.agent).toBe('pi')
    expect(list.error).toBeUndefined()
    expect(list.commands.map(c => c.name)).toEqual(['deploy', 'fix-tests', 'skill:release-notes', 'no-desc', ...PI_BUILTINS])
    expect(core.execs()).toHaveLength(1)
    expect(core.execs()[0]!.params.on).toBeUndefined()
    expect(core.execs()[0]!.params.argv.slice(-1)).toEqual([project])
    const ran = core.ran('pi')
    expect(ran.folder).toBe(project)
    expect(ran.args).toBe('--mode rpc --no-session --no-extensions --no-mcp')
    expect(JSON.parse(ran.input)).toEqual({ id: 'cmds', type: 'get_commands' })
    expect(ran.env).toEqual(['DISABLE_AUTOUPDATER=1', 'PI_OFFLINE=1'])
  })

  it('exits promptly after receiving the pi get_commands response even if the process keeps stdin open', async () => {
    const project = folder()
    const core = fakeCore()
    writeFileSync(path.join(core.home, '.local/bin/pi'), `#!/bin/sh
head -n 1 >/dev/null
printf '%s\\n' '${JSON.stringify({ id: 'cmds', type: 'response', command: 'get_commands', success: true, data: { commands: [{ name: 'fix-tests', description: 'Fix tests', source: 'prompt' }] } })}'
exec sleep 15
`, { mode: 0o755 })
    const commands = createAgentCommands({ call: core.call, pane: id => (id === 'w1:p1' ? pane('w1:p1', 't1', 'pi', project) : undefined) })
    const t0 = performance.now()
    const list = await commands.list('w1:p1')
    expect(performance.now() - t0).toBeLessThan(3000)
    expect(list.agent).toBe('pi')
    expect(list.commands.map(c => c.name)).toEqual(['fix-tests', ...PI_BUILTINS])
  })

  it('terminates a pi process that ignores SIGTERM after reading the get_commands response', async () => {
    const project = folder()
    const core = fakeCore()
    const pidFile = path.join(core.home, 'pi.pid')
    writeFileSync(path.join(core.home, '.local/bin/pi'), `#!/bin/sh
trap '' TERM
printf '%s\\n' "$$" > "$HOME/pi.pid"
head -n 1 >/dev/null
printf '%s\\n' '${JSON.stringify({ id: 'cmds', type: 'response', command: 'get_commands', success: true, data: { commands: [{ name: 'fix-tests', description: 'Fix tests', source: 'prompt' }] } })}'
exec sleep 15
`, { mode: 0o755 })
    const commands = createAgentCommands({ call: core.call, pane: id => (id === 'w1:p1' ? pane('w1:p1', 't1', 'pi', project) : undefined) })
    let pid: number | null = null
    try {
      const t0 = performance.now()
      const list = await commands.list('w1:p1')
      expect(performance.now() - t0).toBeLessThan(3000)
      expect(list.agent).toBe('pi')
      expect(list.commands.map(c => c.name)).toEqual(['fix-tests', ...PI_BUILTINS])
      pid = Number(readFileSync(pidFile, 'utf8').trim())
      expect(Number.isInteger(pid) && pid > 0).toBe(true)
      let err: NodeJS.ErrnoException | null = null
      try { process.kill(pid, 0) } catch (e) { err = e as NodeJS.ErrnoException }
      expect(err?.code).toBe('ESRCH')
    } finally {
      if (pid) try { process.kill(pid, 'SIGKILL') } catch {}
    }
  })

  it('forwards pi --agent-dir or PI_CODING_AGENT_DIR and caches separately per agentDir', async () => {
    const project = folder()
    const customA = '/tmp/pi-agent-a'
    const customB = '/tmp/pi-agent-b'
    const panes = [
      pane('w1:p1', 't1', 'pi', project),
      pane('w1:p2', 't2', 'pi', project),
      pane('w1:p3', 't3', 'pi', project),
    ]
    const details: Record<string, object> = {
      t1: { pid: 100, argv: ['-sh'], foreground: { pid: 101, name: 'pi', argv: ['pi', '--agent-dir', customA] } },
      t2: { pid: 200, argv: ['sh', '-c', `PI_CODING_AGENT_DIR=${customB} pi`], foreground: null },
      t3: { pid: 300, argv: ['-sh'], foreground: { pid: 301, name: 'pi', argv: ['pi'] } },
    }
    const core = fakeCore()
    core.install('pi', piOutput)
    const call = async <T>(method: string, params: object): Promise<T> => {
      if (method === 'terminal.get') return (details[(params as { terminal: string }).terminal] ?? {}) as T
      const exec = params as ExecParams
      if (method === 'machine.exec' && exec.argv[2]?.includes('/proc/$1/environ')) {
        const pid = exec.argv[4]
        const out = pid === '301' ? 'PI_CODING_AGENT_DIR=/tmp/pi-agent-c\n' : ''
        return { code: 0, stdout: Buffer.from(out).toString('base64'), stderr: '' } as T
      }
      return await core.call<T>(method, params)
    }
    const clock = { at: 1_000_000 }
    const commands = createAgentCommands({ call, pane: id => panes.find(p => p.id === id), now: () => clock.at })

    await commands.list('w1:p1')
    expect(core.ran('pi').args).toBe(`--mode rpc --no-session --no-extensions --no-mcp --agent-dir ${customA}`)
    await commands.list('w1:p1')
    expect(core.execs()).toHaveLength(1)

    await commands.list('w1:p2')
    expect(core.ran('pi').args).toBe(`--mode rpc --no-session --no-extensions --no-mcp --agent-dir ${customB}`)
    expect(core.execs()).toHaveLength(2)

    await commands.list('w1:p3')
    expect(core.ran('pi').args).toBe('--mode rpc --no-session --no-extensions --no-mcp --agent-dir /tmp/pi-agent-c')
    expect(core.execs()).toHaveLength(3)
  })

  it('caches resolved pi agentDir per pane briefly, shares in-flight probes, expires cleanly, and retries immediately after failure', async () => {
    const project = folder()
    const core = fakeCore()
    core.install('pi', piOutput)
    let termGetCalls = 0
    let psCalls = 0
    let currentDir = '/tmp/pi-cache-1'
    let failTermGet = false
    const call = async <T>(method: string, params: object): Promise<T> => {
      if (method === 'terminal.get') {
        termGetCalls++
        if (failTermGet) throw new CoreError('unreachable', 'transient')
        return { pid: 100, argv: ['-bash'], foreground: { pid: 102, name: 'sh', argv: ['sh', '-c', 'sleep 5'] } } as T
      }
      const exec = params as ExecParams
      if (method === 'machine.exec' && exec.argv[2]?.startsWith('ps -e')) {
        psCalls++
        const ps = `  101 100 pi --agent-dir ${currentDir}\n  102 101 sh -c sleep 5\n`
        return { code: 0, stdout: Buffer.from(ps).toString('base64'), stderr: '' } as T
      }
      return await core.call<T>(method, params)
    }
    const clock = { at: 1_000_000 }
    const p1 = { ...pane('w1:p1', 't1', 'pi', project), bornAt: 100 }
    const p2 = { ...pane('w1:p2', 't2', 'pi', project), bornAt: 200 }
    const commands = createAgentCommands({ call, pane: id => (id === 'w1:p1' ? p1 : id === 'w1:p2' ? p2 : undefined), now: () => clock.at })

    // Concurrent calls share a single terminal.get + ps probe and one pi RPC run.
    const [a, b] = await Promise.all([commands.list('w1:p1'), commands.list('w1:p1')])
    expect(a).toBe(b)
    expect(termGetCalls).toBe(1)
    expect(psCalls).toBe(1)
    expect(core.execs()).toHaveLength(1)
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-cache-1'])

    // Sequential cache hit within DIR_TTL_MS (15s) skips terminal.get and ps completely.
    clock.at += 14_000
    await commands.list('w1:p1')
    expect(termGetCalls).toBe(1)
    expect(psCalls).toBe(1)
    expect(core.execs()).toHaveLength(1)

    // After DIR_TTL_MS expires, a changed agentDir is re-probed and triggers a fresh listing.
    clock.at += 2_000
    currentDir = '/tmp/pi-cache-2'
    await commands.list('w1:p1')
    expect(termGetCalls).toBe(2)
    expect(psCalls).toBe(2)
    expect(core.execs()).toHaveLength(2)
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-cache-2'])

    // Transient terminal.get failure is not cached: an immediate retry re-probes and picks up agentDir.
    failTermGet = true
    await commands.list('w1:p2')
    expect(termGetCalls).toBe(3)
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp'])
    failTermGet = false
    currentDir = '/tmp/pi-cache-3'
    await commands.list('w1:p2')
    expect(termGetCalls).toBe(4)
    expect(psCalls).toBe(3)
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-cache-3'])
  })

  it('does not cache transient PI_ENVIRON_SH failures across retry recovery', async () => {
    const project = folder()
    const core = fakeCore()
    let envCode = 255
    let envOut = ''
    let execPi = false
    const call = async <T>(method: string, params: object): Promise<T> => {
      if (method === 'terminal.get') return { pid: 300, argv: ['-sh'], foreground: { pid: 301, name: 'pi', argv: ['pi'] } } as T
      const exec = params as ExecParams
      if (method === 'machine.exec' && exec.argv[2]?.includes('/proc/$1/environ')) {
        return { code: envCode, stdout: Buffer.from(envOut).toString('base64'), stderr: '' } as T
      }
      if (!execPi) return { code: 255, stdout: '', stderr: '' } as T
      return await core.call<T>(method, params)
    }
    const clock = { at: 1_000_000 }
    const commands = createAgentCommands({ call, pane: id => (id === 'w1:p1' ? pane('w1:p1', 't1', 'pi', project) : undefined), now: () => clock.at })

    expect(await commands.list('w1:p1')).toEqual({ agent: 'pi', commands: [], error: 'unreachable' })
    clock.at += 11_000
    envCode = 0
    envOut = 'PI_CODING_AGENT_DIR=/tmp/pi-agent-recovered\n'
    execPi = true
    core.install('pi', piOutput)
    const recovered = await commands.list('w1:p1')
    expect(recovered.error).toBeUndefined()
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-agent-recovered'])
  })

  it('resolves pi agentDir when pi hosts a foreground child shell, ignoring cat notes/pi and keeping unparseable ancestors fail-closed', async () => {
    const project = folder()
    const panes = [pane('w1:p1', 't1', 'pi', project), pane('w1:p2', 't2', 'pi', project), pane('w1:p3', 't3', 'pi', project)]
    const details: Record<string, object> = {
      t1: { pid: 100, argv: ['-bash'], foreground: { pid: 102, name: 'sh', argv: ['sh', '-c', 'sleep 5'] } },
      t2: { pid: 200, argv: ['-bash'], foreground: { pid: 202, name: 'sh', argv: ['sh', '-c', 'sleep 5'] } },
      t3: { pid: 300, argv: ['sh', '-c', 'eval foo; pi'], foreground: null },
    }
    const ps = [
      '  101   100 pi --agent-dir /tmp/pi-child-ok',
      '  102   101 sh -c sleep 5',
      '  999   101 cat notes/pi',
      '  201   200 pi',
      '  202   201 sh -c sleep 5',
      '  301   300 pi',
    ].join('\n')
    const core = fakeCore()
    core.install('pi', piOutput)
    const call = async <T>(method: string, params: object): Promise<T> => {
      if (method === 'terminal.get') return (details[(params as { terminal: string }).terminal] ?? {}) as T
      const exec = params as ExecParams
      if (method === 'machine.exec' && exec.argv[2]?.startsWith('ps -e')) return { code: 0, stdout: Buffer.from(ps).toString('base64'), stderr: '' } as T
      if (method === 'machine.exec' && exec.argv[2]?.includes('/proc/$1/environ')) {
        const pid = exec.argv[4]
        const out = pid === '201' ? 'PI_CODING_AGENT_DIR=/tmp/pi-child-env\n' : pid === '301' ? 'PI_CODING_AGENT_DIR=/tmp/blocked\n' : ''
        return { code: 0, stdout: Buffer.from(out).toString('base64'), stderr: '' } as T
      }
      return await core.call<T>(method, params)
    }
    const commands = createAgentCommands({ call, pane: id => panes.find(p => p.id === id) })

    await commands.list('w1:p1')
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-child-ok'])
    await commands.list('w1:p2')
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-child-env'])
    await commands.list('w1:p3')
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp'])
  })

  it('keeps outer-first breadth-first order when a wrapped pi spawns a nested pi', async () => {
    const project = folder()
    const core = fakeCore()
    core.install('pi', piOutput)
    const ps = [
      ' 500 1 -bash',
      ' 501 500 sh /usr/local/bin/pi-wrapper',
      ' 510 501 /usr/bin/node /usr/local/bin/pi --agent-dir /tmp/pi-outer',
      ' 511 510 sh -c pi --agent-dir /tmp/pi-nested -p summarize',
      ' 512 511 /usr/bin/node /usr/local/bin/pi --agent-dir /tmp/pi-nested -p summarize',
    ].join('\n') + '\n'
    const details: Record<string, object> = {
      t1: { pid: 500, argv: ['-bash'], foreground: { pid: 501, name: 'sh', argv: ['sh', '/usr/local/bin/pi-wrapper'] } },
      t2: { pid: 501, argv: ['sh', '/usr/local/bin/pi-wrapper'], foreground: { pid: 501, name: 'sh', argv: ['sh', '/usr/local/bin/pi-wrapper'] } },
    }
    const panes = [pane('w1:p1', 't1', 'pi', project), pane('w1:p2', 't2', 'pi', project)]
    const call = async <T>(method: string, params: object): Promise<T> => {
      if (method === 'terminal.get') return (details[(params as { terminal: string }).terminal] ?? {}) as T
      const exec = params as ExecParams
      if (method === 'machine.exec' && exec.argv[2]?.startsWith('ps -e')) return { code: 0, stdout: Buffer.from(ps).toString('base64'), stderr: '' } as T
      return await core.call<T>(method, params)
    }
    const commands = createAgentCommands({ call, pane: id => panes.find(p => p.id === id) })
    await commands.list('w1:p1')
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-outer'])
    await commands.list('w1:p2')
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', '/tmp/pi-outer'])
  })

  it('expands ~/agentDir with spaces and shell metacharacters literally and skips non-response id=cmds lines', async () => {
    const project = folder()
    const core = fakeCore()
    core.install('pi', jsonl(
      { type: 'extension_ui_request', id: 'cmds', method: 'setStatus', statusKey: 'x', statusText: 'ok' },
      { id: 'cmds', type: 'response', command: 'get_commands', success: true, data: { commands: [{ name: 'fix-tests', source: 'prompt' }] } },
    ))
    const call = async <T>(method: string, params: object): Promise<T> => {
      if (method === 'terminal.get') {
        return { pid: 100, argv: ['-sh'], foreground: { pid: 101, name: 'pi', argv: ['pi', '--agent-dir', '~/dir with spaces/$(echo pwned)'] } } as T
      }
      return await core.call<T>(method, params)
    }
    const commands = createAgentCommands({ call, pane: id => (id === 'w1:p1' ? pane('w1:p1', 't1', 'pi', project) : undefined) })
    const res = await commands.list('w1:p1')
    expect(res.commands.slice(0, 1).map(c => c.name)).toEqual(['fix-tests'])
    expect(core.ran('pi').argv).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--agent-dir', `${core.home}/dir with spaces/$(echo pwned)`])
    expect(core.ran('pi').env).toContain('PI_OFFLINE=1')
  })

  it('includes all 25 pi built-ins without duplicating own commands on failure or clash', async () => {
    expect(BUILTIN_COMMANDS.pi.map(c => c.name)).toEqual(PI_BUILTINS)
    const clash = withBuiltins('pi', [{ name: 'compact', kind: 'command', desc: 'Custom compact' }])
    expect(clash[0]).toEqual({ name: 'compact', kind: 'command', desc: 'Custom compact' })
    expect(clash.filter(c => c.name === 'compact')).toHaveLength(1)
    expect(clash).toHaveLength(25)

    const { commands } = setup([pane('w1:p1', 't1', 'pi', '/tmp')])
    expect(await commands.list('w1:p1')).toEqual({ agent: 'pi', commands: [], error: 'not_installed' })
  })

  it('asks omp on this machine, in the terminal’s folder', async () => {
    const project = folder()
    const { core, commands } = setup([pane('w1:p1', 't1', 'omp', project)])
    core.install('omp', ompOutput)
    const list = await commands.list('w1:p1')
    expect(list.agent).toBe('omp')
    expect(list.error).toBeUndefined()
    expect(list.commands.map(c => c.name)).toEqual(['compact', 'model', 'skill:release-notes', 'deploy', 'acme:lint_report', 'init', ...OMP_SCREEN_ONLY])
    // One run, here (no machine named), asked the way omp's RPC takes it.
    expect(core.execs()).toHaveLength(1)
    expect(core.execs()[0]!.params.on).toBeUndefined()
    expect(core.execs()[0]!.params.argv.slice(-1)).toEqual([project])
    const ran = core.ran('omp')
    expect(ran.folder).toBe(project)
    expect(ran.args).toBe('--mode rpc --no-session --no-extensions')
    expect(JSON.parse(ran.input)).toEqual({ id: 'cmds', type: 'get_available_commands' })
    // No self-update, and the terminal's identity never reaches it.
    expect(ran.env).toEqual(['DISABLE_AUTOUPDATER=1'])
  })

  it('asks Claude Code on the terminal’s own machine, without hooks, servers or the terminal’s identity', async () => {
    const project = folder()
    const { core, commands } = setup([pane('host-a~w1:p3', 'host-a/t3', 'claude', project)])
    core.install('claude', claudeOutput)
    const list = await commands.list('host-a~w1:p3')
    expect(list.agent).toBe('claude')
    expect(list.commands.map(c => c.name)).toEqual(['compact', 'release-notes', 'acme:review-api', 'wrap-up', 'sync-docs', 'fast', ...CLAUDE_SCREEN_ONLY])
    expect(core.execs()[0]!.params.on).toBe('host-a')
    const ran = core.ran('claude')
    expect(ran.folder).toBe(project)
    expect(ran.args).toBe('-p --input-format stream-json --output-format stream-json --verbose --no-session-persistence --settings {"disableAllHooks":true} --strict-mcp-config')
    expect(JSON.parse(ran.input)).toEqual({ type: 'control_request', request_id: 'cmds', request: { subtype: 'initialize' } })
    // The identity of the terminal (herdr's hooks would report this run as its session) never reaches it.
    expect(ran.env).toEqual(['DISABLE_AUTOUPDATER=1'])
  })

  it('asks a short-lived `opencode serve` in the terminal’s folder, with a password, and stops it', async () => {
    const project = folder()
    const { core, commands } = setup([pane('w1:p4', 't4', 'opencode', project)])
    core.install('opencode', 'opencode server listening on http://127.0.0.1:4097\n')
    core.install('curl', opencodeOutput)
    const list = await commands.list('w1:p4')
    expect(list.agent).toBe('opencode')
    expect(list.error).toBeUndefined()
    expect(list.commands.map(c => c.name)).toEqual(['init', 'review', 'deploy', 'pick', 'customize-opencode', 'release-notes', 'acme:lint_report', ...OPENCODE_SCREEN_ONLY])
    expect(list.commands.find(c => c.name === 'exit')!.aliases).toEqual(['quit', 'q'])
    const server = core.ran('opencode')
    expect(server.folder).toBe(project)
    expect(server.args).toBe('serve --pure --port 0')
    expect(server.env).toEqual(['OPENCODE_DISABLE_AUTOUPDATE=1'])
    const asked = core.ran('curl').args.split(' ')
    expect(asked.slice(0, 3)).toEqual(['-s', '--max-time', '15'])
    expect(asked[3]).toBe('-u')
    expect(asked[4]).toMatch(/^opencode:[0-9a-f]{32}$/)
    expect(asked[5]).toBe('http://127.0.0.1:4097/command')
  })

  it('starts in the home folder when the terminal’s folder is gone or unknown', async () => {
    const { core, commands } = setup([pane('w1:p1', 't1', 'omp', '/nonexistent/folder'), pane('w1:p2', 't2', 'omp', null)])
    core.install('omp', ompOutput)
    expect((await commands.list('w1:p1')).commands).not.toHaveLength(0)
    expect(core.ran('omp').folder).toBe(realpathSync(core.home))
    expect((await commands.list('w1:p2')).commands).not.toHaveLength(0)
    expect(core.ran('omp').folder).toBe(realpathSync(core.home))
  })

  it('asks once for the same machine, agent and folder within a minute, then again', async () => {
    const { core, clock, commands } = setup([pane('w1:p1', 't1', 'omp', '/srv/app'), pane('w1:p2', 't2', 'omp', '/srv/app'), pane('w1:p3', 't3', 'omp', '/srv/other')])
    core.install('omp', ompOutput)
    const [a, b] = await Promise.all([commands.list('w1:p1'), commands.list('w1:p2')])
    expect(a).toBe(b)
    expect(core.execs()).toHaveLength(1)
    clock.at += 59_000
    await commands.list('w1:p1')
    expect(core.execs()).toHaveLength(1)
    // Another folder is another answer.
    await commands.list('w1:p3')
    expect(core.execs()).toHaveLength(2)
    clock.at += 2_000
    await commands.list('w1:p1')
    expect(core.execs()).toHaveLength(3)
  })

  it('keeps each machine’s answer apart', async () => {
    const { core, commands } = setup([pane('w1:p1', 't1', 'omp', '/srv/app'), pane('host-a~w1:p1', 'host-a/t1', 'omp', '/srv/app')])
    core.install('omp', ompOutput)
    await commands.list('w1:p1')
    await commands.list('host-a~w1:p1')
    expect(core.execs().map(c => c.params.on)).toEqual([undefined, 'host-a'])
  })

  it('says when the agent is not installed there, and asks again soon', async () => {
    const { core, clock, commands } = setup([pane('w1:p1', 't1', 'claude', '/tmp')])
    expect(await commands.list('w1:p1')).toEqual({ agent: 'claude', commands: [], error: 'not_installed' })
    await commands.list('w1:p1')
    expect(core.execs()).toHaveLength(1)
    clock.at += 11_000
    core.install('claude', claudeOutput)
    expect((await commands.list('w1:p1')).commands.length).toBeGreaterThan(0)
    expect(core.execs()).toHaveLength(2)
  })

  it('says when the machine does not answer, or the agent says nothing usable', async () => {
    const { core, commands } = setup([pane('off~w1:p1', 'offline/t1', 'omp', '/tmp'), pane('w1:p2', 't2', 'omp', '/tmp')])
    expect(await commands.list('off~w1:p1')).toEqual({ agent: 'omp', commands: [], error: 'unreachable' })
    core.install('omp', 'Segmentation fault\n')
    expect(await commands.list('w1:p2')).toEqual({ agent: 'omp', commands: [], error: 'unavailable' })
  })

  it('offers nothing for other agents, and refuses a terminal that is not there', async () => {
    const { core, commands } = setup([pane('w1:p1', 't1', 'codex', '/tmp'), pane('w1:p2', 't2', null, '/tmp')])
    expect(await commands.list('w1:p1')).toEqual({ agent: null, commands: [] })
    expect(await commands.list('w1:p2')).toEqual({ agent: null, commands: [] })
    expect(core.calls).toHaveLength(0)
    await expect(commands.list('w9:p9')).rejects.toBeInstanceOf(HerdrError)
    await expect(commands.list('w9:p9')).rejects.toMatchObject({ code: 'bad_pane' })
  })
})

// Gemini CLI 0.74.1 command files: the user's (one in a folder, one named like a built-in, one
// without a prompt) and the project's, both with a shared.toml.
describe('Gemini CLI command files', () => {
  const fixtures = path.join(import.meta.dirname, 'fixtures/gemini-commands')
  const GEMINI_BUILTINS = BUILTIN_COMMANDS.gemini.map(c => c.name)
  const cmd = (name: string, desc: string) => ({ name, kind: 'command', desc, hint: undefined, aliases: undefined })

  it('names them as Gemini does, a clash renamed and a built-in kept, then the built-ins, never running a file', async () => {
    const project = folder()
    const { core, commands } = setup([pane('w1:p5', 't5', 'gemini', project), pane('w1:p6', 't6', 'gemini', null)])
    core.install('gemini', '')
    cpSync(path.join(fixtures, 'user'), path.join(core.home, '.gemini/commands'), { recursive: true })
    cpSync(path.join(fixtures, 'project'), path.join(project, '.gemini/commands'), { recursive: true })
    const list = await commands.list('w1:p5')
    expect(list.agent).toBe('gemini')
    expect(list.error).toBeUndefined()
    expect(list.commands.slice(0, 6)).toEqual([
      cmd('user.clear', 'Clear my notes'),
      cmd('git:commit', 'Write a commit message for {{args}}'),
      cmd('review', 'Review the staged changes'),
      cmd('my_notes', 'Custom command from my notes.toml'),
      cmd('user.shared', 'The user\'s version'),
      cmd('workspace.shared', 'Deploy the project\'s version'),
    ])
    expect(list.commands.slice(6).map(c => c.name)).toEqual(GEMINI_BUILTINS)
    expect(list.commands.find(c => c.name === 'clear')!.desc).toBe('Clear the screen and start a new session')
    expect(() => core.ran('gemini')).toThrow() // never started: `command -v` only
    // In the home folder, its .gemini/commands is the user's, read once.
    expect((await commands.list('w1:p6')).commands.map(c => c.name).slice(0, 4)).toEqual(['user.clear', 'git:commit', 'review', 'shared'])
  })

  it('says when Gemini is not there, and has nothing from a cut output', async () => {
    const { commands } = setup([pane('w1:p5', 't5', 'gemini', folder())])
    expect(await commands.list('w1:p5')).toEqual({ agent: 'gemini', commands: [], error: 'not_installed' })
    expect(parseGeminiCommands('\x1Euser a.toml\nprompt = "x"\n')).toBeNull()
    expect(parseGeminiCommands('\x1Eend\n')).toEqual([])
    // upgrade is built in (Google sign-in), ide is not outside an IDE.
    expect(parseGeminiCommands('\x1Euser upgrade.toml\nprompt = "x"\n\x1Euser ide.toml\nprompt = "y"\n\x1Eend\n')!.map(c => c.name).sort()).toEqual(['ide', 'user.upgrade'])
    // A project file named like the user's renamed one keeps both.
    const clash = parseGeminiCommands('\x1Euser clear.toml\nprompt = "x"\ndescription = "mine"\n\x1Eproject user.clear.toml\nprompt = "y"\ndescription = "project"\n\x1Eend\n')!
    expect(clash.map(c => [c.name, c.desc]).sort()).toEqual([['user.clear', 'mine'], ['workspace.user.clear', 'project']])
  })
})

// Copilot CLI 1.0.129's `skill list --json` (shape of a real run, invented skills).
describe('Copilot CLI skills', () => {
  const out = `${JSON.stringify([
    { name: 'release-notes', description: 'Draft release notes from the commits since the last tag.', source: 'project', path: '/p/.github/skills/release-notes', enabled: true },
    { name: 'off', description: 'Turned off', source: 'personal', path: '/h/.copilot/skills/off', enabled: false },
    { name: 'review', description: 'My own review', source: 'personal', path: '/h/.copilot/skills/review', enabled: true },
  ], null, 2)}\n`

  it('lists its enabled skills, then the built-ins it does not shadow', async () => {
    const { core, commands } = setup([pane('w1:p7', 't7', 'copilot', '/tmp')])
    core.install('copilot', out)
    const list = await commands.list('w1:p7')
    expect(list.commands.slice(0, 2)).toEqual([
      { name: 'release-notes', kind: 'skill', desc: 'Draft release notes from the commits since the last tag.', hint: undefined, aliases: undefined },
      { name: 'review', kind: 'skill', desc: 'My own review', hint: undefined, aliases: undefined },
    ])
    expect(list.commands.slice(2).map(c => c.name)).toEqual(BUILTIN_COMMANDS.copilot.map(c => c.name).filter(n => n !== 'review'))
    expect(core.ran('copilot').args).toBe('skill list --json')
    expect(parseCopilotCommands('Error: not signed in\n')).toBeNull()
  })
})

describe('the screen-only built-ins after the agent’s own list', () => {
  it('adds them as commands, and the agent’s entry wins on a clash of name or alias', async () => {
    const own = jsonl({ id: 'cmds', type: 'response', command: 'get_available_commands', success: true, data: { commands: [
      { name: 'compact', description: 'The agent’s own words', input: { hint: '[focus]' }, source: 'builtin' },
      { name: 'reset', aliases: ['clear'], description: 'Its own /clear', source: 'builtin' },
    ] } })
    const { core, commands } = setup([pane('w1:p1', 't1', 'omp', '/tmp')])
    core.install('omp', own)
    const list = (await commands.list('w1:p1')).commands
    expect(list.slice(0, 2).map(c => c.name)).toEqual(['compact', 'reset'])
    expect(list.find(c => c.name === 'compact')!.desc).toBe('The agent’s own words')
    expect(list.map(c => c.name).filter(n => n === 'clear' || n === 'compact')).toEqual(['compact'])
    expect(list.slice(2).map(c => c.name)).toEqual(['new', 'resume', 'restart', 'settings', 'help', 'hotkeys', 'exit'])
    expect(list.slice(2).every(c => c.kind === 'command' && c.desc)).toBe(true)
  })

  it('adds none when the agent could not be asked', async () => {
    const { commands } = setup([pane('w1:p1', 't1', 'claude', '/tmp')])
    expect((await commands.list('w1:p1')).commands).toEqual([])
  })
})

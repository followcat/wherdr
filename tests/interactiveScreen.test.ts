import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { classifyScreen, confirmedInput, terminalException } from '../shared/interactiveScreen'
import { parseChoices, parseOmpPrompt } from '../server/utils/choices'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

describe('terminal fallback after native recognition', () => {
  it.each(['claude-ask.txt', 'claude-ask-long.txt', 'claude-ask-multi.txt', 'claude-ask-tabs-1.txt', 'claude-security-guide.txt', 'codex-login.txt', 'codex-model-1.txt', 'omp-ask-tabs.txt'])(
    'preserves the existing native prompt %s', name => {
      const text = fx(name)
      const agent = name.startsWith('omp') ? 'omp' : name.startsWith('codex') ? 'codex' : 'claude'
      const choices = agent === 'omp' ? parseOmpPrompt(text) : parseChoices(text)
      expect(choices).toBeTruthy()
      expect(classifyScreen({ text, agent, choices })).toBe('native')
    },
  )
  it('preserves an already open free-answer field', () => {
    const choices = { question: 'Favourite colour?', cursor: 0, typing: true, options: [{ label: 'Other (type your own)', free: true }] }
    expect(classifyScreen({ text: 'An open answer box', agent: 'omp', choices })).toBe('native')
  })
  it('preserves native menus, waiting screens and settings without requiring choices', () => {
    for (const recognized of [{ menu: {} }, { screen: {} }, { settings: true }]) {
      expect(classifyScreen({ text: 'A native screen', agent: 'claude', ...recognized })).toBe('native')
    }
  })
  it.each(['codex-usage-menu.txt', 'codex-command-center.txt'])('uses the explicit terminal exception %s', name => {
    const text = fx(name)
    expect(terminalException(text)).toBe(true)
    expect(classifyScreen({ text, agent: 'codex', choices: parseChoices(text), screen: {} })).toBe('terminal')
    expect(confirmedInput(text)).toBe(false)
  })
  it.each(['codex-idle.txt', 'claude-idle.txt', 'omp-fresh-nerd.txt', 'omp-idle-footer.txt'])(
    'confirms the real message field in %s', name => expect(confirmedInput(fx(name))).toBe(true),
  )
  it.each(['claude', 'codex', 'omp'])('keeps long %s drafts and wrapped footers at the message field', agent => {
    const draft = Array.from({ length: 30 }, (_, i) => `  draft line ${i}`).join('\n')
    const text = agent === 'claude' ? `────────────────\n❯ draft\n${draft}\n────────────────\n  auto mode`
      : agent === 'codex' ? `› draft\n${draft}\n\n  GPT-6-Sol medium ·\n  ~/demo\n  status wraps\n  on a phone\n  ? for shortcuts`
        : ` π > Opus > demo\n╰─ draft\n${draft}`
    expect(confirmedInput(text)).toBe(true)
    expect(classifyScreen({ text, agent })).toBe('input')
  })
  it('confirms the OpenCode 1.19.6 field, and nothing without its footer', () => {
    const field = ['  ┃', '  ┃  Say hi', '  ┃', '  ┃  Build · Big Pickle OpenCode', '  ╹' + '▀'.repeat(60), '   ~/project       7.1K (4%)  ctrl+p commands']
    expect(classifyScreen({ text: ['  ┃  Earlier message', '', '     Hi there.', '', ...field].join('\n'), agent: 'opencode', status: 'idle' })).toBe('input')
    expect(classifyScreen({ text: ['  ┃  Earlier message', '', '     Hi there.'].join('\n'), agent: 'opencode', status: 'idle' })).toBe('terminal')
  })
  it('confirms the Gemini CLI 0.74 field, and nothing without its box', () => {
    const box = ['─'.repeat(44), ' Shift+Tab to accept edits', '▄'.repeat(44), ' > Draft text', '▀'.repeat(44), ' workspace (/directory)    branch', ' ~/project                 main   …']
    expect(classifyScreen({ text: ['Hi there.', '', ...box].join('\n'), agent: 'gemini', status: 'idle' })).toBe('input')
    expect(classifyScreen({ text: 'Hi there.\n > not a field', agent: 'gemini', status: 'idle' })).toBe('terminal')
  })
  it('confirms the Qwen Code 0.32 field, and nothing without its box', () => {
    const box = ['─'.repeat(44), ' * Draft text', '─'.repeat(20) + ' YOLO mode (shift + tab to cycle) ──', ' ➜ project · mock-model']
    expect(classifyScreen({ text: ['◆ Hi there.', '', ...box].join('\n'), agent: 'qwen', status: 'idle' })).toBe('input')
    expect(classifyScreen({ text: '◆ Hi there.\n > not a field', agent: 'qwen', status: 'idle' })).toBe('terminal')
  })
  it.each(['kimi', null])('does not infer a menu from an unsupported agent %s', agent => {
    expect(classifyScreen({ text: 'A normal reply without a known input marker', agent })).toBe('unknown')
  })
  it.each([
    '? for shortcuts                                                   auto · Gemini 4 Carbon · medium',
    '                                                            auto · Gemini 4 Carbon · high',
    'Press up to edit queued messages                                  auto · Gemini 4 Carbon · low',
  ])('confirms the Antigravity field with its 1.5.14 footer %j', (footer) => {
    const text = ['────────────────────────────────────────', '>', '────────────────────────────────────────', footer].join('\n')
    expect(confirmedInput(text, 'agy')).toBe(true)
    expect(classifyScreen({ text, agent: 'agy', status: 'idle' })).toBe('input')
  })
  it('never reads the Antigravity trust picker as the input field', () => {
    expect(confirmedInput(fx('agy-trust.txt'), 'agy')).toBe(false)
  })
  it.each([
    { label: 'idle empty', status: 'idle', body: [], stats: '1.5%/128k (auto)  err-model' },
    { label: 'error with idle footer', status: 'blocked', body: [], stats: '1.5%/128k (auto)  err-model' },
    {
      label: 'scrolled draft',
      status: 'idle',
      top: '─── ↑ 2 more ───────────────────────────',
      bottom: '─── ↓ 3 more ───────────────────────────',
      body: Array.from({ length: 30 }, (_, i) => `  draft line ${i}`),
      stats: '↑3.0k ↓681 R2.0k $0.002 ?/1.1M (auto)  example-fast • medium',
    },
  ])('keeps pi $label at the message field', ({ status, top, bottom, body, stats }) => {
    const rule = '────────────────────────────────────────'
    const text = [top ?? rule, ...body, bottom ?? rule, '/home/user/acme-shop', stats].join('\n')
    expect(confirmedInput(text, 'pi')).toBe(true)
    expect(classifyScreen({ text, agent: 'pi', status })).toBe('input')
  })
  it.each([
    {
      label: 'model selector',
      inner: ['  anthropic/claude-sonnet', '→ openai/gpt-4o', '  Enter to select · Ctrl+P to set as default · Esc to cancel'],
    },
    {
      label: 'settings selector',
      inner: ['  Thinking level   medium', '  enter/space to change · esc to cancel'],
    },
    {
      label: 'session selector',
      inner: ['  tab scope · re:<pattern> regex · "phrase" exact', '  › previous session'],
    },
    {
      label: 'tree selector',
      above: ['  Session Tree', '  ↑↓ navigate · enter jump', '────────────────────────────────────────'],
      inner: ['  ├─ • [user] hello'],
    },
  ])('opens terminal overlay for pi $label', ({ above, inner }) => {
    const rule = '────────────────────────────────────────'
    const text = [...(above ?? []), rule, ...inner, rule, '/tmp/workdir', '?/1.1M (auto)  model • medium'].join('\n')
    expect(confirmedInput(text, 'pi')).toBe(false)
    expect(classifyScreen({ text, agent: 'pi', status: 'idle' })).toBe('terminal')
  })
  it.each(['devin-idle.txt', 'devin-idle-quota.txt', 'devin-status-plain.txt', 'devin-idle-edits.txt', 'devin-idle-narrow.txt'])(
    'confirms the Devin field in %s whatever its footer says', name => {
      const text = fx(name)
      expect(confirmedInput(text, 'devin')).toBe(true)
      expect(classifyScreen({ text, agent: 'devin', status: 'idle' })).toBe('input')
      // Mid-paint, before the footer is drawn, the field is not confirmed.
      expect(confirmedInput(text.trimEnd().split('\n').slice(0, -1).join('\n'), 'devin')).toBe(false)
    },
  )
  it.each(['devin-fusion-lead.txt', 'devin-fusion-sidekick.txt', 'devin-menu.txt'])('never reads the Devin picker %s as the field', name => {
    expect(confirmedInput(fx(name), 'devin')).toBe(false)
  })
  it('reads an unrecognized opencode screen as a plain terminal like other transcript agents', () => {
    expect(classifyScreen({ text: 'A normal reply without a known input marker', agent: 'opencode' })).toBe('terminal')
  })
  it.each(['devin-fusion-lead.txt', 'devin-fusion-sidekick.txt'])('excludes the Fusion picker %s by its legend, whatever its slider is drawn with', name => {
    // Drawn with ─ instead of ━, the slider would pass for the field's lower rule.
    expect(confirmedInput(fx(name).replaceAll('━', '─'), 'devin')).toBe(false)
  })
  it('never reads normal working output as an interactive fallback', () => {
    expect(classifyScreen({ text: 'Thinking…', agent: 'codex', status: 'working' })).toBe('working')
    expect(classifyScreen({ text: '', agent: 'codex' })).toBe('unknown')
  })
})

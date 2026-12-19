import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { coreState, type CoreMachine } from '../shared/coreState'
import type { CoreTerminal } from '../shared/coreInventory'
import { meaningfulTitle, paneOwnTitle, paneTitle } from '../shared/paneTitle'
import { viaPrompt } from '../shared/sendRoute'
import type { Pane } from '../shared/types'
import { RESUME_ARGS } from '../server/utils/env'
import { AGENT_ICON, agentIcon } from '../app/utils/agentIcons'
import { THEMES, themesCss, themeVariant, themeVars } from '../app/utils/themes'

const MACHINE: CoreMachine = { name: 'local', state: 'online' }

function makeTerminal(over: Partial<CoreTerminal> = {}): CoreTerminal {
  return {
    address: 'local/t1',
    cwd: '/tmp/proj',
    state: 'running',
    ...over,
  }
}

function makePane(over: Partial<Pane> = {}): Pane {
  return {
    id: 'w1:p1',
    workspace: 'w1',
    tab: 'w1:t1',
    tabLabel: null,
    agent: 'pi',
    name: null,
    label: null,
    status: 'idle',
    title: null,
    cwd: '/tmp/proj',
    agentSession: null,
    ...over,
  }
}

function readAgentLabelState(): { labels: Record<string, string>, labelFor: (kind: string | null) => string } {
  const source = readFileSync('server/utils/state.ts', 'utf8')
  const file = ts.createSourceFile('server/utils/state.ts', source, ts.ScriptTarget.Latest, true)
  const labelStmt = file.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(file) === 'AGENT_LABEL'))
  const fnStmt = file.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(file) === 'agentLabel'))
  if (!labelStmt || !fnStmt) throw new Error('Missing AGENT_LABEL or agentLabel in server/utils/state.ts')
  const js = ts.transpileModule(`${labelStmt.getText(file)}\n${fnStmt.getText(file)}`, { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText
  return new Function(`${js}\nreturn { labels: AGENT_LABEL, labelFor: agentLabel }`)()
}

describe('pi identity across state, routing, icon, and theme', () => {
  it.each([
    ['working', 'working', undefined],
    ['done', 'done', undefined],
    ['idle', 'idle', undefined],
    ['error', 'blocked', 'Provider error'],
    ['blocked', 'blocked', 'Choose an option'],
  ] as const)('coreState recognises shell-wrapped status.app="pi" in %s state', (coreStatus, expectedStatus, msg) => {
    const state = coreState([makeTerminal({
      argv: ['sh', '-c', 'agent'],
      foreground: { name: 'sh', argv: ['sh'] },
      status: { app: 'pi', state: coreStatus, ...(msg ? { msg } : {}) },
    })], [MACHINE])
    expect(state.panes).toHaveLength(1)
    expect(state.panes[0]?.agent).toBe('pi')
    expect(state.panes[0]?.status).toBe(expectedStatus)
  })

  it('coreState recognises pi across direct-launch foreground race, template, and argv', () => {
    const fromTemplate = coreState([makeTerminal({ address: 'local/t1', template: 'pi' })], [MACHINE])
    const fromArgv = coreState([makeTerminal({ address: 'local/t2', argv: ['/usr/local/bin/pi', '--continue'] })], [MACHINE])
    const fromForegroundPi = coreState([makeTerminal({ address: 'local/t3', foreground: { name: 'pi', argv: ['pi'] } })], [MACHINE])
    const fromMainThread = coreState([makeTerminal({
      address: 'local/t4',
      foreground: {
        name: 'MainThread',
        argv: ['node', '/home/user/.nvm/versions/node/v24.19.0/bin/pi', '--session-id', '11111111-1111-1111-1111-111111111111'],
      },
    })], [MACHINE])
    expect(fromTemplate.panes[0]?.agent).toBe('pi')
    expect(fromArgv.panes[0]?.agent).toBe('pi')
    expect(fromForegroundPi.panes[0]?.agent).toBe('pi')
    expect(fromMainThread.panes[0]?.agent).toBe('pi')
  })

  it('paneTitle treats pi titles as generic while keeping own names and custom titles', () => {
    expect(meaningfulTitle(makePane({ agent: 'pi', title: 'pi' }))).toBe('')
    expect(meaningfulTitle(makePane({ agent: 'pi', title: 'Pi' }))).toBe('')
    expect(meaningfulTitle(makePane({ agent: 'claude', title: 'pi' }))).toBe('')
    expect(paneTitle(makePane({ title: 'pi' }))).toBe('Pi')
    expect(paneTitle(makePane({ title: 'Fix billing bug' }))).toBe('Fix billing bug')
    expect(paneOwnTitle(makePane({ name: 'pi' }))).toBe('pi')
  })

  it('viaPrompt routes through /api/prompt including blocked without extension prompt', () => {
    expect(viaPrompt(makePane({ agent: 'pi', status: 'idle' }))).toBe(true)
    expect(viaPrompt(makePane({ agent: 'pi', status: 'working' }))).toBe(true)
    expect(viaPrompt(makePane({ agent: 'pi', status: 'done' }))).toBe(true)
    expect(viaPrompt(makePane({ agent: 'pi', status: 'blocked', prompt: undefined }))).toBe(true)
    expect(viaPrompt(makePane({
      agent: 'pi',
      status: 'blocked',
      prompt: { question: 'Proceed?', cursor: 0, options: [{ label: 'Yes', hint: null }] },
    }))).toBe(false)
    expect(viaPrompt(makePane({ agent: 'pi', status: 'blocked', prompt: undefined, leaving: true }))).toBe(true)
  })

  it('defines resume args and push notification label for pi', () => {
    expect(RESUME_ARGS.pi).toEqual(['--continue'])
    const { labels, labelFor } = readAgentLabelState()
    expect(labels.pi).toBe('Pi')
    expect(labelFor('pi')).toBe('Pi')
  })

  it('maps pi to a monochrome currentColor crispEdges pixel icon', () => {
    expect(AGENT_ICON.pi).toBe('i-herdr-pi')
    expect(agentIcon('pi')).toBe('i-herdr-pi')
    const svg = readFileSync('app/assets/icons/pi.svg', 'utf8')
    expect(svg).toContain('currentColor')
    expect(svg).toContain('shape-rendering="crispEdges"')
    expect(svg).not.toMatch(/#[0-9a-fA-F]{3,8}/)
  })

  it('defines --pi ochre token and all 6 brand selectors while leaving .pill-kind neutral', () => {
    const css = readFileSync('app/assets/css/main.css', 'utf8')
    expect(css).toContain('--pi: var(--ochre);')
    expect(css).toContain('.global-search-role.pi { color: var(--pi); }')
    expect(css).toContain('.avatar.pi { color: var(--pi); }')
    expect(css).toContain('.msg-who.pi .iconify { color: var(--pi); }')
    expect(css).toContain('.tw-pi { --tw-color: var(--pi); }')
    expect(css).toContain(':is(.composer, .omp-run, .tools.omp-console)[data-agent="pi"] { --fx-base: var(--pi); --fx-2: var(--ring-2, var(--accent)); }')
    expect(css).toContain('.chat-skel .skel-who.pi { background: color-mix(in srgb, var(--pi) 45%, transparent); }')
    expect(css).toContain('.pill-kind { color: var(--text-2); }')
    expect(themeVars(themeVariant(THEMES[0]!, false))['--pi']).toBe('var(--ochre)')
    expect(themeVars(themeVariant(THEMES[0]!, true))['--pi']).toBe('var(--ochre)')
    expect(themesCss()).toContain('--pi:var(--ochre)')
  })
})

import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { READY_SCRIPT, readyOf, readyRefusal, sameRepo } from '../shared/pm/ready'
import { checkMachine, ensureReady, lastReadiness, readiness } from '../server/utils/pmReady'
import type { PmLaunchDeps } from '../server/utils/pmLaunch'
import type { Project } from '../shared/pm/project'
import type { Task } from '../shared/pm/run'
import type { Template } from '../shared/pm/workflow'

vi.mock('../server/utils/settings', () => ({ namedAgents: async () => [] }))

const ORIGIN = 'https://github.com/owner/project.git'
const READY = `clone ok git@github.com:owner/project.git
fetch ok
push ok
node ok v22.3.0 want=>=20
npm ok 10.8.0
deps warn not installed in the clone: each task runs npm ci
agent:claude ok {"loggedIn": true}
pm ok
disk ok 20971520
not a check line`

describe('readyOf', () => {
  it('reads a ready machine: a warning does not refuse, unknown lines are skipped', () => {
    const r = readyOf(READY, ORIGIN, 1)
    expect(r.items.map(i => i.id)).toEqual(['clone', 'fetch', 'push', 'node', 'npm', 'deps', 'agent:claude', 'pm', 'disk'])
    expect(r.items.find(i => i.id === 'disk')!.detail).toBe('20.0 GB free')
    expect(r.items.find(i => i.id === 'deps')).toMatchObject({ ok: true, warn: true })
    expect(readyRefusal(r)).toBeUndefined()
  })

  it('names every failed check: another repo, an old node, a logged-out agent, a full disk', () => {
    const out = `clone ok https://github.com/someone/else
push fail fatal: Authentication failed
node ok v18.19.0 want=22
agent:codex fail Not logged in
agent:claude fail claude is not installed
disk ok 1048576`
    expect(readyRefusal(readyOf(out, ORIGIN))).toBe([
      `clone: its origin is https://github.com/someone/else, not the project's ${ORIGIN}`,
      'push rights: fatal: Authentication failed',
      'node: v18.19.0, the project wants 22',
      'codex login: not logged in',
      'claude login: claude is not installed',
      'disk space: 1.0 GB free, 5 GB needed',
    ].join('; '))
  })

  it('names a missing browser relay as a machine problem', () => {
    const r = readyOf('clone ok https://github.com/owner/project\nrelay fail the omp browser relay\'s native host is not registered in Chrome', ORIGIN)
    expect(readyRefusal(r)).toBe('browser relay: the omp browser relay\'s native host is not registered in Chrome')
  })

  it('refuses when the script printed nothing, or the disk could not be read', () => {
    expect(readyRefusal(readyOf('', ORIGIN))).toBe('the check could not run')
    expect(readyRefusal(readyOf('disk ok ', ORIGIN))).toBe('disk space: free space unknown')
  })
})

describe('READY_SCRIPT', () => {
  it('reads node and npm inside the clone, where a per-directory version manager picks the pinned version', () => {
    const root = mkdtempSync(join(tmpdir(), 'ready-'))
    try {
      const clone = join(root, 'clone'), bin = join(root, 'bin')
      mkdirSync(clone); mkdirSync(bin)
      writeFileSync(join(clone, 'package.json'), '{}')
      writeFileSync(join(clone, '.nvmrc'), '22')
      // Stand-ins for mise/asdf/volta shims: the pinned version inside the clone, the global default elsewhere.
      // READY_SCRIPT runs here without PATH_SETUP: the check runs in a non-interactive sh -c, so nvm and fnm cd hooks never apply.
      for (const [name, inside, outside] of [['node', 'v22.23.0', 'v26.1.0'], ['npm', '10.9.0', '11.6.0']]) {
        writeFileSync(join(bin, name), `#!/bin/sh\ncase $PWD in "$CLONE"*) echo ${inside};; *) echo ${outside};; esac\n`)
        chmodSync(join(bin, name), 0o755)
      }
      const out = execFileSync('sh', ['-c', READY_SCRIPT, 'sh', clone, '', '', '0', '0', '0'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, CLONE: clone, GIT_CEILING_DIRECTORIES: root },
      })
      expect(out).toContain('node ok v22.23.0 want=22\n')
      expect(out).toContain('npm ok 10.9.0\n')
      expect(readyRefusal(readyOf(out, ''))).not.toContain('node:')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('READY_SCRIPT Gemini auto-update', () => {
  it('warns while Gemini updates itself, with the setting to change; quiet once the user turned it off', () => {
    const root = mkdtempSync(join(tmpdir(), 'ready-'))
    try {
      const bin = join(root, 'bin')
      mkdirSync(bin); mkdirSync(join(root, '.gemini'))
      writeFileSync(join(bin, 'gemini'), '#!/bin/sh\n'); chmodSync(join(bin, 'gemini'), 0o755)
      const run = () => execFileSync('sh', ['-c', READY_SCRIPT, 'sh', root, '', '', '0', '0', '0', 'gemini'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, GEMINI_API_KEY: 'x', GIT_CEILING_DIRECTORIES: root },
      }).split('\n').filter(l => l.startsWith('gemini-update '))
      expect(run()).toEqual(['gemini-update warn Gemini updates itself: set "general": { "enableAutoUpdate": false } in ~/.gemini/settings.json'])
      writeFileSync(join(root, '.gemini', 'settings.json'), '{ "general": { "enableAutoUpdate": false } }')
      expect(run()).toEqual([])
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, 30_000)
})

describe('READY_SCRIPT Qwen login', () => {
  it('warns with no sign-in found; ok once an auth type is chosen in its settings', () => {
    const root = mkdtempSync(join(tmpdir(), 'ready-'))
    try {
      const bin = join(root, 'bin')
      mkdirSync(bin); mkdirSync(join(root, '.qwen'))
      writeFileSync(join(bin, 'qwen'), '#!/bin/sh\n'); chmodSync(join(bin, 'qwen'), 0o755)
      const { OPENAI_API_KEY: _o, DASHSCOPE_API_KEY: _d, QWEN_HOME: _h, ...env } = process.env
      const run = () => execFileSync('sh', ['-c', READY_SCRIPT, 'sh', root, '', '', '0', '0', '0', 'qwen'], {
        cwd: root, encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env.PATH}`, HOME: root, GIT_CEILING_DIRECTORIES: root },
      }).split('\n').filter(l => l.startsWith('agent:qwen '))
      expect(run()).toEqual(['agent:qwen warn no Qwen sign-in found: run qwen once and choose how to sign in, or set OPENAI_API_KEY'])
      writeFileSync(join(root, '.qwen', 'settings.json'), '{ "security": { "auth": { "selectedType": "openai" } } }')
      expect(run()).toEqual(['agent:qwen ok '])
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, 30_000)
})

describe('READY_SCRIPT Copilot login', () => {
  it('warns with no sign-in found; ok once an account is signed in or a token is set', () => {
    const root = mkdtempSync(join(tmpdir(), 'ready-'))
    try {
      const bin = join(root, 'bin')
      mkdirSync(bin); mkdirSync(join(root, '.copilot'))
      writeFileSync(join(bin, 'copilot'), '#!/bin/sh\n'); chmodSync(join(bin, 'copilot'), 0o755)
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'gh'), 0o755) // no GitHub CLI token
      const { COPILOT_GITHUB_TOKEN: _c, GH_TOKEN: _g, GITHUB_TOKEN: _t, COPILOT_PROVIDER_BASE_URL: _p, COPILOT_HOME: _h, ...env } = process.env
      const run = (more: Record<string, string> = {}) => execFileSync('sh', ['-c', READY_SCRIPT, 'sh', root, '', '', '0', '0', '0', 'copilot'], {
        cwd: root, encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env.PATH}`, HOME: root, GIT_CEILING_DIRECTORIES: root, ...more },
      }).split('\n').filter(l => l.startsWith('agent:copilot '))
      expect(run()).toEqual(['agent:copilot warn no Copilot sign-in found: run copilot login, or set COPILOT_GITHUB_TOKEN'])
      expect(run({ GH_TOKEN: 'x' })).toEqual(['agent:copilot ok '])
      writeFileSync(join(root, '.copilot', 'config.json'), '{ "loggedInUsers": [{ "host": "https://github.com", "login": "someone" }] }')
      expect(run()).toEqual(['agent:copilot ok '])
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, 30_000)
})

describe('READY_SCRIPT browsers check', () => {
  // A visual task's check in a clone with these files, no Playwright anywhere (HOME and PATH bare but node).
  function browsers(files: Record<string, string>) {
    const root = mkdtempSync(join(tmpdir(), 'ready-'))
    try {
      const clone = join(root, 'clone')
      mkdirSync(clone)
      for (const [name, text] of Object.entries(files)) writeFileSync(join(clone, name), text)
      const out = execFileSync('sh', ['-c', READY_SCRIPT, 'sh', clone, '', '', '0', '1', '0'], {
        cwd: root, encoding: 'utf8', env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, GIT_CEILING_DIRECTORIES: root },
      })
      return out.split('\n').filter(l => l.startsWith('browsers '))
    } finally { rmSync(root, { recursive: true, force: true }) }
  }

  it('does not apply to a project without Playwright (a JVM screenshot tool, say)', () => {
    expect(browsers({ 'build.gradle.kts': '' })).toEqual([])
    expect(browsers({ 'package.json': '{ "scripts": { "playwright": "echo optional" }, "devDependencies": { "vitest": "4" } }' })).toEqual([])
  })

  it('names what to do when a Playwright project lacks it, never an npm log', () => {
    const why = 'browsers fail Playwright is not installed in the clone: run npm ci (or npx playwright install chromium)'
    expect(browsers({ 'package.json': '{ "devDependencies": { "@playwright/test": "1" } }' })).toEqual([why])
    expect(browsers({ 'playwright.config.ts': '' })).toEqual([why])
  })
})

describe('sameRepo', () => {
  it('matches https, ssh and scp-like forms of one repository', () => {
    for (const u of ['git@github.com:Owner/project', 'ssh://git@github.com/owner/project.git', 'https://user@github.com/owner/project/'])
      expect(sameRepo(u, ORIGIN)).toBe(true)
    expect(sameRepo('https://github.com/owner/other', ORIGIN)).toBe(false)
    expect(sameRepo('', '')).toBe(false)
  })
})

describe('ensureReady', () => {
  const template = { id: 't', prefs: { agent: 'claude', model: 'sonnet' }, taskTypes: { work: { steps: [{ id: 'work', holder: 'worker', ends: 'report' }] } } } as unknown as Template
  const project = { key: 'PRJ', name: 'Project', machine: '', path: '/work/project' } as Project
  const plain = { type: 'work' } as Task
  const relay = { type: 'work', prefs: { browser: 'relay' } } as Task

  // A machine whose relay is not registered: the script's relay argument decides what it prints.
  function setup() {
    const checks: string[] = []
    const call = async (_: string, p: { argv: string[] }) => {
      const isReady = p.argv[2]!.includes('relay=$6')
      if (isReady) checks.push(p.argv[9]!)
      const lines = isReady ? `clone ok ${ORIGIN}\n${p.argv[9] === '1' ? 'relay fail not registered' : ''}` : ORIGIN
      return { code: 0, stdout: Buffer.from(lines).toString('base64') }
    }
    const deps = { call, machines: () => [{ key: '', label: 'Home', local: true, status: 'online' }, { key: 'm', label: 'M', local: true, status: 'online' }] } as unknown as PmLaunchDeps
    return { deps, checks }
  }

  it('checks the relay for a relay task although a task without it passed on the machine a moment ago', async () => {
    const { deps, checks } = setup()
    await ensureReady(deps, project, template, plain, 'm', '/work/project')
    await expect(ensureReady(deps, project, template, relay, 'm', '/work/project')).rejects.toThrow('browser relay: not registered')
    expect(checks).toEqual(['0', '1'])
    expect(await readiness(deps, project, template, plain, 'm')).toBe('')
    expect(await readiness(deps, project, template, relay, 'm')).toBe('browser relay: not registered')
    expect(checks).toEqual(['0', '1'])
  })
})

describe('lastReadiness', () => {
  it('reads the newest check: a passing check after a failed one of another kind clears the refusal', async () => {
    const template = { id: 't', prefs: { agent: 'claude', model: 'sonnet' }, taskTypes: { work: { steps: [{ id: 'work', holder: 'worker', ends: 'report' }] } } } as unknown as Template
    const project = { key: 'LAST', name: 'Project', machine: '', path: '/work/project' } as Project
    let fail = true
    const call = async (_: string, p: { argv: string[] }) => {
      const lines = p.argv[2]!.includes('relay=$6') ? `clone ok ${ORIGIN}\n${fail ? 'disk ok 1048576' : ''}` : ORIGIN
      return { code: 0, stdout: Buffer.from(lines).toString('base64') }
    }
    const deps = { call, machines: () => [{ key: '', label: 'Home', local: true, status: 'online' }, { key: 'm', label: 'M', local: true, status: 'online' }] } as unknown as PmLaunchDeps
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    try {
      await expect(ensureReady(deps, project, template, { type: 'work' } as Task, 'm', '/work/project')).rejects.toThrow('disk space: 1.0 GB free, 5 GB needed')
      fail = false
      now.mockReturnValue(2_000)
      await ensureReady(deps, project, template, { type: 'work', prefs: { browser: 'relay' } } as Task, 'm', '/work/project')
      expect(lastReadiness('LAST', 'm')).toBe('')
    }
    finally { now.mockRestore() }
  })
})

describe('checkMachine', () => {
  it('runs the browsers check of a workflow with screenshots, and placement checks again after it', async () => {
    const template = { id: 't', prefs: { agent: 'claude', model: 'sonnet' }, taskTypes: { work: { steps: [{ id: 'work', holder: 'worker', ends: 'report', evidence: ['screenshots'] }] } } } as unknown as Template
    const project = { key: 'CHK', name: 'Project', machine: '', machines: ['m'], clones: { m: '/work/project' }, path: '/work/project' } as unknown as Project
    let browsers = 'browsers fail no Chromium'
    const visual: string[] = []
    const call = async (_: string, p: { argv: string[] }) => {
      const isReady = p.argv[2]!.includes('relay=$6')
      if (isReady) visual.push(p.argv[8]!)
      return { code: 0, stdout: Buffer.from(isReady ? `clone ok ${ORIGIN}\n${browsers}` : ORIGIN).toString('base64') }
    }
    const deps = { call, machines: () => [{ key: '', label: 'Home', local: true, status: 'online' }, { key: 'm', label: 'M', local: true, status: 'online' }], store: { project: async () => project, workflow: async () => template } } as unknown as PmLaunchDeps
    expect(await readiness(deps, project, template, { type: 'work' } as Task, 'm')).toBe('browsers: no Chromium')
    browsers = 'browsers ok Version 1.50.0'
    expect((await checkMachine(deps, 'CHK', 'm')).refused).toBeUndefined()
    expect(await readiness(deps, project, template, { type: 'work' } as Task, 'm')).toBe('')
    expect(visual).toEqual(['1', '1'])
  })
})

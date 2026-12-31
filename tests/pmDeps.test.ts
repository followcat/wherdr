import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILD_SCRIPT, CACHE_READY, LOCK_MARK, prepareWorktree } from '../server/utils/pmDeps'
import { exec } from '../server/utils/pmLaunch'
import { installLine, nextInstall } from '../shared/pm/sharedInstall'
import { validateTemplate, type Template, type WorktreeSetup } from '../shared/pm/workflow'

// The real scripts, on a clone and a git worktree of it, through a machine.exec run here.
let dir = '', repo = '', wt = ''
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-setup-'))
  repo = path.join(dir, 'repo'); wt = path.join(dir, 'wt')
  await fs.mkdir(path.join(repo, 'node_modules', 'left-pad'), { recursive: true })
  await fs.writeFile(path.join(repo, '.gitignore'), 'node_modules\n.env\n')
  await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":1}')
  await fs.writeFile(path.join(repo, 'tracked.json'), 'in git')
  git(repo, 'init', '-q'); git(repo, 'add', '.'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x')
  git(repo, 'worktree', 'add', '-q', wt)
  await fs.writeFile(path.join(repo, '.env'), 'KEY=1')
  await fs.writeFile(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'main')
  await fs.writeFile(path.join(repo, 'node_modules', '.package-lock.json'), '{}')
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

// Asynchronous, so that two setups can run at the same time. As herdr-core: more than 600 s
// is refused, and a call past its timeout is ended with all it started.
const deps = {
  call: (_m: string, p: Record<string, unknown>) => new Promise((resolve, reject) => {
    const [cmd, ...args] = p.argv as string[], secs = p.timeout as number
    if (!(secs > 0 && secs <= 600)) return reject(new Error(`timeout must be more than 0 and at most 600 s, not ${secs}`))
    const c = spawn(cmd!, args, { detached: true }), out: Buffer[] = [], err: Buffer[] = []
    let late = false
    const timer = setTimeout(() => { late = true; process.kill(-c.pid!, 'SIGKILL') }, secs * 1000)
    c.stdout.on('data', (d: Buffer) => out.push(d))
    c.stderr.on('data', (d: Buffer) => err.push(d))
    c.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out).toString('base64'), stderr: Buffer.concat(err).toString('base64'), timed_out: late }) })
  }),
} as never
const t = (worktree?: WorktreeSetup): Template => ({ id: 'x', taskTypes: { a: { steps: [{ id: 'w' }] } }, ...(worktree ? { worktree } : {}) })
const prepare = (w?: WorktreeSetup, cache?: string) => prepareWorktree(deps, undefined, repo, wt, t(w), cache)

describe('worktree setup', () => {
  it('copies ignored files from the clone, skips tracked and missing ones, and logs it', async () => {
    const r = await prepare({ copy: ['.env', 'tracked.json', 'config.local.json'] })
    expect(await fs.readFile(path.join(wt, '.env'), 'utf8')).toBe('KEY=1')
    expect(r.log).toBe('worktree setup: copied .env; not copied tracked.json (tracked by git), config.local.json (not in the clone); shared node_modules from the clone')
    expect(r.note).toMatch(/^Worktree setup done by wherdr: \.env copied from the clone; node_modules shared from the clone\. Do not reinstall/)
    // A second start: nothing new to log, the worker still told.
    expect((await prepare({ copy: ['.env'] })).log).toBe('')
  })

  it('never copies another git repository under the clone (a workspace member under its root\'s own) into the worktree', async () => {
    const nested = path.join(repo, 'services', 'api')
    await fs.mkdir(nested, { recursive: true })
    await fs.writeFile(path.join(nested, '.env'), 'API=1')
    git(nested, 'init', '-q')
    const r = await prepare({ share: ['services'], copy: ['services', 'services/api/.env', '.env'] })
    expect(r.log).toBe('worktree setup: copied .env; not copied services (another git repository), services/api/.env (another git repository); not shared services (another git repository)')
    await expect(fs.access(path.join(wt, 'services'))).rejects.toThrow()
  })

  it('shares a folder only while the lockfile matches the clone\'s, else runs the command once', async () => {
    const w = { command: 'mkdir node_modules && echo installed > node_modules/x', lockfile: 'package-lock.json' }
    expect((await prepare(w)).log).toBe('worktree setup: shared node_modules from the clone')
    // The copy is the worktree's own: writing into it leaves the clone's alone.
    await fs.writeFile(path.join(wt, 'node_modules', 'left-pad', 'index.js'), 'patched')
    expect(await fs.readFile(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('main')

    await fs.rm(path.join(wt, 'node_modules'), { recursive: true })
    await fs.writeFile(path.join(wt, 'package-lock.json'), '{"v":2}') // the task changed it
    const r = await prepare(w)
    expect(r.log).toMatch(/^worktree setup: not shared node_modules \(package-lock\.json differs from the clone's\); ran mkdir node_modules .* \(\d+ s\)$/)
    expect(r.note).toContain('`mkdir node_modules && echo installed > node_modules/x` ran')
    expect(r.failed).toBeUndefined()
    expect(await fs.readFile(path.join(wt, 'node_modules', 'x'), 'utf8')).toBe('installed\n')
    // Recorded: the lockfile this install is for, read back where it is a clone's.
    expect(await fs.readFile(path.join(wt, 'node_modules', LOCK_MARK), 'utf8')).toBe(`${createHash('sha256').update('{"v":2}').digest('hex')}\n`)
    expect((await prepare(w)).log).toBe('') // kept, not run again
  })

  it('a clone on another branch: the shared install is off with its branch and lag, the worker told why; a later share clears it', async () => {
    git(repo, 'checkout', '-qb', 'preview')
    await fs.writeFile(path.join(wt, 'package-lock.json'), '{"v":2}') // the base moved on
    git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'deps')
    const off = await prepare()
    expect(off.install).toEqual({ why: 'differs', branch: 'preview', behind: 1 })
    expect(off.note).toContain('The project\'s clone is on `preview`, 1 commits behind this worktree\'s start. This comes from the clone\'s install being out of date, not from your work')
    // A setup command ran instead: the worker still told why.
    const ran = await prepare({ command: 'mkdir node_modules' })
    expect(ran.note).toContain('`mkdir node_modules` ran')
    expect(ran.note).toContain('Not shared from the clone: node_modules (package-lock.json differs from the clone\'s). The project\'s clone is on `preview`, 1 commits behind')
    await fs.rm(path.join(wt, 'node_modules'), { recursive: true })
    const s = nextInstall(nextInstall(undefined, off.install!, 'main', 1), off.install!, 'main', 2)
    expect(s).toEqual({ ok: false, at: 2, why: 'differs', branch: 'preview', behind: 1, base: 'main', fallbacks: 2 })
    expect(installLine(s, 'mac')).toBe('Shared install out of date on mac: clone on preview, 1 behind main, its package-lock.json differs from the base\'s (last 2 setups). New tasks install their own.')

    await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":2}') // the clone updated and reinstalled
    await fs.writeFile(path.join(repo, 'node_modules', '.package-lock.json'), '{"v":2}')
    const ok = await prepare()
    expect(ok.install).toEqual({})
    expect(installLine(nextInstall(s, ok.install!, 'main', 3), 'mac')).toBeUndefined()
    // No folder to share: nothing said of the install.
    expect((await prepare({ share: [] })).install).toBeUndefined()
  })

  it('shares from the install cache for the worktree\'s lockfile before the clone, leaving the clone alone, and keeps the last 3 entries', async () => {
    git(repo, 'checkout', '-qb', 'preview')
    await fs.writeFile(path.join(wt, 'package-lock.json'), '{"v":2}') // the base moved on
    const cache = path.join(dir, 'deps', 'P')
    const entry = async (lock: string, at: number) => {
      const e = path.join(cache, createHash('sha256').update(lock).digest('hex'))
      await fs.mkdir(path.join(e, 'node_modules', 'left-pad'), { recursive: true })
      await fs.writeFile(path.join(e, 'package-lock.json'), lock)
      await fs.writeFile(path.join(e, 'node_modules', 'left-pad', 'index.js'), `cache ${lock}`)
      await fs.writeFile(path.join(e, CACHE_READY), '')
      await fs.utimes(path.join(e, CACHE_READY), at, at)
      return e
    }
    const used = await entry('{"v":2}', 1000)
    const old = await Promise.all([2000, 3000, 4000].map((at, i) => entry(`{"old":${i}}`, at)))
    const before = { status: git(repo, 'status', '--porcelain').toString(), head: git(repo, 'rev-parse', 'HEAD').toString(), at: (await fs.stat(path.join(repo, 'node_modules', 'left-pad', 'index.js'))).mtimeMs }

    const r = await prepare(undefined, cache)
    expect(r.log).toBe('worktree setup: shared node_modules from the install cache')
    expect(r.note).toMatch(/^Worktree setup done by wherdr: node_modules shared from the install cache\./)
    expect(r.install).toEqual({})
    expect(await fs.readFile(path.join(wt, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('cache {"v":2}')
    // The clone untouched: same branch, status and files.
    expect({ status: git(repo, 'status', '--porcelain').toString(), head: git(repo, 'rev-parse', 'HEAD').toString(), at: (await fs.stat(path.join(repo, 'node_modules', 'left-pad', 'index.js'))).mtimeMs }).toEqual(before)
    // The entry just used counts as the newest: the oldest other one goes.
    expect((await fs.readdir(cache)).sort()).toEqual([used, ...old.slice(1)].map(e => path.basename(e)).sort())
    // A cache copy that fails falls back to a matching clone.
    await fs.rm(path.join(wt, 'node_modules'), { recursive: true })
    await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":2}')
    await fs.chmod(path.join(used, 'node_modules', 'left-pad', 'index.js'), 0)
    expect((await prepare(undefined, cache)).log).toBe('worktree setup: shared node_modules from the clone')
  })

  it('builds the cache entry for the base\'s lockfile once for tasks started together, from its manifests alone; a failing build leaves none', async () => {
    const base = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').toString().trim()
    git(repo, 'checkout', '-qb', 'preview')
    await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":0}') // the clone's own, never touched
    const wt2 = path.join(dir, 'wt2')
    git(repo, 'worktree', 'add', '-q', wt2)
    const cache = path.join(dir, 'deps', 'P'), runs = path.join(dir, 'runs')
    // Fails without the sources (tracked.json is not a manifest): only in the cache.
    const w = (cmd: string) => ({ command: `echo "$PWD" >> ${runs}; ${cmd}` })
    const ok = w('[ -f tracked.json ] && exit 5; sleep 3; mkdir -p node_modules/left-pad && echo built > node_modules/left-pad/index.js')
    // The default time limit; the other task asks for the lock more than once.
    const both = await Promise.all([wt, wt2].map(d => prepareWorktree(deps, undefined, repo, d, t(ok), cache, base)))
    expect((await fs.readFile(runs, 'utf8')).trim().split('\n')).toHaveLength(1) // one install, in the cache
    expect(both.map(r => r.install)).toEqual([{}, {}])
    const built = / ?; built the install cache with .* \(\d+ s\)$/
    expect(both.filter(r => built.test(r.log))).toHaveLength(1)
    expect(both.map(r => r.log.replace(built, ''))).toEqual(Array(2).fill('worktree setup: shared node_modules from the install cache'))
    for (const d of [wt, wt2]) expect(await fs.readFile(path.join(d, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('built\n')
    expect(await fs.readFile(path.join(repo, 'package-lock.json'), 'utf8')).toBe('{"v":0}')

    // A new lockfile on the base whose install fails there: no entry, the worktree's own command instead.
    for (const d of [wt, wt2]) await fs.rm(path.join(d, 'node_modules'), { recursive: true })
    await fs.rm(runs)
    await fs.writeFile(path.join(wt, 'package-lock.json'), '{"v":3}')
    git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'deps')
    const r = await prepareWorktree(deps, undefined, repo, wt, t(w('[ -f tracked.json ] || exit 4; mkdir node_modules')), cache, 'wt')
    expect(r.log).toMatch(/^worktree setup: install cache not built \(exit code 4\); not shared node_modules \(package-lock\.json differs from the clone's\); ran .* \(\d+ s\)$/)
    expect(r.failed).toBeUndefined()
    const h = createHash('sha256').update('{"v":3}').digest('hex')
    expect((await fs.readdir(cache)).filter(f => f.startsWith(h))).toEqual([`${h}.failed`])
    // Skipped for a day, and why.
    await fs.rm(path.join(wt, 'node_modules'), { recursive: true })
    await fs.rm(path.join(git(wt, 'rev-parse', '--absolute-git-dir').toString().trim(), 'wherdr-setup'))
    expect((await prepareWorktree(deps, undefined, repo, wt, t({ command: 'mkdir node_modules' }), cache, 'wt')).log)
      .toContain('install cache not built (its install for this lockfile failed less than a day ago)')
  }, 30000)

  it('a refused call says why in the log; exec itself refuses a time limit above herdr-core\'s maximum', async () => {
    await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":0}')
    const base = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').toString().trim(), refused = { call: async () => { throw new Error('machine is busy') } } as never
    const only = (script: string) => ({ call: (m: string, p: { argv: string[] }) => (p.argv[2] === script ? refused as { call: () => unknown } : deps as { call: (...a: unknown[]) => unknown }).call(m, p) }) as never
    const cache = path.join(dir, 'deps', 'P')
    const r = await prepareWorktree(only(BUILD_SCRIPT), undefined, repo, wt, t({ command: 'mkdir node_modules' }), cache, base)
    expect(r.log).toMatch(/^worktree setup: install cache not built \(machine is busy\); .*; ran mkdir node_modules \(\d+ s\)$/)
    expect(await fs.readdir(cache)).toEqual([]) // no lock, and no mark: the next task tries again
    expect((await prepareWorktree(refused, undefined, repo, wt, t(), cache, base)).log).toBe('worktree setup: files and folders not prepared (machine is busy)')
    await expect(exec(deps, undefined, 'true', [], undefined, 601)).rejects.toThrow('at most 600 s, not 601')
  })

  it('a cache install past the time limit is ended with what it started, leaves no entry, and the task falls back', async () => {
    const base = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').toString().trim()
    await fs.writeFile(path.join(repo, 'package-lock.json'), '{"v":0}')
    const cache = path.join(dir, 'deps', 'P'), at = Date.now(), late = path.join(dir, 'late')
    // In the cache only (no tracked.json there): a child that would write after the limit.
    const cmd = `[ -f tracked.json ] || { (sleep 3; touch ${late}) & wait; }; mkdir node_modules`
    const r = await prepareWorktree(deps, undefined, repo, wt, t({ command: cmd, timeout: '1s' }), cache, base)
    expect(Date.now() - at).toBeLessThan(10000)
    expect(r.log).toMatch(/^worktree setup: install cache not built \(past its 1s limit\); not shared .*; ran .*\(\d+ s\)$/)
    expect(await fs.readdir(cache)).toEqual([`${createHash('sha256').update('{"v":1}').digest('hex')}.failed`])
    await new Promise(resolve => setTimeout(resolve, 4000))
    await expect(fs.access(late)).rejects.toThrow() // the child was ended too
  }, 20000)

  it('a clone pulled but not reinstalled is stale even in the same second; a recorded hash of its lockfile shares it', async () => {
    const pad = (v: string) => ({ 'node_modules/left-pad': { version: v, resolved: `https://r.example/left-pad-${v}.tgz`, integrity: `sha512-${v}` } })
    const lock = (v: string) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...pad(v), 'node_modules/@x/other-os': { version: '1.0.0', optional: true } } })
    const hidden = path.join(repo, 'node_modules', '.package-lock.json')
    const both = (text: string) => Promise.all([repo, wt].map(d => fs.writeFile(path.join(d, 'package-lock.json'), text)))
    await both(lock('1.0.0'))
    await fs.writeFile(hidden, JSON.stringify({ lockfileVersion: 3, packages: pad('1.0.0') })) // another platform's optional one left out
    expect((await prepare()).install).toEqual({})
    await fs.rm(path.join(wt, 'node_modules'), { recursive: true })

    await both(lock('1.1.0')) // pulled in the second of the install, npm ci not run again
    const now = new Date(Math.floor(Date.now() / 1000) * 1000)
    await Promise.all([hidden, path.join(repo, 'package-lock.json')].map(f => fs.utimes(f, now, now)))
    const stale = await prepare()
    expect(stale.install).toEqual({ why: 'stale' })
    await expect(fs.access(path.join(wt, 'node_modules'))).rejects.toThrow()

    const sha = createHash('sha256').update(lock('1.1.0')).digest('hex')
    await fs.writeFile(path.join(repo, 'node_modules', LOCK_MARK), `${sha}\n`)
    expect((await prepare()).install).toEqual({})
  })

  it('a failing command: why, with its last output, and it runs again at the next start', async () => {
    const w = { share: [], command: 'echo resolving; echo "npm ERR! boom" >&2; exit 3' }
    const r = await prepare(w)
    expect(r.failed).toBe('The worktree setup command failed: `echo resolving; echo "npm ERR! boom" >&2; exit 3` exited with code 3. Last output:\nresolving\nnpm ERR! boom')
    expect(r.log).toBe(`worktree setup: ran ${w.command} (exit code 3)`)
    expect((await prepare(w)).failed).toBeDefined()
    expect((await prepare({ share: [], command: 'true' })).log).toMatch(/ran true/)
    expect((await prepare({ share: [], command: 'true' })).log).toBe('') // succeeded once: not again
  })

  it('no block in a project without package-lock.json: nothing said', async () => {
    await fs.rm(path.join(wt, 'package-lock.json'))
    expect(await prepare()).toEqual({ log: '', note: undefined })
  })

  it('checks the block in the workflow', () => {
    expect(validateTemplate(t({ copy: ['../x', '*.env', '/etc/passwd'], share: ['node_modules'], timeout: '2h', extra: 1 } as never)).map(e => e.path))
      .toEqual(['worktree.extra', 'worktree.copy', 'worktree.timeout'])
    expect(validateTemplate(t({ copy: ['.env', 'config/local.json'], lockfile: 'pnpm-lock.yaml', command: 'pnpm i', timeout: '5m' }))).toEqual([])
  })
})

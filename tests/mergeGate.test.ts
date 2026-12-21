import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CLAUDE_GATED, GATE_SCRIPT, gateArgs, gateEnv, prePush } from '../shared/pm/mergeGate'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-')) })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('a webhook task\'s worker cannot push to a protected branch; its own branch and the repository\'s hooks still work', async () => {
  const remote = path.join(dir, 'remote.git'), repo = path.join(dir, 'repo'), gate = path.join(dir, 'task', 'git-hooks')
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, env: { ...env, ...gateEnv(gate) }, encoding: 'utf8' })
  execFileSync('git', ['init', '-q', '--bare', remote])
  execFileSync('git', ['init', '-q', '-b', 'task/x', repo])
  // The repository's own pre-commit hook, which must still run.
  await fs.writeFile(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\ntouch "$(git rev-parse --git-dir)/own-hook-ran"\n', { mode: 0o755 })
  execFileSync('sh', ['-c', GATE_SCRIPT, 'sh', ...gateArgs(gate)], { input: prePush(['main', 'release/1', 'release+stable', "o'neil", '$(touch pwned)']) })
  expect(git('commit', '-q', '--allow-empty', '-m', 'x').status).toBe(0)
  await expect(fs.stat(path.join(repo, '.git/own-hook-ran'))).resolves.toBeTruthy()
  git('remote', 'add', 'origin', remote)
  for (const target of ['HEAD:main', 'HEAD:release/1', 'HEAD:release+stable', "HEAD:o'neil"]) {
    const r = git('push', 'origin', target)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('pushing to the protected branch')
  }
  expect(git('push', 'origin', 'HEAD:task/x').status).toBe(0)
  await expect(fs.stat(path.join(repo, 'pwned'))).rejects.toThrow()
  expect(execFileSync('git', ['--git-dir', remote, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).trim()).toBe('task/x')
  // Claude is denied gh pr merge, its SessionStart hook kept.
  expect(JSON.parse(CLAUDE_GATED)).toMatchObject({ hooks: { SessionStart: expect.any(Array) }, permissions: { deny: expect.arrayContaining(['Bash(gh pr merge:*)']) } })
})

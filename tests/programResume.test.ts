import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { CLAUDE_HOOK, idArg, ID, resumeArgv, reporter, withResume } from '../shared/pm/programResume'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const ID1 = '11111111-2222-4333-8444-555555555555', ID2 = '66666666-7777-4888-8999-000000000000'
// A fake hc on PATH: it records each keep.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osc7577-'))
fs.writeFileSync(path.join(dir, 'hc'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/kept"\n', { mode: 0o755 })
const kept = () => (fs.existsSync(path.join(dir, 'kept')) ? fs.readFileSync(path.join(dir, 'kept'), 'utf8') : '')
const session = path.join(dir, 'session')
beforeEach(() => { fs.rmSync(path.join(dir, 'kept'), { force: true }); fs.rmSync(session, { force: true }) })
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const token = 'a'.repeat(64)
const runLine = (line: string, env: Record<string, string> = { OSC7577_TOKEN: token }) =>
  execFileSync('sh', ['-c', line], { env: { PATH: `${dir}:${process.env.PATH}`, HC_TERMINAL_ID: 't7', WHERDR_SESSION_FILE: session, D: dir, ...env }, encoding: 'latin1' })

// Each frame checked as herdr-core reads it; its fields.
function frames(out: string) {
  return out.split('\x07').filter(Boolean).map((f) => {
    const m = /^\x1b\]7577;(.*):mac=([0-9a-f]{64})$/.exec(f)
    expect(m).not.toBeNull()
    const [, body, mac] = m!
    expect(mac).toBe(sha(`${body}:${token}`))
    // Only the characters herdr-core accepts in a value.
    expect(body).toMatch(/^[a-z]+=[A-Za-z0-9_.,+/=-]+(:[a-z]+=[A-Za-z0-9_.,+/=-]+)*$/)
    const fields = Object.fromEntries(body!.split(':').map(p => p.split(/=(.*)/s).slice(0, 2)))
    expect(Object.keys(fields)).toEqual(['pid', 'time', 'argv', 'cwd'])
    expect(fields.pid).toMatch(/^[1-9]\d*$/)
    expect(Math.abs(Number(fields.time) - Date.now() / 1000)).toBeLessThanOrEqual(60)
    return { argv: fields.argv!.split(',').map(w => Buffer.from(w, 'base64').toString()), cwd: Buffer.from(fields.cwd!, 'base64').toString() }
  })
}

describe('OSC 7577 resume report', () => {
  it('pins the protocol\'s mac: SHA-256 of the body, a colon, then the token (herdr-core\'s published report)', () => {
    expect(sha('pid=74877:time=1795543200:clear=1:dummy-token-replace-me')).toBe('c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93')
  })

  it('Claude: reports its conversation, again when it changes (/clear), once per id, and keeps its terminal once', () => {
    const out = runLine(`${reporter('claude', '/home/u/wt é', 0.1)}; printf %s ${ID1} > "$WHERDR_SESSION_FILE"; sleep 0.4; printf %s ${ID2} > "$WHERDR_SESSION_FILE"; sleep 0.4`)
    expect(frames(out)).toEqual([{ argv: resumeArgv(ID1), cwd: '/home/u/wt é' }, { argv: resumeArgv(ID2), cwd: '/home/u/wt é' }])
    expect(kept()).toBe('keep t7\n')
  })

  it('a fresh Codex: reported once it opens its conversation\'s rollout file', () => {
    const out = runLine(`${reporter('codex', '/w', 0.1)}; sleep 0.3; exec 3>"$D/rollout-2026-11-30T10-00-00-${ID2}.jsonl"; sleep 0.4`)
    expect(frames(out)).toEqual([{ argv: resumeArgv(ID2), cwd: '/w' }])
  })

  it('a Codex whose launcher spawned the native agent: the rollout file a descendant holds is found', () => {
    const out = runLine(`${reporter('codex', '/w', 0.1)}; ( ( exec 3>"$D/rollout-2026-11-30T10-00-00-${ID1}.jsonl"; sleep 0.6 ); true ); true`)
    expect(frames(out)).toEqual([{ argv: resumeArgv(ID1), cwd: '/w' }])
  })

  it('reports nothing and keeps nothing without the token (a core that does not resume)', () => {
    expect(runLine(`${reporter('claude', '/w', 0.1)}; printf %s ${ID1} > "$WHERDR_SESSION_FILE"; sleep 0.3`, {})).toBe('')
    expect(kept()).toBe('')
    expect(reporter('claude', 'relative')).toBeUndefined()
    expect(reporter('claude', '/w\nx')).toBeUndefined()
  })

  it('starts now with one line; the resume line, in the environment, takes the reported id as "$1"', () => {
    const k = withResume({ program: 'claude', setup: 'setup', start: 'exec claude', resume: idArg(`exec claude '--resume' '${ID}'`), cwd: '/w', sessionFile: '/w/s', id: ID1 })!
    expect(k.line).toBe(`setup; printf %s '${ID1}' > "$WHERDR_SESSION_FILE"; ${reporter('claude', '/w')}; exec claude`)
    expect(k.env).toEqual({ WHERDR_RESUME: `setup; printf %s "$1" > "$WHERDR_SESSION_FILE"; ${reporter('claude', '/w')}; exec claude '--resume' "$1"`, WHERDR_SESSION_FILE: '/w/s' })
    const [sh, ...args] = resumeArgv(ID2)
    expect(execFileSync(sh!, args, { env: { WHERDR_RESUME: 'echo "$1"' }, encoding: 'utf8' })).toBe(`${ID2}\n`)
  })

  it('Claude\'s hook writes down the conversation it is told', () => {
    const { command } = JSON.parse(CLAUDE_HOOK).hooks.SessionStart[0].hooks[0]
    execFileSync('sh', ['-c', command], { env: { WHERDR_SESSION_FILE: session, PATH: process.env.PATH }, input: `{"session_id":"${ID2}","source":"clear"}` })
    expect(fs.readFileSync(session, 'utf8')).toBe(ID2)
  })
})

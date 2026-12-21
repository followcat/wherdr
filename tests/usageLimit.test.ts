import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkLimit, claudeReset, parseUsageLimit, screenLimit } from '../shared/usageLimit'
import { codexError } from '../shared/codexError'
import { createCoreScreens } from '../server/utils/coreScreen'
import type { Pane, Quotas } from '../shared/types'
import { parseChoices } from '../server/utils/choices'
import { classifyScreen } from '../shared/interactiveScreen'
const fixture = (name: string) => readFileSync(new URL(`./fixtures/claude-limit-${name}.txt`, import.meta.url), 'utf8')

describe('Claude live quota wait', () => {
  for (const name of ['weekly', 'session']) it(`recognizes the ${name} banner without terminal fallback`, () => {
    const text = fixture(name)
    expect(parseUsageLimit(text, 'claude')).toEqual({ resets: name === 'weekly' ? '11pm' : '3pm', automatic: true, credits: true, resetLink: name === 'weekly' })
    expect(classifyScreen({ text, agent: 'claude', status: 'blocked', choices: parseChoices(text, { strict: false }) })).toBe('native')
  })
  it('does not retain an old error after the live banner disappears', () => {
    const text = fixture('weekly').replace(/  ⚠ Usage limit reached[^]*$/, '  ? for shortcuts')
    expect(parseUsageLimit(text, 'claude')).toBeNull()
    expect(classifyScreen({ text, agent: 'claude' })).toBe('input')
  })
  it('does not invent automatic continuation or actions after cancellation', () => {
    const text = fixture('session').replace(/    Continuing automatically[^\n]+\n/, '')
    expect(parseUsageLimit(text, 'claude')).toEqual({ resets: '3pm', automatic: false, credits: false, resetLink: false })
  })
  it('does not reinterpret another agent or an approval as a quota wait', () => {
    expect(classifyScreen({ text: fixture('weekly'), agent: 'claude', status: 'unknown' })).toBe('unknown')
    expect(parseUsageLimit(fixture('weekly'), 'codex')).toBeNull()
    expect(parseUsageLimit(fixture('weekly'), 'omp')).toBeNull()
    expect(parseUsageLimit('⚠ Usage limit reached · limit resets 11pm', 'claude')).toBeNull()
  })
  it('does not steal a newer approval below a quoted quota screen', () => {
    const approval = readFileSync(new URL('./fixtures/claude-approve-bash.txt', import.meta.url), 'utf8')
    expect(parseUsageLimit(`${fixture('weekly')}\n${approval}`, 'claude')).toBeNull()
  })
})

describe('Pane usage limit (Pane.usageLimit)', () => {
  // Fixed instants; the Claude fixtures give the zone (UTC) in the scrollback line.
  const morning = Date.UTC(2026, 11, 21, 9, 0) // Mon Dec 21, 9:00 UTC
  const night = Date.UTC(2026, 11, 21, 23, 30)
  it('reads Claude\'s reset today, tomorrow and a weekly reset with a day, in the zone the screen names', () => {
    expect(screenLimit(fixture('session'), 'claude', morning)).toEqual({ program: 'claude', resetsAt: Date.UTC(2026, 11, 21, 15, 0), automatic: true, source: 'screen' })
    expect(screenLimit(fixture('weekly'), 'claude', night)?.resetsAt).toBe(Date.UTC(2026, 11, 22, 23, 0))
    const dated = fixture('weekly').replaceAll('11pm', 'Dec 24, 11pm')
    expect(screenLimit(dated, 'claude', morning)?.resetsAt).toBe(Date.UTC(2026, 11, 24, 23, 0))
    expect(claudeReset('Fri 3:30pm (UTC)', morning)).toBe(Date.UTC(2026, 11, 25, 15, 30))
    expect(claudeReset('3pm (Europe/Paris)', morning)).toBe(Date.UTC(2026, 11, 21, 14, 0))
    expect(claudeReset('soon', morning)).toBeNull()
  })
  it('reads Codex\'s reset from its current limit line, never from scrollback', () => {
    const text = readFileSync(new URL('./fixtures/codex-usage-limit.txt', import.meta.url), 'utf8')
    expect(screenLimit(text, 'codex', morning, codexError(text))).toEqual({ program: 'codex', resetsAt: new Date(2026, 10, 8, 14, 52).getTime(), automatic: false, source: 'screen' })
    const answered = text.replace('› Ask Codex', '• Done.\n\n› Ask Codex')
    expect(screenLimit(answered, 'codex', morning, codexError(answered))).toBeNull()
  })
  it('gives nothing for a limit only in Claude\'s scrollback', () => {
    expect(screenLimit(fixture('weekly').replace(/  ⚠ Usage limit reached[^]*$/, '  ? for shortcuts'), 'claude', morning)).toBeNull()
  })
  it('keeps the account reading\'s reset when it agrees within 1 h', () => {
    const limit = screenLimit(fixture('session'), 'claude', morning)!
    const near = Date.UTC(2026, 11, 21, 15, 12)
    const q = (resetsAt: number, used = 100) => ({ five: { used, resetsAt, minutes: 300 }, week: null, at: morning })
    expect(checkLimit(limit, [q(near)], morning)).toEqual({ ...limit, resetsAt: near, source: 'account' })
    expect(checkLimit(limit, [q(near + 3_600_000)], morning)).toEqual(limit)
    expect(checkLimit({ ...limit, resetsAt: null }, [q(near, 40), null], morning)).toEqual({ ...limit, resetsAt: null })
    expect(checkLimit({ ...limit, resetsAt: null }, [q(near)], morning).resetsAt).toBe(near)
  })
})

describe('Pane.usageLimit through createCoreScreens', () => {
  const morning = Date.UTC(2026, 11, 21, 9, 0)
  const at = (h: number, m: number) => Date.UTC(2026, 11, 21, h, m)
  const account = (key: string, resetsAt: number) => ({ key, machines: [{ key, label: key }], five: { used: 100, resetsAt, minutes: 300 }, week: null, at: morning })
  const quotas: Quotas = { claude: null, codex: null, claudeAccounts: [account('host-a', at(15, 20)), account('host-b', at(15, 0))] }
  it('reads the live footer with no core status, and checks only the pane machine\'s account', async () => {
    const text = fixture('session')
    const screens = createCoreScreens({ call: async () => ({ text }), viewed: () => true, now: () => morning, quotas: () => quotas })
    const p = { id: 'host-a~w1:p1', machine: 'host-a', agent: 'claude', status: 'unknown', coreAddress: 'host-a/t1' } as Pane
    await screens.enrich([p])
    expect(p.usageLimit).toEqual({ program: 'claude', resetsAt: at(15, 20), automatic: true, source: 'account' })
    const local = { id: 'w1:p2', agent: 'claude', status: 'idle', coreAddress: 't2' } as Pane
    await screens.enrich([local])
    expect(local.usageLimit).toEqual({ program: 'claude', resetsAt: at(15, 0), automatic: true, source: 'screen' })
  })
})

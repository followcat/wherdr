import type { Quota, Quotas } from './types'
// Claude Code 2.1.296: the live limit banner is below the input box.
// Never infer an active wait from an error left in conversation scrollback.
export interface UsageLimit {
  resets: string | null
  automatic: boolean
  credits: boolean
  resetLink: boolean
}

export function parseUsageLimit(text: string, agent?: string | null): UsageLimit | null {
  if (agent !== 'claude') return null
  // eslint-disable-next-line no-control-regex
  const lines = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\r/g, '').split('\n')
  const field = lines.findLastIndex((l, i) => /^\s*❯(?:\s|$)/.test(l) && /^\s*─{3,}/.test(lines[i - 1] || ''))
  if (field < 0) return null
  const rule = lines.findIndex((l, i) => i > field && /^\s*─{3,}/.test(l))
  if (rule < 0) return null
  const tail = lines.slice(rule + 1)
  // A quoted old quota screen above a newer approval/menu is scrollback.
  if (tail.length > 10 || tail.some(l => /[╭┌]─|\benter to (?:select|confirm)\b|^\s*[❯›]\s*\d+\./i.test(l))) return null
  const footer = tail.join('\n')
  const limit = footer.match(/^\s*(?:⚠\s*)?Usage limit reached(?:\s*·\s*limit resets ([^\n]+))?\s*$/m)
  if (!limit) return null
  const resume = footer.match(/^\s*Continuing automatically (.+?)\s*·\s*esc to cancel\b/im)
  return {
    resets: limit[1]?.trim() || resume?.[1]?.trim() || null,
    automatic: Boolean(resume),
    credits: /\/usage-credits to continue now\b/.test(footer),
    resetLink: /Use your limit reset to reset it now: clau\.de\/reset\b/.test(lines.slice(Math.max(0, field - 16), field).join('\n')),
  }
}

// A pane's live usage limit (Pane.usageLimit), read from its screen.
// `resetsAt`: absolute ms, null when the screen gives no readable time.
// `automatic`: Claude continues by itself at that time ("Continuing
// automatically at 3pm · esc to cancel"): wherdr must never add a second resume.
// `source`: 'account' when the account reading (server/utils/quotas.ts) has a
// reset within 1 h of the screen's (or the screen gives none): its exact time is kept.
export interface PaneLimit {
  program: 'claude' | 'codex'
  resetsAt: number | null
  automatic: boolean
  source: 'screen' | 'account'
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const HOUR = 3_600_000

// Wall clock of an IANA zone (or the machine's own without one).
interface Clock { date: (ms: number) => { y: number, mo: number, d: number, wd: number }, at: (y: number, mo: number, d: number, h: number, mi: number) => number }
const LOCAL: Clock = {
  date: (ms) => { const t = new Date(ms); return { y: t.getFullYear(), mo: t.getMonth(), d: t.getDate(), wd: t.getDay() } },
  at: (y, mo, d, h, mi) => new Date(y, mo, d, h, mi).getTime(),
}
function clock(zone?: string | null): Clock {
  if (!zone) return LOCAL
  let f: Intl.DateTimeFormat
  try {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' })
  } catch { return LOCAL }
  const parts = (ms: number) => Object.fromEntries(f.formatToParts(ms).map(p => [p.type, p.value]))
  const offset = (ms: number) => {
    const p = parts(ms)
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!) - Math.floor(ms / 60000) * 60000
  }
  return {
    date: (ms) => { const p = parts(ms); return { y: +p.year!, mo: +p.month! - 1, d: +p.day!, wd: DAYS.indexOf(p.weekday!.slice(0, 3).toLowerCase()) } },
    at: (y, mo, d, h, mi) => { const g = Date.UTC(y, mo, d, h, mi); return g - offset(g - offset(g)) },
  }
}

// Claude's reset text: "3pm", "3:30pm", "Mon 11pm", "Dec 24, 11pm", "Dec 24 at 11pm",
// optionally followed by "(UTC)" or another zone. Without a date: the next such time
// after `at`. `zone` applies when the text names none (the scrollback line does).
export function claudeReset(text: string, at: number, zone?: string | null): number | null {
  const m = /^(?:([A-Za-z]{3})[a-z]*\.?,?\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b(?:\s*\(([^)]+)\))?/i.exec(text.trim())
  if (!m) return null
  const c = clock(m[6] || zone)
  const h = Number(m[3]) % 12 + (/p/i.test(m[5]!) ? 12 : 0)
  const mi = Number(m[4] || 0)
  const word = m[1]?.toLowerCase()
  const now = c.date(at)
  if (word && m[2]) {
    const mo = MONTHS.indexOf(word)
    if (mo < 0) return null
    const t = c.at(now.y, mo, Number(m[2]), h, mi)
    return t > at ? t : c.at(now.y + 1, mo, Number(m[2]), h, mi)
  }
  if (m[2]) return null
  const wd = word ? DAYS.indexOf(word) : now.wd
  if (wd < 0) return null
  // A weekday is that day this week or next; a bare time is today or tomorrow.
  for (let n = (wd - now.wd + 7) % 7; ; n += word ? 7 : 1) {
    const t = c.at(now.y, now.mo, now.d + n, h, mi)
    if (t > at) return t
  }
}

// Reset time written in Codex's "usage limit" message: "try again at 6:37 AM"
// (today or tomorrow) or "try again at Nov 8th, 2026 2:52 PM". Local time of
// the machine running wherdr, which is the one Codex formatted it for in the
// usual case. null if the text carries no readable time.
export function codexLimitReset(message: string, at: number): number | null {
  const m = /try again at\s+(?:([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4})\s+)?)?(\d{1,2}):(\d{2})\s*([AaPp][Mm])/.exec(message)
  if (!m) return null
  let h = Number(m[4]) % 12
  if (/p/i.test(m[6]!)) h += 12
  const base = new Date(at || Date.now())
  if (m[1]) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
    if (mon < 0) return null
    const d = new Date(m[3] ? Number(m[3]) : base.getFullYear(), mon, Number(m[2]), h, Number(m[5]))
    if (!m[3] && d.getTime() <= base.getTime()) d.setFullYear(d.getFullYear() + 1)
    return d.getTime()
  }
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, Number(m[5]))
  if (d.getTime() <= base.getTime()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

// The live limit of a screen read at `at`. Claude: its footer below the input
// box (parseUsageLimit), with the zone the scrollback line gives the same time
// ("resets 3pm (UTC)"). Codex: its current "■ You've hit your usage limit" line
// (`codexErr`, from shared/codexError.ts). A limit only in the scrollback gives null.
export function screenLimit(text: string, agent: string | null | undefined, at: number, codexErr?: string | null): PaneLimit | null {
  if (agent === 'codex') {
    if (!codexErr || !/usage limit/i.test(codexErr)) return null
    return { program: 'codex', resetsAt: codexLimitReset(codexErr, at), automatic: false, source: 'screen' }
  }
  const u = parseUsageLimit(text, agent)
  if (!u) return null
  let zone: string | null = null
  if (u.resets) {
    const said = u.resets.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    zone = [...text.matchAll(new RegExp(`resets ${said} \\(([^)]+)\\)`, 'g'))].pop()?.[1] ?? null
  }
  return { program: 'claude', resetsAt: u.resets ? claudeReset(u.resets, at, zone) : null, automatic: u.automatic, source: 'screen' }
}

// Cross-check with the account readings of that program: a reset within 1 h of
// the screen's replaces it (exact minutes and zone); with no time on screen,
// the latest reset of a reading at the limit (limited, or a window at 100 %).
export function checkLimit(limit: PaneLimit, readings: (Quota | null | undefined)[], now: number): PaneLimit {
  const qs = readings.filter((q): q is Quota => Boolean(q))
  if (limit.resetsAt !== null) {
    const near = qs.flatMap(q => [q.limited?.resetsAt, q.five?.resetsAt, q.week?.resetsAt])
      .filter((t): t is number => typeof t === 'number' && Math.abs(t - limit.resetsAt!) <= HOUR)
      .sort((a, b) => Math.abs(a - limit.resetsAt!) - Math.abs(b - limit.resetsAt!))[0]
    return near === undefined ? limit : { ...limit, resetsAt: near, source: 'account' }
  }
  const full = qs.flatMap(q => [q.limited?.resetsAt, ...[q.five, q.week].map(w => w && w.used >= 100 ? w.resetsAt : null)])
    .filter((t): t is number => typeof t === 'number' && t > now)
  return full.length ? { ...limit, resetsAt: Math.max(...full), source: 'account' } : limit
}

// The account readings of a machine (key '' = local) for one program: its own
// account when they differ (claudeAccounts / codexAccounts), else the shared
// one, unless the accounts table says that machine uses none (API billing).
export function machineReadings(q: Quotas | null | undefined, program: PaneLimit['program'], machine: string): Quota[] {
  if (!q) return []
  const list = program === 'claude' ? q.claudeAccounts : q.codexAccounts
  if (list) return list.filter(a => a.machines.some(m => m.key === machine))
  const known = q.accounts?.filter(a => a.program === program)
  if (known?.length && !known.some(a => a.machines.includes(machine))) return []
  const one = q[program]
  return one ? [one] : []
}

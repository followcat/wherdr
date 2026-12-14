// Antigravity (`agy usage --json`) account quotas: 5-hour and weekly windows
// per model group (Gemini Models, Claude and GPT models).
//
// `agy usage --json` takes ~3 s, so reads are cached with stale-while-revalidate
// (AGY_REFRESH_MS): only a cold start waits briefly (AGY_COLD_WAIT_MS), while
// steady-state /api/quotas calls return immediately and refresh in the background.
// Only machines whose home holds `.gemini/antigravity-cli` are queried, so hosts
// (and tests) without Antigravity never spawn the CLI.
import { spawn } from 'node:child_process'
import type { AgyQuotaGroup, QuotaWindow } from '../../shared/types'
import { agyCliDir } from './agyTranscripts'
import type { QuotaMachine } from './quotas'

export const AGY_REFRESH_MS = 5 * 60 * 1000
export const AGY_ERROR_RETRY_MS = 2 * 60 * 1000
export const AGY_MISSING_RETRY_MS = 10 * 60 * 1000
export const AGY_COLD_WAIT_MS = 4500
const AGY_CMD_TIMEOUT_MS = 15000
const AGY_MAX_STDOUT = 256 * 1024

interface RawAgyBucket {
  id?: unknown
  name?: unknown
  window?: unknown
  remaining_fraction?: unknown
  reset_time?: unknown
}

interface RawAgyGroup {
  name?: unknown
  buckets?: unknown
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

function agyWindow(bucket: RawAgyBucket, minutes: number, at: number): QuotaWindow | null {
  const frac = Number(bucket.remaining_fraction)
  if (!Number.isFinite(frac)) return null
  const remaining = clamp(frac, 0, 1)
  const used = clamp((1 - remaining) * 100, 0, 100)
  const rawReset = typeof bucket.reset_time === 'string' && bucket.reset_time ? Date.parse(bucket.reset_time) : NaN
  const resetsAt = Number.isFinite(rawReset) && rawReset <= at + (minutes + 10) * 60000 ? rawReset : null
  const fresh = !resetsAt && used === 0 ? true : undefined
  return { used, resetsAt, minutes, ...(fresh ? { fresh } : {}) }
}

function agyGroupIdentity(name: string, buckets: RawAgyBucket[], index: number): { id: string, label: string } {
  const ids = buckets.map(b => String(b.id || '').toLowerCase())
  if (/gemini/i.test(name) || ids.some(id => id.startsWith('gemini'))) {
    return { id: 'gemini', label: 'Gemini' }
  }
  if (/claude|gpt/i.test(name) || ids.some(id => id.startsWith('3p'))) {
    return { id: '3p', label: 'Cl/GPT' }
  }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `group-${index + 1}`
  const label = name.split(/\s+/)[0]?.slice(0, 6) || `G${index + 1}`
  return { id: slug, label }
}

export function parseAgyUsage(stdout: string, at: number): AgyQuotaGroup[] | null {
  const start = stdout.indexOf('{')
  if (start < 0) return null
  let parsed: unknown
  try { parsed = JSON.parse(stdout.slice(start)) }
  catch { return null }
  if (!parsed || typeof parsed !== 'object') return null
  const p = parsed as { status?: unknown, command?: { data?: { groups?: unknown } } }
  if (p.status !== undefined && p.status !== 'SUCCESS') return null
  const rawGroups = p.command?.data?.groups
  if (!Array.isArray(rawGroups)) return null

  const groups: AgyQuotaGroup[] = []
  const seen = new Set<string>()
  for (let i = 0; i < rawGroups.length; i++) {
    const g = rawGroups[i] as RawAgyGroup | null
    if (!g || typeof g !== 'object' || !Array.isArray(g.buckets)) continue
    const name = typeof g.name === 'string' && g.name.trim() ? g.name.trim() : `Group ${i + 1}`
    const buckets = g.buckets.filter((b): b is RawAgyBucket => Boolean(b && typeof b === 'object'))
    let five: QuotaWindow | null = null
    let week: QuotaWindow | null = null
    for (const b of buckets) {
      const w = String(b.window || '').toLowerCase()
      const id = String(b.id || '').toLowerCase()
      if (!five && (w === '5h' || /5h/.test(id))) five = agyWindow(b, 300, at)
      else if (!week && (w === 'weekly' || w === 'week' || /week/.test(id))) week = agyWindow(b, 10080, at)
    }
    if (!five && !week) continue
    const { id: baseId, label } = agyGroupIdentity(name, buckets, i)
    let id = baseId
    for (let n = 2; seen.has(id); n++) id = `${baseId}-${n}`
    seen.add(id)
    groups.push({ id, label, name, five, week, at })
  }
  return groups.length ? groups : null
}

export type AgyUsageRunResult =
  | { status: 'ok', groups: AgyQuotaGroup[] }
  | { status: 'missing' }
  | { status: 'error' }

function runLocalAgyUsage(home: string, timeoutMs = AGY_CMD_TIMEOUT_MS): Promise<{ code: number | null, stdout: string, missing: boolean }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home }
    if (env.HTTP_PROXY || env.HTTPS_PROXY || env.http_proxy || env.https_proxy) {
      env.NODE_USE_ENV_PROXY ||= '1'
    }
    const child = spawn('agy', ['usage', '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let outLen = 0
    let missing = false
    let settled = false
    const done = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), missing })
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      done(null)
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      if (outLen >= AGY_MAX_STDOUT) return
      const slice = outLen + chunk.length > AGY_MAX_STDOUT ? chunk.subarray(0, AGY_MAX_STDOUT - outLen) : chunk
      out.push(slice)
      outLen += slice.length
    })
    child.stderr.resume()
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') missing = true
      done(null)
    })
    child.on('close', code => done(code))
  })
}

async function hasAgyDir(m: QuotaMachine): Promise<boolean> {
  if (!m.home) return false
  const dir = agyCliDir(m.home, m.local)
  const st = await m.fs.stat(dir).catch(() => null)
  return Boolean(st?.isDir)
}

export async function runAgyUsage(machines: readonly QuotaMachine[], now: () => number = Date.now): Promise<AgyUsageRunResult> {
  const ordered = [...machines].sort((a, b) => Number(b.local) - Number(a.local))
  let triedAny = false
  let sawError = false
  for (const m of ordered) {
    if (!m.local && !m.exec) continue
    if (!(await hasAgyDir(m))) continue
    triedAny = true
    if (m.local) {
      const r = await runLocalAgyUsage(m.home)
      if (r.missing) continue
      if (r.code === 0) {
        const groups = parseAgyUsage(r.stdout, now())
        if (groups) return { status: 'ok', groups }
      }
      sawError = true
      continue
    }
    const r = await m.exec!(
      'if ! command -v agy >/dev/null 2>&1; then exit 127; fi; NODE_USE_ENV_PROXY=1 agy usage --json',
      [],
      { timeoutMs: AGY_CMD_TIMEOUT_MS, maxBytes: AGY_MAX_STDOUT },
    ).catch(() => null)
    if (!r || r.code === 127) continue
    if (r.code === 0) {
      const groups = parseAgyUsage(r.stdout.toString('utf8'), now())
      if (groups) return { status: 'ok', groups }
    }
    sawError = true
  }
  if (!triedAny) return { status: 'missing' }
  return sawError ? { status: 'error' } : { status: 'missing' }
}

export interface AgyQuotaReaderOptions {
  run?: (machines: readonly QuotaMachine[]) => Promise<AgyUsageRunResult>
  now?: () => number
  onUpdate?: () => void
  refreshMs?: number
  errorRetryMs?: number
  missingRetryMs?: number
  coldWaitMs?: number
}

export function createAgyQuotaReader(opts: AgyQuotaReaderOptions = {}) {
  const now = opts.now ?? Date.now
  const run = opts.run ?? ((ms: readonly QuotaMachine[]) => runAgyUsage(ms, now))
  const refreshMs = opts.refreshMs ?? AGY_REFRESH_MS
  const errorRetryMs = opts.errorRetryMs ?? AGY_ERROR_RETRY_MS
  const missingRetryMs = opts.missingRetryMs ?? AGY_MISSING_RETRY_MS
  const coldWaitMs = opts.coldWaitMs ?? AGY_COLD_WAIT_MS

  let cached: { at: number, groups: AgyQuotaGroup[] } | null = null
  let nextAllowedAt = 0
  let inflight: Promise<void> | null = null
  let generation = 0

  function trigger(machines: readonly QuotaMachine[]) {
    if (inflight) return inflight
    const gen = generation
    const task = run(machines)
      .then((res) => {
        if (gen !== generation) return
        const t = now()
        if (res.status === 'ok') {
          cached = { at: t, groups: res.groups }
          nextAllowedAt = t + refreshMs
          opts.onUpdate?.()
        } else if (res.status === 'missing') {
          nextAllowedAt = t + missingRetryMs
        } else {
          nextAllowedAt = t + errorRetryMs
        }
      })
      .catch(() => {
        if (gen !== generation) return
        nextAllowedAt = now() + errorRetryMs
      })
      .finally(() => {
        if (inflight === task) inflight = null
      })
    inflight = task
    return task
  }

  return {
    async read(machines: readonly QuotaMachine[], force = false): Promise<AgyQuotaGroup[] | null> {
      const t = now()
      if (!force && cached && t - cached.at < refreshMs) return cached.groups
      const shouldStart = force || t >= nextAllowedAt
      if (shouldStart) {
        const task = trigger(machines)
        // Cold start: wait briefly once so the first /api/quotas includes agy.
        // Once cached, return stale groups immediately while refreshing in background.
        if (!cached && coldWaitMs > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            task,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, coldWaitMs)
              timer.unref?.()
            }),
          ])
          if (timer) clearTimeout(timer)
        }
      }
      return cached?.groups ?? null
    },
    reset() {
      generation++
      cached = null
      nextAllowedAt = 0
      inflight = null
    },
  }
}

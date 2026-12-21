import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '../shared/types'
import { createChatDelta } from '../server/utils/chatDelta'
import { createShellFs, localFs, type MachineFs, type ShellExec } from '../server/utils/fsx'
import { lastModel, modelFromLine, ompModelFromLine } from '../server/utils/models'
import {
  collectPiProc, createPiTranscripts, isValidPiSessionId, locatePiSession, MAX_PI_FILES, MAX_PI_SESSION_BYTES,
  parsePiArgs, parsePiEnviron, pendingPiCalls, PI_ENVIRON_SH, piCwdSlug, probePiEnviron, type PiLines, type PiParser,
} from '../server/utils/piTranscripts'

const HOME = '/home/tester', CWD = '/home/tester/app', SDIR = `${HOME}/.pi/agent/sessions/${piCwdSlug(CWD)}`
const FIXTURE = path.resolve(import.meta.dirname, 'fixtures/pi-session.jsonl')
const jl = (...rows: unknown[]) => `${rows.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`
const msg = (id: string, parentId: string | null, role: string, content: unknown, extra: Record<string, unknown> = {}) =>
  ({ type: 'message', id, parentId, timestamp: '2026-04-12T10:00:00.000Z', message: { role, content, ...extra } })

class MemFs {
  files = new Map<string, { buf: Buffer, mtimeMs: number, ino: number }>()
  touched: string[] = []; reads: Array<{ file: string, start: number }> = []; fail?: Error; onRead?: (p: string, start: number, len: number) => Buffer | void; runOut = ''
  private ino = 1
  put(f: string, content: string | Buffer, mtimeMs = 1_000_000) {
    const prev = this.files.get(f), buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    this.files.set(f, { buf, mtimeMs, ino: prev ? prev.ino : this.ino++ })
  }
  replace(f: string, content: string | Buffer, mtimeMs = 1_000_100) {
    this.files.set(f, { buf: typeof content === 'string' ? Buffer.from(content, 'utf8') : content, mtimeMs, ino: this.ino++ })
  }
  append(f: string, more: string, mtimeMs = 1_000_200) {
    const cur = this.files.get(f)!; cur.buf = Buffer.concat([cur.buf, Buffer.from(more, 'utf8')]); cur.mtimeMs = mtimeMs
  }
  get api(): MachineFs {
    return {
      stat: async (p) => { this.touched.push(p); if (this.fail) throw this.fail; const e = this.files.get(p); if (e) return { size: e.buf.length, mtimeMs: e.mtimeMs, ino: e.ino, isFile: true, isDir: false }; const px = p.endsWith('/') ? p : `${p}/`; if ([...this.files.keys()].some(k => k.startsWith(px))) return { size: 0, mtimeMs: 0, isFile: false, isDir: true }; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
      statMany: async ps => Promise.all(ps.map(p => this.api.stat(p).catch(() => null))),
      readdir: async (dir) => { const px = dir.endsWith('/') ? dir : `${dir}/`, out = new Set<string>(); for (const k of this.files.keys()) if (k.startsWith(px)) out.add(k.slice(px.length).split('/')[0]!); return [...out] },
      read: async (p, start = 0, len = 65536) => { this.touched.push(p); this.reads.push({ file: p, start }); const ov = this.onRead?.(p, start, len); if (ov !== undefined) return ov; if (this.fail) throw this.fail; const e = this.files.get(p); if (!e) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return e.buf.subarray(start, start + len) },
      readFile: async (p) => (await this.api.read(p, 0, 1024 * 1024)).toString(),
      run: async () => Buffer.from(this.runOut, 'utf8'),
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const parseStub: PiParser = (lines: PiLines) => {
  const out: ChatItem[] = [], tools = new Map<string, ChatItem>(); let prevTs: string | undefined
  for (let i = 0; i < lines.length; i++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let d: any; try { d = JSON.parse(lines[i]!) } catch { continue }
    const ts = typeof d.timestamp === 'string' ? d.timestamp : undefined, ref = lines.refs?.[i]
    if (d.type === 'compaction' || d.type === 'branch_summary') out.push({ role: 'notice', name: d.type, text: String(d.summary || ''), ts })
    else if (d.type === 'message' && d.message) {
      const m = d.message, parts: Array<Record<string, unknown>> = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : []
      if (m.role === 'user') { const t = parts.filter(p => p.type === 'text').map(p => String(p.text)).join('\n'), imgs = parts.filter(p => p.type === 'image').length; if (t || imgs) out.push({ role: 'user', text: t, images: imgs, ...(imgs && ref ? { ref } : {}), ts }) }
      else if (m.role === 'bashExecution') out.push({ role: 'bash', text: String(m.command || ''), ts, error: Boolean(m.exitCode) })
      else if (m.role === 'assistant') for (const p of parts) {
        if (p.type === 'thinking' && p.thinking) out.push({ role: 'thinking', text: String(p.thinking), ts, ms: ts && prevTs ? Math.max(0, Date.parse(ts) - Date.parse(prevTs)) : undefined })
        else if (p.type === 'text' && p.text) out.push({ role: 'assistant', text: String(p.text), ts, ...(ref ? { ref } : {}) })
        else if (p.type === 'toolCall') { const t: ChatItem = { role: 'tool', name: String(p.name || ''), text: String((p.arguments as Record<string, unknown>)?.path || ''), ts }; if (typeof p.id === 'string') tools.set(p.id, t); out.push(t) }
      } else if (m.role === 'toolResult') { const t = tools.get(String(m.toolCallId)); if (t) { if (m.isError) t.error = true; const imgs = parts.filter(p => p.type === 'image').length; if (imgs && ref) { t.images = imgs; t.ref = ref } } }
    }
    if (ts) prevTs = ts
  }
  return out
}

describe('piTranscripts', () => {
  it('reads active fixture branch once, excludes system/abandoned entries, and sets true image refs', async () => {
    const raw = readFileSync(FIXTURE), mem = new MemFs(), f = `${SDIR}/fixture.jsonl`
    mem.put(f, raw); let parseCalls = 0
    const rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: (ls, h, c) => { parseCalls++; return parseStub(ls, h, c) } })
    const res = await rdr.chat({ file: f, session: f })
    expect(res.available && res.items?.length).toBeGreaterThan(0)
    const dump = JSON.stringify(res.items), rawText = raw.toString('utf8')
    for (const s of ['Try alternative branch option A.', 'Option A notes from the abandoned branch.', 'SYS_PROMPT_SENTINEL_INTERNAL_ONLY', 'COMPACT_SYSTEM_SENTINEL_INTERNAL_ONLY']) {
      expect(rawText).toContain(s)
      expect(dump).not.toContain(s)
    }
    expect(dump).toContain('echo alice_ok')
    expect(dump).toContain('compaction')
    expect(dump).toContain('branch_summary')
    const imgItem = res.items!.find(i => (i.images ?? 0) > 0)!
    const [off, len] = imgItem.ref!.split(':').map(Number)
    const sliced = JSON.parse(raw.subarray(off!, off! + len!).toString('utf8'))
    expect(JSON.stringify(sliced)).toContain('iVBORw0KGgo')
    expect(await rdr.model({ file: f, session: f })).toMatchObject({ id: 'example-fast', label: 'example-fast', effort: 'medium' })
    expect(await rdr.pendingTool({ file: f, session: f })).toEqual([])
    for (const s of ['SYS_PROMPT_SENTINEL_INTERNAL_ONLY', 'COMPACT_SYSTEM_SENTINEL_INTERNAL_ONLY', 'Option A notes from the abandoned branch']) {
      expect((await rdr.search({ file: f, session: f }, s)).hits).toEqual([])
    }
    expect((await rdr.search({ file: f, session: f }, 'alice_ok')).hits).toEqual([]) // bash role excluded from search hits
    expect((await rdr.search({ file: f, session: f }, 'ok')).hits.length).toBeGreaterThan(0)
    await rdr.chat({ file: f, session: f })
    expect(parseCalls).toBe(1) // cached active branch
  })

  it('handles incremental append, >4MiB single lines, same-size tail overwrites, 24MiB cap, 64-file LRU, and transient errors', async () => {
    const mem = new MemFs(), rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: parseStub }), f = `${SDIR}/inc.jsonl`
    const hdr = { type: 'session', version: 3, id: 's1', cwd: CWD }, pad = 'x'.repeat(4200)
    mem.put(f, jl(hdr, msg('m1', null, 'user', 'hi ' + pad), msg('m2', 'm1', 'assistant', [{ type: 'text', text: 'first' }], { model: 'm-a' })), 100)
    const c1 = await rdr.chat({ file: f, session: 's1' })
    expect(c1.file).toBe('inc.jsonl')
    mem.append(f, jl(msg('m3', 'm2', 'user', 'more'), msg('m4', 'm3', 'assistant', [{ type: 'text', text: 'second' }], { model: 'm-a' })), 200)
    const c2 = await rdr.chat({ file: f, session: 's1' }, { since: c1.token, from: c1.start })
    expect(c2.rewritten).toBeUndefined()
    expect(mem.reads.some(r => r.start > 0)).toBe(true)
    // Same-size overwrite past byte 4096 must NOT return unchanged (gen recomputes)
    const sameSizeBuf = Buffer.from(mem.files.get(f)!.buf)
    sameSizeBuf.write('SECOND', sameSizeBuf.indexOf('second'))
    mem.put(f, sameSizeBuf, 300)
    const c3 = await rdr.chat({ file: f, session: 's1' }, { since: c2.token })
    expect(c3.unchanged).toBeFalsy()
    expect(c3.token).not.toBe(c2.token)
    expect(JSON.stringify(c3.items)).toContain('SECOND')
    // Single JSONL line > 4 MiB CHUNK_BYTES
    const bigFile = `${SDIR}/bigline.jsonl`, bigLine = JSON.stringify(msg('b1', null, 'user', 'B'.repeat(4 * 1024 * 1024 + 512))) + '\n'
    mem.put(bigFile, jl(hdr) + bigLine)
    expect(JSON.stringify((await rdr.chat({ file: bigFile, session: 'b' })).items)).toContain('BBBB')
    // Truncation / inode reset
    mem.replace(f, jl(hdr, msg('n1', null, 'user', 'reset')), 400)
    expect((await rdr.chat({ file: f, session: 's1' }, { since: c3.token })).rewritten).toBe(true)
    // 24 MiB cap & transient error fallback
    const capped = `${SDIR}/cap.jsonl`, line = JSON.stringify(msg('c1', null, 'user', 'c'.repeat(200))) + '\n'
    const bigBuf = Buffer.alloc(MAX_PI_SESSION_BYTES + 1024, ' '); Buffer.from(jl(hdr) + line).copy(bigBuf)
    mem.put(capped, bigBuf)
    const capRes = await rdr.chat({ file: capped, session: 'cap' })
    expect(capRes.available).toBe(true)
    expect(JSON.stringify(capRes.items)).toContain('cccc')
    // 64-file LRU eviction
    const f0 = `${SDIR}/lru-0.jsonl`; let tok = ''
    for (let i = 0; i < MAX_PI_FILES + 2; i++) { const p = `${SDIR}/lru-${i}.jsonl`; mem.put(p, jl(hdr, msg(`x${i}`, null, 'user', 'u'), msg(`y${i}`, `x${i}`, 'assistant', [{ type: 'text', text: 'ok' }], { model: 'm0' }))); tok = (await rdr.chat({ file: p, session: `l${i}` })).token! }
    mem.fail = Object.assign(new Error('EIO'), { code: 'EIO' })
    expect(await rdr.model({ file: `${SDIR}/lru-${MAX_PI_FILES + 1}.jsonl`, session: 'ok' })).toMatchObject({ id: 'm0', effort: null })
    expect(await rdr.chat({ file: `${SDIR}/lru-${MAX_PI_FILES + 1}.jsonl`, session: 'ok' }, { since: tok })).toMatchObject({ unchanged: true, token: tok, file: `lru-${MAX_PI_FILES + 1}.jsonl` })
    await expect(rdr.model({ file: f0, session: 'evicted' })).rejects.toThrow('EIO')
    mem.fail = undefined
  })

  it('supports >120 step backwards pagination and catches /tree non-ancestor leaf switches on tail and before', async () => {
    const mem = new MemFs(), rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: parseStub }), f = `${SDIR}/tree.jsonl`
    const rows: unknown[] = [{ type: 'session', version: 3, id: 't1', cwd: CWD }]
    let prev: string | null = null
    for (let i = 1; i <= 125; i++) { const u = `u${i}`, a = `a${i}`; rows.push(msg(u, prev, 'user', `q${i}`), msg(a, u, 'assistant', [{ type: 'text', text: `r${i}` }])); prev = a }
    mem.put(f, jl(...rows), 100)
    const p1 = await rdr.chat({ file: f, session: 't1' })
    expect(p1.file).toBe('tree.jsonl')
    expect(p1.start!).toBeGreaterThan(0)
    const p2 = await rdr.chat({ file: f, session: 't1' }, { before: p1.start! })
    expect(p2.file).toBe('tree.jsonl')
    expect(p2.older).toBe(true)
    expect(p2.start!).toBeLessThan(p1.start!)
    // Branch from earlier parent 'a10' -> prior leaf 'a125' is NOT in activeIds
    mem.append(f, jl({ type: 'branch_summary', id: 'bs1', parentId: 'a10', summary: 'alt' }, msg('b2', 'bs1', 'user', 'fork')), 200)
    const rTail = await rdr.chat({ file: f, session: 't1' }, { since: p1.token })
    expect(rTail.rewritten).toBe(true)
    expect(rTail.file).toBe('tree.jsonl')
    const rBefore = await rdr.chat({ file: f, session: 't1' }, { anchor: p1.token, before: p1.start! })
    expect(rBefore.rewritten).toBe(true)
    expect(rBefore.file).toBe('tree.jsonl')
    const forked = await rdr.chat({ file: f, session: 't1' }), fDump = JSON.stringify(forked.items)
    expect(fDump).toContain('r10')
    expect(fDump).toContain('fork')
    expect(fDump).not.toContain('q125')
    expect(fDump).not.toContain('r125')
    expect((await rdr.search({ file: f, session: 't1' }, 'q125')).hits).toEqual([])
  })

  it('ignores abandoned-branch model and pendingTool and skips headDigest on idle cache hits', async () => {
    const mem = new MemFs(), f = `${SDIR}/branch-model-tool.jsonl`
    const toolCall = (id: string, parentId: string, name: string) => ({
      type: 'message', id, parentId, timestamp: '2026-01-01T00:00:01Z',
      message: { role: 'assistant', content: [{ type: 'toolCall', id: `call-${id}`, name, arguments: {} }] },
    })
    mem.put(f, jl(
      { type: 'session', id: 'bmt', cwd: '/proj', timestamp: '2026-01-01T00:00:00Z' },
      msg('u1', null as unknown as string, 'user', 'start'),
      { type: 'model_change', id: 'm1', parentId: 'u1', provider: 'openai', modelId: 'gpt-active' },
      { type: 'model_change', id: 'm-ab', parentId: 'u1', provider: 'anthropic', modelId: 'claude-abandoned' },
      toolCall('tc-ab', 'm-ab', 'danger_abandoned'),
      msg('u2', 'm1', 'user', 'stay active'),
    ), 100)
    const rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: parseStub })
    const m = await rdr.model({ file: f, session: 'bmt' })
    expect(JSON.stringify(m)).toContain('gpt-active')
    expect(JSON.stringify(m)).not.toContain('claude-abandoned')
    expect(await rdr.pendingTool({ file: f, session: 'bmt' })).toEqual([])
    const readsBeforeIdle = mem.reads.length
    expect((await rdr.chat({ file: f, session: 'bmt' })).available).toBe(true)
    expect(mem.reads.length).toBe(readsBeforeIdle) // complete idle cache hit avoids headDigest read
  })

  it('recovers after mid-append EIO and 0-byte short reads without freezing stale cached size', async () => {
    const mem = new MemFs(), f = `${SDIR}/recover-eio.jsonl`
    mem.put(f, jl(
      { type: 'session', id: 'rec', cwd: '/proj', timestamp: '2026-01-01T00:00:00Z' },
      msg('u1', null as unknown as string, 'user', 'first'),
    ), 100)
    const rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: parseStub })
    const r0 = await rdr.chat({ file: f, session: 'rec' })
    expect(r0.available).toBe(true)

    // Append > 4 MiB (CHUNK_BYTES) so loadIndex performs two chunks: chunk 1 indexes a1-pre, chunk 2 fails with EIO
    const pad = 'x'.repeat(4 * 1024 * 1024 + 4096)
    const toolChunk = { type: 'message', id: 'tc-new', parentId: 'u2', timestamp: '2026-01-01T00:00:02Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call-rec', name: 'read_file', arguments: {} }] } }
    mem.append(f, jl(
      msg('a1-pre', 'u1', 'assistant', 'chunk1-ok'),
      msg('a1', 'a1-pre', 'assistant', pad),
      { type: 'model_change', id: 'm-new', parentId: 'a1', provider: 'openai', modelId: 'gpt-recovered' },
      msg('u2', 'm-new', 'user', 'recovered-after-eio'),
      toolChunk,
    ), 200)
    let failChunk2 = true
    mem.onRead = (_p, start) => { if (failChunk2 && start > 4_000_000) { failChunk2 = false; throw Object.assign(new Error('EIO'), { code: 'EIO' }) } }
    await expect(rdr.chat({ file: f, session: 'rec' })).rejects.toThrow('EIO')

    // Subsequent poll with unchanged size/mtime must still finish indexing and invalidate branch
    const inc = await rdr.chat({ file: f, session: 'rec' }, { since: r0.token })
    expect(inc.available).toBe(true)
    expect(JSON.stringify(inc.items)).toContain('recovered-after-eio')
    expect(JSON.stringify(await rdr.chat({ file: f, session: 'rec' }))).toContain('recovered-after-eio')
    expect(JSON.stringify(await rdr.model({ file: f, session: 'rec' }))).toContain('gpt-recovered')
    expect((await rdr.search({ file: f, session: 'rec' }, 'recovered-after-eio')).hits.length).toBe(1)
    expect(await rdr.pendingTool({ file: f, session: 'rec' })).toHaveLength(1)

    // 0-byte short read during append must also avoid marking cached size/complete until retry finishes
    mem.append(f, jl(msg('tr-new', 'tc-new', 'toolResult', [], { toolCallId: 'call-rec' }), msg('u3', 'tr-new', 'user', 'after-short-read')), 300)
    let shortOnce = true
    mem.onRead = (_p, start) => { if (shortOnce && start > 4_000_000) { shortOnce = false; return Buffer.alloc(0) } }
    expect(JSON.stringify((await rdr.chat({ file: f, session: 'rec' })).items)).not.toContain('after-short-read')
    const fullAfterShort = await rdr.chat({ file: f, session: 'rec' })
    expect(JSON.stringify(fullAfterShort.items)).toContain('after-short-read')
    expect(await rdr.pendingTool({ file: f, session: 'rec' })).toEqual([])
  })

  it('locates pi sessions across CLI flags, shell wrappers, foreground fallback, negative cache, and secret boundary', async () => {
    const mem = new MemFs(), uuid = '11111111-1111-4111-8111-111111111111', customDir = '/opt/custom-agent'
    const fDef = `${SDIR}/2026-04-12_${uuid}.jsonl`, fCustom = `${customDir}/sessions/${piCwdSlug(CWD)}/s.jsonl`
    const fOther = `${HOME}/.pi/agent/sessions/--other--/2026-04-12_abc19999.jsonl`, fRel = `${CWD}/rel.jsonl`
    const fSid = `${SDIR}/2026-04-12T10-00-00-000Z_abc-123.def.jsonl`
    for (const [p, id, mt] of [[fDef, uuid, 10_000], [fCustom, 'c-id', 9_000], [fOther, 'abc19999', 8_000], [fRel, 'rel-id', 9_500], [fSid, 'abc-123.def', 7_000]] as const) mem.put(p, jl({ type: 'session', version: 3, id, cwd: CWD }), mt)
    for (const sec of [`${HOME}/.pi/agent/auth.json`, `${HOME}/.pi/agent/models.json`, `${HOME}/.pi/agent/settings.json`, `${HOME}/.pi/agent/prompts/p.md`, `${HOME}/.pi/agent/blobs/b1`, `${HOME}/.config/secrets/k`]) mem.put(sec, 'SECRET')
    const base = { id: '%1', agent: 'pi', cwd: CWD, bornAt: 11_000 }
    const cases = [
      { proc: { argv: ['pi', '--no-session'] }, expect: null },
      { proc: { argv: ['pi', '--session-id', '../bad'] }, expect: null },
      { proc: { argv: ['pi', '--session-id', 'missing-uuid'] }, expect: null }, // zero mtime fallback
      { proc: { argv: ['pi', '--session-id', uuid] }, expect: fDef },
      { proc: { argv: ['pi', '--session-id', 'abc-123.def'] }, expect: fSid },
      { proc: { argv: ['pi', '--agent-dir', customDir, '--session', 's.jsonl'] }, expect: fCustom },
      { proc: { argv: ['pi', '--session-dir', `~/app`] }, expect: fRel }, // within 2s bornAt slack
      { proc: { argv: ['pi', '--session', 'rel.jsonl'] }, expect: fRel },
      { proc: { argv: ['pi', '--session', 'abc1'] }, expect: fOther },
      { proc: { argv: ['sh', '-c', `PI_CODING_AGENT_DIR=${customDir} pi --continue`] }, expect: fCustom },
      { proc: { argv: ['sh', '-c', 'pi --session $FOO'] }, expect: null }, // fail closed on expansion & unclosed quote
      { proc: { argv: ['sh', '-c', 'pi "unclosed'] }, expect: null },
      { proc: { argv: ['sh', '-c', 'pi && true'] }, expect: null },
      { proc: { argv: ['sh', '-c', 'pi --no-session'], foreground: { name: 'pi', argv: ['pi'] } }, expect: null },
      { proc: { pid: 42, foreground: { pid: 43, name: 'MainThread', argv: ['node', '/usr/bin/pi', '-c'] } }, expect: fDef },
      { proc: { foreground_processes: [{ pid: 45, name: 'MainThread', argv: ['node', '/usr/bin/claude'] }, { pid: 100, name: 'pi', argv: ['node', '/usr/bin/pi', '--agent-dir', customDir, '--session', 's.jsonl'] }] }, expect: fCustom },
      { proc: { foreground_processes: [{ pid: 200, name: 'sleep', argv: ['sh', '-c', 'sleep 5'] }, { pid: 100, name: 'pi', argv: ['node', '/usr/bin/pi', '--session-id', uuid] }] }, expect: fDef },
      { proc: { foreground_processes: [{ pid: 201, name: 'npm', argv: ['sh', '-c', 'npm test'] }, { pid: 100, name: 'pi', argv: ['pi'] }] }, expect: fDef },
      { proc: { pid: 100, argv: ['bash', '-c', 'eval "exec pi"'], foreground_processes: [{ pid: 101, name: 'MainThread', argv: ['node', '/usr/bin/pi', '--session-id', uuid] }] }, expect: fDef },
      { proc: { foreground_processes: [{ pid: 101, name: 'pi', argv: ['pi'] }, { pid: 100, name: 'bash', argv: ['bash', '-c', 'eval "exec pi"'] }] }, expect: null },
    ]
    for (const c of cases) expect((await locatePiSession({ fs: mem.api, home: HOME, proc: c.proc }, base))?.file ?? null).toBe(c.expect)
    expect((await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi', '--agent-dir', './rel'] } }, { ...base, cwd: null }))).toBeNull()
    expect((await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi', '--session-dir', './rel', '-c'] } }, { ...base, cwd: null }))).toBeNull()
    expect((await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi', '--session'] } }, base))).toBeNull()
    expect(await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi'] } }, { ...base, bornAt: 15_000 })).toBeNull() // stale outside 2s slack
    expect((await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi', '-c'] } }, { ...base, bornAt: 15_000 }))?.file).toBe(fDef)
    expect((await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi'] }, usedFiles: new Set([fDef]) }, base))).toBeNull()
    // An announced id-like agentSession that matches no transcript fails closed instead of guessing the newest file
    expect(await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi'] } }, { ...base, agentSession: 'missing-uuid' })).toBeNull()
    expect((await locatePiSession({ fs: mem.api, home: HOME, proc: { argv: ['pi'] } }, base))?.file).toBe(fDef)
    expect(mem.touched.every(p => !/\.(?:json|md)$/.test(p) && !p.includes('/prompts/') && !p.includes('/blobs/') && !p.includes('/secrets/'))).toBe(true)
    const rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: parseStub })
    expect(await rdr.locate(base, false, { argv: ['pi', '--session-id', 'not-yet'] })).toBeNull()
    mem.put(`${SDIR}/not-yet.jsonl`, jl({ type: 'session', id: 'not-yet' }))
    expect(await rdr.locate(base, false, { argv: ['pi', '--session-id', 'not-yet'] })).toBeNull() // PI_MISS_MS negative cache
    const loc1 = await rdr.locate(base, false, { proc: { foreground_processes: [{ pid: 200, name: 'sleep', argv: ['sh', '-c', 'sleep 5'] }, { pid: 100, name: 'pi', argv: ['node', '/usr/bin/pi', '--session-id', uuid] }] } })
    expect(loc1?.file).toBe(fDef)
    const loc2 = await rdr.locate(base, false, { proc: { foreground_processes: [{ pid: 101, name: 'pi', argv: ['pi'] }, { pid: 100, name: 'bash', argv: ['bash', '-c', 'eval "exec pi"'] }] } })
    expect(loc2).toBeNull()
    const rpcCalls: string[] = []
    const rdrH = createPiTranscripts({ fs: mem.api, home: HOME, herdr: async (m) => { rpcCalls.push(m); return { process_info: { foreground_processes: [{ pid: 200, name: 'sleep', argv: ['sh', '-c', 'sleep 5'] }, { pid: 100, name: 'pi', argv: ['node', '/usr/bin/pi', '--session-id', uuid] }] } } }, parse: parseStub })
    expect((await rdrH.locate({ ...base, id: '%herdr' }))?.file).toBe(fDef)
    expect(rpcCalls).toEqual(['pane.process_info'])
  })

  it('filters proc environ via PI_ENVIRON_SH, parses model/thinking/kind, and resolves pendingPiCalls', async () => {
    expect(isValidPiSessionId('abc-123.def')).toBe(true)
    expect(isValidPiSessionId('a/../b')).toBe(false)
    expect(parsePiArgs(['pi', '--model', 'x', '--session-id=s1', '--', '--no-session'])).toMatchObject({ noSession: false, sessionId: 's1' })
    expect(collectPiProc({ argv: ['pi'], foreground: { name: 'MainThread', argv: ['node', 'bin/pi', '-c'] } }).argv).toEqual(['node', 'bin/pi', '-c'])
    expect(collectPiProc({ foreground: { pid: 55, name: 'MainThread', argv: ['node', '/usr/bin/claude'] } })).toEqual({ pid: 55, argv: ['node', '/usr/bin/claude'] })
    expect(collectPiProc({ foreground_processes: [{ pid: 45, name: 'MainThread', argv: ['node', '/usr/bin/claude'] }, { pid: 100, name: 'pi', argv: ['pi', '--session', 's.jsonl'] }] })).toEqual({ pid: 100, argv: ['pi', '--session', 's.jsonl'] })
    expect(collectPiProc({ foreground_processes: [{ pid: 200, name: 'sleep', argv: ['sh', '-c', 'sleep 5'] }, { pid: 100, name: 'pi', argv: ['node', '/usr/bin/pi', '--session-id', 'sid-1'] }] })).toEqual({ pid: 100, argv: ['node', '/usr/bin/pi', '--session-id', 'sid-1'] })
    expect(collectPiProc({ foreground_processes: [{ pid: 101, name: 'pi', argv: ['pi'] }, { pid: 100, name: 'bash', argv: ['bash', '-c', 'eval "exec pi"'] }] })).toEqual({ pid: 101, argv: [], failClosed: true })
    expect(parsePiEnviron('OPENAI_API_KEY=sk\nPI_CODING_AGENT_DIR=/a\n')).toEqual({ PI_CODING_AGENT_DIR: '/a' })
    const dir = mkdtempSync(path.join(tmpdir(), 'pi-env-'))
    try {
      const p = path.join(dir, 'env')
      writeFileSync(p, Buffer.from('OPENAI_API_KEY=bad\nPI_CODING_AGENT_DIR=spoof\0HOME=/root\0PI_CODING_AGENT_SESSION_DIR=/ok\0'))
      const out = execFileSync('sh', ['-c', PI_ENVIRON_SH.replaceAll('"/proc/$1/environ"', '"$2"'), 'sh', '1', p], { encoding: 'utf8' })
      expect(out).not.toContain('OPENAI_API_KEY')
      expect(out).not.toContain('spoof')
      expect(parsePiEnviron(out)).toEqual({ PI_CODING_AGENT_SESSION_DIR: '/ok' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const mem = new MemFs(); mem.runOut = 'PI_CODING_AGENT_DIR=/ok2\nSECRET=no\n'
    expect(await probePiEnviron(mem.api, 99)).toEqual({ PI_CODING_AGENT_DIR: '/ok2' })
    expect(ompModelFromLine(JSON.stringify({ type: 'model_change', modelId: 'gpt-x' }), true)).toMatchObject({ id: 'gpt-x', label: 'gpt-x' })
    expect(ompModelFromLine(JSON.stringify({ type: 'model_change', modelId: 'gpt-x' }))).toBeNull()
    expect(modelFromLine(JSON.stringify({ type: 'message', message: { role: 'assistant', model: 'm1', thinkingLevel: 'high', content: [] } }), 'omp')).toEqual({ id: 'm1', label: 'M 1', at: null })
    expect(modelFromLine(JSON.stringify({ type: 'thinking_level_change', thinkingLevel: 'off' }), 'pi')).toMatchObject({ effort: 'off' })
    expect(lastModel([JSON.stringify({ type: 'model_change', modelId: 'm1' }), JSON.stringify({ type: 'message', message: { role: 'assistant', model: 'm1', thinkingLevel: 'high', content: [] } })], 'pi')).toMatchObject({ id: 'm1', effort: 'high' })
    expect(pendingPiCalls([
      JSON.stringify(msg('m1', null, 'assistant', [{ type: 'toolCall', id: 'c1', name: 'bash', intent: 'run test', arguments: { command: 'npm test' } }, { type: 'toolCall', id: 'c2', name: 'read', arguments: { path: 'a.ts' } }])),
      JSON.stringify(msg('m2', 'm1', 'toolResult', [], { toolCallId: 'c2' })),
    ])).toEqual([{ call: 'c1', detail: { tool: 'bash', description: 'run test', command: 'npm test' } }])
    expect(pendingPiCalls([JSON.stringify(msg('m1', null, 'assistant', [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }], { stopReason: 'aborted' }))])).toEqual([])
    expect(pendingPiCalls([JSON.stringify(msg('m1', null, 'assistant', [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }])), JSON.stringify({ type: 'compaction', id: 'cp', summary: 'ok' })])).toEqual([])
  })

  it('expires locCache after PI_LOC_MS so locate refreshes --session-id, /new, and --no-session', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000_000)
      const mem = new MemFs()
      const fA = `${SDIR}/2026-04-12T10-00-00-000Z_sess-a.jsonl`, fB = `${SDIR}/2026-04-12T10-00-05-000Z_sess-b.jsonl`, fNew = `${SDIR}/2026-04-12T10-00-20-000Z_sess-new.jsonl`
      mem.put(fA, jl({ type: 'session', version: 3, id: 'sess-a', cwd: CWD }, msg('ua', null, 'user', 'alpha')), 1_000_000)
      mem.put(fB, jl({ type: 'session', version: 3, id: 'sess-b', cwd: CWD }, msg('ub', null, 'user', 'beta')), 1_005_000)
      let argv = ['node', '/usr/bin/pi', '--session-id', 'sess-a'], procCalls = 0
      const rdr = createPiTranscripts({
        fs: mem.api,
        home: HOME,
        herdr: async () => { procCalls++; return { process_info: { foreground_processes: [{ pid: 101, name: 'pi', argv }] } } },
        parse: parseStub,
      })
      const pane = { id: '%loc-ttl', agent: 'pi', cwd: CWD, bornAt: 1_000_000 }
      expect((await rdr.locate(pane))?.file).toBe(fA)
      expect(procCalls).toBe(1)

      // Within 8s TTL, cached location stays hot without re-probing process_info
      argv = ['node', '/usr/bin/pi', '--session-id', 'sess-b']
      vi.advanceTimersByTime(1000)
      expect((await rdr.locate(pane))?.file).toBe(fA)
      expect(procCalls).toBe(1)

      // Past 8s PI_LOC_MS TTL, locate re-probes and picks up --session-id switch
      vi.advanceTimersByTime(7500)
      expect((await rdr.locate(pane))?.file).toBe(fB)
      expect(procCalls).toBe(2)

      // /new creates a newer session under plain `pi` argv after TTL expires
      mem.put(fNew, jl({ type: 'session', version: 3, id: 'sess-new', cwd: CWD }, msg('un', null, 'user', 'fresh')), 1_020_000)
      argv = ['node', '/usr/bin/pi']
      vi.advanceTimersByTime(8500)
      expect((await rdr.locate(pane))?.file).toBe(fNew)

      // --no-session after TTL clears cached file instead of returning stale location
      argv = ['node', '/usr/bin/pi', '--no-session']
      vi.advanceTimersByTime(8500)
      expect(await rdr.locate(pane)).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('catches /tree switch, before pagination, and same-size inode rewrite with ~seq#fp suffixes and avoids chatDelta FP collision', async () => {
    const mem = new MemFs(), rdr = createPiTranscripts({ fs: mem.api, home: HOME, parse: parseStub }), delta = createChatDelta(), f = `${SDIR}/decorated-tree.jsonl`
    const hexLeafId = '\u056d\\'.repeat(4)
    expect(Buffer.from(hexLeafId, 'utf8').toString('base64url')).toBe('1a1c1a1c1a1c1a1c')
    const rows: unknown[] = [{ type: 'session', version: 3, id: 't-dec', cwd: CWD }]
    let prev: string | null = null
    for (let i = 1; i <= 125; i++) { const u = `u${i}`, a = i === 125 ? hexLeafId : `a${i}`; rows.push(msg(u, prev, 'user', `q${i}`), msg(a, u, 'assistant', [{ type: 'text', text: `r${i}` }])); prev = a }
    mem.put(f, jl(...rows), 100)

    const p1 = await rdr.chat({ file: f, session: 't-dec' })
    expect(p1.token).toBeTruthy()
    // 16-hex base64url leafId must not collide with chatDelta FP (n = null keeps token verbatim)
    expect(delta.sinceOf('p-dec', p1.token!, null)).toBe(p1.token!)

    // Decorate just like server/api/chat.get.ts (~takenBackSeq + #16hex listFp)
    const sent = delta.reply('p-dec', `${p1.token!}~3`, p1.items!, '', 0, false).token
    const knownSince = delta.sinceOf('p-dec', sent, p1.items!.length).replace(/~3$/, '')
    expect(knownSince).toBe(p1.token!)

    // Non-ancestor /tree switch
    mem.append(f, jl({ type: 'branch_summary', id: 'bs1', parentId: 'a10', summary: 'branch' }, msg('b2', 'bs1', 'user', 'branched-here')), 200)
    const rKnown = await rdr.chat({ file: f, session: 't-dec' }, { since: knownSince, from: p1.start, anchor: sent })
    expect(rKnown.rewritten).toBe(true)
    expect(JSON.stringify(rKnown.items)).toContain('branched-here')
    expect(JSON.stringify(rKnown.items)).not.toContain('r125')

    // Forgotten delta (since = '') with decorated anchor must still catch switch on both tail and before
    const rForgot = await rdr.chat({ file: f, session: 't-dec' }, { since: '', from: p1.start, anchor: sent })
    expect(rForgot.rewritten).toBe(true)
    const rBefore = await rdr.chat({ file: f, session: 't-dec' }, { anchor: sent, before: p1.start! })
    expect(rBefore).toMatchObject({ available: true, older: true, rewritten: true, items: [] })

    // Same-size inode replacement bumps rewriteEpoch and triggers rewritten even when since is cleared and size is identical
    const fixedA = jl({ type: 'session', version: 3, id: 'same', cwd: CWD }, msg('x1', null, 'user', 'aaaa'))
    const fixedB = jl({ type: 'session', version: 3, id: 'same', cwd: CWD }, msg('x1', null, 'user', 'bbbb'))
    expect(fixedA.length).toBe(fixedB.length)
    const fSame = `${SDIR}/same-size.jsonl`
    mem.put(fSame, fixedA, 100)
    const s1 = await rdr.chat({ file: fSame, session: 'same' })
    const sentSame = delta.reply('p-same', `${s1.token!}~1`, s1.items!, '', 0, false).token
    mem.replace(fSame, fixedB, 200)
    const s2 = await rdr.chat({ file: fSame, session: 'same' }, { since: '', from: s1.start, anchor: sentSame })
    expect(s2.rewritten).toBe(true)
    expect(JSON.stringify(s2.items)).toContain('bbbb')
  })

  it('refuses explicit --session / agentSession symlinks targeting non-.jsonl files on local and remote fs', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pi-symlink-'))
    const realSh: ShellExec = (script, args = [], opts = {}) =>
      new Promise(resolve => execFile('sh', ['-c', script, 'sh', ...args], { encoding: 'buffer', timeout: opts.timeoutMs, maxBuffer: opts.maxBytes ? opts.maxBytes * 2 : undefined },
        (err, stdout, stderr) => resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, stdout, stderr: stderr.toString('utf8') })))
    try {
      const workCwd = path.join(root, 'proj')
      const sdir = path.join(root, '.pi/agent/sessions', piCwdSlug(workCwd))
      mkdirSync(workCwd, { recursive: true })
      mkdirSync(sdir, { recursive: true })
      const auth = path.join(root, '.pi/agent/auth.json')
      writeFileSync(auth, '{"apiKey":"top-secret"}\n')
      const real = path.join(sdir, '2026-04-12_real.jsonl')
      writeFileSync(real, jl({ type: 'session', version: 3, id: 'real-id', cwd: workCwd }, msg('u1', null, 'user', 'hello')))
      utimesSync(real, new Date(10_000), new Date(10_000))
      const alias = path.join(workCwd, 'alias.jsonl')
      symlinkSync(real, alias)
      const evil = path.join(sdir, '2026-04-12_evil.jsonl')
      symlinkSync(auth, evil)
      const hop2 = path.join(workCwd, 'hop2.jsonl')
      const hop1 = path.join(workCwd, 'hop1.jsonl')
      symlinkSync(auth, hop2)
      symlinkSync(hop2, hop1)
      const dangling = path.join(workCwd, 'dangling.jsonl')
      symlinkSync(path.join(workCwd, 'absent.jsonl'), dangling)
      const fakeDir = path.join(workCwd, 'folder.jsonl')
      mkdirSync(fakeDir)
      const dirLink = path.join(workCwd, 'dirlink.jsonl')
      symlinkSync(fakeDir, dirLink)

      const base = { id: '%sym', agent: 'pi', cwd: workCwd, bornAt: 10_500 }
      for (const fs of [localFs, createShellFs(realSh)]) {
        // Explicit --session pointing to non-.jsonl symlinks (direct, chained, dangling, directory) must fail closed
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', evil] } }, base)).toBeNull()
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', hop1] } }, base)).toBeNull()
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', dangling] } }, base)).toBeNull()
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', dirLink] } }, base)).toBeNull()
        // Explicit pane.agentSession pointing to non-.jsonl symlink must also refuse (even when inside sessionDir)
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi'] } }, { ...base, agentSession: evil })).toBeNull()
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi'] } }, { ...base, agentSession: hop1 })).toBeNull()
        // Valid symlink whose canonical target ends in .jsonl still works
        expect((await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', alias] } }, base))?.file).toBe(alias)
        expect((await locatePiSession({ fs, home: root, proc: { argv: ['pi'] } }, { ...base, agentSession: alias }))?.file).toBe(alias)
        // ID-based lookups (--session-id, --session <id prefix>, id-shaped agentSession) also refuse non-.jsonl symlinks
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session-id', 'evil'] } }, base)).toBeNull()
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', 'evi'] } }, base)).toBeNull()
        expect(await locatePiSession({ fs, home: root, proc: { argv: ['pi'] } }, { ...base, agentSession: 'evil' })).toBeNull()
        // Valid ID-based lookup skips bad symlinks and still resolves real .jsonl sessions
        expect((await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session-id', 'real-id'] } }, base))?.file).toBe(real)
        expect((await locatePiSession({ fs, home: root, proc: { argv: ['pi', '--session', 'real-i'] } }, base))?.file).toBe(real)
        expect((await locatePiSession({ fs, home: root, proc: { argv: ['pi'] } }, { ...base, agentSession: 'real-id' }))?.file).toBe(real)
        // SessionDir mtime guess skips a newer non-.jsonl symlink and picks the real .jsonl session
        expect((await locatePiSession({ fs, home: root, proc: { argv: ['pi'] } }, base))?.file).toBe(real)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

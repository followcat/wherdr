// OpenCode conversations, read from the user's opencode.db. 1.x (1.19.6): the
// `message` rows of a session (JSON `data`: role, model, error) and their
// `part` rows (JSON `data`: text, reasoning, tool…). 2.x (2.6.6): the
// `session_message` rows (a `type`; a user's text, an assistant's model and
// error), their parts in `session_part` (since 2.4.6) or inline in `content`,
// mapped to 1.x's shape (opencodeV2Rows). A session in `session_v2` is read
// from the 2.x tables, else from the 1.x ones. The database is never written
// and gets no sidecars (see localOpencodeQuery). On another machine, 1.x's
// own `opencode db`, else (2.x) python3, reads it (remoteOpencodeQuery), in
// pages that each stay well under the exec reply limit.
import type { ChatResponse, ModelInfo } from '../../shared/types'
import { saidItems } from './agentMessages'
import { type MachineFs, localFs } from './fsx'
import { type OpencodeKind, opencodeQuery, opencodeTables } from './opencodeSessions'
import { type DatabaseSyncCtor, isSqliteUnsupported } from './sqliteDb'
import { type PageOptions, type PageStep, hash12 } from './stepPages'
import { createChatReplies, firstLine, modelInfo, remember, searchSteps, str } from './transcriptReader'
import { clip } from './transcriptText'

// `pid`: the pane's OpenCode process, whose binary reads a remote database.
// `kind`: Kilo's database, read remotely by `kilo db`.
export interface OpencodeLoc { db: string, session: string, pid?: number, kind?: OpencodeKind }

type Json = Record<string, any>
interface Row { mid: string, mdata: string | Json, pdata: string | Json | null }
interface V2Row { mid: string, type: string, mdata: string, pdata: string | null }
interface Doc { steps: PageStep[], size: number, gen: string, model: string | null }

// A remote stat stamp stands for the read only once it has held this long:
// with whole-second (or coarse) mtimes a write later in the same tick, at the
// same WAL size, leaves the stamp unchanged (as SETTLE_MS in transcripts.ts).
const SETTLE_MS = 1500
type Query = ReturnType<typeof opencodeQuery>

// Remote pages: rows up to PAGE_BYTES of data (the JSON reply escapes it, at
// most doubling it, under the 4 MiB exec limit). A part over ROW_BYTES keeps
// only what the view shows, each text cut one character past clip().
const PAGE_BYTES = 1536 * 1024
const PAGE_ROWS = 1000
const ROW_BYTES = 65536
const cut = (p: string) => `substr(json_extract(data, '${p}'), 1, 20001)`
const INPUT_KEYS = ['command', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'name']
const PART = `CASE WHEN length(CAST(data AS BLOB)) <= ${ROW_BYTES} THEN data ELSE json_set(
  json_remove(data, '$.text', '$.state.input', '$.state.output', '$.state.error', '$.state.title', '$.state.metadata'),
  '$.text', ${cut('$.text')}, '$.state.output', ${cut('$.state.output')}, '$.state.error', ${cut('$.state.error')}, '$.state.title', ${cut('$.state.title')},
  '$.state.input', json_object(${INPUT_KEYS.map(k => `'${k}', ${cut(`$.state.input.${k}`)}`).join(', ')},
    'questions', json_array(json_object('question', ${cut('$.state.input.questions[0].question')}))),
  '$.state.metadata', json_object('answers', json(json_extract(data, '$.state.metadata.answers')))) END`
const MESSAGE = `json_object('role', json_extract(data, '$.role'), 'modelID', json_extract(data, '$.modelID'),
  'providerID', json_extract(data, '$.providerID'), 'time', json_object('created', json_extract(data, '$.time.created')),
  'error', CASE WHEN json_extract(data, '$.error') IS NULL THEN NULL
    ELSE json_object('name', ${cut('$.error.name')}, 'data', json_object('message', ${cut('$.error.data.message')})) END)`
// One page after rowid `?`: `n` counts the rows left, so a whole last page ends the read.
const page = (cols: string, table: string) => `SELECT * FROM (SELECT *, sum(length(CAST(d AS BLOB))) OVER (ORDER BY r) AS acc,
  length(CAST(d AS BLOB)) AS len, count(*) OVER () AS n FROM (SELECT rowid AS r, ${cols} FROM ${table} WHERE session_id = ? AND rowid > ?))
  WHERE acc <= ${PAGE_BYTES} OR acc = len ORDER BY r LIMIT ${PAGE_ROWS}`
const MESSAGES = page(`id AS mid, time_created AS t, ${MESSAGE} AS d`, 'message')
const PARTS = page(`id AS pid, message_id AS mid, ${PART} AS d`, 'part')
// 2.x: a part (of `session_part`, or of a message's inline `content`) over
// ROW_BYTES keeps its text, a tool's input keys, joined output and error.
const cutOf = (col: string, p: string) => `substr(json_extract(${col}, '${p}'), 1, 20001)`
const PART_V2 = (col: string) => `CASE WHEN length(CAST(${col} AS BLOB)) <= ${ROW_BYTES} THEN ${col} ELSE json_set(
  json_remove(${col}, '$.text', '$.native', '$.state.input', '$.state.content', '$.state.error', '$.state.metadata'),
  '$.text', ${cutOf(col, '$.text')}, '$.state.error', json_object('message', ${cutOf(col, '$.state.error.message')}),
  '$.state.content', json_array(json_object('type', 'text', 'text',
    (SELECT substr(group_concat(json_extract(c.value, '$.text'), char(10)), 1, 20001) FROM json_each(${col}, '$.state.content') c))),
  '$.state.input', json_object(${INPUT_KEYS.map(k => `'${k}', ${cutOf(col, `$.state.input.${k}`)}`).join(', ')},
    'questions', json_array(json_object('question', ${cutOf(col, '$.state.input.questions[0].question')}))),
  '$.state.metadata', json_object('answers', json(json_extract(${col}, '$.state.metadata.answers')))) END`
const MESSAGE_V2 = `CASE WHEN length(CAST(data AS BLOB)) <= ${ROW_BYTES} THEN data ELSE json_set(
  json_remove(data, '$.text', '$.content', '$.error', '$.summary', '$.native', '$.snapshot', '$.files'),
  '$.text', ${cut('$.text')}, '$.error', CASE WHEN json_extract(data, '$.error') IS NULL THEN NULL
    ELSE json_object('type', ${cut('$.error.type')}, 'message', ${cut('$.error.message')}) END,
  '$.content', (SELECT json_group_array(json(${PART_V2('e.value')})) FROM json_each(data, '$.content') e)) END`
const MESSAGES_V2 = page(`id AS mid, seq AS t, type, ${MESSAGE_V2} AS d`, 'session_message')
const PARTS_V2 = page(`message_id AS mid, ordinal AS o, ${PART_V2('data')} AS d`, 'session_part')

async function pages<T extends { r: number, n: number }>(query: Query, sql: string, session: string): Promise<T[]> {
  const all: T[] = []
  for (let after = -1; ;) {
    const rows = await query<T>(sql, [session, after])
    all.push(...rows)
    if (!rows.length || rows.length >= rows[0]!.n) return all
    after = rows.at(-1)!.r
  }
}

// The rows of the local JOIN, in its order (message time and id, part id).
async function remoteRows(query: Query, session: string): Promise<Row[]> {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const msgs = await pages<{ r: number, n: number, mid: string, t: number, d: string }>(query, MESSAGES, session)
  const parts = await pages<{ r: number, n: number, pid: string, mid: string, d: string }>(query, PARTS, session)
  const byMsg = new Map<string, typeof parts>()
  for (const p of parts) byMsg.set(p.mid, [...byMsg.get(p.mid) || [], p])
  return msgs.sort((a, b) => a.t - b.t || cmp(a.mid, b.mid)).flatMap((m): Row[] => {
    const ps = (byMsg.get(m.mid) || []).sort((a, b) => cmp(a.pid, b.pid))
    return ps.length ? ps.map(p => ({ mid: m.mid, mdata: m.d, pdata: p.d })) : [{ mid: m.mid, mdata: m.d, pdata: null }]
  })
}
// The rows of the local 2.x JOIN, in its order (message seq, part ordinal).
async function remoteV2Rows(query: Query, session: string, stored: boolean): Promise<V2Row[]> {
  const msgs = await pages<{ r: number, n: number, mid: string, t: number, type: string, d: string }>(query, MESSAGES_V2, session)
  const parts = stored ? await pages<{ r: number, n: number, mid: string, o: number, d: string }>(query, PARTS_V2, session) : []
  const byMsg = new Map<string, typeof parts>()
  for (const p of parts) byMsg.set(p.mid, [...byMsg.get(p.mid) || [], p])
  return msgs.sort((a, b) => a.t - b.t).flatMap((m): V2Row[] => {
    const ps = (byMsg.get(m.mid) || []).sort((a, b) => a.o - b.o)
    const row = { mid: m.mid, type: m.type, mdata: m.d }
    return ps.length ? ps.map(p => ({ ...row, pdata: p.d })) : [{ ...row, pdata: null }]
  })
}
const parse = (s: string | Json | null): Json => {
  if (s && typeof s === 'object') return s
  try { const v = JSON.parse(s || ''); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
const iso = (t: unknown) => (typeof t === 'number' && Number.isFinite(t) ? new Date(t).toISOString() : null)

// What a tool call shows on its line: the command, OpenCode's own title (a
// path relative to the project, a description), the first question, a target.
export function opencodeToolSummary(tool: string, state: Json): string {
  const input: Json = state.input && typeof state.input === 'object' ? state.input : {}
  if (str(input.command).trim()) return firstLine(input.command)
  if (str(state.title).trim()) return firstLine(state.title)
  const question = Array.isArray(input.questions) ? str(input.questions[0]?.question) : ''
  if (question.trim()) return firstLine(question)
  for (const k of ['filePath', 'path', 'pattern', 'url', 'query', 'description', 'name']) if (str(input[k]).trim()) return firstLine(input[k])
  return tool
}

function toolOutput(tool: string, state: Json): { out?: string, error?: true } {
  if (state.status === 'error') return { out: clip(str(state.error) || 'Error'), error: true }
  if (state.status !== 'completed') return {}
  const answers = tool === 'question' && Array.isArray(state.metadata?.answers) ? state.metadata.answers : null
  const out = answers ? answers.map((a: unknown) => (Array.isArray(a) ? a.join(', ') : str(a))).join('\n') : str(state.output)
  return out ? { out: clip(out) } : {}
}

// A 2.x part in 1.x's shape: a tool's `name`, `id`, output `content` and
// `error.message`; a reasoning's `time.created`/`completed`.
function v2Part(p: Json): Json {
  if (p.type === 'reasoning') return { ...p, time: { start: p.time?.created, end: p.time?.completed } }
  if (p.type !== 'tool') return p
  const st: Json = p.state && typeof p.state === 'object' ? p.state : {}
  const content = Array.isArray(st.content) ? st.content : []
  const output = content.map((c: Json) => (c?.type === 'text' ? str(c.text) : '')).filter(Boolean).join('\n')
  return { type: 'tool', tool: p.name, callID: p.id, time: { start: p.time?.created },
    state: { ...st, output, error: str(st.error?.message) || output } }
}

// 2.x rows (one per message and stored part, in `seq` and `ordinal` order) as
// 1.x rows: user and assistant messages and compactions; every other type
// (idle, system, synthetic, agent or model switches…) shows nothing.
export function opencodeV2Rows(rows: V2Row[]): Row[] {
  return rows.flatMap((r): Row[] => {
    const m = parse(r.mdata)
    const time = { created: m.time?.created }
    if (r.type === 'user') return [{ mid: r.mid, mdata: { role: 'user', time }, pdata: { type: 'text', text: str(m.text) } }]
    if (r.type === 'compaction') return m.status === 'completed' ? [{ mid: r.mid, mdata: { role: 'assistant', time }, pdata: { type: 'compaction' } }] : []
    if (r.type !== 'assistant') return []
    const msg = { role: 'assistant', time, modelID: m.model?.id, providerID: m.model?.providerID,
      error: m.error ? { name: m.error.type, data: { message: m.error.message } } : undefined }
    const parts = r.pdata != null ? [parse(r.pdata)] : Array.isArray(m.content) ? m.content : []
    return parts.length ? parts.map((p: Json) => ({ mid: r.mid, mdata: msg, pdata: v2Part(p) })) : [{ mid: r.mid, mdata: msg, pdata: null }]
  })
}

// One step per message, numbered from 1 in the session's order.
export function opencodeSteps(rows: Row[]): { steps: PageStep[], model: string | null } {
  const steps: PageStep[] = []
  let model: string | null = null
  let cur = null as { id: string, msg: Json, step: PageStep } | null
  const flush = (done: typeof cur) => {
    if (!done) return
    const { msg, step } = done
    const err = msg.role === 'assistant' && msg.error ? str(msg.error.data?.message) || str(msg.error.name) : ''
    if (err) step.items.push({ role: 'notice', name: 'error', text: clip(err), ts: iso(msg.time?.created), ref: `${step.idx}:e`, error: true })
    if (step.items.length) { step.fp = hash12(JSON.stringify(step.items)); steps.push(step) }
  }
  let n = 0
  for (const r of rows) {
    if (cur?.id !== r.mid) {
      flush(cur)
      const msg = parse(r.mdata)
      if (msg.role === 'assistant' && str(msg.modelID)) model = msg.providerID ? `${msg.providerID}/${msg.modelID}` : msg.modelID
      cur = { id: r.mid, msg, step: { idx: ++n, fp: '', items: [] } }
    }
    if (r.pdata == null) continue
    const { msg, step } = cur
    const part = parse(r.pdata)
    const ts = iso(part.time?.start ?? msg.time?.created)
    const ref = `${step.idx}:${step.items.length}`
    const last = step.items.at(-1)
    if (part.type === 'text' && !part.synthetic && !part.ignored && str(part.text).trim()) {
      const role = msg.role === 'user' ? 'user' : 'assistant'
      // A user message's text parts read as one message.
      if (role === 'user' && last?.role === 'user') last.text = clip(`${last.text}\n\n${part.text}`)
      else if (role === 'user') step.items.push(...saidItems({ role, text: clip(part.text), ts, ref }, part.text))
      else step.items.push({ role, text: clip(part.text), ts, ref })
    } else if (part.type === 'reasoning' && str(part.text).trim()) {
      const ms = Number(part.time?.end) - Number(part.time?.start)
      step.items.push({ role: 'thinking', text: clip(part.text), ts, ref, ...(Number.isFinite(ms) && ms >= 0 ? { ms } : {}) })
    } else if (part.type === 'tool') {
      const tool = str(part.tool) || 'Tool'
      const state: Json = part.state && typeof part.state === 'object' ? part.state : {}
      step.items.push({ role: 'tool', name: tool, text: clip(opencodeToolSummary(tool, state)), ts, ref, ...(str(part.callID) ? { toolId: part.callID } : {}), ...toolOutput(tool, state) })
    } else if (part.type === 'compaction') {
      step.items.push({ role: 'system', text: 'Conversation compacted', ts, ref })
    }
  }
  flush(cur)
  return { steps, model }
}

export function createOpencodeTranscripts({ fs = localFs, sqlite, now = Date.now }: {
  fs?: MachineFs
  now?: () => number
  // The DatabaseSync class (tests); `null` simulates a Node without node:sqlite.
  sqlite?: DatabaseSyncCtor | null
} = {}) {
  const docs = new Map<string, { stamp: string, seen: string, doc: Doc }>()
  const reply = createChatReplies('OpenCode')
  // Remote stat stamp of each database and when this server first saw it.
  const observed = new Map<string, { seen: string, at: number }>()

  // Every OpenCode writes to the same database: the session's own rows (their
  // count and last update, through OpenCode's indexes) say whether it moved.
  async function load(loc: OpencodeLoc): Promise<Doc | null> {
    const remote = fs !== localFs
    const query = opencodeQuery(fs, loc.db, loc.pid, sqlite, loc.kind)
    const key = `${loc.db}|${loc.session}`
    // Remotely, a database and WAL that have not moved since a read made
    // after their stamp settled spare starting OpenCode again.
    let seen = ''
    if (remote) {
      const st = await fs.statMany([loc.db, `${loc.db}-wal`]).catch(() => [])
      const stamp = st[0]?.isFile ? st.map(s => (s ? `${s.size}:${s.mtimeMs}` : '-')).join('|') : ''
      const hit = docs.get(key)
      if (stamp && hit?.seen === stamp) return hit.doc
      const first = observed.get(loc.db)
      if (first?.seen !== stamp) remember(observed, loc.db, { seen: stamp, at: now() })
      else if (stamp && now() - first.at >= SETTLE_MS) seen = stamp
    }
    const tables = await opencodeTables(query)
    const stampOf = async (sessions: string, messages: string, parts: string | null) => {
      const count = (t: string) => `(SELECT count(*) || ':' || ifnull(max(time_updated), 0) FROM ${t} WHERE session_id = ?)`
      const [head] = await query<{ s: number, m: string, p: string }>(`SELECT (SELECT count(*) FROM ${sessions} WHERE id = ?) AS s,
        ${count(messages)} AS m, ${parts ? count(parts) : `''`} AS p`, parts ? [loc.session, loc.session, loc.session] : [loc.session, loc.session])
      return head?.s ? `${head.m}|${head.p}` : null
    }
    // A 2.x database (session_v2) may also hold the 1.x tables of an upgrade.
    const v2Parts = tables.has('session_part')
    let v2 = false
    let stamp: string | null = null
    if (tables.has('session_v2') && tables.has('session_message')) {
      stamp = await stampOf('session_v2', 'session_message', v2Parts ? 'session_part' : null)
      v2 = stamp != null
    }
    if (!v2 && tables.has('session')) stamp = await stampOf('session', 'message', 'part')
    if (stamp == null) { docs.delete(key); return null }
    stamp = `${v2 ? 2 : 1}|${stamp}`
    const hit = docs.get(key)
    if (hit?.stamp === stamp) { hit.seen = seen; return hit.doc }
    // One statement: one consistent snapshot of the messages and their parts.
    const rows = remote ? (v2 ? opencodeV2Rows(await remoteV2Rows(query, loc.session, v2Parts)) : await remoteRows(query, loc.session))
      : v2 ? opencodeV2Rows(await query<V2Row>(v2Parts
        ? `SELECT m.id AS mid, m.type AS type, m.data AS mdata, p.data AS pdata FROM session_message m
          LEFT JOIN session_part p ON p.message_id = m.id WHERE m.session_id = ? ORDER BY m.seq, p.ordinal`
        : `SELECT id AS mid, type, data AS mdata, NULL AS pdata FROM session_message WHERE session_id = ? ORDER BY seq`, [loc.session]))
      : await query<Row>(`SELECT m.id AS mid, m.data AS mdata, p.data AS pdata FROM message m
      LEFT JOIN part p ON p.message_id = m.id WHERE m.session_id = ? ORDER BY m.time_created, m.id, p.id`, [loc.session])
    const { steps, model } = opencodeSteps(rows)
    const doc = { steps, size: steps.at(-1)?.idx ?? 0, gen: hash12(steps.map(s => s.fp).join('|')), model }
    remember(docs, key, { stamp, seen, doc })
    return doc
  }

  // A busy or moving database: an unchanged client keeps its view.
  const chat = (loc: OpencodeLoc, opts: PageOptions = {}): Promise<ChatResponse> =>
    reply(`${loc.db}|${loc.session}`, { session: loc.session, file: loc.session }, opts, () => load(loc), e =>
      isSqliteUnsupported(e) ? { available: false, reason: 'unsupported' } : undefined)

  async function search(loc: OpencodeLoc, text: string, deadline: number) {
    const doc = Date.now() < deadline ? await load(loc).catch(e => { if (isSqliteUnsupported(e)) return null; throw e }) : null
    return doc ? searchSteps(doc.steps, text, deadline, 'opencode') : { hits: [], limited: Date.now() >= deadline, kind: 'opencode' }
  }

  async function model(loc: OpencodeLoc): Promise<ModelInfo | null> {
    const doc = await load(loc).catch(() => null)
    return modelInfo(doc?.model)
  }

  return { chat, search, model }
}

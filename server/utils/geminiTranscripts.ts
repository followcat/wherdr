// Gemini CLI conversations (google-gemini/gemini-cli 0.74), read from the
// session's JSONL file (geminiSessions.ts picks it). The file only grows:
// each line is the metadata, a message (`{id, type, content, toolCalls…}`,
// appended again with the same id as it progresses), or an edit of the list
// (`$set`, `$rewindTo`, `$patch`), replayed in order as Gemini's own
// createJsonlRecordAccumulator does (core/src/services/chatRecordingService.ts).
// New bytes are read from where the last read stopped, in 2 MiB chunks: one
// remote read is one reply, under machine.exec's 4 MiB. Each message is kept
// trimmed to what the view shows.
import path from 'node:path'
import type { ChatItem, ChatResponse, ModelInfo } from '../../shared/types'
import { saidItems } from './agentMessages'
import { type MachineFs, localFs } from './fsx'
import { type PageOptions, type PageStep, hash12 } from './stepPages'
import { createChatReplies, firstLine, isMissing, modelInfo, remember, searchSteps, str } from './transcriptReader'
import { clip } from './transcriptText'

export interface GeminiLoc { file: string, session: string }

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Tool { id: string, name: string, title: string, status: string, display: string, result: string }
interface Msg { id: string, type: string, ts: string | null, text: string, thoughts: string[], model: string, tools: Tool[] }
interface Doc { ino?: number, size: number, read: number, msgs: Map<string, Msg>, steps?: PageStep[], gen?: string }

const CHUNK = 2 * 1024 * 1024
// A session past this is not read (a host may be a Raspberry Pi).
const MAX_BYTES = 64 * 1024 * 1024
// User content Gemini's own session list hides (core/src/utils/sessionUtils.ts).
const HIDDEN = /^(?:\/|\?|<session_context>|<hook_context>)/


// A PartListUnion's text: a string, a part, or a list of them.
export function partsText(v: unknown): string {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(partsText).filter(Boolean).join('')
  return v && typeof v === 'object' ? str((v as Json).text) : ''
}

// A tool's result as the model got it: its functionResponse output or error.
export function resultText(v: unknown): string {
  const parts = Array.isArray(v) ? v : v ? [v] : []
  return parts.map((p: Json) => {
    const r = p?.functionResponse?.response
    return r ? str(r.output) || str(r.error) || (typeof r === 'object' ? '' : String(r)) : str(p?.text)
  }).filter(Boolean).join('\n')
}

export function geminiToolSummary(name: string, args: unknown): string {
  const a: Json = args && typeof args === 'object' ? args as Json : {}
  if (Array.isArray(a.questions)) return firstLine(str(a.questions[0]?.question)) || name
  for (const k of ['command', 'file_path', 'dir_path', 'path', 'pattern', 'query', 'url', 'prompt', 'description']) if (str(a[k]).trim()) return firstLine(a[k])
  return name
}

function slimTool(t: Json): Tool {
  const name = str(t.name) || 'tool'
  const d = t.resultDisplay
  // A string is markdown, a fileDiff object an edit; the shell's cell grid is
  // read from the result the model got instead.
  const display = typeof d === 'string' ? d : d && typeof d === 'object' && typeof d.fileDiff === 'string' ? d.fileDiff : ''
  return { id: str(t.id), name: str(t.displayName) || name, title: str(t.description).trim() ? firstLine(t.description) : geminiToolSummary(name, t.args), status: str(t.status), display: clip(display), result: clip(resultText(t.result)) }
}

function slim(r: Json): Msg {
  return {
    id: r.id,
    type: str(r.type),
    ts: str(r.timestamp) || null,
    // The user's whole: an agent's message is cut inside its wrapper (saidItems).
    text: r.type === 'user' ? partsText(r.displayContent ?? r.content) : clip(partsText(r.displayContent ?? r.content)),
    thoughts: (Array.isArray(r.thoughts) ? r.thoughts : []).map((t: Json) => [str(t?.subject), str(t?.description)].filter(s => s.trim()).join('\n\n')).filter(Boolean),
    model: str(r.model),
    tools: (Array.isArray(r.toolCalls) ? r.toolCalls : []).filter((t: unknown) => t && typeof t === 'object').map(slimTool),
  }
}

function patch(msgs: Map<string, Msg>, p: Json) {
  const m = typeof p?.id === 'string' ? msgs.get(p.id) : undefined
  if (!m) return
  if (p.content !== undefined) m.text = m.type === 'user' ? partsText(p.content) : clip(partsText(p.content))
  for (const tp of Array.isArray(p.toolCalls) ? p.toolCalls : []) {
    const t = m.tools.find(x => x.id === tp?.id)
    if (t && 'result' in tp) t.result = clip(resultText(tp.result))
  }
}

/** Replays one JSONL record onto the message list, as Gemini does. */
export function applyGeminiRecord(msgs: Map<string, Msg>, r: Json) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return
  if (typeof r.$rewindTo === 'string') {
    // That message and every later one go; an unknown id empties the list.
    const ids = [...msgs.keys()]
    const at = ids.indexOf(r.$rewindTo)
    if (at < 0) msgs.clear()
    else for (const id of ids.slice(at)) msgs.delete(id)
  } else if (r.$patch && typeof r.$patch === 'object') {
    const p = r.$patch
    if (typeof p.id === 'string') patch(msgs, p)
    for (const u of Array.isArray(p.updates) ? p.updates : []) patch(msgs, u)
    for (const id of Array.isArray(p.removeIds) ? p.removeIds : []) if (typeof id === 'string') msgs.delete(id)
    if (Array.isArray(p.orderIds)) {
      const ordered = p.orderIds.filter((id: unknown) => typeof id === 'string' && msgs.has(id)) as string[]
      const set = new Set(ordered)
      const all = [...msgs.entries()]
      msgs.clear()
      for (const [id, m] of all) if (!set.has(id)) msgs.set(id, m)
      for (const id of ordered) msgs.set(id, all.find(e => e[0] === id)![1])
    }
  } else if (typeof r.id === 'string') {
    // A Map keeps the first-seen place of an id set again.
    msgs.set(r.id, slim(r))
  } else if (r.$set && typeof r.$set === 'object' && Array.isArray(r.$set.messages)) {
    msgs.clear()
    for (const m of r.$set.messages) if (m && typeof m.id === 'string') msgs.set(m.id, slim(m))
  }
}

export function toolItem(t: Tool, ts: string | null, ref: string): ChatItem {
  const item: ChatItem = { role: 'tool', name: t.name, text: clip(t.title), ts, ref, ...(t.id ? { toolId: t.id } : {}) }
  const out = t.display || t.result
  if (t.status === 'error') return { ...item, out: out || 'Error', error: true }
  if (t.status === 'cancelled') return { ...item, out: out || 'Cancelled' }
  return t.status === 'success' && out ? { ...item, out } : item
}

/** One step per shown message, numbered from 1 in the session's order. */
export function geminiSteps(msgs: Iterable<Msg>): PageStep[] {
  const steps: PageStep[] = []
  let n = 0
  for (const m of msgs) {
    const step: PageStep = { idx: ++n, fp: '', items: [] }
    const ref = () => `${step.idx}:${step.items.length}`
    const ts = m.ts
    if (m.type === 'user') {
      if (m.text.trim() && !HIDDEN.test(m.text.trim())) step.items.push(...saidItems({ role: 'user', text: clip(m.text), ts, ref: ref() }, m.text))
    } else if (m.type === 'gemini') {
      for (const t of m.thoughts) step.items.push({ role: 'thinking', text: clip(t), ts, ref: ref() })
      if (m.text.trim()) step.items.push({ role: 'assistant', text: m.text, ts, ref: ref() })
      for (const t of m.tools) step.items.push(toolItem(t, ts, ref()))
    } else if (['info', 'warning', 'error'].includes(m.type) && m.text.trim()) {
      step.items.push({ role: 'notice', name: m.type, text: m.text, ts, ref: ref(), ...(m.type === 'error' ? { error: true } : {}) })
    }
    if (step.items.length) { step.fp = hash12(JSON.stringify(step.items)); steps.push(step) }
  }
  return steps
}

/**
 * Parses each whole JSONL line between `from` and `size`, skipping malformed
 * ones; returns where the last whole line ends.
 */
export async function readRecords(fs: MachineFs, file: string, from: number, size: number, onRecord: (r: Json) => void): Promise<number> {
  let read = from
  let carry: Buffer = Buffer.alloc(0)
  for (let at = from; at < size;) {
    const chunk = await fs.read(file, at, Math.min(CHUNK, size - at))
    if (!chunk.length) break
    const bufStart = at - carry.length
    at += chunk.length
    const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk
    const last = buf.lastIndexOf(10)
    if (last < 0) { carry = buf; continue }
    for (const line of buf.subarray(0, last).toString('utf8').split('\n')) {
      if (!line.trim()) continue
      try { onRecord(JSON.parse(line)) } catch { /* a malformed line, skipped as the agents do */ }
    }
    read = bufStart + last + 1
    carry = buf.subarray(last + 1)
  }
  return read
}

export function createGeminiTranscripts({ fs = localFs }: { fs?: MachineFs } = {}) {
  const docs = new Map<string, Doc>()
  const reply = createChatReplies('Gemini')

  // Reads what was appended since the last read; a shrunk or replaced file
  // (another inode) is read again from its start.
  async function load(file: string): Promise<Doc> {
    const st = await fs.stat(file)
    if (!st.isFile) throw Object.assign(new Error('not a file'), { code: 'ENOENT' })
    if (st.size > MAX_BYTES) throw new Error('Gemini session exceeds the supported size')
    let doc = docs.get(file)
    if (!doc || st.size < doc.read || (doc.ino !== undefined && st.ino !== undefined && st.ino !== doc.ino)) doc = { ino: st.ino, size: 0, read: 0, msgs: new Map() }
    if (st.size === doc.size) { remember(docs, file, doc); return doc }
    // Applied to a copy: a failed read leaves the kept list as it was.
    const msgs = new Map([...doc.msgs].map(([id, m]) => [id, { ...m, tools: m.tools.map(t => ({ ...t })) }]))
    const read = await readRecords(fs, file, doc.read, st.size, r => applyGeminiRecord(msgs, r))
    const next: Doc = { ino: st.ino, size: st.size, read, msgs }
    remember(docs, file, next)
    return next
  }

  async function steps(file: string) {
    const doc = await load(file)
    if (!doc.steps) {
      doc.steps = geminiSteps(doc.msgs.values())
      doc.gen = hash12(doc.steps.map(s => s.fp).join('|'))
    }
    return { doc, steps: doc.steps, gen: doc.gen! }
  }

  // A dropped connection: an unchanged client keeps its view.
  const chat = (loc: GeminiLoc, opts: PageOptions = {}): Promise<ChatResponse> =>
    reply(loc.file, { session: loc.session, file: path.posix.basename(loc.file) }, opts,
      () => steps(loc.file).then(s => ({ steps: s.steps, size: s.doc.read, gen: s.gen })),
      e => { if (!isMissing(e)) return; docs.delete(loc.file); return { available: false, reason: 'not_found' } })

  async function search(loc: GeminiLoc, text: string, deadline: number) {
    const all = Date.now() < deadline ? (await steps(loc.file).catch(e => { if (isMissing(e)) return null; throw e }))?.steps : undefined
    return all ? searchSteps(all, text, deadline, 'gemini') : { hits: [], limited: true, kind: 'gemini' }
  }

  async function model(loc: GeminiLoc): Promise<ModelInfo | null> {
    const doc = await load(loc.file).catch(() => null)
    const id = doc ? [...doc.msgs.values()].reverse().find(m => m.model)?.model : null
    return modelInfo(id)
  }

  return { chat, search, model }
}

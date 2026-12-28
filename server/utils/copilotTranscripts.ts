// GitHub Copilot CLI conversations, read from the session's event log
// `session-state/<id>/events.jsonl` (copilotSessions.ts picks it). Each line
// is one event `{type, id, parentId, timestamp, data}` of the
// @github/copilot-sdk session-event schema (generated/session-events.d.ts);
// the log only grows. Ephemeral events (streaming deltas) are never written,
// and events of a sub-agent (`agentId`) are its own conversation, left out: its
// `task` tool call shows in the main one. A rewind or a truncation of the
// history rewrites the file (its `session.snapshot_rewind` notice is
// ephemeral), maybe to the same inode and size or larger: the checksum of
// every byte read so far, taken where the file is, must be unchanged to read
// on from there, else it is read again from its start. Read like Gemini's: incrementally, in 2 MiB chunks, each event
// trimmed to what the view shows. Not checked against a real Copilot log yet.
import path from 'node:path'
import type { ChatResponse, ModelInfo } from '../../shared/types'
import { saidItems } from './agentMessages'
import { type MachineFs, localFs } from './fsx'
import { type Tool, geminiToolSummary, readRecords, toolItem } from './geminiTranscripts'
import { type PageOptions, type PageStep, hash12 } from './stepPages'
import { createChatReplies, firstLine, isMissing, modelInfo, remember, searchSteps, str } from './transcriptReader'
import { clip } from './transcriptText'

export interface CopilotLoc { file: string, session: string }

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Call { id: string, name: string, title: string }
type Ev =
  | { kind: 'user', ts: string | null, text: string }
  | { kind: 'assistant', ts: string | null, text: string, thought: string, api: string, model: string, calls: Call[] }
  | { kind: 'reasoning', ts: string | null, text: string, api: string }
  | { kind: 'start', ts: string | null, call: Call }
  | { kind: 'done', ts: string | null, id: string, status: string, display: string, result: string }
  | { kind: 'notice', ts: string | null, name: string, text: string }
  | { kind: 'model', ts: string | null, model: string }
interface Doc { ino?: number, size: number, mtimeMs: number, read: number, prefix: string | null, evs: Map<string, Ev>, steps?: PageStep[], gen?: string }

const MAX_BYTES = 64 * 1024 * 1024
// Copilot's own bookkeeping call, shown by it as the turn's status line.
const HIDDEN_TOOLS = new Set(['report_intent'])

function call(id: unknown, name: unknown, args: unknown, summary: unknown): Call {
  const n = str(name) || 'tool'
  const a: Json = args && typeof args === 'object' ? args as Json : {}
  const title = str(a.question).trim() ? firstLine(a.question) : geminiToolSummary(n, a)
  return { id: str(id), name: n, title: title === n && str(summary).trim() ? firstLine(str(summary)) : title }
}

function slim(r: Json): Ev | null {
  const d: Json = r.data && typeof r.data === 'object' ? r.data : {}
  const ts = str(r.timestamp) || null
  switch (r.type) {
    // A skill's hidden injection (`source: skill-…`) is not what the user typed.
    case 'user.message': return /^skill-/.test(str(d.source)) ? null : { kind: 'user', ts, text: str(d.content) }
    case 'assistant.message': return {
      kind: 'assistant', ts, text: clip(str(d.content)), thought: clip(str(d.reasoningText)), api: str(d.apiCallId), model: str(d.model),
      calls: (Array.isArray(d.toolRequests) ? d.toolRequests : []).filter((t: unknown) => t && typeof t === 'object')
        .map((t: Json) => call(t.toolCallId, t.name, t.arguments, t.intentionSummary ?? t.toolTitle)),
    }
    case 'assistant.reasoning': return { kind: 'reasoning', ts, text: clip(str(d.content)), api: str(d.apiCallId) }
    case 'tool.execution_start': return { kind: 'start', ts, call: call(d.toolCallId, d.toolName, d.arguments, d.toolTitle) }
    case 'tool.execution_complete': return {
      kind: 'done', ts, id: str(d.toolCallId), status: d.success === true ? 'success' : 'error',
      // detailedContent keeps diffs whole; content is what the model got.
      display: clip(str(d.result?.detailedContent)), result: clip(str(d.result?.content) || str(d.error?.message)),
    }
    case 'session.error': case 'session.warning': return { kind: 'notice', ts, name: r.type === 'session.error' ? 'error' : 'warning', text: str(d.message) }
    case 'session.start': return { kind: 'model', ts, model: str(d.selectedModel) }
    case 'session.model_change': return { kind: 'model', ts, model: str(d.newModel) }
  }
  return null
}

/** Adds one event of the log. */
export function applyCopilotEvent(evs: Map<string, Ev>, r: Json) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.id !== 'string' || r.ephemeral === true) return
  if (r.agentId || r.data?.parentToolCallId) return
  const ev = slim(r)
  if (ev) evs.set(r.id, ev)
}

/** One step per shown event, numbered from 1 in the log's order. */
export function copilotSteps(evs: Iterable<Ev>): PageStep[] {
  const list = [...evs]
  const done = new Map<string, Ev & { kind: 'done' }>()
  const requested = new Set<string>()
  const reasoned = new Set<string>()
  for (const e of list) {
    if (e.kind === 'done' && e.id) done.set(e.id, e)
    if (e.kind === 'assistant') { for (const c of e.calls) requested.add(c.id); if (e.thought.trim() && e.api) reasoned.add(e.api) }
  }
  const tool = (c: Call, ts: string | null, ref: string) => {
    const r = done.get(c.id)
    const t: Tool = { id: c.id, name: c.name, title: c.title, status: r?.status || '', display: r?.display || '', result: r?.result || '' }
    return toolItem(t, ts, ref)
  }
  const steps: PageStep[] = []
  let n = 0
  for (const e of list) {
    const step: PageStep = { idx: ++n, fp: '', items: [] }
    const ref = () => `${step.idx}:${step.items.length}`
    if (e.kind === 'user' && e.text.trim()) step.items.push(...saidItems({ role: 'user', text: clip(e.text), ts: e.ts, ref: ref() }, e.text))
    // Reasoning logged on its own, unless its message carries it already.
    else if (e.kind === 'reasoning' && e.text.trim() && !(e.api && reasoned.has(e.api))) step.items.push({ role: 'thinking', text: e.text, ts: e.ts, ref: ref() })
    else if (e.kind === 'assistant') {
      if (e.thought.trim()) step.items.push({ role: 'thinking', text: e.thought, ts: e.ts, ref: ref() })
      if (e.text.trim()) step.items.push({ role: 'assistant', text: e.text, ts: e.ts, ref: ref() })
      for (const c of e.calls) if (!HIDDEN_TOOLS.has(c.name)) step.items.push(tool(c, e.ts, ref()))
    // A tool the model did not ask for (a shell command the user ran).
    } else if (e.kind === 'start' && e.call.id && !requested.has(e.call.id) && !HIDDEN_TOOLS.has(e.call.name)) step.items.push(tool(e.call, e.ts, ref()))
    else if (e.kind === 'notice' && e.text.trim()) step.items.push({ role: 'notice', name: e.name, text: e.text, ts: e.ts, ref: ref(), ...(e.name === 'error' ? { error: true } : {}) })
    if (step.items.length) { step.fp = hash12(JSON.stringify(step.items)); steps.push(step) }
  }
  return steps
}

export function createCopilotTranscripts({ fs = localFs }: { fs?: MachineFs } = {}) {
  const docs = new Map<string, Doc>()
  const reply = createChatReplies('Copilot')

  // A checksum of the first `len` bytes, or null when the machine cannot take one.
  const prefixOf = (file: string, len: number) => fs.digest && len ? fs.digest(file, len) : Promise.resolve(null)

  // What was appended since the last read; a file shrunk, replaced or
  // rewritten before the read offset (or that cannot be checked) is read
  // again from its start.
  async function load(file: string): Promise<Doc> {
    const st = await fs.stat(file)
    if (!st.isFile) throw Object.assign(new Error('not a file'), { code: 'ENOENT' })
    if (st.size > MAX_BYTES) throw new Error('Copilot session exceeds the supported size')
    const fresh = (): Doc => ({ ino: st.ino, size: 0, mtimeMs: 0, read: 0, prefix: null, evs: new Map() })
    let doc = docs.get(file)
    if (!doc || st.size < doc.read || (doc.ino !== undefined && st.ino !== undefined && st.ino !== doc.ino)) doc = fresh()
    // A whole-second mtime may be a coarse stat's (fsx STAT_SCRIPT's
    // fallback): a rewrite within that second keeps it, so only a finer one
    // proves the file unchanged; else the checksum decides.
    if (st.size === doc.size && st.mtimeMs === doc.mtimeMs && st.mtimeMs % 1000 !== 0) { remember(docs, file, doc); return doc }
    if (doc.read && (doc.prefix === null || await prefixOf(file, doc.read) !== doc.prefix)) doc = fresh()
    else if (doc.read && st.size === doc.size && doc.read === doc.size) { doc.mtimeMs = st.mtimeMs; remember(docs, file, doc); return doc }
    // Events are replaced, never changed: a failed read leaves the kept map as it was.
    const evs = new Map(doc.evs)
    const read = await readRecords(fs, file, doc.read, st.size, r => applyCopilotEvent(evs, r))
    const next: Doc = { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, read, prefix: read === doc.read ? doc.prefix : await prefixOf(file, read), evs }
    remember(docs, file, next)
    return next
  }

  async function steps(file: string) {
    const doc = await load(file)
    if (!doc.steps) {
      doc.steps = copilotSteps(doc.evs.values())
      doc.gen = hash12(doc.steps.map(s => s.fp).join('|'))
    }
    return { doc, steps: doc.steps, gen: doc.gen! }
  }

  const chat = (loc: CopilotLoc, opts: PageOptions = {}): Promise<ChatResponse> =>
    reply(loc.file, { session: loc.session, file: path.posix.basename(loc.file) }, opts,
      () => steps(loc.file).then(s => ({ steps: s.steps, size: s.doc.read, gen: s.gen })),
      e => { if (!isMissing(e)) return; docs.delete(loc.file); return { available: false, reason: 'not_found' } })

  async function search(loc: CopilotLoc, text: string, deadline: number) {
    const all = Date.now() < deadline ? (await steps(loc.file).catch(e => { if (isMissing(e)) return null; throw e }))?.steps : undefined
    return all ? searchSteps(all, text, deadline, 'copilot') : { hits: [], limited: true, kind: 'copilot' }
  }

  // The last model a reply names, else the last one chosen.
  async function model(loc: CopilotLoc): Promise<ModelInfo | null> {
    const doc = await load(loc.file).catch(() => null)
    const ev = doc ? [...doc.evs.values()].reverse().find(e => (e.kind === 'assistant' || e.kind === 'model') && e.model) : null
    return modelInfo(ev && 'model' in ev ? ev.model : null)
  }

  return { chat, search, model }
}

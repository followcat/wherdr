// Qwen Code conversations (QwenLM/qwen-code 0.32), read from the session's
// JSONL file (qwenSessions.ts picks it). Each line is a record `{uuid,
// parentUuid, type, subtype, message, toolCallResult, model}` whose message is
// Gemini's Content (`{role, parts}`); a uuid seen again adds its parts, and the
// conversation shown is the walk up from the last conversation record, as
// Qwen's own reader does (core/src/utils/transcript-records.ts
// aggregateTranscriptRecordFragments, walkTranscriptUuidChain). Read like
// Gemini's: incrementally, in 2 MiB chunks, each record trimmed to what the
// view shows.
import path from 'node:path'
import type { ChatResponse, ModelInfo } from '../../shared/types'
import { saidItems } from './agentMessages'
import { type MachineFs, localFs } from './fsx'
import { type Tool, geminiToolSummary, partsText, readRecords, resultText, toolItem } from './geminiTranscripts'
import { type PageOptions, type PageStep, hash12 } from './stepPages'
import { createChatReplies, isMissing, modelInfo, remember, searchSteps, str } from './transcriptReader'
import { clip } from './transcriptText'

export interface QwenLoc { file: string, session: string }

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Call { id: string, name: string, title: string }
interface Result { status: string, display: string, result: string }
interface Rec { parent: string | null, type: string, subtype: string, ts: string | null, model: string, text: string, thoughts: string[], calls: Call[], callId: string, result: Result | null }
interface Doc { ino?: number, size: number, read: number, recs: Map<string, Rec>, leaf: string | null, steps?: PageStep[], gen?: string }

const MAX_BYTES = 64 * 1024 * 1024
// System records outside the conversation: they never move its end.
const SIDE = /^(?:session_sources_snapshot|generated_ui_state|managed_session_\w+|session_artifact_(?:event|snapshot))$/

// A hook's context appended to a prompt (transcript-records.ts isUserPromptSubmitContextPartText).
const OPEN = '<qwen:user-prompt-submit-context>'
const CLOSE = '</qwen:user-prompt-submit-context>'
function isHookContext(part: Json | undefined): boolean {
  const t = typeof part?.text === 'string' ? part.text.trim() : ''
  if (!t.startsWith(`${OPEN}\n`) || !t.endsWith(`\n${CLOSE}`)) return false
  const body = t.slice(OPEN.length + 1, -CLOSE.length - 1)
  return !body.includes(OPEN) && !body.includes(CLOSE)
}

// What the user typed, as Qwen shows it (projectUserTranscriptForDisplay):
// the payload's displayText of a prompt that carries hook context or of a
// message sent mid-turn, else the parts without a trailing hook context.
function userText(r: Json, parts: Json[]): string {
  const p = r.systemPayload && typeof r.systemPayload === 'object' && !Array.isArray(r.systemPayload) ? r.systemPayload : null
  const hooked = parts.length > 1 && isHookContext(parts.at(-1))
  if (p && typeof p.displayText === 'string' && (typeof p.hookContext === 'string' || hooked || r.subtype === 'mid_turn_user_message')) return p.displayText
  return partsText((!p && hooked ? parts.slice(0, -1) : parts).filter(x => !x.thought && typeof x.text === 'string'))
}

function slim(r: Json): Rec {
  const parts: Json[] = (Array.isArray(r.message?.parts) ? r.message.parts : []).filter((p: unknown) => p && typeof p === 'object')
  const t = r.toolCallResult && typeof r.toolCallResult === 'object' ? r.toolCallResult : null
  const d = t?.resultDisplay
  // A string is markdown, a fileDiff an edit, a shell result its own output.
  const display = typeof d === 'string' ? d : typeof d?.fileDiff === 'string' ? d.fileDiff : typeof d?.output === 'string' ? d.output : ''
  return {
    parent: typeof r.parentUuid === 'string' ? r.parentUuid : null,
    type: str(r.type),
    subtype: str(r.subtype),
    ts: str(r.timestamp) || null,
    model: str(r.model),
    text: r.type === 'user' ? userText(r, parts) : partsText(parts.filter(p => !p.thought && typeof p.text === 'string')),
    thoughts: parts.filter(p => p.thought && str(p.text).trim()).map(p => clip(str(p.text))),
    calls: parts.filter(p => p.functionCall && typeof p.functionCall === 'object').map(p => {
      const name = str(p.functionCall.name) || 'tool'
      return { id: str(p.functionCall.id), name, title: geminiToolSummary(name, p.functionCall.args) }
    }),
    callId: str(t?.callId),
    result: t ? { status: str(t.status), display: clip(display), result: clip(resultText(parts)) } : null,
  }
}

// Another fragment of a record: its parts follow, its first result and model stay.
function merge(a: Rec, b: Rec): Rec {
  return { ...a, text: a.text + b.text, thoughts: [...a.thoughts, ...b.thoughts], calls: [...a.calls, ...b.calls], callId: a.callId || b.callId, result: a.result || b.result, model: a.model || b.model, ts: b.ts && (!a.ts || b.ts > a.ts) ? b.ts : a.ts }
}

/** Adds one JSONL record; returns the conversation's new end, if it moved. */
export function applyQwenRecord(recs: Map<string, Rec>, r: Json): string | null {
  if (!r || typeof r !== 'object' || typeof r.uuid !== 'string' || typeof r.type !== 'string') return null
  const rec = slim(r)
  const had = recs.get(r.uuid)
  recs.set(r.uuid, had ? merge(had, rec) : rec)
  return rec.type === 'system' && SIDE.test(rec.subtype) ? null : r.uuid
}

/** One step per shown record of the branch ending at `leaf`, numbered from 1. */
export function qwenSteps(recs: Map<string, Rec>, leaf: string | null): PageStep[] {
  const chain: Rec[] = []
  const seen = new Set<string>()
  for (let id = leaf; id && !seen.has(id) && recs.has(id); id = recs.get(id)!.parent) { seen.add(id); chain.unshift(recs.get(id)!) }
  const results = new Map(chain.filter(r => r.type === 'tool_result' && r.callId && r.result).map(r => [r.callId, r.result!]))
  const steps: PageStep[] = []
  let n = 0
  for (const m of chain) {
    const step: PageStep = { idx: ++n, fp: '', items: [] }
    const ref = () => `${step.idx}:${step.items.length}`
    // Only what the user typed: agent messages, mentions, notifications are users with another subtype.
    if (m.type === 'user' && (!m.subtype || m.subtype === 'mid_turn_user_message') && m.text.trim()) step.items.push(...saidItems({ role: 'user', text: clip(m.text), ts: m.ts, ref: ref() }, m.text))
    else if (m.type === 'assistant') {
      for (const t of m.thoughts) step.items.push({ role: 'thinking', text: t, ts: m.ts, ref: ref() })
      if (m.text.trim()) step.items.push({ role: 'assistant', text: clip(m.text), ts: m.ts, ref: ref() })
      for (const c of m.calls) {
        const r = results.get(c.id)
        const tool: Tool = { id: c.id, name: c.name, title: c.title, status: r?.status || '', display: r?.display || '', result: r?.result || '' }
        step.items.push(toolItem(tool, m.ts, ref()))
      }
    }
    if (step.items.length) { step.fp = hash12(JSON.stringify(step.items)); steps.push(step) }
  }
  return steps
}

export function createQwenTranscripts({ fs = localFs }: { fs?: MachineFs } = {}) {
  const docs = new Map<string, Doc>()
  const reply = createChatReplies('Qwen Code')

  // What was appended since the last read; a shrunk or replaced file is read again.
  async function load(file: string): Promise<Doc> {
    const st = await fs.stat(file)
    if (!st.isFile) throw Object.assign(new Error('not a file'), { code: 'ENOENT' })
    if (st.size > MAX_BYTES) throw new Error('Qwen Code session exceeds the supported size')
    let doc = docs.get(file)
    if (!doc || st.size < doc.read || (doc.ino !== undefined && st.ino !== undefined && st.ino !== doc.ino)) doc = { ino: st.ino, size: 0, read: 0, recs: new Map(), leaf: null }
    if (st.size === doc.size) { remember(docs, file, doc); return doc }
    // Records are replaced, never changed: a failed read leaves the kept map as it was.
    const recs = new Map(doc.recs)
    let leaf = doc.leaf
    const read = await readRecords(fs, file, doc.read, st.size, r => { leaf = applyQwenRecord(recs, r) ?? leaf })
    const next: Doc = { ino: st.ino, size: st.size, read, recs, leaf }
    remember(docs, file, next)
    return next
  }

  async function steps(file: string) {
    const doc = await load(file)
    if (!doc.steps) {
      doc.steps = qwenSteps(doc.recs, doc.leaf)
      doc.gen = hash12(doc.steps.map(s => s.fp).join('|'))
    }
    return { doc, steps: doc.steps, gen: doc.gen! }
  }

  const chat = (loc: QwenLoc, opts: PageOptions = {}): Promise<ChatResponse> =>
    reply(loc.file, { session: loc.session, file: path.posix.basename(loc.file) }, opts,
      () => steps(loc.file).then(s => ({ steps: s.steps, size: s.doc.read, gen: s.gen })),
      e => { if (!isMissing(e)) return; docs.delete(loc.file); return { available: false, reason: 'not_found' } })

  async function search(loc: QwenLoc, text: string, deadline: number) {
    const all = Date.now() < deadline ? (await steps(loc.file).catch(e => { if (isMissing(e)) return null; throw e }))?.steps : undefined
    return all ? searchSteps(all, text, deadline, 'qwen') : { hits: [], limited: true, kind: 'qwen' }
  }

  async function model(loc: QwenLoc): Promise<ModelInfo | null> {
    const doc = await load(loc.file).catch(() => null)
    const id = doc ? [...doc.recs.values()].reverse().find(r => r.type === 'assistant' && r.model)?.model : null
    return modelInfo(id)
  }

  return { chat, search, model }
}

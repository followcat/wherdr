// The whole output of an item a list reply cut (server/utils/chatTrim.ts):
// the identity it is asked for by, and the request that brings it back.
//
// Mirrors outIdentity in server/utils/chatTrim.ts: a job's id, a tool call's
// id with the revision of its outcome (`toolAt`), or the item's `ref` in its
// transcript.
import type { ChatItem, ToolUpdate } from '#shared/types'

export interface OutRef { key: string, rev: string }

export function outRefOf(it: Pick<ChatItem, 'toolId' | 'toolAt' | 'ref' | 'job' | 'outKey'>): OutRef | null {
  if (it.job?.id) return { key: `j:${it.job.id}`, rev: '' }
  if (it.toolId) return { key: `t:${it.toolId}`, rev: it.toolAt === undefined ? '' : String(it.toolAt) }
  if (it.ref) return { key: `r:${it.ref}`, rev: '' }
  if (it.outKey) return { key: `k:${it.outKey}`, rev: '' }
  return null
}

// The whole text of one item's output: the item as the view names it, and
// where it was stored (the transcript file, so a rewritten one is refused).
export function chatOutPath(pane: string, file: string | null, ref: OutRef): string {
  const q = new URLSearchParams({ pane, id: ref.key })
  if (ref.rev) q.set('rev', ref.rev)
  if (file) q.set('file', file)
  return `/api/chat/out?${q}`
}

// What a late outcome carries as its own identity (server/utils/chatTrim.ts
// trimToolUpdates): the call's id and the update's revision.
export function updateOutRef(u: ToolUpdate): OutRef {
  return { key: `t:${u.id}`, rev: u.at === undefined ? '' : String(u.at) }
}

// The data attributes a copied selection reads to get the whole text: only on
// a cut output still showing its trimmed form (the copy handler puts the whole
// text on the clipboard; see copyFullSelection).
export function outAttrs(pane: string, file: string | null, ref: OutRef | null): Record<string, string> {
  if (!ref) return {}
  return { 'data-out-pane': pane, 'data-out-key': ref.key, ...(ref.rev ? { 'data-out-rev': ref.rev } : {}), ...(file ? { 'data-out-file': file } : {}) }
}

// The trimmed output block a selection (or the copy event's target) sits in,
// if any: its identity, for the whole text.
export function outBlockOf(node: Node | null): { pane: string, file: string | null, ref: OutRef } | null {
  const el = node && (node.nodeType === 1 ? node as Element : node.parentElement)
  const host = el?.closest<HTMLElement>('[data-out-key]')
  if (!host) return null
  const key = host.dataset.outKey!
  const pane = host.dataset.outPane!
  if (!pane || !key) return null
  return { pane, file: host.dataset.outFile || null, ref: { key, rev: host.dataset.outRev || '' } }
}

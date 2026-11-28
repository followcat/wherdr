// The whole text of one output a list reply cut (server/utils/chatTrim.ts):
// GET /api/chat/out?pane=…&id=…&rev=…[&file=…]. The view names an item the way
// it already holds it — a job's id, a tool call's id with its outcome's
// revision, or the item's `ref` (or its `outKey`) — and gets the text to keep
// on screen.
// An unknown item, another transcript, or a call whose outcome moved on (a
// newer result replaced the one the list was cut from) is refused: the client
// reloads its list rather than show text that is no longer the item's.
import path from 'node:path'

const ID = /^[tjr]:[\w.:-]{1,200}$|^k:[0-9a-f]{16}$/
const REV = /^\d{1,16}$/

export default defineApi(async (event) => {
  const q = getQuery(event)
  const p = findPane(String(q.pane || ''))
  if (!p) throw new HerdrError('bad_pane', 'Pane not found')
  const id = String(q.id || '')
  if (!ID.test(id)) throw new HerdrError('bad_ref', 'Unknown output')
  const rev = q.rev === undefined || q.rev === '' ? '' : String(q.rev)
  if (rev && !REV.test(rev)) throw new HerdrError('bad_ref', 'Unknown output')
  // The transcript the view holds: a rewrite since (another file) is another
  // conversation, and its stored outputs' identities no longer match.
  const file = q.file === undefined || q.file === '' ? null : String(q.file)
  if (file !== null && !/^[\w.-]{1,255}$/.test(file)) throw new HerdrError('bad_ref', 'Unknown output')
  if (file !== null) {
    const loc = await transcripts.locate(p)
    if (loc && path.basename(loc.file) !== file) return sendError(event, 409, { error: 'Conversation changed', code: 'stale' })
  }
  const got = chatOut.get(p.id, id, rev)
  if (got === 'stale') return sendError(event, 409, { error: 'Output changed', code: 'stale' })
  if (!got) return sendError(event, 404, { error: 'Output not kept', code: 'not_found' })
  return { text: got.text }
})

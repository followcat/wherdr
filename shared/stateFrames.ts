// /ws/events frames. A client gets the whole state when it connects, then only
// what changed: `{type:'panes', set, remove, order?, rest?}` against the last
// state sent. A whole state of many agents outgrows zlib's 32 KB window, and
// every frame then cost kilobytes on the wire (wsCompression.ts).
import type { HerdrState, Pane } from './types'

export type StateRest = Omit<HerdrState, 'panes'>
export interface PanesFrame {
  type: 'panes'
  // Changed or new panes, whole.
  set: Pane[]
  // Panes gone.
  remove: string[]
  // Every pane id in order, only when the order (or the set of ids) changed.
  order?: string[]
  // Everything but the panes, only when it changed.
  rest?: StateRest
}

// Server side: each pane serialized once, the whole state and the frame built from
// those pieces. `next` returns null when nothing changed; `frame` is the whole
// state when the change is no smaller than it.
export function createStateFrames(initial: HerdrState) {
  let panes = new Map<string, string>()
  let order: string[] = []
  let rest = ''
  let full = ''
  const build = (s: HerdrState) => {
    const { panes: list, ...others } = s
    const pieces = list.map(p => JSON.stringify(p))
    const restJson = JSON.stringify(others)
    const json = `${restJson.slice(0, -1)}${restJson.length > 2 ? ',' : ''}"panes":[${pieces.join(',')}]}`
    return { pieces, ids: list.map(p => p.id), restJson, json }
  }
  const keep = (b: ReturnType<typeof build>) => {
    panes = new Map(b.ids.map((id, i) => [id, b.pieces[i]!]))
    order = b.ids
    rest = b.restJson
    full = b.json
  }
  keep(build(initial))
  return {
    full: () => full,
    next(s: HerdrState): { full: string, frame: string } | null {
      const b = build(s)
      if (b.json === full) return null
      const set: string[] = []
      b.ids.forEach((id, i) => { if (panes.get(id) !== b.pieces[i]) set.push(b.pieces[i]!) })
      const ids = new Set(b.ids)
      const remove = order.filter(id => !ids.has(id))
      const sameOrder = b.ids.length === order.length && b.ids.every((id, i) => id === order[i])
      const parts = [`"type":"panes"`, `"set":[${set.join(',')}]`, `"remove":${JSON.stringify(remove)}`]
      if (!sameOrder) parts.push(`"order":${JSON.stringify(b.ids)}`)
      if (b.restJson !== rest) parts.push(`"rest":${b.restJson}`)
      const delta = `{${parts.join(',')}}`
      keep(b)
      return { full: b.json, frame: delta.length < b.json.length ? delta : b.json }
    },
  }
}

export const isPanesFrame = (d: unknown): d is PanesFrame =>
  !!d && typeof d === 'object' && (d as PanesFrame).type === 'panes' && Array.isArray((d as PanesFrame).set) && Array.isArray((d as PanesFrame).remove)

// Client side: the frame applied to the last state received (never mutated: a new
// object, unchanged panes kept as they were).
export function applyPanesFrame(base: HerdrState, f: PanesFrame): HerdrState {
  const byId = new Map(base.panes.map(p => [p.id, p]))
  for (const id of f.remove) byId.delete(id)
  for (const p of f.set) byId.set(p.id, p)
  const ids = f.order ?? [...byId.keys()]
  const panes = ids.map(id => byId.get(id)).filter((p): p is Pane => !!p)
  if (f.rest) return { ...f.rest, panes }
  const { panes: _old, ...rest } = base
  return { ...rest, panes }
}

// Spaces and tabs shared with herdr-app (and the other herdr-core clients) through
// each machine's "herdr-app" core document and the herdr.space / herdr.tab labels
// of a terminal. wherdr only reads the document; it never writes it. Anything
// unreadable falls back to the folder grouping.
export interface CoreDocTab { id: string; name?: string; root?: unknown }
export interface CoreDocSpace { id: string; name?: string; folder?: string; tabs?: CoreDocTab[] }
export interface CoreAppDoc { spaces?: CoreDocSpace[] }
// Document of each machine, by machine name ('' = this core).
export type CoreDocs = Record<string, CoreAppDoc | null | undefined>

export const SPACE_LABEL = 'herdr.space'
export const TAB_LABEL = 'herdr.tab'
// wherdr's own tab of terminals with no herdr.tab (a split of a folder-grouped tab).
// herdr-app ignores it. A split may start in another folder than its source (Open in
// split on a folder path), so it also carries the source workspace's folder in
// wherdr.folder: the split is grouped by that folder, not by its cwd.
export const WHERDR_TAB_LABEL = 'wherdr.tab'
export const WHERDR_FOLDER_LABEL = 'wherdr.folder'
export { SEEN_LABEL } from './coreInventory'
import { SEEN_LABEL } from './coreInventory'
import type { Pane } from './types'

// A document of unknown shape, reduced to what we read (anything else is dropped).
export function cleanDoc(raw: unknown): CoreAppDoc | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as CoreAppDoc).spaces)) return null
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const spaces: CoreDocSpace[] = []
  for (const s of (raw as { spaces: unknown[] }).spaces) {
    const o = s as Record<string, unknown> | null
    if (!o || typeof o.id !== 'string' || !o.id) continue
    const tabs: CoreDocTab[] = []
    if (Array.isArray(o.tabs)) for (const t of o.tabs) {
      const x = t as Record<string, unknown> | null
      if (x && typeof x.id === 'string' && x.id) tabs.push({ id: x.id, name: text(x.name), root: x.root })
    }
    spaces.push({ id: o.id, name: text(o.name), folder: text(o.folder), tabs })
  }
  return { spaces }
}

const utf8Enc = new TextEncoder()
const utf8Dec = new TextDecoder()

function readLenPrefixed(bytes: Uint8Array, pos: number): { value: string; next: number } | null {
  let colon = pos
  while (colon < bytes.length && bytes[colon]! >= 0x30 && bytes[colon]! <= 0x39) colon++
  if (colon === pos || colon >= bytes.length || bytes[colon] !== 0x3a) return null
  const len = Number(utf8Dec.decode(bytes.subarray(pos, colon)))
  const start = colon + 1
  if (!Number.isSafeInteger(len) || len < 0 || start + len > bytes.length) return null
  return { value: utf8Dec.decode(bytes.subarray(start, start + len)), next: start + len }
}

function matchAscii(bytes: Uint8Array, pos: number, literal: string): number {
  if (pos + literal.length > bytes.length) return -1
  for (let i = 0; i < literal.length; i++) if (bytes[pos + i] !== literal.charCodeAt(i)) return -1
  return pos + literal.length
}

function parseHcTuiSpaceKey(key: string): { machine: string; space: string } | null {
  const bytes = utf8Enc.encode(key)
  const m = readLenPrefixed(bytes, 0)
  if (!m) return null
  const afterSpace = matchAscii(bytes, m.next, '/space:')
  if (afterSpace < 0) return null
  const s = readLenPrefixed(bytes, afterSpace)
  if (!s || !s.value || s.next !== bytes.length) return null
  return { machine: m.value, space: s.value }
}

function parseHcTuiTabKey(key: string): { machine: string; space: string; tab: string } | null {
  const bytes = utf8Enc.encode(key)
  const m = readLenPrefixed(bytes, 0)
  if (!m) return null
  const afterSpace = matchAscii(bytes, m.next, '/space:')
  if (afterSpace < 0) return null
  const s = readLenPrefixed(bytes, afterSpace)
  if (!s || !s.value) return null
  const afterTab = matchAscii(bytes, s.next, '/tab:')
  if (afterTab < 0) return null
  const t = readLenPrefixed(bytes, afterTab)
  if (!t || !t.value || t.next !== bytes.length) return null
  return { machine: m.value, space: s.value, tab: t.value }
}

function parseHcTuiOrderTab(entry: string): { space: string; tab: string } | null {
  const bytes = utf8Enc.encode(entry)
  const afterSpace = matchAscii(bytes, 0, 'space:')
  if (afterSpace < 0) return null
  const s = readLenPrefixed(bytes, afterSpace)
  if (!s || !s.value) return null
  const afterTab = matchAscii(bytes, s.next, '/tab:')
  if (afterTab < 0) return null
  const t = readLenPrefixed(bytes, afterTab)
  if (!t || !t.value || t.next !== bytes.length) return null
  return { space: s.value, tab: t.value }
}

// Parse hc-tui's shared core document ("hc-tui") into CoreDocs per machine so
// tab names and tab order set in hc-tui show up identically to herdr-app's.
export function cleanHcTuiDocs(raw: unknown): CoreDocs {
  if (!raw || typeof raw !== 'object') return {}
  const doc = raw as { tabs?: unknown; order?: unknown; adoptions?: unknown }
  if (!doc.tabs || typeof doc.tabs !== 'object' || Array.isArray(doc.tabs)) return {}
  const trimText = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const byMachine = new Map<string, Map<string, { name?: string; tabs: Map<string, CoreDocTab> }>>()
  const ensureSpace = (machine: string, spaceId: string) => {
    let spaces = byMachine.get(machine)
    if (!spaces) byMachine.set(machine, spaces = new Map())
    let sp = spaces.get(spaceId)
    if (!sp) spaces.set(spaceId, sp = { tabs: new Map() })
    return sp
  }

  if (doc.adoptions && typeof doc.adoptions === 'object' && !Array.isArray(doc.adoptions)) {
    for (const [key, val] of Object.entries(doc.adoptions as Record<string, unknown>)) {
      const parsed = parseHcTuiSpaceKey(key)
      const o = val as { custom_label?: unknown; name?: unknown } | null
      if (!parsed || !o || o.custom_label !== true) continue
      const name = trimText(o.name)
      if (name) ensureSpace(parsed.machine, parsed.space).name = name
    }
  }

  for (const [key, val] of Object.entries(doc.tabs as Record<string, unknown>)) {
    const parsed = parseHcTuiTabKey(key)
    const o = val as { name?: unknown; root?: unknown } | null
    if (!parsed || !o || typeof o !== 'object') continue
    const sp = ensureSpace(parsed.machine, parsed.space)
    sp.tabs.set(parsed.tab, {
      id: parsed.tab,
      name: trimText(o.name),
      ...(o.root && typeof o.root === 'object' ? { root: o.root } : {}),
    })
  }

  const tabRank = new Map<string, Map<string, number>>()
  if (doc.order && typeof doc.order === 'object' && !Array.isArray(doc.order)) {
    for (const [key, val] of Object.entries(doc.order as Record<string, unknown>)) {
      const parsed = parseHcTuiSpaceKey(key)
      if (!parsed || !Array.isArray(val)) continue
      const ranks = new Map<string, number>()
      val.forEach((item, idx) => {
        if (typeof item !== 'string') return
        const t = parseHcTuiOrderTab(item)
        if (t && t.space === parsed.space && !ranks.has(t.tab)) ranks.set(t.tab, idx)
      })
      tabRank.set(`${parsed.machine}\0${parsed.space}`, ranks)
    }
  }

  const out: CoreDocs = {}
  for (const [machine, spaces] of byMachine) {
    const list: CoreDocSpace[] = []
    for (const [spaceId, sp] of spaces) {
      const ranks = tabRank.get(`${machine}\0${spaceId}`)
      const tabs = [...sp.tabs.values()]
      if (ranks?.size) {
        const idx = new Map(tabs.map((t, i) => [t.id, i]))
        tabs.sort((a, b) => (ranks.get(a.id) ?? 1e6) - (ranks.get(b.id) ?? 1e6) || idx.get(a.id)! - idx.get(b.id)!)
      }
      list.push({ id: spaceId, ...(sp.name ? { name: sp.name } : {}), tabs })
    }
    if (list.length) out[machine] = { spaces: list }
  }
  return out
}

// Merge primary layout documents (herdr-app) with fallback documents (hc-tui):
// primary entries win on conflict, fallback fills missing spaces, tabs and names.
export function mergeCoreDocs(primary: CoreDocs, fallback: CoreDocs): CoreDocs {
  const machines = new Set([...Object.keys(primary), ...Object.keys(fallback)])
  const out: CoreDocs = {}
  for (const machine of machines) {
    const a = primary[machine] ?? null
    const b = fallback[machine] ?? null
    if (!a) { out[machine] = b; continue }
    if (!b) { out[machine] = a; continue }
    const spaces: CoreDocSpace[] = (a.spaces ?? []).map(s => ({ ...s, tabs: (s.tabs ?? []).map(t => ({ ...t })) }))
    const bySpace = new Map(spaces.map(s => [s.id, s]))
    for (const bs of b.spaces ?? []) {
      const existing = bySpace.get(bs.id)
      if (!existing) {
        const copy: CoreDocSpace = { ...bs, tabs: (bs.tabs ?? []).map(t => ({ ...t })) }
        spaces.push(copy)
        bySpace.set(copy.id, copy)
        continue
      }
      if (!existing.name && bs.name) existing.name = bs.name
      if (!existing.folder && bs.folder) existing.folder = bs.folder
      const existingTabs = existing.tabs ?? (existing.tabs = [])
      const byTab = new Map(existingTabs.map(t => [t.id, t]))
      for (const bt of bs.tabs ?? []) {
        const et = byTab.get(bt.id)
        if (!et) {
          const copy = { ...bt }
          existingTabs.push(copy)
          byTab.set(copy.id, copy)
        } else {
          if (!et.name && bt.name) et.name = bt.name
          if (et.root === undefined && bt.root !== undefined) et.root = bt.root
        }
      }
    }
    out[machine] = { spaces }
  }
  return out
}

// Terminals a tab's layout tree points to (blocks hold `{ terminal: "t7" }`).
export function rootTerminals(root: unknown, out: string[] = [], depth = 0): string[] {
  if (!root || typeof root !== 'object' || depth > 40) return out
  for (const [k, v] of Object.entries(root)) {
    if (k === 'terminal' && typeof v === 'string') out.push(v)
    else if (v && typeof v === 'object') rootTerminals(v, out, depth + 1)
  }
  return out
}

const inside = (cwd: string, folder: string) => {
  const f = folder.replace(/\/+$/, '')
  return !!f && (cwd === f || cwd.startsWith(`${f}/`))
}

// Labels that put a new terminal in herdr-app: the space whose folder holds the
// cwd (the deepest one), else a new space; always a new tab. `existing` stands
// for a space of the document or a wherdr workspace made of one.
export function placementLabels(spaces: { id: string; folder?: string }[], cwd: string, newId: (prefix: string) => string, space?: string) {
  const best = space ?? spaces.filter(s => s.folder && inside(cwd, s.folder))
    .sort((a, b) => b.folder!.length - a.folder!.length)[0]?.id
  return { [SPACE_LABEL]: best ?? newId('sp'), [TAB_LABEL]: newId('tb'), [SEEN_LABEL]: '0' }
}

// Tab ids end with ':' + a letter + the hex (UTF-8) of what they come from (coreState).
const unkey = (hex: string) => new TextDecoder().decode(new Uint8Array((hex.match(/../g) ?? []).map(b => parseInt(b, 16))))

// Labels that put a new terminal in the tab of `pane` (Split down): the tab's
// herdr.space / herdr.tab (from labels or the document, both give a ":b" tab), else
// a wherdr.tab label, which `relabel` also puts on the pane when its tab is its own.
// Null when the tab cannot be read (no herdr space for a ":b" tab). `folder`: the
// source workspace's folder, kept on the new terminal (see WHERDR_FOLDER_LABEL).
export function splitLabels(pane: Pane, space: string | undefined, newId: () => string, folder?: string): { labels: Record<string, string>, relabel?: Record<string, string> } | null {
  const tail = pane.tab.split(':').pop() ?? ''
  const kind = tail[0]
  const id = unkey(tail.slice(1))
  if (kind === 'b') return space && id ? { labels: { [SPACE_LABEL]: space, [TAB_LABEL]: id, [SEEN_LABEL]: '0' } } : null
  const at: Record<string, string> = folder ? { [WHERDR_FOLDER_LABEL]: folder } : {}
  if (kind === 'g' && id) return { labels: { [WHERDR_TAB_LABEL]: id, ...at } }
  const own = { [WHERDR_TAB_LABEL]: newId() }
  return { labels: { ...own, ...at }, relabel: own }
}

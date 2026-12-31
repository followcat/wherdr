// A live push hands a new pane object even when what a view reads from it is
// unchanged. A computed that returns `keepIfSame(old, next)` keeps its previous
// value when the new one is equal as JSON, so whatever reads it (a template, a
// slot) re-renders only on a real change. Plain data only.
export function keepIfSame<T>(prev: T | undefined, next: T): T {
  if (prev === undefined || prev === next) return next
  try { return JSON.stringify(prev) === JSON.stringify(next) ? prev : next }
  catch { return next }
}

// One object per distinct key: the same props object for a child on each render.
export function keyedMemo<K, V>(build: (key: K) => V): (key: K) => V {
  const cache = new Map<K, V>()
  return (key) => {
    let v = cache.get(key)
    if (v === undefined) {
      if (cache.size > 200) cache.clear()
      v = build(key)
      cache.set(key, v)
    }
    return v
  }
}

// One result per object (a conversation block): rebuilt only with the object.
export function weakMemo<K extends object, V>(build: (key: K) => V): (key: K) => V {
  const cache = new WeakMap<K, V>()
  return (key) => {
    if (cache.has(key)) return cache.get(key)!
    const v = build(key)
    cache.set(key, v)
    return v
  }
}

// Deep equality of plain data. `skip`: a field not read, derived from the others (a lazy getter).
export function sameData(a: unknown, b: unknown, skip?: string): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameData(x, b[i], skip))
  const keys = Object.keys(a)
  return !Array.isArray(b) && keys.length === Object.keys(b).length
    && keys.every(k => Object.hasOwn(b, k) && (k === skip || sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], skip)))
}

// A list rebuilt whole keeps its previous objects, by key, where nothing changed, and the
// previous list itself when nothing changed at all: only the rows that did render again.
export function keepEach<T extends { key: string }>(prev: T[] | undefined, next: T[], skip?: string): T[] {
  if (!prev?.length) return next
  const old = new Map(prev.map(x => [x.key, x]))
  const out = next.map((x) => { const was = old.get(x.key); return was && sameData(was, x, skip) ? was : x })
  return out.length === prev.length && out.every((x, i) => x === prev[i]) ? prev : out
}

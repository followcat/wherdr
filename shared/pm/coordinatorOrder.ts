// The Coordinators section's own order (WHR-331), kept as a synced setting:
// project keys top to bottom. A coordinator not in it keeps its place after them.

export function orderKeys(keys: readonly string[], order: readonly string[]): string[] {
  const at = (k: string) => { const i = order.indexOf(k); return i < 0 ? order.length : i }
  return [...keys].sort((a, b) => at(a) - at(b))
}

// A drop: the rows shown (`slots`, in their new order, a project tab or a
// machine tab may show only some) take the places they held in the whole
// order; the others keep theirs.
export function placeShown(order: readonly string[], slots: readonly string[]): string[] {
  const shown = new Set(slots)
  let i = 0
  return order.map(k => (shown.has(k) ? slots[i++]! : k))
}

export const readKeys = (raw: string | null): string[] => {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [] }
  catch { return [] }
}

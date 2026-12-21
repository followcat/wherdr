// A setting that a tap changes at once while the server saves it (the
// instant-interaction rule): the tapped value shows until the writes end, then
// the saved one (a failed write: back to it). One write at a time; taps made
// meanwhile send only the latest, so a late answer never overrides a newer tap.
// `write` updates what `saved` reads before it resolves.
import { computed, shallowRef } from 'vue'

export function optimistic<T>(saved: () => T, write: (v: T) => Promise<unknown>) {
  const local = shallowRef<{ v: T } | null>(null)
  let next: { v: T } | null = null
  let running = false
  async function drain() {
    running = true
    while (next) {
      const { v } = next
      next = null
      try { await write(v) }
      catch { /* the caller says why; the saved value shows again below */ }
    }
    running = false
    local.value = null
  }
  return computed<T>({
    get: () => (local.value ? local.value.v : saved()),
    set: (v) => {
      local.value = { v }
      next = { v }
      if (!running) void drain()
    },
  })
}

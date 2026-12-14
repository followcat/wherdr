// Background Antigravity (`agy`) conversation title enrichment for herdr-core
// panes. Unlike Codex, Devin or omp, agy never updates the terminal's OSC 2
// title, so a pane launched with inline env vars keeps its shell preexec title
// (or falls back to the folder name). Resolving the conversation's title from
// agy's metadata cache in the background keeps the poll path cheap and gives
// each agy card its own subject, while explicit renames (pane.label) and
// herdr-app tab names (tab.docName) always win.
import type { HerdrState, Pane } from '../../shared/types'
import { maskCreds, meaningfulTitle } from '../../shared/paneTitle'

const MAX_BUSY = 4
const RETRY_MISS_MS = 15_000
const REFRESH_MS = 10_000

export interface CoreAgyTitleDeps {
  resolve: (pane: Pane) => Promise<string | null>
  wake?: () => void
  now?: () => number
}

export function createCoreAgyTitles(deps: CoreAgyTitleDeps) {
  const now = deps.now ?? Date.now
  const cache = new Map<string, { key: string, title: string | null, at: number }>()
  const busy = new Set<string>()
  const skipped = new Set<string>()

  return {
    apply(state: HerdrState) {
      const live = new Set(state.panes.map(p => p.id))
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)

      const tabPaneCount = new Map<string, number>()
      for (const p of state.panes) tabPaneCount.set(p.tab, (tabPaneCount.get(p.tab) ?? 0) + 1)
      const tabById = new Map((state.tabs ?? []).map(t => [t.id, t]))

      for (const p of state.panes) {
        if (p.agent !== 'agy' || !p.coreAddress) continue
        const hit = cache.get(p.id)
        const key = `${p.status ?? ''}:${p.stateSeq ?? ''}`
        const due = !hit
          || (hit.title === null && now() - hit.at >= RETRY_MISS_MS)
          || (hit.key !== key && now() - hit.at >= REFRESH_MS)
        if (due) {
          if (busy.has(p.id) || busy.size >= MAX_BUSY) skipped.add(p.id)
          else {
            busy.add(p.id)
            deps.resolve(p)
              .then((raw) => {
                const next = raw?.trim() || null
                const prev = cache.get(p.id)?.title ?? null
                cache.set(p.id, { key, title: next, at: now() })
                if (next !== prev) deps.wake?.()
              })
              .catch(() => {
                const prev = cache.get(p.id)?.title ?? null
                cache.set(p.id, { key, title: prev, at: now() })
              })
              .finally(() => {
                busy.delete(p.id)
                if (skipped.size) { skipped.clear(); deps.wake?.() }
              })
          }
        }
        const resolved = hit?.title
        if (!resolved) continue
        const safe = maskCreds(resolved)
        if (!meaningfulTitle(p)) p.title = safe
        if (!p.label) {
          const tab = tabById.get(p.tab)
          if (!tab?.docName && (tabPaneCount.get(p.tab) ?? 1) === 1) {
            p.tabLabel = safe
            if (tab) tab.label = safe
          }
        }
      }
    },
  }
}

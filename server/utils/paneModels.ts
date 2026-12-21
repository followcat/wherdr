// The model an OpenCode pane runs, carried in the state (`pane.model`, shown in the pane's
// header pill). OpenCode's TUI shows it only on its own screen: it is read in the background
// (modelctl's currentModel: its session's once read, else its config's), at most every
// REFRESH_MS per pane, and never holds a poll; a new value asks for the next poll.
import type { ModelInfo, Pane } from '../../shared/types'

const REFRESH_MS = 30_000

export interface PaneModelsDeps {
  read: (p: Pane) => Promise<ModelInfo | null>
  // A new model was read: poll again so that it is broadcast.
  changed?: () => void
  now?: () => number
}

export function createPaneModels(deps: PaneModelsDeps) {
  const now = deps.now ?? Date.now
  const kept = new Map<string, { cwd: string, at: number, model: ModelInfo | null, asking: boolean }>()

  function refresh(p: Pane, e: { at: number, model: ModelInfo | null, asking: boolean }) {
    e.asking = true
    void deps.read({ ...p }).then((m) => {
      const was = JSON.stringify(e.model)
      e.model = m
      if (JSON.stringify(m) !== was) deps.changed?.()
    }, () => {}).finally(() => { e.at = now(); e.asking = false }) // a failed read keeps the model shown
  }

  // Fills the OpenCode panes of one state (in place) from what was read.
  function apply(panes: Pane[]) {
    const alive = new Set<string>()
    for (const p of panes) {
      if (p.agent !== 'opencode') continue
      alive.add(p.id)
      const cwd = p.cwd || ''
      let e = kept.get(p.id)
      // Another folder is another project config.
      if (!e || e.cwd !== cwd) kept.set(p.id, e = { cwd, at: -Infinity, model: null, asking: false })
      if (e.model) p.model = e.model
      if (!e.asking && now() - e.at >= REFRESH_MS) refresh(p, e)
    }
    for (const id of kept.keys()) if (!alive.has(id)) kept.delete(id)
  }
  return { apply }
}

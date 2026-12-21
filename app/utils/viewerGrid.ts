// The grid of the last terminal this viewer fitted, sent as `size` when it creates a
// terminal: herdr-core (0.1.18+) then starts the program at that size instead of its
// headless 200×120, so the first paint is at the right width. A split's new pane gets
// half of it. Nothing fitted yet: no size, core's default.
import type { SplitDir } from '#shared/splitTree'

let grid: { cols: number, rows: number } | null = null

export function noteViewerGrid(cols: number, rows: number) {
  if (cols > 0 && rows > 0) grid = { cols, rows }
}

export function newTerminalSize(split?: SplitDir) {
  if (!grid) return {}
  const { cols, rows } = grid
  // One column or row goes to the divider.
  if (split === 'right') return { size: { cols: Math.max(10, Math.floor((cols - 1) / 2)), rows } }
  if (split === 'down') return { size: { cols, rows: Math.max(5, Math.floor((rows - 1) / 2)) } }
  return { size: { cols, rows } }
}

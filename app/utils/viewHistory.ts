// Detail routes share the same policy for header back and native browser back.
export function isDetailRoute(path: string): boolean {
  return path.startsWith('/a/') || path.startsWith('/t/')
}

export function internalBack(back: unknown): back is string {
  return typeof back === 'string' && back.startsWith('/') && !back.startsWith('//')
}

// Last conversation or pane opened on this device: where the board's back
// goes when it was opened with no in-app place behind it (link, reload).
export const LAST_VIEW_KEY = 'lastView'

// exists: whether that pane/tab is still there, undefined while not known yet
// (cold start: go at once, the view shows its own loading or gone state).
export function lastViewBack(last: unknown, exists: (path: string) => boolean | undefined): string {
  if (typeof last !== 'string' || !isDetailRoute(last) || !internalBack(last)) return '/'
  return exists(last) === false ? '/' : last
}

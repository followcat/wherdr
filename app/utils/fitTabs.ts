// The Auto style of a tab row (machine tabs, and any other row of tabs):
// the tabs while they all fit in the row's width, else one picker.
// `natural` is the row's width with every tab at its natural width,
// `available` the width it may take. Going back from the picker to the tabs
// needs `margin` px to spare, so a width right at the limit does not flip.
export type TabsStyle = 'auto' | 'tabs' | 'picker'
export const FIT_MARGIN = 16
export function tabsFit(showingTabs: boolean, natural: number, available: number, margin = FIT_MARGIN) {
  // Not laid out (hidden, or no layout as in tests): keep what shows.
  if (available <= 0 || natural <= 0) return showingTabs
  return natural <= (showingTabs ? available : available - margin)
}

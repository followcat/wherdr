// A tab row that follows a style (utils/fitTabs.ts): Auto shows the tabs while
// they fit and the picker otherwise; Tabs and Picker force one. `box` is the
// row's wrapper (its width is the room there is), `row` the tabs themselves.
// In Auto, while the picker shows, the caller keeps the row rendered but
// hidden at its natural width (class `measure`), so it is measured off-screen,
// without a flash of tabs. Measured on resize and when `items` change.
import { tabsFit, type TabsStyle } from '~/utils/fitTabs'

export function useFitTabs(style: () => TabsStyle, box: Ref<HTMLElement | null>, row: Ref<HTMLElement | null>, items: () => unknown) {
  const fits = ref(true)
  const mode = computed<'tabs' | 'picker'>(() => {
    const s = style()
    return s === 'auto' ? (fits.value ? 'tabs' : 'picker') : s
  })
  function measure() {
    const b = box.value
    const r = row.value
    if (style() !== 'auto' || !b || !r) return
    // Its borders included: the row's outer width with every tab at its natural width.
    const natural = r.scrollWidth + r.offsetWidth - r.clientWidth
    fits.value = tabsFit(mode.value === 'tabs', natural, b.clientWidth)
  }
  const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
  watch([box, row], (els, old) => {
    for (const el of old ?? []) if (el) size?.unobserve(el)
    for (const el of els) if (el) size?.observe(el)
    measure()
  })
  watch([items, style], () => nextTick(measure), { deep: true })
  onMounted(() => { document.fonts?.ready.then(measure).catch(() => {}) })
  onBeforeUnmount(() => size?.disconnect())
  return { mode, measure }
}

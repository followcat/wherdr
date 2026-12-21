import { gestureAxis, gestureCommits, gestureOffset, gestureTarget, swipeBlocked, swipeRowAt, wheelGesture } from '~/utils/tabGesture'

// A tabs row a swipe can switch: its HomeTabRow testid, its tab ids, its pick,
// and its region: the selector of the clipped box whose panel (.home-pane) slides.
export interface SwipeRow { testid: string, region: string, ids: () => string[], current: () => string | null, commit: (id: string) => void }

// Touch previews the current panel; Vue completes the release transition.
// A swipe switches the row right above where it starts (swipeRowAt) and slides
// only that row's region: what sits above it stays still.
export function useHomeSwipe(root: Ref<HTMLElement | null>, rows: SwipeRow[]) {
  const direction = ref(-1)
  watch(() => rows.map(r => r.current()), (next, previous) => {
    const i = next.findIndex((id, n) => id !== previous[n]), ids = rows[i]?.ids()
    if (ids) direction.value = ids.indexOf(next[i] ?? '') > ids.indexOf(previous[i] ?? '') ? -1 : 1
  })
  let cleanup = () => {}
  onMounted(() => {
    const el = root.value!
    const wheel = wheelGesture()
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    // A row's region in the shown panel, not in one leaving (inert).
    const regionOf = (row: SwipeRow | null) => row ? Array.from(el.querySelectorAll<HTMLElement>(row.region)).find(n => !n.closest('[inert]')) ?? null : null
    // The region of the gesture under way (the first row's while none is).
    let viewport: HTMLElement = regionOf(rows[0]!)!
    // A new machine panel detaches a project region: measure a shown one.
    const width = () => (viewport.isConnected ? viewport : regionOf(rows[0]!) ?? viewport).clientWidth
    // A row's shown element: its tabs or its picker, not the copy in a leaving panel.
    const rowEl = (testid: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]:not(.measure), [data-testid="${testid}-picker"]`))
      .find(n => !n.closest('[inert]') && n.getClientRects().length) ?? null
    // The row a swipe starting at y switches (-Infinity, outside the list: the first row shown).
    function rowAt(y: number) {
      return rows[swipeRowAt(y, rows.map(r => rowEl(r.testid)?.getBoundingClientRect().bottom ?? null))] ?? null
    }
    const watched = new Set<Element>()
    function indicate(row: SwipeRow, offset = 0) {
      const bar = rowEl(row.testid)?.querySelector<HTMLElement>('.machine-bar'), indicator = bar?.querySelector<HTMLElement>('.machine-bar-indicator')
      if (!bar || !indicator) return
      // A row shown late (the list loads) or in a new panel: measured once laid out.
      if (!watched.has(bar)) { watched.add(bar); resize.observe(bar) }
      const buttons = Array.from(bar.querySelectorAll<HTMLElement>('.machine-bar-item'))
      const index = row.ids().indexOf(row.current() ?? ''), from = buttons[index]
      const to = buttons[gestureTarget(index, buttons.length, offset)]
      if (!from || !to) return
      const progress = offset ? Math.min(1, Math.abs(offset) / (width() || 1)) : 0
      // A new indicator takes its place at once rather than sliding in from the left.
      const fresh = !indicator.style.transform
      if (fresh) indicator.style.transition = 'none'
      indicator.style.transform = `translateX(${from.offsetLeft + (to.offsetLeft - from.offsetLeft) * progress}px)`
      indicator.style.width = `${from.offsetWidth + (to.offsetWidth - from.offsetWidth) * progress}px`
      if (fresh) { void indicator.offsetWidth; indicator.style.transition = '' }
    }
    function indicateAll() {
      for (const n of watched) if (!n.isConnected) { watched.delete(n); resize.unobserve(n) }
      for (const row of rows) indicate(row)
    }
    const resize = new ResizeObserver(() => indicateAll())
    const stopIndicator = watch(() => rows.flatMap(r => [r.current(), ...r.ids()]), () => indicateAll(), { flush: 'post' })
    resize.observe(el)
    indicateAll()
    let active: SwipeRow | null = null, wheelRow: SwipeRow | null = null
    function preview(offset: number) {
      viewport.classList.add('home-dragging')
      viewport.style.setProperty('--home-touch', `${offset}px`)
      if (active) indicate(active, offset)
    }
    function reset(animate = true) {
      viewport.classList.toggle('home-returning', animate && viewport.classList.contains('home-dragging'))
      viewport.classList.remove('home-dragging')
      indicateAll()
    }
    let dx = 0, swallowed = -Infinity
    let start: { x: number, y: number, at: number, lastX: number, lastAt: number, velocity: number } | null = null
    let axis: string | null = null
    function select(row: SwipeRow | null, offset: number) {
      if (!row) return false
      viewport = regionOf(row) ?? viewport
      const ids = row.ids(), index = ids.indexOf(row.current() ?? '')
      const target = gestureTarget(index, ids.length, offset)
      if (index >= 0 && target !== index) {
        viewport.style.setProperty('--home-release', start && !reduced.matches ? viewport.style.getPropertyValue('--home-touch') : '0px')
        row.commit(ids[target]!)
        return true
      }
      return false
    }
    // The tabs row only scrolls itself: a swipe switches tabs under it.
    const excluded = (node: HTMLElement | null) => swipeBlocked(node, n => getComputedStyle(n as HTMLElement).overflowX, document.body)
    function down(e: TouchEvent) {
      if (e.touches.length !== 1) { cancel(); return }
      const t = e.touches[0]!
      if (t.clientX < 24 || t.clientX > innerWidth - 24 || excluded(e.target as HTMLElement)) return
      active = rowAt(t.clientY)
      const region = regionOf(active)
      if (!active || !region) return
      viewport.classList.remove('home-returning')
      viewport = region
      const at = performance.now()
      start = { x: t.clientX, y: t.clientY, at, lastX: t.clientX, lastAt: at, velocity: 0 }
      viewport.classList.remove('home-returning')
      axis = null; dx = 0
      viewport.style.setProperty('--home-release', '0px')
    }
    function move(e: TouchEvent) {
      if (!start) return
      if (e.touches.length !== 1) { cancel(); return }
      const t = e.touches[0]!, now = performance.now()
      dx = t.clientX - start.x
      if (!axis) {
        // A held card belongs to its long-press handler.
        if (now - start.at > 400 || gestureAxis(dx, t.clientY - start.y) === 'y') { start = null; return }
        axis = gestureAxis(dx, t.clientY - start.y)
      }
      if (axis !== 'x') return
      e.preventDefault()
      start.velocity = (t.clientX - start.lastX) / Math.max(1, now - start.lastAt)
      start.lastX = t.clientX; start.lastAt = now
      const ids = active!.ids(), index = ids.indexOf(active!.current() ?? '')
      if (!reduced.matches) preview(gestureOffset(index, ids.length, dx, width()))
    }
    function up() {
      let changed = false
      if (start && axis === 'x') {
        swallowed = performance.now()
        if (gestureCommits(dx, performance.now() - start.lastAt < 100 ? start.velocity : 0, width())) changed = select(active, dx)
      }
      start = null
      reset(!changed)
    }
    function cancel() { start = null; reset() }
    function click(e: Event) {
      if (performance.now() - swallowed < 500) { e.preventDefault(); e.stopImmediatePropagation(); return }
      // A tab click slides its region from rest, whichever row it is in.
      for (const row of rows) regionOf(row)?.style.setProperty('--home-release', '0px')
      wheel.cancel()
    }
    function onWheel(e: WheelEvent) {
      if (e.ctrlKey || start) return
      // Wheel transactions can retain a stale target after the list changes.
      const hit = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
      if (!hit?.closest('#home, #placeholder') || excluded(hit)) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerWidth : 1
      // Source timestamps keep a render stall from splitting the input stream.
      const state = wheel(e.deltaX * unit, e.deltaY * unit, e.timeStamp, (e as WheelEvent & { momentum?: boolean }).momentum, width())
      // The row is the one above where the gesture starts, kept until it commits.
      if (state.fresh || !wheelRow) wheelRow = rowAt(hit.closest('#home') ? e.clientY : -Infinity)
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) * 2.2) return
      // Claim horizontal input from its first cancellable packet, before axis lock.
      if (state.axis !== 'x') {
        if (!state.axis && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 2.2) e.preventDefault()
        return
      }
      e.preventDefault()
      if (state.step) select(wheelRow, state.step)
    }
    el.addEventListener('touchstart', down, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', up)
    el.addEventListener('touchcancel', cancel)
    el.addEventListener('click', click, true)
    window.addEventListener('wheel', onWheel, { passive: false, capture: true })
    cleanup = () => {
      stopIndicator(); resize.disconnect()
      el.removeEventListener('touchstart', down); el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', up); el.removeEventListener('touchcancel', cancel)
      el.removeEventListener('click', click, true); window.removeEventListener('wheel', onWheel, true)
    }
  })
  onBeforeUnmount(() => cleanup())
  return direction
}

// Dimensions on iPhone: keyboard, home bar, shortened page (iOS 26).
import { sheetViewport } from '~/utils/sheetViewport'
import { provesHardwareKeyboard } from '~/utils/layoutMode'
import { hardwareKeyboard } from '~/composables/useHerdr'

// Clavier ouvert : hauteur et position de la zone visible au-dessus.
export const kbOpen = ref(false)
export const vvHeight = ref(0)
export const vvTop = ref(0)
// Incremented on each dimension change (the terminal readjusts on it).
export const layoutTick = ref(0)

// Hardware-keyboard proof: a detector key only counts while no soft keyboard
// is showing — some soft keyboards do send arrows, Escape and Tab, so kbOpen
// gates it here where that state lives. While open, a key neither proves nor
// clears; an existing proof is untouched (forgotten by a touch or a prompt
// blur — useHerdr owns the proof itself).
if (import.meta.client) {
  window.addEventListener('keydown', (e) => { if (!kbOpen.value && provesHardwareKeyboard(e)) hardwareKeyboard.value = true }, true)
}

const fullH = { orient: '', h: 0 }
// The sheet geometry of the last layout() actually applied: --vv-bottom also
// moves with innerHeight, which the keyboard can leave unchanged.
let applied = { h: 0, top: 0, kb: false, sheetH: 0, sheetTop: 0, sheetBottom: 0 }

// The last layout() ran this recently: while the visual viewport is still
// moving (the keyboard's animation, a pinch), a pane resize per animation
// frame is a repaint storm — a fit asked now should wait for quiet instead.
let movedAt = 0
export function viewportMoving(withinMs: number) {
  return Date.now() - movedAt < withinMs
}

// A field the on-screen keyboard can be open for.
function editable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  return el.tagName === 'INPUT'
    && !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test((el as HTMLInputElement).type)
}

// resync: no field holds the focus, so no keyboard whatever a stale visual
// viewport still says.
export function layout(resync = false) {
  const vv = window.visualViewport
  const h = vv ? vv.height : window.innerHeight
  const top = vv ? vv.offsetTop : 0
  // Keyboard open = the visible area lost more than 120 px compared with the
  // largest height seen in this orientation. (Comparing with innerHeight does not
  // work: with interactive-widget=resizes-content, iOS shrinks both.)
  const orient = screen.width > screen.height || innerWidth > innerHeight ? 'l' : 'p'
  if (orient !== fullH.orient) {
    fullH.orient = orient
    fullH.h = 0
  }
  fullH.h = Math.max(fullH.h, h, window.innerHeight)
  const kb = fullH.h - h > 120 && !(resync && !editable(document.activeElement))
  kbOpen.value = kb
  // A shrink this large only resembles a soft-keyboard open — it cannot be
  // told apart from one here, so geometry must stay bookkeeping and never
  // input evidence: hardwareKeyboard is forged and forgotten by input events
  // alone (a kbOpen-gated key here proves; a touch or a prompt blur in
  // useHerdr forgets).
  // Bottom sheets follow the visible area (keyboard, iOS scroll offset).
  const sheet = sheetViewport(window.innerHeight, top, h)
  // The same geometry again (the vv scroll iOS fires while nothing moved, a
  // spurious resize): three inherited custom properties, a body class and a
  // layoutTick bump per call restyle the whole tree for nothing. Checked
  // before movedAt: a duplicate must not refresh the fit-suppression window
  // (viewportMoving), or iOS's idle events would defer the terminal's fit
  // forever.
  if (h === applied.h && top === applied.top && kb === applied.kb
    && sheet.height === applied.sheetH && sheet.top === applied.sheetTop && sheet.bottom === applied.sheetBottom) return
  movedAt = Date.now()
  vvHeight.value = h
  vvTop.value = top
  document.body.classList.toggle('kb', kb)
  const root = document.documentElement.style
  root.setProperty('--vv-h', `${sheet.height}px`)
  root.setProperty('--vv-top', `${sheet.top}px`)
  root.setProperty('--vv-bottom', `${sheet.bottom}px`)
  applied = { h, top, kb, sheetH: sheet.height, sheetTop: sheet.top, sheetBottom: sheet.bottom }
  layoutTick.value++
}

// Installed app whose page stops above the bottom of the screen (iOS 26 with
// a translucent status bar, or icon installed before the change): the
// bottom safe area would fall into the void.
// Signature of the bug: page under the status bar (non-zero top safe
// area) AND shorter than the screen by as much. With an opaque status bar, the
// page starts below the clock (zero top area) and does reach the bottom.
export function checkShortBottom() {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;padding-top:env(safe-area-inset-top);visibility:hidden'
  document.body.append(probe)
  const safeTop = parseFloat(getComputedStyle(probe).paddingTop) || 0
  probe.remove()
  const portrait = screen.height > screen.width
  const kb = window.visualViewport && innerHeight - window.visualViewport.height > 120
  const missing = screen.height - innerHeight
  document.body.classList.toggle('short-bottom',
    standalone && portrait && !kb && safeTop > 20 && missing >= safeTop - 4)
}

// iOS resumes a web app from the background, or closes its keyboard, without
// always firing a visualViewport resize, and updates the viewport late: re-read
// it now, on the next frame and once the keyboard's animation is over. Not at
// once on a focusout: the focus may be on its way to the next field.
let resyncTimer: ReturnType<typeof setTimeout> | undefined
function resync(now = true) {
  if (now) layout(true)
  requestAnimationFrame(() => layout(true))
  clearTimeout(resyncTimer)
  resyncTimer = setTimeout(() => layout(true), 300)
}

let installed = false
export function installViewport() {
  if (installed) return
  installed = true
  checkShortBottom()
  layout()
  window.addEventListener('resize', checkShortBottom)
  const relayout = () => layout()
  window.addEventListener('resize', relayout)
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', relayout)
    window.visualViewport.addEventListener('scroll', relayout)
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resync()
  })
  window.addEventListener('pageshow', () => resync())
  document.addEventListener('focusout', e => { if (editable(e.target as Element)) resync(false) })
}

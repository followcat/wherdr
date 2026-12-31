<script setup lang="ts">
// Agent reply in markdown. `typing` = start time of the reveal (typewriter
// effect, utils/typewriter.ts): the final HTML is rendered as is
// then its text nodes are revealed progressively. A tap finishes it;
// so does `typing` going back to null (new message, setting turned off).
// In cipher mode, the writing and the deciphering each have their own front.
// The band between the two crosses the Markdown nodes without rewriting the HTML.
import { applyReveal, cipherSegments, finishReveal, GLYPH_MS, planReveal, revealedAt, trailGlyphs, typeDuration, typingFronts } from '~/utils/typewriter'
import type { RevealNode, RevealPlan } from '~/utils/typewriter'
import type { TypingSpeed } from '~/utils/typewriter'
import { SVG_THEME_VARS, svgPreview } from '~/utils/svgPreview'
import type { SvgColors } from '~/utils/svgPreview'
import { appRoute, isAppLink, linkedTask } from '#shared/appLinks'
import type { StatusKind } from '#shared/statusBlock'
import { runKey, type RunMark } from '~/composables/useCodeRun'
import StatusCard from './StatusCard.vue'
import UiOpenCard from './UiOpenCard.vue'
import UiShowCard from './UiShowCard.vue'
import ActionCard from './ActionCard.vue'
import NoteBadge from './NoteBadge.vue'
import { markTaskIds } from '~/utils/taskIds'
import { QUESTIONS_HOST, type QuestionsHost } from '~/utils/questionsCard'
import type { WherdrQuestion } from '~/utils/markdown'
import { h, render } from 'vue'
import { taskBoxes, taskItems, wrapTaskRow } from '~/utils/checklistDom'

// `cipher` must default to undefined, not false: Vue casts a missing Boolean
// prop to false, which would switch the encrypted text off everywhere.
// `runs`: state of the Run buttons, by command (composables/useCodeRun.ts).
const props = withDefaults(defineProps<{ html: string, typing: number | null, speed?: TypingSpeed, cipher?: boolean, runs?: Record<string, RunMark>, check?: { pane: string, key: string, at: number } }>(), { speed: undefined, cipher: undefined, runs: undefined, check: undefined })
const emit = defineEmits<{ done: [] }>()
// Two roots (the task cards' teleports): a class given to this component goes on the body.
defineOptions({ inheritAttrs: false })
const el = ref<HTMLElement | null>(null)

let plan: RevealPlan | null = null
let raf = 0
// Reveal the SVG card and the choice buttons atomically so typing never rewrites their source or controls.
const atomic = (n: RevealNode) => {
  const classes = (n as unknown as Element).classList
  return Boolean(classes?.contains('code-head') || classes?.contains('svg-block') || classes?.contains('w-choices') || classes?.contains('w-questions') || classes?.contains('wherdr-block') || classes?.contains('md-task-id'))
}
const keep = (n: RevealNode) => /^T[DH]$/.test((n as unknown as Element).tagName || '')

// The boxes only change when a front moves. The glyphs are
// renewed at a fixed rate, in the single requestAnimationFrame loop.
let bands: { box: HTMLElement, cells: HTMLElement[] }[] = []
let bandKey = ''
let glyphAt = 0
function dropBands() {
  for (const band of bands) band.box.remove()
  bands = []
  bandKey = ''
}
function drawBands(p: RevealPlan, decrypted: number, written: number, now: number) {
  const key = `${decrypted}:${written}`
  if (key !== bandKey) {
    dropBands()
    bandKey = key
    for (const segment of cipherSegments(p, decrypted, written)) {
      const text = segment.node as Text
      if (!text.parentNode) continue
      const box = document.createElement('span')
      box.className = 'tw-trail'
      box.setAttribute('aria-hidden', 'true')
      const cells: HTMLElement[] = []
      const glyphs = trailGlyphs(segment.text)
      Array.from(segment.text).forEach((c, i) => {
        if (/\s/.test(c)) return box.append(c)
        const cell = document.createElement('span')
        cell.textContent = c
        cell.setAttribute('data-g', glyphs[i]!)
        cells.push(cell)
        box.append(cell)
      })
      text.parentNode.insertBefore(box, text.nextSibling)
      bands.push({ box, cells })
    }
    bands.at(-1)?.cells.at(-1)?.classList.add('tw-front')
    glyphAt = now
  } else if (now - glyphAt >= GLYPH_MS) {
    glyphAt = now
    for (const band of bands) {
      const glyphs = trailGlyphs(band.cells.map(c => c.textContent || '').join(''))
      band.cells.forEach((c, i) => c.setAttribute('data-g', glyphs[i]!))
    }
  }
}

function stop() {
  cancelAnimationFrame(raf)
  raf = 0
  dropBands()
  if (plan) finishReveal(plan)
  plan = null
  mountTaskIds()
}
const SLOW_FRAME_MS = 34
function start(at: number) {
  stop()
  if (!el.value) return
  plan = planReveal(el.value as unknown as RevealNode, { atomic, keep })
  const p = plan
  const speed = props.speed ?? typingSpeed.value
  const duration = typeDuration(p.total, speed)
  const encrypted = props.cipher ?? encryptedActive.value
  // Each step lays out the whole conversation: where that outlasts a frame (a long one on a
  // phone), as much time is left free before the next, for the user's taps (WHR-1022).
  let drawn = 0, cost = 0
  const step = () => {
    if (plan !== p) return
    const now = performance.now()
    if (!cost && drawn) cost = now - drawn
    if (cost > SLOW_FRAME_MS && now - drawn < 2 * cost) { raf = requestAnimationFrame(step); return }
    drawn = now
    cost = 0
    // Fixed start time: a recreated component (slice loaded above)
    // resumes where it was.
    const elapsed = Date.now() - at
    const fronts = encrypted ? typingFronts(p.total, elapsed, speed) : null
    const written = fronts?.written ?? revealedAt(p.stops, elapsed, duration)
    const decrypted = fronts?.decrypted ?? written
    applyReveal(p, decrypted, encrypted, written)
    if (encrypted) drawBands(p, decrypted, written, performance.now())
    if (fronts?.done || (!encrypted && elapsed >= duration)) {
      stop()
      emit('done')
    } else raf = requestAnimationFrame(step)
  }
  step()
}

let themeObserver: MutationObserver | null = null
let svgPalette = ''
function revealSvgSource(img: HTMLImageElement) {
  const block = img.closest('.svg-block')
  const source = block?.querySelector<HTMLElement>('.svg-source')
  if (!source) return false
  source.hidden = false
  const toggle = block?.querySelector<HTMLButtonElement>('.svg-toggle')
  if (toggle) { toggle.disabled = true; toggle.setAttribute('aria-pressed', 'true') }
  const note = document.createElement('p')
  note.className = 'svg-note'
  note.textContent = t('SVG preview unavailable. Source shown below.')
  img.replaceWith(note)
  return true
}
function onSvgToggle(event: MouseEvent) {
  const button = (event.target as Element).closest<HTMLButtonElement>('.svg-toggle')
  if (!button || button.disabled) return
  const block = button.closest('.svg-block')
  const source = block?.querySelector<HTMLElement>('.svg-source')
  const image = block?.querySelector<HTMLImageElement>('img.svg-preview')
  if (!source || !image) return
  source.hidden = !source.hidden
  image.hidden = !source.hidden
  button.setAttribute('aria-pressed', String(!source.hidden))
  button.textContent = t(source.hidden ? 'Source' : 'Preview')
}
function syncSvgTheme(force = false) {
  const images = el.value?.querySelectorAll<HTMLImageElement>('.svg-block img.svg-preview')
  if (!images?.length) return
  const styles = getComputedStyle(document.documentElement)
  const colors: SvgColors = {}
  for (const [key, token] of Object.entries(SVG_THEME_VARS)) colors[key as keyof SvgColors] = styles.getPropertyValue(`--${token}`).trim()
  const palette = JSON.stringify(colors)
  if (!force && palette === svgPalette) return
  svgPalette = palette
  for (const img of images) {
    const source = img.closest('.svg-block')?.querySelector('pre code')?.textContent
    const src = source == null ? null : svgPreview(source, colors)
    if (src) img.src = src
    else revealSvgSource(img)
  }
  if (!themeObserver) {
    themeObserver = new MutationObserver(() => syncSvgTheme())
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] })
  }
}
function onKey(e: KeyboardEvent) {
  if ((e.key !== 'Enter' && e.key !== ' ') || !(e.target instanceof HTMLImageElement) || !e.target.classList.contains('svg-preview')) return
  e.preventDefault()
  // Reuse ChatView's existing image click/lightbox delegation.
  e.target.click()
}
// An image of the reply that cannot show (refused by the security policy,
// unreachable): a note with a link instead of a broken icon (utils/imageFallback.ts).
watchImageViolations()
function onImageError(e: Event) {
  if (e.target instanceof HTMLImageElement && !revealSvgSource(e.target)) showImageFallback(e.target)
}
// An in-app address (utils/markdown.ts): the router opens it, no reload, the
// conversation's history entry kept for Back. A task's sheet opens over the
// conversation.
const router = useRouter()
function onAppLink(event: MouseEvent) {
  const href = (event.target as Element).closest('a[href]')?.getAttribute('href')
  if (!href || !isAppLink(href) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  const task = linkedTask(href)
  if (task) openTaskSheet(task)
  else router.push(appRoute(href))
}
// A `wherdr` block's task lines (utils/markdown.ts): each placeholder shows
// its live card (ChatTaskCard.vue) in place of the link it holds.
const taskSlots = shallowRef<{ to: HTMLElement, id: string }[]>([])
function fillTaskSlots() {
  const found = Array.from(el.value?.querySelectorAll<HTMLElement>('.wd-task[data-task]') ?? [])
  for (const to of found) to.replaceChildren()
  taskSlots.value = found.map(to => ({ to, id: to.dataset.task! }))
  fillQuestionSlots()
}
// Its `questions` cards (QuestionsCard.vue): whether one is live, the reply it
// got and its Send come from the view around (ChatView, ReviewQuestion); with
// none, the card only shows.
const questionsHost = inject<QuestionsHost | null>(QUESTIONS_HOST, null)
const questionSlots = shallowRef<{ to: HTMLElement, items: WherdrQuestion[] }[]>([])
function fillQuestionSlots() {
  const found = Array.from(el.value?.querySelectorAll<HTMLElement>('.w-questions[data-questions]') ?? [])
  questionSlots.value = found.flatMap((to) => {
    try {
      const items = JSON.parse(to.dataset.questions!) as WherdrQuestion[]
      to.replaceChildren()
      return [{ to, items }]
    } catch { return [] }
  })
}
const questionsState = (to: HTMLElement) => questionsHost?.state(to) ?? { live: false, given: null }
function onClick() {
  if (plan) {
    stop()
    emit('done')
  }
}

// Live status cards (utils/markdown.ts `status-slot`): each slot gets its own
// StatusCard, with the app's context; unmounted when the HTML is replaced.
const app = getCurrentInstance()!.appContext
let slots: HTMLElement[] = []
function dropCards() {
  for (const slot of slots) render(null, slot)
  slots = []
}
function mountCards() {
  dropCards()
  for (const slot of el.value?.querySelectorAll<HTMLElement>('.status-slot') ?? []) {
    const card = h(StatusCard, { kind: slot.dataset.statusKind as StatusKind, arg: slot.dataset.statusArg ?? '' })
    card.appContext = app
    slot.textContent = ''
    render(card, slot)
    slots.push(slot)
  }
  // An agent's `ui open` card, kept in its reply: no ×, it opens the place.
  for (const slot of el.value?.querySelectorAll<HTMLElement>('.open-slot') ?? []) {
    const card = h(UiOpenCard, { event: { type: 'ui-open', pane: '', link: slot.dataset.link ?? '', by: '' }, kept: true })
    card.appContext = app
    slot.textContent = ''
    render(card, slot)
    slots.push(slot)
  }
  // What an agent showed with `ui show`: a tap shows it again.
  for (const slot of el.value?.querySelectorAll<HTMLElement>('.show-slot') ?? []) {
    const card = h(UiShowCard, { event: { type: 'ui-show', pane: '', what: slot.dataset.what === 'shots' ? 'shots' : 'file', arg: slot.dataset.arg ?? '', by: '' }, kept: true })
    card.appContext = app
    slot.textContent = ''
    render(card, slot)
    slots.push(slot)
  }
  // An agent's `ui action` button: only the user's click runs it.
  for (const slot of el.value?.querySelectorAll<HTMLElement>('.action-slot') ?? []) {
    const card = h(ActionCard, { id: slot.dataset.action ?? '' })
    card.appContext = app
    slot.textContent = ''
    render(card, slot)
    slots.push(slot)
  }
}

// Task ids of a known project (WHR-12, utils/taskIds.ts): its key badge, as a
// note's [[KEY-12]]; a tap opens the task's sheet (onAppLink). Marked again
// when the projects load or change, never while the text is being revealed
// (it would cut the text nodes the reveal holds): once it is done.
const knownKey = (key: string) => Boolean(projectBadgeOf(key))
let badges: HTMLElement[] = []
function dropTaskIds() {
  for (const slot of badges) render(null, slot)
  badges = []
}
function mountTaskIds() {
  if (plan || !el.value) return
  for (const slot of markTaskIds(el.value, knownKey)) {
    const badge = h(NoteBadge, { badge: { kind: 'project', key: slot.dataset.key!, task: slot.dataset.task! } })
    badge.appContext = app
    slot.textContent = ''
    render(badge, slot)
    badges.push(slot)
  }
}
watch(projectCoordinators, () => mountTaskIds())

// Run: "Running…" from the click until the command has finished, then
// "Ran at 16:42" beside it. It stays a button: a command may be run again.
function syncRuns() {
  for (const block of el.value?.querySelectorAll<HTMLElement>('.code-block[data-cmd]') ?? []) {
    const btn = block.querySelector<HTMLElement>('.code-run')
    if (!btn) continue
    const mark = props.runs?.[runKey(block.dataset.cmd || '')]
    btn.classList.toggle('running', Boolean(mark?.running))
    btn.textContent = mark?.running ? tl('Running…') : tl('Run', 'Lancer')
    let ran = block.querySelector<HTMLElement>('.code-ran')
    if (!mark || mark.running) { ran?.remove(); continue }
    if (!ran) {
      ran = document.createElement('span')
      ran.className = 'code-ran'
      btn.before(ran)
    }
    ran.textContent = tl(`Ran at ${fmtTime(mark.at)}`)
  }
}
watch(() => props.runs, syncRuns)

// Task-list checkboxes of an agent's reply (`check` set): ticking is passive, it only
// goes to the checklist store (composables/useChecklist.ts), never to the agent.
// The boxes on the page are the items (utils/checklistDom.ts): stored and sent by their place there.
const checklist = props.check ? useChecklist(props.check.pane) : null
function syncChecks() {
  const c = props.check
  if (!c || !checklist) return
  const items = checklist.state.value[c.key]?.items
  taskBoxes(el.value).forEach((box, i) => {
    if (!box.classList.contains('md-check')) {
      box.disabled = false
      box.classList.add('md-check')
      box.setAttribute('aria-label', t('Mark as done'))
      wrapTaskRow(box)
    }
    const stored = items?.[String(i)]
    box.checked = stored ? stored.checked : box.defaultChecked
  })
}
function onCheck(event: Event) {
  const c = props.check
  const box = event.target
  if (!c || !checklist || !el.value || !(box instanceof HTMLInputElement) || !box.classList.contains('md-check')) return
  const boxes = taskBoxes(el.value)
  const index = boxes.indexOf(box)
  if (index >= 0) checklist.toggle(c.key, { at: c.at, items: taskItems(el.value, boxes) }, index, box.checked)
}
// On a phone a tap on an item's words ticks it, as on its box (a link or code button keeps its own tap).
function onCheckRow(event: MouseEvent) {
  const target = event.target as Element | null
  const row = target?.closest?.('.md-check-row')
  if (!row || target!.closest('input, a, button') || !matchMedia('(pointer: coarse)').matches) return
  row.querySelector<HTMLInputElement>('input.md-check')?.click()
}
watch(() => checklist?.state.value[props.check?.key ?? '']?.items, () => syncChecks(), { deep: true, flush: 'post' })

// First state applied before display: no flash of the full text.
onMounted(() => {
  mountCards()
  mountTaskIds()
  syncRuns()
  syncChecks()
  fillTaskSlots()
  syncSvgTheme(true)
  if (props.typing !== null) start(props.typing)
})
watch(() => props.typing, (at) => {
  if (at === null) stop()
  else start(at)
})
// Text replaced (rare): the new HTML is shown in full.
watch(() => props.html, () => {
  if (!plan) return
  cancelAnimationFrame(raf)
  dropBands()
  plan = null
  emit('done')
}, { flush: 'pre' })
watch(() => props.html, () => { dropTaskIds(); mountTaskIds(); mountCards(); syncRuns(); syncChecks(); fillTaskSlots(); syncSvgTheme(true) }, { flush: 'post' })
onBeforeUnmount(() => {
  dropCards()
  dropTaskIds()
  themeObserver?.disconnect()
  cancelAnimationFrame(raf)
  dropBands()
  plan = null
})
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- HTML sanitized by DOMPurify (utils/markdown.ts) -->
  <div ref="el" v-bind="$attrs" class="md-body" :class="{ typing: typing !== null }" @click.capture="onClick" @click="onAppLink($event); onSvgToggle($event); onCheckRow($event)" @change="onCheck" @keydown="onKey" @error.capture="onImageError" v-html="html" />
  <Teleport v-for="(s, i) in taskSlots" :key="`${i}:${s.id}`" :to="s.to">
    <ChatTaskCard :id="s.id" />
  </Teleport>
  <Teleport v-for="(s, i) in questionSlots" :key="`q${i}`" :to="s.to">
    <QuestionsCard :items="s.items" v-bind="questionsState(s.to)" @send="questionsHost?.send(s.to, $event)" />
  </Teleport>
</template>

<style scoped>
/* GitHub-style task items: the box stands where the bullet was, wrapped words line up under the words. */
.md-body :deep(li.md-task) { list-style: none; }
.md-body :deep(li.md-task > :is(ul, ol)) { margin-bottom: 0; }
.md-body :deep(.md-check-row) { display: flex; align-items: flex-start; gap: .55em; margin-left: -1.35em; } /* overflow-safe: into the list item's indent */
.md-body :deep(.md-check-text) { flex: 1; min-width: 0; }
.md-body :deep(input.md-check) { flex: none; margin: .3em 0 0; cursor: pointer; accent-color: var(--accent); }
@media (pointer: coarse) {
  /* The whole row is the tap target (onCheckRow): 44px high, no wider gaps between rows. */
  .md-body :deep(li.md-task) { margin: 0; }
  .md-body :deep(.md-check-row) { min-height: 44px; align-items: center; cursor: pointer; }
  .md-body :deep(input.md-check) { width: 20px; height: 20px; margin: 0; }
}
.md-body :deep(.svg-block) { background: transparent; }
.md-body :deep(.wherdr-block .ui-open-card) { margin: 0; }
.md-body :deep(.wherdr-block) { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 8px; margin: 8px 0; }
/* A task's action card has its own row, wide enough for its buttons side by side. */
.md-body :deep(.action-slot:has(.action-card.for-task)) { grid-column: 1 / -1; max-width: 560px; }
.md-body :deep(img.svg-preview) {
  display: block; width: 100%; max-width: 100%; max-height: 65dvh;
  object-fit: contain; margin: 0; padding: 12px; border: 0;
  background: transparent; cursor: zoom-in;
}
.md-body :deep(.svg-source[hidden]), .md-body :deep(img.svg-preview[hidden]) { display: none; }
.md-body :deep(img.svg-preview:focus-visible),
.md-body :deep(.svg-toggle:focus-visible) { outline: 1px solid var(--accent); outline-offset: -2px; }
.md-body :deep(.svg-toggle) {
  min-width: 64px; min-height: 44px; padding: 6px 8px; color: var(--muted);
  font: 500 10px/1 var(--mono); letter-spacing: .14em; text-transform: uppercase; cursor: pointer;
}
.md-body :deep(.svg-toggle:hover) { color: var(--text); background: var(--surface-2); }
.md-body :deep(.svg-note) { margin: 0; padding: 12px 14px; color: var(--muted); font-size: 13px; }
.md-body :deep(.svg-block .code-head) { min-height: 44px; height: auto; }
.md-body :deep(.svg-block .code-copy) { min-width: 44px; min-height: 44px; }
</style>

<script setup lang="ts">
// The chips under an active coordinator row (#1174, coordinatorChips.ts): each
// its state square and task id (WHR-739), side by side, wrapping onto more lines.
// A tap opens the task's sheet (an agent with no task known: its conversation);
// hover or a long press gives its title, its board column and its machine.
// Anywhere else on the chips' line acts as the row: `open` (its coordinator),
// and its right click or long press the row's menu (WHR-746): `menu` with the
// event, and the row's own long press wiring (useRowMenu) falls through to the
// line. A chip keeps its own: it marks its events (defaultPrevented) so the
// line's menu leaves them alone.
import type { WorkChip } from '~/utils/coordinatorChips'

defineProps<{ chips: WorkChip[] }>()
const emit = defineEmits<{ open: [], menu: [e: MouseEvent] }>()

const tipOf = (c: WorkChip) => [c.shown, c.title, tl(c.column), c.where && tl(`on ${c.where}`)].filter(Boolean).join(' · ')
// A long press on a touch screen: the tooltip under the chips, until the next tap.
const tip = ref('')
let timer: ReturnType<typeof setTimeout> | undefined, pressed = false
function press(c: WorkChip, e: PointerEvent) {
  pressed = false
  clearTimeout(timer)
  if (e.pointerType !== 'touch') return
  e.preventDefault()
  timer = setTimeout(() => { pressed = true; tip.value = tipOf(c) }, 500)
}
const release = () => clearTimeout(timer)
function go(c: WorkChip) {
  if (pressed) { pressed = false; return }
  tip.value = ''
  if (c.task) openTaskSheet(c.task)
  else void navigateTo(panePath(c.pane))
}
</script>

<template>
  <div class="wchips-host" data-testid="coordinator-chips-line" @pointerdown.stop @click="emit('open')"
    @contextmenu="e => e.defaultPrevented || emit('menu', e)"
  >
  <div class="wchips" data-testid="coordinator-chips">
    <button
      v-for="c in chips" :key="c.key" type="button" class="wchip" :class="{ waiting: c.waiting }" :title="tipOf(c)" :aria-label="tipOf(c)"
      data-testid="coordinator-chip" @pointerdown="press(c, $event)" @pointerup="release" @pointercancel="release" @contextmenu.prevent @click.stop="go(c)"
    >
      <i /><b>{{ c.shown }}</b>
    </button>
  </div>
  <!-- Its own line under the chips. -->
  <p v-if="tip" class="wtip" data-testid="coordinator-chip-tip" @click.stop="tip = ''">{{ tip }}</p>
  </div>
</template>

<style scoped>
/* Under the row's name, in its card (which owns the selected tone, hover and
   press, WHR-755): side by side, wrapping, never a sideways scroll. */
.wchips-host { cursor: pointer; }
.wchips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; padding: 0 10px 6px 30px; }
.wchip { position: relative; display: flex; flex: none; align-items: center; gap: 5px; height: 20px; padding: 0 6px; border: 1px solid var(--line); background: var(--bg); color: var(--muted); font: 500 10px/1 var(--mono); white-space: nowrap; cursor: pointer; -webkit-touch-callout: none; user-select: none; }
.wchip b { color: var(--text-2); font-weight: 600; }
/* The agent cards' state square: working pulses violet, waiting for you is amber. */
.wchip i { flex: none; width: 6px; height: 6px; background: var(--working); animation: pulse 1.3s ease-in-out infinite; }
.wchip.waiting i { background: var(--blocked); animation: none; }
.wchip.waiting { border-color: color-mix(in srgb, var(--blocked) 45%, var(--line)); }
/* The hit area, without changing the chip; on touch 44 px tall: a taller chip
   and lines far enough apart that two lines' areas never overlap. */
.wchip::after { content: ''; position: absolute; inset: -4px -2px; }
@media (pointer: coarse) {
  .wchips { row-gap: 12px; padding-top: 6px; }
  .wchip { height: 32px; padding: 0 9px; font-size: 11px; }
  .wchip::after { inset: -6px -2px; }
}
@media (hover: hover) { .wchip:hover { border-color: var(--line-strong); color: var(--text); } }
.wchip:focus-visible { outline: 1px solid var(--accent); outline-offset: 1px; }
.wtip { margin: 0; padding: 0 10px 6px 30px; color: var(--text-2); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) { .wchip i { animation: none; } }
</style>

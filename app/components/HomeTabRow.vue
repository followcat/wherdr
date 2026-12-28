<script setup lang="ts">
// A row of Home tabs (the machine tabs, the project tabs): "All", then its
// tabs with their count, in a band that scrolls sideways when it overflows
// (arrows on hover, the mouse wheel), or one compact picker (MachineBarPicker),
// by its style: Auto (tabs while they fit, useFitTabs.ts), Tabs or Picker.
// A tab's menu (`menu`, useHomeTabMenus.ts) opens on a right click, or a long
// press on touch; on the picker, a right click opens the current tab's.
// Like the Home rows (`.press-row`), a long press opens the menu only: no
// text selection, no iOS callout, no icon drag, on the tabs and the picker.
// A tab shows a machine's state dot, a project's color square, a group's or a
// workspace's icon; `none` dims a tab with nothing for the current choice.
// `code` is a machine's short text on a tab its name would not fit (machineCodes,
// utils/machineBar.ts): the full name stays the picker's text. `title` is the tab's
// tooltip (the full name, then a machine's state); `aria` its accessible name, which
// says the state too, as the tooltip never shows on a touch.
import { barArrows } from '~/utils/machineBar'
import { longPress } from '~/utils/longPress'
import type { BarStyle } from '~/utils/machineBar'

export interface TabEntry { id: string, label: string, code?: string, n: number, status: string | null, title?: string, aria?: string, group: boolean, color?: string, badge?: string, workspace?: boolean, none?: boolean }
const props = defineProps<{ entries: TabEntry[], pick: string | null, barStyle: BarStyle, label: string, testid: string, menu?: (id: string) => MenuItem[] }>()
const emit = defineEmits<{ pick: [id: string] }>()
const items = (id: string) => props.menu?.(id) ?? []
const { tip, setTip, focusTab } = useTabTip()

let pressed: TabEntry | null = null
const lp = longPress({
  onPress: () => {
    const list = pressed ? items(pressed.id) : []
    if (!pressed || !list.length) return
    haptic()
    openMenu(list, pressed.label, pressed.badge ? { text: pressed.badge, color: pressed.color } : undefined)
  },
})
// Touch or narrow screen only: otherwise the floating context menu handles it.
function onDown(e: PointerEvent, b: TabEntry) {
  if (!sheetMenus.value) return
  pressed = b
  lp.down(e)
}
function pickTab(id: string) {
  if (lp.swallowClick()) return
  emit('pick', id)
}
// A mouse wheel scrolls the row sideways when it overflows (narrow sidebar).
function onWheel(e: WheelEvent) {
  const bar = e.currentTarget as HTMLElement
  if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || bar.scrollWidth <= bar.clientWidth) return
  e.preventDefault()
  bar.scrollLeft += e.deltaY
}
// Overflow arrows (pointer devices, on hover): only on a side with tabs hidden.
const row = ref<HTMLElement | null>(null)
const wrap = ref<HTMLElement | null>(null)
const arrows = ref({ left: false, right: false })
function measure() {
  const bar = row.value
  arrows.value = bar ? barArrows(bar.scrollLeft, bar.scrollWidth, bar.clientWidth) : { left: false, right: false }
}
function scrollRow(side: -1 | 1) {
  const bar = row.value
  bar?.scrollBy({ left: side * Math.max(120, bar.clientWidth * .8), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}
// Laid out late (the list shows once loaded) or resized: the picked tab comes into view.
const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => reveal())
watch(row, (el, old) => { if (old) size?.unobserve(old); if (el) size?.observe(el); measure() })
onBeforeUnmount(() => size?.disconnect())
watch(() => props.entries, () => nextTick(measure), { deep: true })
const { mode } = useFitTabs(() => props.barStyle, wrap, row, () => props.entries)
// The tab picked stays in view: on load (a pick kept from last time) and when it changes.
function reveal() {
  const bar = row.value, on = bar?.querySelector<HTMLElement>('.machine-bar-item.on')
  if (!bar || !on) return
  if (on.offsetLeft < bar.scrollLeft) bar.scrollLeft = on.offsetLeft
  else if (on.offsetLeft + on.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = on.offsetLeft + on.offsetWidth - bar.clientWidth
  measure()
}
watch([() => props.pick, mode, row], () => nextTick(reveal))
onMounted(() => nextTick(reveal))
</script>

<template>
  <!-- The picker: a right click on it opens the current tab's menu (a press on touch opens its list). -->
  <UContextMenu v-if="mode === 'picker'" :disabled="sheetMenus || pick === null || !items(pick).length" :items="sheetMenus || pick === null ? [] : toDropdown(items(pick))" :ui="{ content: 'hw-dropdown' }">
    <MachineBarPicker class="press-row" :entries="entries" :pick="pick" :label="label" :testid="`${testid}-picker`" @pick="pickTab" @selectstart.prevent />
  </UContextMenu>
  <!-- In Auto, behind the picker: the tabs kept hidden at their natural width, measured. -->
  <div
    v-if="mode === 'tabs' || barStyle === 'auto'" ref="wrap" class="machine-bar-wrap press-row" :data-testid="testid"
    :class="[`${testid}-row`, { measure: mode === 'picker' }]" :inert="mode === 'picker'" :aria-hidden="mode === 'picker' || undefined" @selectstart.prevent
  >
    <nav ref="row" class="machine-bar" :aria-label="label" @wheel="onWheel" @scroll.passive="measure">
      <UContextMenu
        v-for="b in entries" :key="b.id" :disabled="sheetMenus || !items(b.id).length"
        :items="sheetMenus ? [] : toDropdown(items(b.id))" :ui="{ content: 'hw-dropdown' }"
      >
        <!-- Mouse and keyboard only: no tooltip on a touch, nor on the focus a menu gives back after one. -->
        <UTooltip :text="b.title" :open="tip === b.id" :delay-duration="150" ignore-non-keyboard-focus @update:open="setTip(b.id, $event)">
          <button
            type="button" class="machine-bar-item" :class="[b.status, { on: b.id === pick, none: b.none }]" :data-bar-id="b.id"
            :aria-pressed="b.id === pick" :aria-label="b.aria" @focus="b.title && focusTab($event, b.id)"
            @pointerdown="onDown($event, b)" @pointermove="lp.move" @pointerup="lp.cancel" @pointercancel="lp.cancel"
            @contextmenu="sheetMenus && $event.preventDefault()" @click="pickTab(b.id)"
          >
            <UIcon v-if="b.group" name="i-lucide-group" class="machine-bar-group" aria-hidden="true" />
            <i v-if="b.status" class="machine-bar-state" aria-hidden="true" />
            <i v-if="b.color" class="project-tab-color" :style="{ '--key-c': projectColorVar(b.color) }" aria-hidden="true" />
            <span class="machine-bar-label" :class="{ code: b.code }">{{ b.code ?? b.label }}</span>
            <UIcon v-if="b.workspace" name="i-lucide-layers" class="machine-bar-group" aria-hidden="true" />
            <b class="machine-bar-count">{{ b.n }}</b>
          </button>
        </UTooltip>
      </UContextMenu>
      <span class="machine-bar-indicator" aria-hidden="true" />
    </nav>
    <button v-if="arrows.left" type="button" class="machine-bar-arrow left" tabindex="-1" :aria-label="tl('Scroll the tabs left')" @click="scrollRow(-1)"><UIcon name="i-lucide-chevron-left" /></button>
    <button v-if="arrows.right" type="button" class="machine-bar-arrow right" tabindex="-1" :aria-label="tl('Scroll the tabs right')" @click="scrollRow(1)"><UIcon name="i-lucide-chevron-right" /></button>
  </div>
</template>

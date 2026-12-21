<script setup lang="ts">
// Settings › Appearance › Machine tabs, and with `projects` › Project tabs
// (the same block, useProjectBar.ts): show the tabs or not, their style, their
// order (drag the ⠿ handle, or arrow keys on it), which ones show, and groups.
// A machine or project taken off the tabs only loses its own tab: it still
// shows under "All" and in its groups. Kept on the server, so they follow the user across
// devices (composables/useMachineBar.ts).
import type { MachineInfo } from '#shared/types'
import type { TabBarModel } from '~/composables/useMachineBar'
import { resetTabBar } from '~/composables/useMachineBar'
import { BAR_ALL, moveBarItem, newGroupId, setBarItemShown } from '~/utils/machineBar'

const props = defineProps<{ projects?: boolean }>()
const bar = props.projects ? projectBarModel : machineBarModel
const { on: barOn, style: barStyle, order: barOrder, hidden: barHidden, groups } = bar
const TEXT = props.projects
  ? { title: tl('Project tabs'), show: tl('Show the project tabs'), hint: tl('Above the coordinators: “All”, then one tab per project. A tap focuses the whole list on that project. A project unchecked below has no tab of its own: it still shows under All and in its groups.'), style: tl('Project tabs style'), id: 'project-bar', members: tl('Check the projects to include. Drag the handles to set their order.'), none: tl('No projects'), reset: tl('Reset: All + every project') }
  : { title: tl('Machine tabs'), show: tl('Show the machine tabs'), hint: tl('At the top of the home screen: “All”, then one tab per machine. A tap shows that machine only.'), style: tl('Machine tabs style'), id: 'machine-bar', members: tl('Check the machines to include. Drag the handles to set their order.', 'Cochez les machines à inclure. Glissez les poignées pour définir leur ordre.'), none: tl('No machines', 'Aucune machine'), reset: tl('Reset: All + every machine', 'Rétablir : Toutes + toutes les machines') }
const styleItems = [
  { label: tl('Auto'), value: 'auto' as const, icon: 'i-lucide-wand-sparkles', description: tl('Tabs while they fit, else the picker.') },
  { label: tl('Tabs'), value: 'tabs' as const, icon: 'i-lucide-columns-3', description: tl('Always tabs, in a row that scrolls sideways when it overflows.') },
  { label: tl('Picker'), value: 'picker' as const, icon: 'i-lucide-chevrons-up-down', description: tl('Always one compact control with the current tab: a tap lists them all.') },
]
type Group = { id: string, name: string, members: string[] }
const membersOf = (g: TabBarModel['groups']['value'][number]) => g[bar.field] ?? []
const editing = ref<Group | null>(null)
const draftOrder = ref<string[]>([])
const itemLabel = bar.label
const project = (id: string) => projectCoordinators.value.find(c => c.project === id)
function editGroup(group?: TabBarModel['groups']['value'][number]) {
  editing.value = group ? { id: group.id, name: group.name, members: [...membersOf(group)] } : { id: newGroupId(), name: '', members: [] }
  draftOrder.value = [...new Set([...editing.value.members, ...bar.members.value])]
}
// Home › a group tab's menu › Group settings: `?group=<id>` opens its editor,
// scrolled into view. The query goes once read, so Back or a reload keeps the list.
const route = useRoute()
const root = ref<HTMLElement | null>(null)
// Groups kept on the server may arrive after the page opens.
watch(() => [route.query.group, groups.value.length] as const, ([id]) => {
  const group = typeof id === 'string' ? groups.value.find(g => g.id === id) : undefined
  if (!group) return
  editGroup(group)
  const { group: _, ...query } = route.query
  navigateTo({ path: route.path, query }, { replace: true })
  nextTick(() => root.value?.scrollIntoView?.({ block: 'start' }))
}, { immediate: true })
function saveGroup() {
  const draft = editing.value
  if (!draft?.name.trim()) return
  const group = { id: draft.id, name: draft.name.trim(), [bar.field]: draftOrder.value.filter(id => draft.members.includes(id)) }
  groups.value = groups.value.some(g => g.id === group.id)
    ? groups.value.map(g => g.id === group.id ? group : g)
    : [...groups.value, group]
  editing.value = null
}
function deleteGroup() {
  const id = editing.value!.id
  groups.value = groups.value.filter(g => g.id !== id)
  barOrder.value = barOrder.value.filter(x => x !== id)
  barHidden.value = barHidden.value.filter(x => x !== id)
  if (bar.saved.value === id) bar.saved.value = BAR_ALL
  // Projects shown in a machine group go back to Automatic.
  if (!props.projects && Object.values(projectTabs.value).includes(id)) projectTabs.value = Object.fromEntries(Object.entries(projectTabs.value).filter(([, v]) => v !== id))
  editing.value = null
}
const list = ref<HTMLElement | null>(null)
// While dragging: the item, how far the pointer went, where it would land and
// each row's height (the others make room by that much).
const drag = ref<{ id: string, from: number, dy: number, to: number, h: number } | null>(null)

const STATE: Record<MachineInfo['status'], string> = { online: 'online', connecting: 'reconnecting…', offline: 'offline' }
function statusOf(id: string): MachineInfo['status'] {
  const mine = machines.value.filter(m => (m.baseKey ?? m.key) === id)
  // A single machine Herdr's state does not list: online while Herdr answers.
  if (!mine.length) return id === '' && herdrState.value.ok ? 'online' : 'offline'
  return mine.some(m => m.status === 'online') ? 'online' : mine.some(m => m.status === 'connecting') ? 'connecting' : 'offline'
}
// A machine's state dot; a project's colored key badge and, a workspace, its layers icon.
const extras = (id: string) => (props.projects
  ? { status: null, badge: project(id), workspace: !!project(id)?.workspace }
  : { status: statusOf(id), badge: undefined, workspace: false })
const rows = computed(() => {
  if (editing.value) return draftOrder.value.map(id => ({ id, label: itemLabel(id), shown: editing.value!.members.includes(id), group: false, ...extras(id) }))
  return bar.items.value.map((x) => {
    const group = groups.value.find(g => g.id === x.id)
    const plain = x.id === BAR_ALL || !!group
    return { ...x, label: x.id === BAR_ALL ? t('All') : group?.name || itemLabel(x.id), group: !!group, ...(plain ? { status: null, badge: undefined, workspace: false } : extras(x.id)) }
  })
})
const ids = () => rows.value.map(x => x.id)
const isDefault = computed(() => !barOrder.value.length && !barHidden.value.length)

function setShown(id: string, shown: boolean) {
  if (editing.value) {
    editing.value.members = shown ? [...editing.value.members, id] : editing.value.members.filter(x => x !== id)
    return
  }
  barHidden.value = setBarItemShown(barHidden.value, id, shown)
}
function move(id: string, to: number) {
  const next = moveBarItem(ids(), id, to)
  if (editing.value) draftOrder.value = next
  else if (next.join('\n') !== ids().join('\n')) barOrder.value = next
}
function onKey(id: string, e: KeyboardEvent) {
  const at = ids().indexOf(id)
  if (e.key === 'ArrowUp' && at > 0) move(id, at - 1)
  else if (e.key === 'ArrowDown' && at < ids().length - 1) move(id, at + 2)
  else return
  e.preventDefault()
  haptic()
  nextTick(() => list.value?.querySelector<HTMLElement>(`[data-bar-id="${CSS.escape(id)}"] .bar-pref-grip`)?.focus())
}

// Drag by the handle (mouse, finger, pen): the row follows the pointer, the
// others make room, and the order is saved on release. The rows keep their
// place in the page until then (transforms only).
function shift(i: number) {
  const d = drag.value
  if (!d) return undefined
  if (i === d.from) return `translateY(${d.dy}px)`
  if (d.from < i && i <= d.to) return `translateY(${-d.h}px)`
  if (d.to <= i && i < d.from) return `translateY(${d.h}px)`
  return undefined
}
function blockScroll(e: TouchEvent) { if (drag.value) e.preventDefault() }
let release: (() => void) | null = null
onBeforeUnmount(() => release?.())
function onGrab(id: string, e: PointerEvent) {
  if (drag.value || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return
  e.preventDefault()
  const els = [...(list.value?.querySelectorAll<HTMLElement>('[data-bar-id]') || [])]
  const from = els.findIndex(el => el.dataset.barId === id)
  if (from < 0) return
  // Middles of the rows where they stand now.
  const mids = els.map((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 })
  const h = els[from]!.getBoundingClientRect().height
  const y0 = e.clientY
  drag.value = { id, from, dy: 0, to: from, h }
  haptic()
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId || !drag.value) return
    const dy = ev.clientY - y0
    const y = mids[from]! + dy
    // Final place: the number of other rows whose middle is above the row's middle.
    const to = mids.filter((m, i) => i !== from && m < y).length
    if (to !== drag.value.to) haptic()
    drag.value = { ...drag.value, dy, to }
  }
  const end = (save: boolean) => (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return
    const d = drag.value
    release?.()
    if (save && d && d.to !== d.from) move(id, d.to > d.from ? d.to + 1 : d.to)
  }
  release = () => {
    release = null
    drag.value = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    document.removeEventListener('touchmove', blockScroll)
  }
  const up = end(true)
  const cancel = end(false)
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  // iOS: the page stays still while the row moves.
  document.addEventListener('touchmove', blockScroll, { passive: false })
}
</script>

<template>
  <!-- Inside the Home screen group (Settings › Appearance › Home screen). -->
  <div ref="root" class="machine-bar-settings">
    <h4 class="theme-section-title bar-pref-title">{{ TEXT.title }}</h4>
    <label v-if="!editing" class="settings-toggle">
      <span><b>{{ TEXT.show }}</b><small>{{ TEXT.hint }}</small></span>
      <USwitch v-model="barOn" size="xl" />
    </label>
    <template v-if="barOn">
      <template v-if="!editing">
        <SettingsChoice v-model="barStyle" :items="styleItems" :label="TEXT.style" class="bar-pref-style" :data-testid="`${TEXT.id}-style`" />
        <h4 class="bar-pref-head">{{ tl('Groups', 'Groupes') }}</h4>
        <ul class="machine-group-list">
          <li v-for="g in groups" :key="g.id">
            <button type="button" @click="editGroup(g)">
              <UIcon :name="'i-lucide-group'" />
              <span class="machine-group-summary"><b>{{ g.name }}</b><small>{{ membersOf(g).map(itemLabel).join(' · ') || TEXT.none }}</small></span>
              <UIcon name="i-lucide-chevron-right" />
            </button>
          </li>
        </ul>
        <UButton class="new-machine-group" color="neutral" variant="outline" icon="i-lucide-plus" @click="editGroup()">{{ tl('New group', 'Nouveau groupe') }}</UButton>
      </template>
      <template v-else>
        <UButton color="neutral" variant="ghost" icon="i-lucide-arrow-left" @click="editing = null">{{ t('Cancel') }}</UButton>
        <label class="machine-group-name">{{ tl('Group name', 'Nom du groupe') }}<input v-model="editing.name" type="text" maxlength="100" /></label>
        <p class="muted settings-hint">{{ TEXT.members }}</p>
      </template>
      <p v-if="!editing" class="bar-pref-head">{{ tl('Order and display', 'Ordre et affichage') }}</p>
      <ul ref="list" class="bar-pref-list" :class="{ dragging: drag }">
        <li v-for="(r, i) in rows" :key="r.id" class="bar-pref-row" :class="{ moving: drag?.id === r.id, off: !r.shown }" :style="{ transform: shift(i) }" :data-bar-id="r.id">
          <button
            type="button" class="bar-pref-grip" :aria-label="tl(`Move ${r.label} — up and down arrows`, `Déplacer ${r.label} — flèches haut et bas`)"
            :title="t('Drag to reorder')" @pointerdown="onGrab(r.id, $event)" @keydown="onKey(r.id, $event)"
          >⠿</button>
          <label class="bar-pref-label">
            <input class="agent-pref-check" type="checkbox" :checked="r.shown" @change="setShown(r.id, ($event.target as HTMLInputElement).checked)">
            <UIcon v-if="r.group" :name="'i-lucide-group'" aria-hidden="true" />
            <UIcon v-if="r.workspace" name="i-lucide-layers" aria-hidden="true" />
            <ProjectBadge v-if="r.badge" :text="r.badge.label ?? r.badge.project" :color="r.badge.color" />
            <i v-if="r.status" class="bar-pref-state" :class="r.status" :title="t(STATE[r.status])" aria-hidden="true" />
            <span>{{ r.label }}</span>
            <small v-if="r.status && r.status !== 'online'">{{ t(STATE[r.status]) }}</small>
          </label>
        </li>
      </ul>
      <UButton v-if="!editing" color="neutral" variant="outline" icon="i-lucide-rotate-ccw" class="bar-pref-reset" :disabled="isDefault" @click="resetTabBar(bar)">
        {{ groups.length && !projects ? tl('Reset: All + groups + machines', 'Rétablir : Toutes + groupes + machines') : groups.length ? tl('Reset: All + groups + projects') : TEXT.reset }}
      </UButton>
      <div v-if="editing" class="machine-group-actions">
        <UButton v-if="groups.some(g => g.id === editing!.id)" class="delete-machine-group" color="error" variant="outline" @click="deleteGroup">{{ t('Delete') }}</UButton>
        <UButton class="save-machine-group" color="neutral" :disabled="!editing.name.trim()" @click="saveGroup">{{ t('Save') }}</UButton>
      </div>
    </template>
    <p class="muted settings-hint">{{ t('Choices follow you on every device.') }}</p>
  </div>
</template>

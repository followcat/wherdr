<script setup lang="ts">
// The machine tabs as one compact selector (Settings › Machine tabs › Picker):
// a USelect like the other filters, on every device. Closed, the current tab
// and its agent count; open, All, the groups (with their icon) and the
// machines, one line each with the count on the right. The project tabs'
// picker (HomeTabRow.vue) shows each project's color square instead.
const props = defineProps<{ entries: { id: string, label: string, n: number, status: string | null, group: boolean, color?: string }[], pick: string | null, label?: string, testid?: string }>()
const emit = defineEmits<{ pick: [id: string] }>()
// A value can't be empty in a select, and the local machine's id is '': prefix them all.
const items = computed(() => props.entries.map(b => ({ label: b.label, value: `m:${b.id}`, n: b.n, group: b.group, status: b.status, color: b.color })))
const current = computed(() => items.value.find(b => b.value === `m:${props.pick}`) ?? items.value[0])
const model = computed({ get: () => current.value?.value, set: (id?: string) => { if (id) emit('pick', id.slice(2)) } })
</script>

<template>
  <div class="machine-bar-picker">
    <USelect v-model="model" :items="items" size="lg" :ui="{ content: 'w-max min-w-(--reka-select-trigger-width) max-w-[calc(100vw-2rem)]', itemLabel: 'flex items-center gap-3 min-w-0 flex-1' }" :aria-label="label ?? tl('Machines shown')" :data-testid="testid ?? 'machine-bar-picker'">
      <template v-if="current" #default>
        <span class="machine-bar-picker-value" :class="current.status">
          <UIcon v-if="current.group" name="i-lucide-group" class="machine-bar-picker-icon" aria-hidden="true" />
          <i v-if="current.status" class="machine-bar-state" aria-hidden="true" />
          <i v-if="current.color" class="project-tab-color" :style="{ '--key-c': projectColorVar(current.color) }" aria-hidden="true" />
          <span class="truncate">{{ current.label }}</span>
          <b class="machine-bar-picker-count" data-testid="option-count">{{ current.n }}</b>
        </span>
      </template>
      <template #item-leading="{ item }">
        <UIcon v-if="item.group" name="i-lucide-group" class="machine-bar-picker-icon" aria-hidden="true" />
        <i v-if="item.color" class="project-tab-color" :style="{ '--key-c': projectColorVar(item.color) }" aria-hidden="true" />
      </template>
      <template #item-label="{ item }">
        <span class="truncate" data-testid="option-label">{{ item.label }}</span>
        <b class="machine-bar-picker-count" data-testid="option-count">{{ item.n }}</b>
      </template>
    </USelect>
  </div>
</template>

<style scoped>
.machine-bar-picker-value { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.machine-bar-picker-value .machine-bar-picker-count { margin-left: auto; }
.machine-bar-picker-icon { flex: none; width: 16px; height: 16px; color: var(--muted); }
.machine-bar-picker-count { flex: none; margin-left: auto; font: 700 12px/1 var(--mono); font-variant-numeric: tabular-nums; color: var(--muted); }
.machine-bar-picker-value .machine-bar-state { flex: none; }
.machine-bar-picker-value.connecting .machine-bar-state { background: var(--ochre); }
.machine-bar-picker-value.offline .machine-bar-state { background: var(--rose); }
</style>

<script setup lang="ts">
// A coordinator row's Add to group… (WHR-739): files its project in one of the
// project groups (their tabs above the coordinators, useProjectBar.ts), or in a
// new one named here, without opening Settings. Saved at once; a group it is
// already in shows checked. Also a Home tab's Add to group… (useHomeTabMenus.ts):
// with `machines`, `project` is a machine's base key filed in a machine group.
import type { TabBarModel } from '~/composables/useMachineBar'
import { newGroupId } from '~/utils/machineBar'

const props = defineProps<{ project: string, name: string, machines?: boolean }>()
const bar = computed(() => (props.machines ? machineBarModel : projectBarModel))
type Group = TabBarModel['groups']['value'][number]
const membersOf = (g: Group) => g[bar.value.field] ?? []
const groups = computed(() => bar.value.groups.value.map(g => ({ id: g.id, name: g.name, members: membersOf(g) })))
const open = defineModel<boolean>('open', { default: false })

const creating = ref(false)
const newName = ref('')
watch(open, (o) => { if (o) { creating.value = false; newName.value = '' } })

function add(id: string) {
  const { groups: list, field } = bar.value
  list.value = list.value.map(g => (g.id === id && !membersOf(g).includes(props.project) ? { ...g, [field]: [...membersOf(g), props.project] } : g))
  open.value = false
}
function create() {
  const name = newName.value.trim()
  if (!name) return
  const { groups: list, field } = bar.value
  list.value = [...list.value, { id: newGroupId(), name, [field]: [props.project] }]
  open.value = false
}
function startNew() {
  creating.value = true
  nextTick(() => (document.querySelector('[data-testid="project-group-new"] input') as HTMLInputElement | null)?.focus())
}
</script>

<template>
  <AppSheet v-model:open="open" :title="tl(`Add ${name} to a group`)">
    <div class="sheet-form pgroup" data-testid="project-group-sheet">
      <button
        v-for="g in groups" :key="g.id" type="button" class="pgroup-row" :disabled="g.members.includes(project)"
        :aria-label="g.members.includes(project) ? tl(`${g.name}: already in it`) : g.name" data-testid="project-group-pick" @click="add(g.id)"
      >
        <UIcon :name="g.members.includes(project) ? 'i-lucide-check' : 'i-lucide-group'" class="pgroup-icon" />
        <span class="pgroup-name">{{ g.name }}</span>
        <small class="pgroup-count">{{ g.members.length }}</small>
      </button>
      <form v-if="creating" class="pgroup-new" data-testid="project-group-new" @submit.prevent="create">
        <UInput v-model="newName" size="md" class="w-full" maxlength="40" :placeholder="tl('Group name')" :aria-label="tl('Group name')" />
        <UButton type="submit" color="primary" :disabled="!newName.trim()" data-testid="project-group-create">{{ tl('Create') }}</UButton>
      </form>
      <button v-else type="button" class="pgroup-row" data-testid="project-group-start-new" @click="startNew">
        <UIcon name="i-lucide-plus" class="pgroup-icon" />
        <span class="pgroup-name">{{ tl('New group…') }}</span>
      </button>
    </div>
  </AppSheet>
</template>

<style scoped>
.pgroup { display: grid; gap: 2px; }
.pgroup-row { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 10px; border: 0; background: none; color: var(--text); font-size: 14px; text-align: left; cursor: pointer; }
@media (hover: hover) { .pgroup-row:hover:not(:disabled) { background: var(--surface); } }
.pgroup-row:disabled { color: var(--muted); cursor: default; }
.pgroup-row:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.pgroup-icon { flex: none; width: 16px; height: 16px; color: var(--dim); }
.pgroup-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pgroup-count { flex: none; color: var(--dim); font: 12px/1 var(--mono); }
.pgroup-new { display: flex; gap: 8px; align-items: center; padding: 4px 0; }
/* By touch: Create reaches 44 px, as tall as the field beside it. */
@media (pointer: coarse) { .pgroup-new { align-items: stretch; } .pgroup-new > button { min-height: 44px; min-width: 44px; justify-content: center; } }
</style>

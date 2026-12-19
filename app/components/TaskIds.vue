<script setup lang="ts">
// Task ids a task waits for (after, mergeAfter), comma-separated, as the user
// sees them; one of another project than `project` (a coordinator that reaches
// it linked them) shows as its project's key badge, in its color.
import { shownTaskId } from '#shared/pm/projectKey'

const props = defineProps<{ ids: string[], project: string }>()
const { active } = useBoard()
const items = computed(() => {
  const projects = active.value?.projects ?? []
  return props.ids.map((id) => {
    const key = id.slice(0, id.lastIndexOf('-'))
    return { id, text: shownTaskId(projects, id), other: key !== props.project, color: projects.find(p => p.key === key)?.color }
  })
})
</script>

<template>
  <span data-testid="task-ids"><template v-for="(x, i) in items" :key="x.id">{{ i ? ', ' : '' }}<ProjectBadge v-if="x.other" :text="x.text" :color="x.color" /><template v-else>{{ x.text }}</template></template></span>
</template>

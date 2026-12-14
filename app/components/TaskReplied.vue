<script setup lang="ts">
// The user answered the task's agent from its conversation (Card.replied): a muted
// line, "You replied to the agent at 14:32: <first words>", in the review entry
// and the task's sheet, until the agent reports again. It never changes the step.
import type { Card } from '#shared/pm/board'

const props = defineProps<{ replied: NonNullable<Card['replied']> }>()
const line = computed(() => `${tl(`You replied to the agent at ${fmtTime(props.replied.at)}`)}${props.replied.said ? `: ${props.replied.said}` : ''}`)
</script>

<template>
  <p class="task-replied" data-testid="task-replied">{{ line }}</p>
</template>

<style scoped>
.task-replied { margin: 0; color: var(--muted); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
</style>

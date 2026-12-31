<script setup lang="ts">
// A permission request its agent refuses by itself (Claude's countdown): when, second by second; nothing once that time is past.
// A component of its own: the board does not draw again each second.
const props = defineProps<{ until: number }>()
const now = useSecondClock()
const left = computed(() => { const s = Math.max(0, Math.ceil((props.until - now.value) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })
</script>

<template>
  <span v-if="now < until" role="timer" data-testid="ends-itself">{{ tl(`refused by itself in ${left}`) }}</span>
</template>

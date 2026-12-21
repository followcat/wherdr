<script setup lang="ts">
// A Home counter's number: its digits roll to a new value (NumberFlow), on a
// live update and on a tab switch. A counter mounted again (a new machine panel)
// starts from the number its id last showed, so it still rolls; the first paint
// shows the number at once. NumberFlow skips the roll with prefers-reduced-motion.
import NumberFlow from '@number-flow/vue'
import { statStart } from '~/utils/statNumber'

const props = defineProps<{ id: string, value: number }>()
const shown = ref(statStart(props.id, props.value))
onMounted(() => requestAnimationFrame(() => { shown.value = props.value }))
watch(() => props.value, v => { shown.value = v; statStart(props.id, v) })
// Short and in the house curve (docs/design.md): about 400 ms.
const timing = { duration: 400, easing: 'cubic-bezier(.22,.68,0,1)' }
</script>

<template>
  <!-- The number as text (screen readers, copy); the rolling digits are drawn in a shadow root. -->
  <span class="sr-only">{{ value }}</span>
  <NumberFlow class="stat-number" aria-hidden="true" :value="shown" :transform-timing="timing" :spin-timing="timing" :opacity-timing="{ duration: 200, easing: 'ease-out' }" />
</template>

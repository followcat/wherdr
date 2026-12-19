<script setup lang="ts">
// What Alfred is, where the user starts it (the setup window's "Let Alfred
// guide me", its first-start sheet): wherdr's assistant, the agent and model it
// runs on (the real ones: its conversation's model while it runs, else that
// agent's default from its settings), and what it can access.
// program: the agent it runs or will run on (the one picked in a sheet).
const props = defineProps<{ program?: string }>()
const model = computed(() => alfredModel(props.program))
</script>

<template>
  <div class="alfred-about" data-testid="alfred-about">
    <KeyWord word="alfred" />
    <p v-if="program" class="key-word muted" data-testid="alfred-about-runs">
      {{ model ? tl(`Runs on ${kindLabel(program)}, model ${model}.`) : tl(`Runs on ${kindLabel(program)}, with its default model.`) }}
      {{ tl(ALFRED_ACCESS) }}
    </p>
    <p v-else class="key-word muted">{{ tl(ALFRED_ACCESS) }}</p>
  </div>
</template>

<style scoped>
.alfred-about { display: grid; gap: 2px; }
.alfred-about .key-word { margin: 0; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
</style>

<script setup lang="ts">
// One of wherdr's key words explained in one line (utils/keyWords.ts), in the
// muted hint style of the forms: its name, then what it is. choice: also when
// to pick a workspace rather than separate projects.
const props = defineProps<{ word: KeyWordId, choice?: boolean }>()
const w = computed(() => KEY_WORDS[props.word])
</script>

<template>
  <div class="key-word muted" :data-testid="`key-word-${word}`">
    <p><b>{{ tl(w.label) }}:</b> {{ tl(w.text) }}</p>
    <p v-if="choice" data-testid="key-word-choice">{{ tl(WORKSPACE_OR_PROJECTS) }}</p>
  </div>
</template>

<style scoped>
.key-word { display: grid; gap: 4px; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
.key-word p { margin: 0; }
.key-word b { color: var(--text-2); font-weight: 600; }
</style>

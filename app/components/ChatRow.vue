<script setup lang="ts" generic="T">
// One block of the conversation, as its own render: its slot runs again only when `b`
// changes or something it reads does. Without it the whole conversation is one render,
// and each action of the agent draws every message again (WHR-1022).
defineProps<{ b: T }>()
defineSlots<{ default(props: { b: T }): unknown }>()
</script>

<template>
  <slot :b="b" />
</template>

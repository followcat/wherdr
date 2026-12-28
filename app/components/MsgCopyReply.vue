<script setup lang="ts">
// Copy and Reply under a message: an agent's reply, or a message another agent sent (ChatView.vue).
// copyLabel: Copy shown, with that name.
defineProps<{ copyLabel?: string, reply: boolean }>()
defineEmits<{ copy: [], reply: [] }>()
</script>

<template>
  <UTooltip v-if="copyLabel" :text="copyLabel" :disabled="!desk">
    <UButton icon="i-lucide-copy" color="neutral" variant="ghost" size="xs" class="turn-copy" :aria-label="copyLabel" @click="$emit('copy')" />
  </UTooltip>
  <button v-if="reply" type="button" class="msg-reply" @click="$emit('reply')">
    <UIcon name="i-lucide-reply" /><span>{{ t('Reply') }}</span>
  </button>
</template>

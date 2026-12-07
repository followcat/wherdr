<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { pluginSheets, type ActivePluginSheet } from '~/utils/pluginSheets'

const active = pluginSheets.active
const containerEl = ref<HTMLElement | null>(null)
let mounted: ActivePluginSheet | null = null

const open = computed({
  get: () => Boolean(active.value),
  set: (v: boolean) => {
    if (!v) pluginSheets.closeActive()
  },
})

const sheetTitle = computed(() => active.value?.title || t('Plugin'))

function syncMount() {
  const sheet = active.value
  const el = containerEl.value
  if (mounted && mounted.id !== sheet?.id) {
    const prev = mounted
    mounted = null
    prev.unmount()
  }
  if (!sheet || !el || mounted?.id === sheet.id) return
  mounted = sheet
  sheet.mount(el)
  if (active.value?.id !== sheet.id) mounted = null
}

watch([active, containerEl], syncMount, { flush: 'post' })

function onClosed() {
  if (mounted && active.value?.id === mounted.id) mounted = null
  pluginSheets.closeActive()
}

onBeforeUnmount(() => {
  if (!mounted) return
  const prev = mounted
  mounted = null
  prev.unmount()
})
</script>

<template>
  <AppSheet
    v-model:open="open"
    :title="sheetTitle"
    :wide="Boolean(active?.wide)"
    :screen="Boolean(active?.screen)"
    @closed="onClosed"
  >
    <div v-if="active" :key="active.id" ref="containerEl" class="hw-plugin-sheet" />
  </AppSheet>
</template>

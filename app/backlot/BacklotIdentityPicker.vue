<script setup lang="ts">
// Cascading runner -> model -> effort selector over catalog.runners and SettingsChoice.
import { computed, watch } from 'vue'
import type { BacklotRunnerInfo } from '#shared/backlot'
import SettingsChoice, { type SettingsChoiceItem } from '~/components/SettingsChoice.vue'

const props = withDefaults(defineProps<{
  runners: BacklotRunnerInfo[]
  disabled?: boolean
  testIdPrefix?: string
  runnerLabel?: string
  modelLabel?: string
  effortLabel?: string
}>(), {
  disabled: false,
  testIdPrefix: 'backlot-identity',
})

const runner = defineModel<string>('runner', { default: '' })
const model = defineModel<string>('model', { default: '' })
const effort = defineModel<string>('effort', { default: '' })

const READY_STATUSES = new Set(['available', 'ok', 'ready', 'found'])

const selectedRunner = computed(() => props.runners.find(r => r.runner === runner.value) ?? null)

function runnerNote(info: BacklotRunnerInfo): string {
  if (info.needs_path) return t('Needs binary path')
  if (!READY_STATUSES.has(info.status)) return tl(`Status: ${info.status}`)
  return ''
}

watch(
  [() => props.runners, runner],
  ([list], prev) => {
    if (!list.length) return
    let active = list.find(r => r.runner === runner.value)
    if (!active) {
      active = list.find(r => READY_STATUSES.has(r.status)) ?? list[0]!
      runner.value = active.runner
    }
    const prevName = prev?.[1]
    const prevRunner = typeof prevName === 'string' ? list.find(r => r.runner === prevName) : undefined
    if (active.models.length > 0) {
      if (!active.models.includes(model.value)) model.value = active.models[0]!
    }
    else if (prevRunner && prevRunner.models.includes(model.value)) {
      model.value = ''
    }
    if (active.efforts.length === 0) {
      if (effort.value) effort.value = ''
    }
    else if (!active.efforts.includes(effort.value)) {
      effort.value = active.efforts[0]!
    }
  },
  { immediate: true, deep: true },
)

const runnerItems = computed<SettingsChoiceItem<string>[]>(() =>
  props.runners.map(r => ({ value: r.runner, label: r.runner })),
)

const modelItems = computed<SettingsChoiceItem<string>[]>(() =>
  (selectedRunner.value?.models ?? []).map(m => ({ value: m, label: m })),
)

const effortItems = computed<SettingsChoiceItem<string>[]>(() =>
  (selectedRunner.value?.efforts ?? []).map(e => ({ value: e, label: e })),
)
</script>

<template>
  <div class="bl-id-picker" :data-testid="testIdPrefix">
    <div v-if="runnerItems.length" class="bl-id-input-row">
      <span class="bl-id-label">{{ runnerLabel || t('Runner') }}</span>
      <SettingsChoice
        v-model="runner"
        :items="runnerItems"
        :label="runnerLabel || t('Runner')"
        :disabled="disabled"
        :data-testid="`${testIdPrefix}-runner`"
      />
    </div>
    <p v-if="selectedRunner && runnerNote(selectedRunner)" class="bl-id-note" :data-testid="`${testIdPrefix}-runner-note`">
      {{ runnerNote(selectedRunner) }}
    </p>

    <div v-if="modelItems.length" class="bl-id-input-row">
      <span class="bl-id-label">{{ modelLabel || t('Model') }}</span>
      <SettingsChoice
        v-model="model"
        :items="modelItems"
        :label="modelLabel || t('Model')"
        :disabled="disabled"
        :data-testid="`${testIdPrefix}-model`"
      />
    </div>
    <div v-else-if="selectedRunner" class="bl-id-input-row">
      <label class="bl-id-label" :for="`${testIdPrefix}-model-input`">{{ modelLabel || t('Model') }}</label>
      <input
        :id="`${testIdPrefix}-model-input`"
        v-model="model"
        type="text"
        class="bl-id-input"
        :placeholder="t('Model name')"
        :aria-label="modelLabel || t('Model')"
        :disabled="disabled"
        :data-testid="`${testIdPrefix}-model-input`"
      >
    </div>

    <div v-if="effortItems.length" class="bl-id-input-row">
      <span class="bl-id-label">{{ effortLabel || t('Effort') }}</span>
      <SettingsChoice
        v-model="effort"
        :items="effortItems"
        :label="effortLabel || t('Effort')"
        :disabled="disabled"
        :data-testid="`${testIdPrefix}-effort`"
      />
    </div>
  </div>
</template>

<style scoped>
.bl-id-picker {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.bl-id-note {
  margin: 0;
  font: 400 11.5px/1.35 var(--mono);
  color: var(--muted);
}
.bl-id-input-row {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.bl-id-label {
  font: 500 10.5px/1.2 var(--mono);
  color: var(--muted);
  text-transform: uppercase;
}
.bl-id-input {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 0;
  background: var(--bg);
  color: var(--text);
  font: 400 12.5px/1.3 var(--mono);
}
</style>

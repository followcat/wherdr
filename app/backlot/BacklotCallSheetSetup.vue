<script setup lang="ts">
// Hollywood runner/model/effort setup card shown when Hollywood is unconfigured.
import { computed, ref, watch } from 'vue'
import type { BacklotRunnerInfo } from '#shared/backlot'

const props = defineProps<{
  runners: BacklotRunnerInfo[]
  stopped: boolean
  busy: boolean
  error: string
}>()

const emit = defineEmits<{
  setup: [input: { runner: string, model: string, effort?: string }]
}>()

const runner = ref('')
const model = ref('')
const effort = ref('')

watch(() => props.runners, (list) => {
  if (!list.length) return
  if (!list.some(r => r.runner === runner.value)) {
    const first = list.find(r => r.status === 'available' || r.status === 'ok' || r.status === 'ready') ?? list[0]!
    runner.value = first.runner
    model.value = first.models[0] ?? ''
    effort.value = first.efforts[0] ?? ''
  }
}, { immediate: true })

const selectedRunner = computed(() => props.runners.find(r => r.runner === runner.value) ?? props.runners[0] ?? null)

watch(runner, () => {
  const info = selectedRunner.value
  if (!info) return
  if (!info.models.includes(model.value)) model.value = info.models[0] ?? ''
  if (effort.value && !info.efforts.includes(effort.value)) effort.value = info.efforts[0] ?? ''
})

function submit() {
  if (!runner.value || !model.value || props.busy) return
  emit('setup', {
    runner: runner.value,
    model: model.value,
    ...(effort.value ? { effort: effort.value } : {}),
  })
}
</script>

<template>
  <section class="bl-cs-card" data-testid="backlot-setup-card">
    <div class="bl-cs-strip-top">
      <span class="card-state inactive" aria-hidden="true"><i /></span>
      <b>{{ t('Hollywood needs setup') }}</b>
    </div>
    <p class="bl-cs-subtext">
      {{ t('Pick a runner and model to start the overseer for your studios.') }}
    </p>

    <form v-if="runners.length && !stopped" class="bl-cs-setup-form" @submit.prevent="submit">
      <div class="bl-cs-setup-fields">
        <label class="bl-cs-field">
          <span>{{ t('Runner') }}</span>
          <select v-model="runner" class="bl-cs-select" data-testid="backlot-setup-runner">
            <option v-for="r in runners" :key="r.runner" :value="r.runner">
              {{ r.runner }}
            </option>
          </select>
        </label>
        <label class="bl-cs-field">
          <span>{{ t('Model') }}</span>
          <select v-model="model" class="bl-cs-select" data-testid="backlot-setup-model">
            <option v-for="m in selectedRunner?.models ?? []" :key="m" :value="m">
              {{ m }}
            </option>
          </select>
        </label>
        <label v-if="selectedRunner?.efforts.length" class="bl-cs-field">
          <span>{{ t('Effort') }}</span>
          <select v-model="effort" class="bl-cs-select" data-testid="backlot-setup-effort">
            <option v-for="e in selectedRunner.efforts" :key="e" :value="e">
              {{ e }}
            </option>
          </select>
        </label>
      </div>
      <p v-if="error" class="bl-cs-err" role="alert">{{ error }}</p>
      <button
        type="submit"
        class="bl-cs-btn bl-cs-btn-primary"
        data-testid="backlot-setup-submit"
        :disabled="busy || !runner || !model"
      >
        {{ busy ? t('Setting up…') : t('Set up Hollywood') }}
      </button>
    </form>
    <code v-else class="bl-cs-cmd">backlot hollywood setup</code>
  </section>
</template>

<style scoped>
.bl-cs-setup-form {
  display: grid;
  gap: 10px;
}
.bl-cs-setup-fields {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
}
.bl-cs-field {
  display: grid;
  gap: 4px;
  font: 500 10.5px/1.2 var(--mono);
  color: var(--muted);
  text-transform: uppercase;
}
.bl-cs-select {
  min-height: 44px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 0;
  background: var(--bg);
  color: var(--text);
  font: 400 12.5px/1.3 var(--mono);
}
</style>

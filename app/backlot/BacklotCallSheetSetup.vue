<script setup lang="ts">
// Hollywood runner/model/effort setup card shown when Hollywood is unconfigured.
import { ref } from 'vue'
import type { BacklotRunnerInfo } from '#shared/backlot'
import BacklotIdentityPicker from '~/backlot/BacklotIdentityPicker.vue'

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
      <BacklotIdentityPicker
        v-model:runner="runner"
        v-model:model="model"
        v-model:effort="effort"
        :runners="runners"
        :disabled="busy"
        test-id-prefix="backlot-setup"
      />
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
    <code v-else class="bl-cs-code bl-cs-cmd">backlot hollywood setup</code>
  </section>
</template>

<style scoped>
.bl-cs-setup-form {
  display: grid;
  gap: 10px;
}
</style>

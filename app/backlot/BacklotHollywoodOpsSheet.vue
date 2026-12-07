<script setup lang="ts">
// Hollywood overseer Agent (switch / status / cancel) and Restart (resume / fresh) modal.
import { computed, ref, watch } from 'vue'
import type { BacklotHollywood, BacklotHollywoodCfg, BacklotRunnerInfo } from '#shared/backlot'
import BacklotIdentityPicker from '~/backlot/BacklotIdentityPicker.vue'
import AppSheet from '~/components/AppSheet.vue'
import SettingsChoice, { type SettingsChoiceItem } from '~/components/SettingsChoice.vue'

const props = defineProps<{
  mode: 'agent' | 'restart' | null
  hollywood: BacklotHollywood | null
  hollywoodCfg: BacklotHollywoodCfg | null
  runners: BacklotRunnerInfo[]
  busy: boolean
  error: string
  switchStatus: Record<string, unknown> | null
  stopped: boolean
}>()

const emit = defineEmits<{
  close: []
  switchAgent: [input: { runner: string, model: string, effort?: string }]
  refreshSwitchStatus: []
  cancelSwitch: []
  restart: [input: { fresh: boolean, reason?: string }]
}>()

const openModel = computed({
  get: () => props.mode !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})

const runner = ref('')
const model = ref('')
const effort = ref('')
const restartMode = ref<'resume' | 'fresh'>('resume')
const restartReason = ref('')

const restartModes = computed<SettingsChoiceItem<'resume' | 'fresh'>[]>(() => [
  { value: 'resume', label: t('Resume its session') },
  { value: 'fresh', label: t('Fresh start') },
])

watch(
  () => props.mode,
  (next) => {
    if (next === 'agent') {
      runner.value = props.hollywoodCfg?.runner ?? props.hollywood?.runner ?? ''
      model.value = props.hollywoodCfg?.model ?? props.hollywood?.model ?? ''
      effort.value = props.hollywoodCfg?.effort ?? props.hollywood?.effort ?? ''
      emit('refreshSwitchStatus')
    }
    else if (next === 'restart') {
      restartMode.value = 'resume'
      restartReason.value = ''
    }
  },
  { immediate: true },
)

const sheetTitle = computed(() => (props.mode === 'restart' ? t('Restart Hollywood') : t('Hollywood agent')))

const HANDOFF_FIELDS = ['status', 'phase', 'state', 'runner', 'model', 'effort', 'detail', 'message'] as const

const switchAction = computed(() => {
  const action = props.switchStatus?.action
  return typeof action === 'string' ? action.trim() : ''
})

const canCancelSwitch = computed(() => {
  const s = props.switchStatus
  if (!s || !Object.keys(s).length) return false
  if (switchAction.value === 'queued') return true
  if (s.active === false || switchAction.value === 'cancel-requested') return false
  if (s.active === true) return true
  if (s.handoff && typeof s.handoff === 'object') return true
  const flatStatus = typeof s.status === 'string' ? s.status.trim().toLowerCase() : ''
  return Boolean(flatStatus && flatStatus !== 'idle')
})

const switchSummary = computed(() => {
  const s = props.switchStatus
  const action = switchAction.value
  if (!s || !Object.keys(s).length || (s.active === false && action !== 'queued' && action !== 'cancel-requested')) {
    return t('No active agent switch')
  }
  const parts: string[] = []
  if (action) parts.push(action)
  const handoff = s.handoff && typeof s.handoff === 'object' && !Array.isArray(s.handoff)
    ? (s.handoff as Record<string, unknown>)
    : null
  for (const key of HANDOFF_FIELDS) {
    const raw = handoff?.[key] !== undefined ? handoff[key] : s[key]
    if (typeof raw === 'string' && raw.trim()) {
      const val = raw.trim()
      if (!parts.includes(val)) parts.push(val)
    }
  }
  return parts.length ? parts.join(' · ') : t('Agent switch active')
})

function submitSwitch() {
  if (!runner.value || !model.value || props.busy || props.stopped) return
  emit('switchAgent', {
    runner: runner.value,
    model: model.value,
    ...(effort.value ? { effort: effort.value } : {}),
  })
}

function submitRestart() {
  if (props.busy || props.stopped) return
  const reason = restartReason.value.replace(/\r?\n/g, ' ').trim()
  emit('restart', {
    fresh: restartMode.value === 'fresh',
    ...(reason ? { reason } : {}),
  })
}
</script>

<template>
  <AppSheet v-model:open="openModel" :title="sheetTitle" top>
    <div v-if="mode === 'agent'" class="bl-hollywood-ops" data-testid="backlot-hollywood-agent-sheet">
      <div class="bl-ops-status" data-testid="backlot-hollywood-switch-status">
        <div class="bl-ops-status-head">
          <span class="bl-ops-label">{{ t('Handoff status') }}</span>
          <div class="bl-ops-status-actions">
            <button
              type="button"
              class="bl-ops-btn"
              data-testid="backlot-hollywood-status-btn"
              :disabled="busy || stopped"
              @click="emit('refreshSwitchStatus')"
            >
              {{ t('Check') }}
            </button>
            <button
              type="button"
              class="bl-ops-btn"
              data-testid="backlot-hollywood-switch-cancel"
              :disabled="busy || stopped || !canCancelSwitch"
              @click="emit('cancelSwitch')"
            >
              {{ t('Cancel switch') }}
            </button>
          </div>
        </div>
        <p class="bl-ops-status-text">
          {{ switchSummary }}
        </p>
      </div>

      <BacklotIdentityPicker
        v-model:runner="runner"
        v-model:model="model"
        v-model:effort="effort"
        :runners="runners"
        :disabled="busy || stopped"
        test-id-prefix="backlot-hollywood-picker"
      />

      <p v-if="error" class="bl-ops-err" role="alert">
        {{ error }}
      </p>

      <div class="bl-ops-footer">
        <button type="button" class="bl-ops-btn" @click="emit('close')">
          {{ t('Close') }}
        </button>
        <button
          type="button"
          class="bl-ops-btn bl-ops-btn-primary"
          data-testid="backlot-hollywood-switch-submit"
          :disabled="busy || stopped || !runner || !model"
          @click="submitSwitch"
        >
          {{ busy ? t('Switching…') : t('Switch agent') }}
        </button>
      </div>
    </div>

    <form v-else-if="mode === 'restart'" class="bl-hollywood-ops" data-testid="backlot-hollywood-restart-sheet" @submit.prevent="submitRestart">
      <SettingsChoice
        v-model="restartMode"
        :items="restartModes"
        :label="t('Session')"
        :disabled="busy || stopped"
        data-testid="backlot-hollywood-restart-mode"
      />

      <div class="bl-ops-field">
        <label class="bl-ops-label" for="bl-hollywood-restart-reason">{{ t('Reason') }}</label>
        <input
          id="bl-hollywood-restart-reason"
          v-model="restartReason"
          type="text"
          class="bl-ops-input"
          :placeholder="t('Optional 1-line reason')"
          maxlength="240"
          :disabled="busy || stopped"
          data-testid="backlot-hollywood-restart-reason"
        >
      </div>

      <p v-if="error" class="bl-ops-err" role="alert">
        {{ error }}
      </p>

      <div class="bl-ops-footer">
        <button type="button" class="bl-ops-btn" @click="emit('close')">
          {{ t('Cancel') }}
        </button>
        <button
          type="submit"
          class="bl-ops-btn bl-ops-btn-primary"
          data-testid="backlot-hollywood-restart-submit"
          :disabled="busy || stopped"
        >
          {{ busy ? t('Restarting…') : t('Restart') }}
        </button>
      </div>
    </form>
  </AppSheet>
</template>

<style scoped>
.bl-hollywood-ops {
  display: grid;
  gap: 12px;
  width: 100%;
  min-width: 0;
}
@media (min-width: 900px) {
  :global(.hw-sheet:has(.bl-hollywood-ops)) {
    width: min(460px, 92vw);
    min-width: min(460px, 92vw);
  }
}
:global(.hw-sheet:has(.bl-hollywood-ops)) {
  align-items: stretch;
  max-width: 100vw;
}
:global(.hw-sheet:has(.bl-hollywood-ops) > :is([data-slot="header"], [data-slot="body"])) {
  width: 100%;
  align-self: stretch;
}
.bl-ops-status {
  display: grid;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 0;
  background: var(--bg);
}
.bl-ops-status-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-ops-status-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bl-ops-status-text {
  margin: 0;
  font: 400 12px/1.4 var(--mono);
  color: var(--text);
  overflow-wrap: anywhere;
}
.bl-ops-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.bl-ops-label {
  font: 500 10.5px/1.2 var(--mono);
  color: var(--muted);
  text-transform: uppercase;
}
.bl-ops-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 0;
  background: var(--bg);
  color: var(--text);
  font: 400 12.5px/1.3 var(--mono);
}
.bl-ops-err {
  margin: 0;
  font: 400 12px/1.35 var(--mono);
  color: var(--danger);
}
.bl-ops-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.bl-ops-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 0;
  background: transparent;
  color: var(--text);
  font: 500 11.5px/1 var(--mono);
  cursor: pointer;
}
.bl-ops-btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.bl-ops-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>

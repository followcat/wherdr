<script setup lang="ts">
// Follow-up operation modals opened from BacklotStudioSheet Role/Task MenuSheet actions.
import { computed, ref, watch } from 'vue'
import type { BacklotRunnerInfo } from '../../shared/backlot'
import AppSheet from '../components/AppSheet.vue'
import SettingsChoice, { type SettingsChoiceItem } from '../components/SettingsChoice.vue'
import { t, tl } from '../utils/i18n'
import BacklotIdentityPicker from './BacklotIdentityPicker.vue'
import {
  normalizePriorityLevel,
  type BacklotStudioOpsState,
  type BacklotTaskPriorityLevel,
} from './backlotOps'

const props = defineProps<{
  modal: BacklotStudioOpsState | null
  runners: BacklotRunnerInfo[]
  busy: boolean
  error: string
}>()

const emit = defineEmits<{
  close: []
  recast: [input: { person: string, runner: string, model: string, effort?: string, reason?: string }]
  restart: [input: { person: string, fresh: boolean, reason?: string }]
  taskPriority: [input: { task: string, level: BacklotTaskPriorityLevel }]
  taskPause: [input: { task: string, reason: string }]
  taskAbandon: [input: { task: string, reason: string }]
}>()

const openModel = computed({
  get: () => props.modal !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})

const runner = ref('')
const model = ref('')
const effort = ref('')
const restartMode = ref<'resume' | 'fresh'>('resume')
const priority = ref<BacklotTaskPriorityLevel>('normal')
const reason = ref('')
const validationError = ref('')

const restartModes = computed<SettingsChoiceItem<'resume' | 'fresh'>[]>(() => [
  { value: 'resume', label: t('Resume its session') },
  { value: 'fresh', label: t('Fresh start') },
])

const priorityItems = computed<SettingsChoiceItem<BacklotTaskPriorityLevel>[]>(() => [
  { value: 'low', label: t('Low') },
  { value: 'normal', label: t('Normal') },
  { value: 'high', label: t('High') },
])

watch(
  () => props.modal,
  (next) => {
    reason.value = ''
    validationError.value = ''
    if (!next) return
    if (next.kind === 'recast') {
      runner.value = next.role.runner ?? ''
      model.value = next.role.model ?? ''
      effort.value = next.role.effort ?? ''
    }
    else if (next.kind === 'restart') {
      restartMode.value = next.role.resumable ? 'resume' : 'fresh'
    }
    else if (next.kind === 'task-priority') {
      priority.value = normalizePriorityLevel(next.task.priority)
    }
  },
  { immediate: true },
)

const modalTitle = computed(() => {
  const m = props.modal
  if (!m) return ''
  if (m.kind === 'recast') return tl(`Recast ${m.role.name}`)
  if (m.kind === 'restart') return tl(`Restart ${m.role.name}`)
  if (m.kind === 'task-priority') return tl(`Priority for ${m.task.id}`)
  if (m.kind === 'task-pause') return tl(`Pause ${m.task.id}`)
  return tl(`Abandon ${m.task.id}`)
})

const cleanReason = computed(() => reason.value.replace(/\r?\n/g, ' ').trim())
const shownError = computed(() => validationError.value || props.error)

function submitRecast() {
  if (props.modal?.kind !== 'recast' || props.busy || !runner.value || !model.value) return
  emit('recast', {
    person: props.modal.role.role,
    runner: runner.value,
    model: model.value,
    ...(effort.value ? { effort: effort.value } : {}),
    ...(cleanReason.value ? { reason: cleanReason.value } : {}),
  })
}

function submitRestart() {
  if (props.modal?.kind !== 'restart' || props.busy) return
  emit('restart', {
    person: props.modal.role.role,
    fresh: restartMode.value === 'fresh',
    ...(cleanReason.value ? { reason: cleanReason.value } : {}),
  })
}

function submitPriority() {
  if (props.modal?.kind !== 'task-priority' || props.busy) return
  emit('taskPriority', {
    task: props.modal.task.id,
    level: priority.value,
  })
}

function submitTaskReason() {
  const m = props.modal
  if (!m || (m.kind !== 'task-pause' && m.kind !== 'task-abandon') || props.busy) return
  if (!cleanReason.value) {
    validationError.value = t('Please enter a 1-line reason.')
    return
  }
  validationError.value = ''
  if (m.kind === 'task-pause') emit('taskPause', { task: m.task.id, reason: cleanReason.value })
  else emit('taskAbandon', { task: m.task.id, reason: cleanReason.value })
}
</script>

<template>
  <AppSheet v-model:open="openModel" :title="modalTitle" top>
    <form v-if="modal?.kind === 'recast'" class="bl-studio-ops" data-testid="backlot-recast-sheet" @submit.prevent="submitRecast">
      <BacklotIdentityPicker
        v-if="runners.length"
        v-model:runner="runner"
        v-model:model="model"
        v-model:effort="effort"
        :runners="runners"
        :disabled="busy"
        test-id-prefix="backlot-recast"
      />
      <p v-else class="bl-ops-note">{{ t('Runner catalog unavailable.') }}</p>
      <div class="bl-ops-field">
        <label class="bl-ops-label" for="bl-recast-reason">{{ t('Reason') }}</label>
        <input
          id="bl-recast-reason"
          v-model="reason"
          type="text"
          class="bl-ops-input"
          :placeholder="t('Optional 1-line reason')"
          maxlength="240"
          :disabled="busy"
          data-testid="backlot-recast-reason"
        >
      </div>
      <p v-if="shownError" class="bl-ops-err" role="alert">{{ shownError }}</p>
      <div class="bl-ops-footer">
        <button type="button" class="bl-ops-btn" @click="emit('close')">{{ t('Cancel') }}</button>
        <button type="submit" class="bl-ops-btn bl-ops-btn-primary" :disabled="busy || !runner || !model" data-testid="backlot-recast-submit">
          {{ busy ? t('Saving…') : t('Recast') }}
        </button>
      </div>
    </form>

    <form v-else-if="modal?.kind === 'restart'" class="bl-studio-ops" data-testid="backlot-restart-sheet" @submit.prevent="submitRestart">
      <SettingsChoice
        v-model="restartMode"
        :items="restartModes"
        :label="t('Session')"
        :disabled="busy"
        data-testid="backlot-restart-mode"
      />
      <div class="bl-ops-field">
        <label class="bl-ops-label" for="bl-restart-reason">{{ t('Reason') }}</label>
        <input
          id="bl-restart-reason"
          v-model="reason"
          type="text"
          class="bl-ops-input"
          :placeholder="t('Optional 1-line reason')"
          maxlength="240"
          :disabled="busy"
          data-testid="backlot-restart-reason"
        >
      </div>
      <p v-if="shownError" class="bl-ops-err" role="alert">{{ shownError }}</p>
      <div class="bl-ops-footer">
        <button type="button" class="bl-ops-btn" @click="emit('close')">{{ t('Cancel') }}</button>
        <button type="submit" class="bl-ops-btn bl-ops-btn-primary" :disabled="busy" data-testid="backlot-restart-submit">
          {{ busy ? t('Restarting…') : t('Restart') }}
        </button>
      </div>
    </form>

    <form v-else-if="modal?.kind === 'task-priority'" class="bl-studio-ops" data-testid="backlot-task-priority-sheet" @submit.prevent="submitPriority">
      <SettingsChoice
        v-model="priority"
        :items="priorityItems"
        :label="t('Priority')"
        :disabled="busy"
        data-testid="backlot-task-priority-choice"
      />
      <p v-if="shownError" class="bl-ops-err" role="alert">{{ shownError }}</p>
      <div class="bl-ops-footer">
        <button type="button" class="bl-ops-btn" @click="emit('close')">{{ t('Cancel') }}</button>
        <button type="submit" class="bl-ops-btn bl-ops-btn-primary" :disabled="busy" data-testid="backlot-task-priority-submit">
          {{ busy ? t('Saving…') : t('Save') }}
        </button>
      </div>
    </form>

    <form v-else-if="modal?.kind === 'task-pause' || modal?.kind === 'task-abandon'" class="bl-studio-ops" data-testid="backlot-task-reason-sheet" @submit.prevent="submitTaskReason">
      <div class="bl-ops-field">
        <label class="bl-ops-label" for="bl-task-reason">{{ t('Reason') }}</label>
        <input
          id="bl-task-reason"
          v-model="reason"
          type="text"
          class="bl-ops-input"
          :placeholder="t('Enter a 1-line reason')"
          maxlength="240"
          :disabled="busy"
          data-testid="backlot-task-reason-input"
        >
      </div>
      <p v-if="shownError" class="bl-ops-err" role="alert" data-testid="backlot-task-reason-error">{{ shownError }}</p>
      <div class="bl-ops-footer">
        <button type="button" class="bl-ops-btn" @click="emit('close')">{{ t('Cancel') }}</button>
        <button type="submit" class="bl-ops-btn bl-ops-btn-primary" :disabled="busy || !cleanReason" data-testid="backlot-task-reason-submit">
          {{ modal.kind === 'task-pause' ? t('Pause') : t('Abandon') }}
        </button>
      </div>
    </form>
  </AppSheet>
</template>

<style scoped>
.bl-studio-ops { display: grid; gap: 12px; width: 100%; min-width: 0; }
:global(.hw-sheet:has(.bl-studio-ops)) { align-items: stretch; max-width: 100vw; }
:global(.hw-sheet:has(.bl-studio-ops) > :is([data-slot="header"], [data-slot="body"])) { width: 100%; align-self: stretch; }
@media (min-width: 900px) {
  :global(.hw-sheet:has(.bl-studio-ops)) { width: min(460px, 92vw); min-width: min(460px, 92vw); }
}
.bl-ops-field { display: grid; gap: 6px; min-width: 0; }
.bl-ops-label { font: 500 10.5px/1.2 var(--mono); color: var(--muted); text-transform: uppercase; }
.bl-ops-input { width: 100%; min-width: 0; box-sizing: border-box; min-height: 44px; padding: 0 10px; border: 1px solid var(--line); border-radius: 0; background: var(--bg); color: var(--text); font: 400 12.5px/1.3 var(--mono); }
.bl-ops-note { margin: 0; font: 400 12px/1.4 var(--mono); color: var(--muted); }
.bl-ops-err { margin: 0; font: 400 12px/1.35 var(--mono); color: var(--danger); }
.bl-ops-footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.bl-ops-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; min-width: 44px; padding: 0 12px; border: 1px solid var(--line); border-radius: 0; background: transparent; color: var(--text); font: 500 11.5px/1 var(--mono); cursor: pointer; }
.bl-ops-btn-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.bl-ops-btn:disabled { opacity: 0.45; cursor: not-allowed; }
</style>

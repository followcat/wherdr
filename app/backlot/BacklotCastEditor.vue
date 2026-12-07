<script setup lang="ts">
// Interactive Cast Editor reusing BacklotIdentityPicker for fixed roles and candidates, synced with raw TOML.
import { computed, nextTick, ref, watch } from 'vue'
import type { BacklotDefaultCast, BacklotRunnerInfo } from '#shared/backlot'
import BacklotIdentityPicker from '~/backlot/BacklotIdentityPicker.vue'
import SettingsChoice, { type SettingsChoiceItem } from '~/components/SettingsChoice.vue'
import {
  createCastDraft,
  renderCastToml,
  type CandidatePermissionProfile,
  type CastDraft,
} from '~/backlot/castToml'
import './manageSheet.css'

const props = defineProps<{
  runners: BacklotRunnerInfo[]
  defaultCast?: BacklotDefaultCast | null
  disabled?: boolean
}>()

const modelValue = defineModel<string>({ default: '' })

const draft = ref<CastDraft>(createCastDraft(props.defaultCast, props.runners))
const rawEdited = ref(false)
const pickerEdited = ref(false)
let resettingDraft = false

const permissionItems = computed<SettingsChoiceItem<CandidatePermissionProfile>[]>(() => [
  { label: t('Worktree'), value: 'worktree', description: t('Auto-accept edits inside task worktree.') },
  { label: t('Standard'), value: 'standard', description: t('Prompt on file writes and commands.') },
  { label: t('Read-only'), value: 'readonly', description: t('Deny edit tools (audit / review roles).') },
])

function syncTomlFromDraft() {
  rawEdited.value = false
  modelValue.value = renderCastToml(draft.value, props.defaultCast)
}

function resetFromDefault() {
  resettingDraft = true
  draft.value = createCastDraft(props.defaultCast, props.runners)
  pickerEdited.value = false
  syncTomlFromDraft()
  void nextTick(() => { resettingDraft = false })
}

watch(
  () => [props.defaultCast, props.runners] as const,
  () => {
    if (!modelValue.value.trim() || (!rawEdited.value && !pickerEdited.value)) {
      resetFromDefault()
    }
  },
  { immediate: true, deep: true },
)

watch(
  draft,
  () => {
    if (!resettingDraft) pickerEdited.value = true
    syncTomlFromDraft()
  },
  { deep: true },
)

function onRawInput(ev: Event) {
  rawEdited.value = true
  modelValue.value = (ev.target as HTMLTextAreaElement).value
}
</script>

<template>
  <div class="bl-mgr-sec" data-testid="backlot-cast-editor">
    <div class="bl-mgr-sec-head">
      <h4 class="bl-mgr-title">{{ t('Studio cast') }}</h4>
      <button
        type="button"
        class="bl-mgr-btn"
        :disabled="disabled"
        data-testid="backlot-cast-reset"
        @click="resetFromDefault"
      >
        {{ defaultCast ? t('Reset from default') : t('Reset defaults') }}
      </button>
    </div>

    <div class="bl-mgr-cast-grid">
      <div class="bl-mgr-card">
        <span class="bl-mgr-label">{{ t('Producer') }}</span>
        <BacklotIdentityPicker
          v-model:runner="draft.producer.runner"
          v-model:model="draft.producer.model"
          v-model:effort="draft.producer.effort"
          :runners="runners"
          :disabled="disabled"
          test-id-prefix="cast-producer"
        />
      </div>

      <div class="bl-mgr-card">
        <span class="bl-mgr-label">{{ t('Director') }}</span>
        <BacklotIdentityPicker
          v-model:runner="draft.director.runner"
          v-model:model="draft.director.model"
          v-model:effort="draft.director.effort"
          :runners="runners"
          :disabled="disabled"
          test-id-prefix="cast-director"
        />
      </div>

      <div class="bl-mgr-card">
        <span class="bl-mgr-label">{{ t('Writer') }}</span>
        <BacklotIdentityPicker
          v-model:runner="draft.writer.runner"
          v-model:model="draft.writer.model"
          v-model:effort="draft.writer.effort"
          :runners="runners"
          :disabled="disabled"
          test-id-prefix="cast-writer"
        />
      </div>

      <div class="bl-mgr-card">
        <span class="bl-mgr-label">{{ t('Actor candidate') }}</span>
        <input
          v-model="draft.candidateName"
          type="text"
          class="bl-mgr-input"
          :disabled="disabled"
          :aria-label="t('Candidate name')"
          data-testid="cast-candidate-name"
        >
        <BacklotIdentityPicker
          v-model:runner="draft.candidate.runner"
          v-model:model="draft.candidate.model"
          v-model:effort="draft.candidate.effort"
          :runners="runners"
          :disabled="disabled"
          test-id-prefix="cast-candidate"
        />
        <SettingsChoice
          v-model="draft.permissionProfile"
          :items="permissionItems"
          :label="t('Permission profile')"
          :disabled="disabled"
          data-testid="cast-candidate-profile"
        />
      </div>
    </div>

    <div class="bl-mgr-field">
      <label class="bl-mgr-label" for="bl-cast-toml">{{ t('Cast TOML') }}</label>
      <textarea
        id="bl-cast-toml"
        :value="modelValue"
        class="bl-mgr-textarea"
        :disabled="disabled"
        spellcheck="false"
        data-testid="backlot-cast-toml"
        @input="onRawInput"
      />
    </div>
  </div>
</template>

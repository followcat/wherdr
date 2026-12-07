<script setup lang="ts">
// Attention rows in BacklotStudioSheet (terminal open + clear actions).
import { UIcon } from '#components'
import type { BacklotRole } from '../../shared/backlot'
import { t } from '../utils/i18n'

defineProps<{
  attentions: BacklotRole[]
  locked: boolean
  busy: boolean
  canOpen: (role: BacklotRole) => boolean
}>()

const emit = defineEmits<{
  openRole: [role: BacklotRole]
  clear: [role: BacklotRole]
}>()
</script>

<template>
  <section v-if="attentions.length" class="bls-block" data-testid="backlot-attentions">
    <h3 class="bls-title">{{ t('Waiting for you') }}</h3>
    <div v-for="role in attentions" :key="`att-${role.role}`" class="bls-att" :data-testid="`backlot-attention-${role.role}`">
      <span class="card-state blocked" aria-hidden="true"><i /></span>
      <div class="bls-att-text">
        <p class="bls-row-top"><b>{{ role.name }}</b><span v-if="role.attention_user" class="bl-tag">{{ t('USER') }}</span></p>
        <p class="bl-line">{{ role.attention }}</p>
        <p v-if="role.attention_detail" class="bl-line">{{ role.attention_detail }}</p>
      </div>
      <div class="bls-actions">
        <button
          v-if="role.can_answer_prompt || role.attention === 'permission prompt'"
          type="button" class="mono-btn bl-btn" :disabled="!canOpen(role)"
          data-testid="backlot-open-terminal" @click="emit('openRole', role)"
        >
          <UIcon name="i-lucide-terminal" />{{ t('Open terminal') }}
        </button>
        <button
          v-if="role.attention_seq != null || role.role"
          type="button" class="mono-btn bl-btn" :disabled="locked || busy"
          data-testid="backlot-clear" @click="emit('clear', role)"
        >
          <UIcon name="i-lucide-eraser" />{{ t('Clear') }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.bls-block { display: grid; gap: 8px; }
.bls-title { margin: 0; font: 500 10.5px/1 var(--mono); letter-spacing: .16em; text-transform: uppercase; color: var(--muted); }
.bls-att { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--line); background: var(--surface); }
.bls-att + .bls-att { border-top: 0; }
.bls-att-text { display: grid; gap: 3px; flex: 1 1 12rem; min-width: 0; }
.bls-row-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; min-width: 0; }
.bls-row-top b { overflow: hidden; font: 600 14px/1.3 var(--display); text-overflow: ellipsis; white-space: nowrap; }
.bl-tag { padding: 1px 4px; border: 1px solid var(--blocked); color: var(--blocked); font: 600 9px/1.2 var(--mono); letter-spacing: .12em; }
.bl-line { margin: 0; color: var(--text-2); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.bls-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); background: var(--surface); color: var(--text); font: inherit; cursor: pointer; touch-action: manipulation; }
.bl-btn:hover:not(:disabled) { background: var(--surface-2); }
.bl-btn:disabled { color: var(--dim); cursor: default; }
.bl-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
</style>

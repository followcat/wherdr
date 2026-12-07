<script setup lang="ts">
// Cast list for BacklotStudioSheet with standby/waiting state indicators, Tell form, and MenuSheet trigger.
import { UIcon } from '#components'
import type { BacklotRole, BacklotVisualState } from '../../shared/backlot'
import { roleVisualState } from '../../shared/backlot'
import { t, tl } from '../utils/i18n'
import {
  isClosedRole,
  isHeldOrReopenedSeat,
  isStandbyRole,
  isWaitingRole,
  queueNote,
  roleHasMenu,
  standbyNote,
} from './backlotOps'

defineProps<{
  roles: BacklotRole[]
  locked: boolean
  busy: boolean
  finished: boolean
  canOpen: (role: BacklotRole) => boolean
  stateLabels: Record<BacklotVisualState, string>
}>()

const emit = defineEmits<{
  openRole: [role: BacklotRole]
  openMenu: [role: BacklotRole]
  tell: [role: BacklotRole]
}>()

const tellRole = defineModel<string>('tellRole', { default: '' })
const tellText = defineModel<string>('tellText', { default: '' })
</script>

<template>
  <section v-if="roles.length" class="bls-block" data-testid="backlot-cast">
    <h3 class="bls-title">{{ t('Cast') }}</h3>
    <ul class="bls-list">
      <li
        v-for="role in roles"
        :key="role.role"
        class="bls-role"
        :class="{ 'is-standby': isStandbyRole(role), 'is-waiting': isWaitingRole(role), 'is-closed': isClosedRole(role) }"
        :data-testid="`backlot-role-${role.role}`"
      >
        <button type="button" class="bls-role-main" :disabled="!canOpen(role)" @click="emit('openRole', role)">
          <span class="card-state" :class="roleVisualState(role)" aria-hidden="true"><i /></span>
          <span class="bls-role-text">
            <span class="bls-row-top">
              <b>{{ role.name }}</b>
              <span class="bl-meta">{{ role.role }}</span>
              <span v-if="isStandbyRole(role)" class="bl-pill">{{ t('Standby') }}</span>
              <span v-else-if="isWaitingRole(role)" class="bl-pill is-waiting">{{ t('Waiting') }}</span>
              <span v-else-if="isHeldOrReopenedSeat(role)" class="bl-pill">{{ t('Held') }}</span>
              <span v-else-if="isClosedRole(role)" class="bl-pill">{{ t('Closed') }}</span>
            </span>
            <span v-if="role.runner || role.model || role.effort" class="bl-meta">{{ [role.runner, role.model, role.effort].filter(Boolean).join(' · ') }}</span>
            <span class="bl-meta">{{ t(stateLabels[roleVisualState(role)]) }}<template v-if="role.task"> · {{ role.task }}</template></span>
            <span v-if="queueNote(role)" class="bl-meta" data-testid="backlot-role-queue">{{ queueNote(role) }}</span>
            <span v-if="isStandbyRole(role)" class="bl-line is-standby-note">{{ standbyNote(role, t) }}</span>
            <span v-else-if="role.failed" class="bl-line error">{{ role.failed }}</span>
            <span v-else-if="role.doing" class="bl-line">{{ role.doing }}</span>
          </span>
        </button>
        <div class="bls-actions">
          <button
            type="button" class="mono-btn bl-btn"
            :disabled="locked || isClosedRole(role)"
            :aria-expanded="tellRole === role.role"
            data-testid="backlot-role-tell"
            @click="tellRole = tellRole === role.role ? '' : role.role"
          >
            <UIcon name="i-lucide-send" />{{ t('Tell') }}
          </button>
          <button
            v-if="roleHasMenu(role, finished)"
            type="button" class="mono-btn bl-btn bl-icon-btn"
            :disabled="locked || busy"
            :aria-label="tl(`Actions for ${role.name}`)"
            data-testid="backlot-role-menu"
            @click="emit('openMenu', role)"
          >
            <UIcon name="i-lucide-ellipsis" />
          </button>
        </div>
        <form v-if="tellRole === role.role" class="bls-tell" @submit.prevent="emit('tell', role)">
          <input v-model="tellText" class="bl-input" :placeholder="tl(`Tell ${role.name}…`)" :aria-label="tl(`Tell ${role.name}…`)" maxlength="4000" :disabled="locked || isClosedRole(role)">
          <button type="submit" class="mono-btn bl-btn" :disabled="locked || isClosedRole(role) || busy || !tellText.trim()" data-testid="backlot-tell-send">{{ t('Send') }}</button>
        </form>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.bls-block { display: grid; gap: 8px; }
.bls-title { margin: 0; font: 500 10.5px/1 var(--mono); letter-spacing: .16em; text-transform: uppercase; color: var(--muted); }
.bls-list { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); }
.bls-role { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 8px 6px 6px; background: var(--surface); }
.bls-role + .bls-role { border-top: 1px solid var(--line-soft); }
.bls-role.is-standby { opacity: .62; }
.bls-role-main { display: flex; flex: 1 1 12rem; gap: 10px; align-items: flex-start; min-width: 0; min-height: 44px; padding: 6px; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.bls-role-main:disabled { opacity: .5; cursor: default; }
.bls-role-main:not(:disabled):hover { background: var(--surface-2); }
.bls-role-text { display: grid; gap: 3px; min-width: 0; }
.bls-row-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; min-width: 0; }
.bls-row-top b { overflow: hidden; font: 600 14px/1.3 var(--display); text-overflow: ellipsis; white-space: nowrap; }
.bl-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 0; color: var(--muted); font: 400 11px/1.35 var(--mono); }
.bl-line { margin: 0; color: var(--text-2); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.bl-line.error { color: var(--blocked); }
.bl-line.is-standby-note { color: var(--muted); }
.bl-pill { padding: 1px 4px; border: 1px solid var(--line); color: var(--text-2); font: 600 9px/1.2 var(--mono); letter-spacing: .12em; }
.bl-pill.is-waiting { border-color: var(--blocked); color: var(--blocked); }
.bls-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); background: var(--surface); color: var(--text); font: inherit; cursor: pointer; touch-action: manipulation; }
.bl-btn:hover:not(:disabled) { background: var(--surface-2); }
.bl-btn:disabled { color: var(--dim); cursor: default; }
.bl-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.bl-icon-btn { min-width: 44px; padding: 0 10px; }
.bls-tell { display: flex; flex-basis: 100%; gap: 6px; }
.bl-input { flex: 1 1 12rem; min-width: 0; min-height: 44px; padding: 0 10px; border: 1px solid var(--line); background: var(--bg); color: var(--text); font: 400 13px/1.4 var(--mono); }
.bl-input:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
</style>

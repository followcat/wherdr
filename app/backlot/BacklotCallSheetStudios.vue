<script setup lang="ts">
// Clickable Studios list for BacklotCallSheet Column 2: navigates to BacklotStudioSheet.
import { studioAsksCount, studioWaitingAttentions, type BacklotStudio } from '#shared/backlot'
import { studioRowVisualState } from './selectors'

defineProps<{
  studios: BacklotStudio[]
}>()

defineEmits<{
  openStudio: [studioId: string]
  manage: []
}>()
</script>

<template>
  <section class="bl-cs-section" data-testid="backlot-studios-section">
    <div class="bl-cs-sec-head">
      <div class="bl-cs-sec-left">
        <h3 class="bl-cs-title">{{ t('Studios') }}</h3>
        <span class="bl-cs-count">{{ studios.length }}</span>
      </div>
      <button
        type="button"
        class="bl-cs-btn"
        data-testid="backlot-studios-manage"
        @click="$emit('manage')"
      >
        {{ t('Manage…') }}
      </button>
    </div>
    <p v-if="!studios.length" class="bl-cs-empty">
      {{ t('No active studios in this Backlot session.') }}
    </p>
    <ul v-else class="bl-cs-list">
      <li v-for="s in studios" :key="s.id" class="bl-cs-studio-row">
        <button
          type="button"
          class="bl-cs-studio-btn"
          :data-testid="`backlot-call-studio-${s.id}`"
          @click="$emit('openStudio', s.id)"
        >
          <span class="card-state" :class="studioRowVisualState(s)" aria-hidden="true"><i /></span>
          <span class="bl-cs-studio-main">
            <span class="bl-cs-studio-top">
              <b>{{ s.title || s.id }}</b>
              <span class="bl-cs-meta-tag">{{ s.state }}</span>
              <span v-if="s.tasks_total" class="bl-cs-tasks">{{ `${s.tasks_done ?? 0}/${s.tasks_total}` }}</span>
            </span>
            <span class="bl-cs-studio-sub">
              <span v-if="studioWaitingAttentions(s).length" class="tone-blocking">{{ tl(`${studioWaitingAttentions(s).length} waiting`) }}</span>
              <span v-if="studioAsksCount(s)" class="tone-asks">{{ tl(`${studioAsksCount(s)} asks`) }}</span>
              <span v-if="s.error" class="tone-warn">{{ s.error }}</span>
              <span v-else-if="s.next">{{ s.next }}</span>
            </span>
          </span>
          <UIcon name="i-lucide-chevron-right" class="bl-cs-chevron" aria-hidden="true" />
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.bl-cs-sec-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.bl-cs-studio-row + .bl-cs-studio-row {
  border-top: 1px solid var(--line-soft);
}
.bl-cs-studio-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border: 0;
  border-radius: 0;
  background: var(--surface);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.bl-cs-studio-btn:hover { background: var(--surface-2); }
.bl-cs-studio-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.bl-cs-studio-main {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.bl-cs-studio-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bl-cs-studio-top b {
  font: 600 14px/1.25 var(--display);
  overflow-wrap: anywhere;
}
.bl-cs-tasks {
  margin-left: auto;
  font: 500 11px/1 var(--mono);
  color: var(--muted);
}
.bl-cs-studio-sub {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font: 400 12px/1.35 var(--sans);
  color: var(--muted);
  overflow-wrap: anywhere;
}
.bl-cs-chevron {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--muted);
}
</style>

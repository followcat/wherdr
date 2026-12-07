<script setup lang="ts">
// Ordered "Waiting on you" section for BacklotCallSheet:
// prompts (Open / Open terminal ONLY) -> asks -> cards -> errors -> ready studios.
import type { BacklotCardRef, BacklotRole } from '#shared/backlot'
import type { BacklotWaitingItem, LotBucketKey } from './selectors'

defineProps<{
  items: BacklotWaitingItem[]
  activeBucket: LotBucketKey | null
  busyCards: Record<string, boolean>
  cardErrors: Record<string, string>
}>()

defineEmits<{
  openRole: [studioId: string, role: BacklotRole]
  openHollywood: []
  openStudio: [studioId: string, design?: boolean]
  applyCard: [id: BacklotCardRef]
  cancelCard: [id: BacklotCardRef]
}>()
</script>

<template>
  <section class="bl-cs-section" data-testid="backlot-waiting-section">
    <div class="bl-cs-sec-head">
      <h3 class="bl-cs-title">{{ t('Waiting on you') }}</h3>
      <span v-if="items.length" class="bl-cs-count">{{ items.length }}</span>
    </div>

    <p v-if="!items.length" class="bl-cs-empty">
      {{ t('Nothing is waiting on you right now.') }}
    </p>

    <ul v-else class="bl-cs-list">
      <li
        v-for="item in items"
        :key="item.id"
        class="bl-cs-item"
        :class="{
          'is-blocking': item.blocking,
          'is-highlighted': activeBucket === item.bucket,
        }"
        :data-waiting-kind="item.kind"
        :data-bucket="item.bucket"
        :data-highlighted="activeBucket === item.bucket ? 'true' : undefined"
      >
        <div class="bl-cs-item-main">
          <span
            class="card-state"
            :class="item.kind === 'role-prompt' || item.kind === 'hollywood-blocked' || item.kind === 'hollywood-error' || item.kind === 'studio-error' ? 'blocked' : item.kind === 'studio-ready' ? 'done' : item.kind === 'card' || item.kind === 'outward-card' ? 'working' : 'idle'"
            aria-hidden="true"
          ><i /></span>
          <div class="bl-cs-item-body">
            <p class="bl-cs-item-meta">
              <span v-if="'studio' in item" class="bl-cs-studio-tag">{{ item.studio.title || item.studio.id }}</span>
              <span v-else-if="item.kind === 'card'" class="bl-cs-studio-tag">{{ item.card.studio }}</span>
              <span v-else class="bl-cs-studio-tag">{{ t('Hollywood') }}</span>

              <span v-if="item.kind === 'role-prompt' || item.kind === 'role-ask'" class="bl-cs-role-tag">{{ item.role.name || item.role.role }}</span>
              <span v-else-if="item.kind === 'outward-card' && item.card.role" class="bl-cs-role-tag">{{ item.card.role }}</span>

              <span v-if="item.kind === 'role-prompt' || item.kind === 'hollywood-blocked'" class="bl-cs-badge tone-blocking">{{ t('Prompt') }}</span>
              <span v-else-if="item.kind === 'role-ask'" class="bl-cs-badge tone-asks">{{ t('Ask') }}</span>
              <span v-else-if="item.kind === 'design'" class="bl-cs-badge tone-asks">{{ tl(`Design R${item.design.round}`) }}</span>
              <span v-else-if="item.kind === 'card'" class="bl-cs-badge tone-cards">{{ item.card.action }}</span>
              <span v-else-if="item.kind === 'outward-card'" class="bl-cs-badge tone-cards">{{ item.card.rule || t('Outward') }}</span>
              <span v-else-if="item.kind === 'hollywood-error' || item.kind === 'studio-error'" class="bl-cs-badge tone-warn">{{ t('Error') }}</span>
              <span v-else-if="item.kind === 'studio-ready'" class="bl-cs-badge tone-ready">{{ t('Ready') }}</span>
            </p>

            <p v-if="item.kind === 'card'" class="bl-cs-item-text">
              {{ item.card.why }}
            </p>
            <template v-else-if="item.kind === 'outward-card'">
              <p v-if="item.card.command" class="bl-cs-code">{{ item.card.command }}</p>
              <p v-if="item.card.why" class="bl-cs-item-text">{{ item.card.why }}</p>
              <p v-if="item.card.commit_summary" class="bl-cs-subtext">{{ item.card.commit_summary }}</p>
            </template>
            <template v-else>
              <p v-if="item.title" class="bl-cs-item-text">{{ item.title }}</p>
              <p v-if="'detail' in item && item.detail" class="bl-cs-subtext">{{ item.detail }}</p>
            </template>

            <p
              v-if="(item.kind === 'card' || item.kind === 'outward-card') && cardErrors[String(item.card.id)]"
              class="bl-cs-err"
              role="alert"
            >
              {{ cardErrors[String(item.card.id)] }}
            </p>
          </div>
        </div>

        <div class="bl-cs-actions">
          <button
            v-if="item.kind === 'role-prompt'"
            type="button"
            class="bl-cs-btn bl-cs-btn-primary"
            data-testid="backlot-waiting-open"
            @click="$emit('openRole', item.studio.id, item.role)"
          >
            {{ t('Open terminal') }}
          </button>
          <button
            v-else-if="item.kind === 'hollywood-blocked' || item.kind === 'hollywood-error'"
            type="button"
            class="bl-cs-btn"
            :class="{ 'bl-cs-btn-primary': item.kind === 'hollywood-blocked' }"
            data-testid="backlot-waiting-open"
            @click="$emit('openHollywood')"
          >
            {{ t('Open') }}
          </button>
          <button
            v-else-if="item.kind === 'role-ask'"
            type="button"
            class="bl-cs-btn"
            data-testid="backlot-waiting-open"
            @click="$emit('openRole', item.studio.id, item.role)"
          >
            {{ t('Open') }}
          </button>
          <button
            v-else-if="item.kind === 'design'"
            type="button"
            class="bl-cs-btn"
            data-testid="backlot-waiting-open"
            @click="$emit('openStudio', item.studio.id, true)"
          >
            {{ t('Open') }}
          </button>
          <button
            v-else-if="item.kind === 'studio-error' || item.kind === 'studio-ready'"
            type="button"
            class="bl-cs-btn"
            data-testid="backlot-waiting-open"
            @click="$emit('openStudio', item.studio.id, false)"
          >
            {{ t('Open') }}
          </button>
          <template v-else-if="item.kind === 'card' || item.kind === 'outward-card'">
            <button
              type="button"
              class="bl-cs-btn bl-cs-btn-primary"
              data-testid="backlot-card-apply"
              :data-card-id="String(item.card.id)"
              :disabled="Boolean(busyCards[String(item.card.id)])"
              @click="$emit('applyCard', item.card.id)"
            >
              {{ t('Apply') }}
            </button>
            <button
              type="button"
              class="bl-cs-btn"
              data-testid="backlot-card-cancel"
              :data-card-id="String(item.card.id)"
              :disabled="Boolean(busyCards[String(item.card.id)])"
              @click="$emit('cancelCard', item.card.id)"
            >
              {{ t('Cancel') }}
            </button>
          </template>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.bl-cs-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 10px 12px;
  background: var(--surface);
  min-width: 0;
}
.bl-cs-item + .bl-cs-item {
  border-top: 1px solid var(--line-soft);
}
.bl-cs-item.is-blocking {
  background: color-mix(in srgb, var(--rose) 8%, var(--surface));
}
.bl-cs-item.is-highlighted {
  box-shadow: inset 2px 0 0 var(--accent);
}
.bl-cs-item-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: 1 1 13rem;
  min-width: 0;
}
.bl-cs-item-main .card-state {
  margin-top: 3px;
}
.bl-cs-item-body {
  display: grid;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.bl-cs-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0;
  font: 500 10.5px/1.2 var(--mono);
}
.bl-cs-studio-tag {
  color: var(--text);
  font-weight: 600;
}
.bl-cs-role-tag {
  color: var(--muted);
}
.bl-cs-badge {
  padding: 1px 5px;
  border: 1px solid var(--line);
  font: 600 9.5px/1.2 var(--mono);
  letter-spacing: .08em;
  text-transform: uppercase;
}
.bl-cs-badge.tone-blocking { border-color: var(--rose); color: var(--rose); }
.bl-cs-badge.tone-warn, .bl-cs-badge.tone-asks { border-color: var(--ochre); color: var(--ochre); }
.bl-cs-badge.tone-cards { border-color: var(--accent); color: var(--accent); }
.bl-cs-badge.tone-ready { border-color: var(--done); color: var(--done); }
.bl-cs-item-text {
  margin: 0;
  color: var(--text-2);
  font: 400 13px/1.4 var(--sans);
  overflow-wrap: anywhere;
}
.bl-cs-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
}
</style>

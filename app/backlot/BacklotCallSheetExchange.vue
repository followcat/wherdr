<script setup lang="ts">
// Round-8 Hollywood exchange feed and live status states for BacklotCallSheet:
// sending, working (Hollywood: <doing>), asks (Open), and idle-unanswered (Open).
import { computed, ref } from 'vue'
import type { BacklotExchangeView } from './selectors'

const props = defineProps<{
  exchange: BacklotExchangeView
  tellError: string
}>()

defineEmits<{
  openHollywood: []
}>()

const showEarlier = ref(false)
const shownItems = computed(() => (showEarlier.value ? props.exchange.allItems : props.exchange.recentItems))
</script>

<template>
  <section class="bl-cs-section" data-testid="backlot-exchange-section">
    <div class="bl-cs-sec-head">
      <h3 class="bl-cs-title">{{ t('Hollywood exchange') }}</h3>
      <span v-if="exchange.allItems.length" class="bl-cs-count">{{ exchange.allItems.length }}</span>
    </div>

    <div
      v-if="exchange.statusKind !== 'idle' || exchange.doing"
      class="bl-ex-status"
      :class="`state-${exchange.statusKind}`"
      data-testid="backlot-exchange-status"
      :data-exchange-state="exchange.statusKind"
    >
      <div class="bl-ex-status-main">
        <span
          class="card-state"
          :class="exchange.statusKind === 'asks' ? 'blocked' : exchange.statusKind === 'sending' || exchange.statusKind === 'working' ? 'working' : 'idle'"
          aria-hidden="true"
        ><i /></span>
        <span class="bl-ex-status-text">
          <template v-if="exchange.statusKind === 'sending'">
            {{ t('Sending to Hollywood…') }}
          </template>
          <template v-else-if="exchange.statusKind === 'working'">
            {{ exchange.doing ? tl(`Hollywood: ${exchange.doing}`) : t('Hollywood is working…') }}
          </template>
          <template v-else-if="exchange.statusKind === 'asks'">
            {{ t('Hollywood asks') }}
          </template>
          <template v-else-if="exchange.statusKind === 'unanswered'">
            {{ t('Hollywood is idle and has not answered') }}
          </template>
          <template v-else-if="exchange.doing">
            {{ exchange.doing }}
          </template>
        </span>
      </div>
      <button
        v-if="exchange.statusKind === 'asks' || exchange.statusKind === 'unanswered'"
        type="button"
        class="bl-cs-btn"
        :class="{ 'bl-cs-btn-primary': exchange.statusKind === 'asks' }"
        data-testid="backlot-exchange-open"
        @click="$emit('openHollywood')"
      >
        {{ t('Open') }}
      </button>
    </div>

    <p v-if="tellError" class="bl-cs-err" role="alert" data-testid="backlot-tell-error">
      {{ tellError }}
    </p>

    <div v-if="exchange.earlierCount > 0" class="bl-ex-more-wrap">
      <button
        type="button"
        class="bl-ex-more"
        data-testid="backlot-exchange-toggle"
        @click="showEarlier = !showEarlier"
      >
        {{ showEarlier ? tl(`Hide earlier (${exchange.earlierCount})`) : tl(`Show earlier (${exchange.earlierCount})`) }}
      </button>
    </div>

    <ul v-if="shownItems.length" class="bl-ex-feed" data-testid="backlot-exchange-feed">
      <li
        v-for="(turn, idx) in shownItems"
        :key="turn.seq ?? idx"
        class="bl-ex-turn"
        :data-turn-kind="turn.kind ?? 'report'"
      >
        <span class="bl-ex-speaker">
          {{ turn.kind === 'tell' ? t('You') : turn.kind === 'card' ? t('Card') : (turn.from || t('Hollywood')) }}
        </span>
        <span class="bl-ex-text">{{ turn.text }}</span>
      </li>
    </ul>

    <p v-else-if="exchange.statusKind === 'idle'" class="bl-cs-empty">
      {{ t('No exchange messages yet. Send a note below.') }}
    </p>
  </section>
</template>

<style scoped>
.bl-ex-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  background: var(--surface);
  min-width: 0;
}
.bl-ex-status.state-asks {
  border-color: var(--rose);
  background: color-mix(in srgb, var(--rose) 8%, var(--surface));
}
.bl-ex-status-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 10rem;
  min-width: 0;
}
.bl-ex-status-text {
  color: var(--text);
  font: 500 12px/1.35 var(--mono);
  overflow-wrap: anywhere;
}
.bl-ex-more-wrap {
  display: flex;
}
.bl-ex-more {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid var(--line-soft);
  border-radius: 0;
  background: var(--bg-2);
  color: var(--muted);
  font: 500 11px/1 var(--mono);
  letter-spacing: .06em;
  text-transform: uppercase;
  cursor: pointer;
}
.bl-ex-more:hover {
  background: var(--surface-2);
  color: var(--text);
}
.bl-ex-feed {
  display: grid;
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
}
.bl-ex-turn {
  display: grid;
  gap: 3px;
  padding: 8px 12px;
  background: var(--surface);
  min-width: 0;
}
.bl-ex-turn + .bl-ex-turn {
  border-top: 1px solid var(--line-soft);
}
.bl-ex-speaker {
  font: 600 10px/1.2 var(--mono);
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--muted);
}
.bl-ex-turn[data-turn-kind="tell"] .bl-ex-speaker {
  color: var(--accent);
}
.bl-ex-text {
  color: var(--text-2);
  font: 400 12.5px/1.4 var(--sans);
  overflow-wrap: anywhere;
}
</style>

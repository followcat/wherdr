<script setup lang="ts">
// Header LOT status control mounted into `[data-wherdr="header-actions"]`.
// Renders nothing when disabled or absent; red/blocked tone strictly requires blocking > 0.
import { computed } from 'vue'
import { useBacklotRuntime } from './boot'
import type { LotBucketKey } from './selectors'

const runtime = useBacklotRuntime()
const { enabled, hasData, buckets, pillState, openCallSheet } = runtime

const shown = computed(() => enabled.value && hasData.value)
const isBlocking = computed(() => buckets.value.blockingCount > 0)

const pillLabel = computed(() => {
  const b = buckets.value
  const parts = [t('LOT'), tl(`${b.studiosCount} ${b.studiosCount === 1 ? 'studio' : 'studios'}`)]
  if (b.urgentCount) parts.push(tl(`${b.urgentCount} urgent`))
  if (b.asksCount) parts.push(tl(`${b.asksCount} asks`))
  if (b.cardsCount) parts.push(tl(`${b.cardsCount} cards`))
  if (b.readyCount) parts.push(tl(`${b.readyCount} ready`))
  return parts.join(' · ')
})

interface PillBucket {
  key: LotBucketKey
  count: number
  text: string
  tone: 'blocking' | 'warn' | 'asks' | 'cards' | 'ready'
}

const activeBuckets = computed<PillBucket[]>(() => {
  const b = buckets.value
  const list: PillBucket[] = []
  if (b.urgentCount > 0) {
    list.push({
      key: 'urgent',
      count: b.urgentCount,
      text: tl(`${b.urgentCount} urgent`),
      tone: b.blockingCount > 0 ? 'blocking' : 'warn',
    })
  }
  if (b.asksCount > 0) {
    list.push({ key: 'asks', count: b.asksCount, text: tl(`${b.asksCount} asks`), tone: 'asks' })
  }
  if (b.cardsCount > 0) {
    list.push({ key: 'cards', count: b.cardsCount, text: tl(`${b.cardsCount} cards`), tone: 'cards' })
  }
  if (b.readyCount > 0) {
    list.push({ key: 'ready', count: b.readyCount, text: tl(`${b.readyCount} ready`), tone: 'ready' })
  }
  return list
})
</script>

<template>
  <div
    v-if="shown"
    class="bl-pill"
    :class="{ blocked: isBlocking }"
    :data-state="pillState"
    data-testid="backlot-header-pill"
  >
    <button
      type="button"
      class="bl-pill-main"
      data-testid="backlot-lot-pill"
      :aria-label="pillLabel"
      :title="pillLabel"
      @click.stop="openCallSheet(null)"
    >
      <span class="card-state" :class="pillState" aria-hidden="true"><i /></span>
      <span class="bl-pill-word">{{ t('LOT') }}</span>
      <span class="bl-pill-studios" data-testid="backlot-lot-studios">{{ buckets.studiosCount }}</span>
      <span v-if="activeBuckets.length" class="bl-pill-compact" :class="`tone-${activeBuckets[0]!.tone}`" aria-hidden="true">
        {{ activeBuckets[0]!.count }}{{ activeBuckets[0]!.key === 'urgent' ? '!' : activeBuckets[0]!.key === 'asks' ? '?' : activeBuckets[0]!.key === 'cards' ? 'c' : 'r' }}
      </span>
    </button>
    <button
      v-for="bucket in activeBuckets"
      :key="bucket.key"
      type="button"
      class="bl-pill-bucket"
      :class="`tone-${bucket.tone}`"
      :data-testid="`backlot-lot-bucket-${bucket.key}`"
      :aria-label="bucket.text"
      @click.stop="openCallSheet(bucket.key)"
    >
      {{ bucket.text }}
    </button>
  </div>
</template>

<style>
.bl-pill {
  display: inline-flex;
  align-items: stretch;
  flex: none;
  border: 1px solid var(--line);
  border-radius: 0;
  background: var(--bg-2);
  color: var(--text);
  font: 500 10.5px/1 var(--mono);
  letter-spacing: .08em;
  text-transform: uppercase;
}
.bl-pill.blocked {
  border-color: var(--rose);
  background: color-mix(in srgb, var(--rose) 10%, var(--bg-2));
}
.bl-pill-main,
.bl-pill-bucket {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  min-width: 44px;
  padding: 0 8px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
}
.bl-pill-main::after,
.bl-pill-bucket::after {
  content: '';
  position: absolute;
  inset: -6px 0;
}
.bl-pill-bucket {
  border-left: 1px solid var(--line-soft);
  color: var(--text-2);
}
.bl-pill-main:hover,
.bl-pill-bucket:hover {
  background: var(--surface-2);
}
.bl-pill-main:focus-visible,
.bl-pill-bucket:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: -2px;
}
.bl-pill-studios {
  color: var(--text-2);
}
.bl-pill-compact {
  display: none;
  padding-left: 5px;
  margin-left: 1px;
  border-left: 1px solid var(--line-soft);
  color: var(--muted);
}
.bl-pill.blocked .bl-pill-compact,
.bl-pill-compact.tone-blocking,
.bl-pill-bucket.tone-blocking {
  color: var(--rose);
}
.bl-pill-compact.tone-warn,
.bl-pill-compact.tone-asks,
.bl-pill-bucket.tone-warn,
.bl-pill-bucket.tone-asks {
  color: var(--ochre);
}
.bl-pill-compact.tone-cards,
.bl-pill-bucket.tone-cards {
  color: var(--accent);
}
.bl-pill-compact.tone-ready,
.bl-pill-bucket.tone-ready {
  color: var(--done);
}
#home .bl-pill-bucket {
  display: none;
}
#home .bl-pill-compact {
  display: inline;
}
#home .bl-pill-main {
  padding: 0 7px;
  gap: 4px;
}
@media (max-width: 899px) {
  .bl-pill-bucket {
    display: none;
  }
  .bl-pill-compact {
    display: inline;
  }
  .bl-pill-main {
    padding: 0 7px;
    gap: 4px;
  }
}
</style>

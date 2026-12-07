<script setup lang="ts">
// Repository and directory browser driven by backlot's `{ kind: 'repos', from?, all? }` queue request.
import { computed, ref, watch } from 'vue'
import type { BacklotReqAction } from '#shared/backlot'
import type { BacklotEnqueueOptions, BacklotReqOutcome } from '~/backlot/reqQueue'
import { parentDirPath } from '~/backlot/castToml'
import './manageSheet.css'

export interface BacklotQueueLike {
  enqueue: (action: BacklotReqAction, options?: BacklotEnqueueOptions) => Promise<BacklotReqOutcome>
}

export interface RepoEntry {
  name: string
  path: string
  kind: string
  in_use_studio?: string | null
  branch?: string | null
  members?: string[]
}

const props = defineProps<{
  active: boolean
  selectedRepo: string
  home?: string
  stopped?: boolean
  target?: { machine?: string, session?: string }
  queue?: BacklotQueueLike | null
}>()

const emit = defineEmits<{
  select: [entry: RepoEntry]
}>()

const reposCwd = ref('')
const entries = ref<RepoEntry[]>([])
const browseAll = ref(false)
const busy = ref(false)
const error = ref('')

const parentCwd = computed(() => parentDirPath(reposCwd.value))

async function load(from?: string) {
  if (!props.queue || props.stopped) return
  busy.value = true
  error.value = ''
  try {
    const res = await props.queue.enqueue(
      {
        kind: 'repos',
        ...(from ? { from } : {}),
        ...(browseAll.value ? { all: true } : {}),
      },
      { machine: props.target?.machine, session: props.target?.session, as: 'user' },
    )
    if (!res.ok) {
      error.value = res.error || t('Could not list repositories.')
      return
    }
    const payload = (res.result ?? {}) as { cwd?: unknown, entries?: unknown }
    reposCwd.value = typeof payload.cwd === 'string' ? payload.cwd : (from || props.home || '')
    entries.value = Array.isArray(payload.entries)
      ? payload.entries.filter((e): e is RepoEntry => Boolean(e && typeof e === 'object' && typeof (e as RepoEntry).path === 'string'))
      : []
  }
  finally {
    busy.value = false
  }
}

function handleClick(entry: RepoEntry) {
  if (entry.kind === 'dir') {
    void load(entry.path)
    return
  }
  emit('select', entry)
}

watch(browseAll, () => {
  if (props.active) void load(reposCwd.value || undefined)
})

watch(() => props.active, (on) => {
  if (!on) return
  if (props.home && !reposCwd.value) reposCwd.value = props.home
  void load(reposCwd.value || undefined)
}, { immediate: true })
</script>

<template>
  <section class="bl-mgr-sec" data-testid="backlot-repos-browser">
    <div class="bl-mgr-sec-head">
      <h4 class="bl-mgr-title">{{ t('Repositories') }}</h4>
      <div class="bl-mgr-actions">
        <button
          v-if="parentCwd"
          type="button"
          class="bl-mgr-btn"
          :disabled="busy"
          data-testid="backlot-repos-up"
          @click="load(parentCwd)"
        >
          {{ t('Up') }}
        </button>
        <button
          type="button"
          class="bl-mgr-btn"
          :disabled="busy"
          data-testid="backlot-repos-refresh"
          @click="load(reposCwd || undefined)"
        >
          {{ busy ? t('Loading…') : t('Refresh') }}
        </button>
      </div>
    </div>

    <label class="bl-mgr-switch-row">
      <span class="bl-mgr-switch-copy">
        <span class="bl-mgr-switch-title">{{ t('Show all folders') }}</span>
        <span class="bl-mgr-meta">{{ reposCwd || home || t('Browse server folders') }}</span>
      </span>
      <USwitch v-model="browseAll" size="lg" data-testid="backlot-repos-all" />
    </label>

    <p v-if="error" class="bl-mgr-err" role="alert">{{ error }}</p>
    <div v-else class="bl-mgr-list">
      <button
        v-for="entry in entries"
        :key="entry.path"
        type="button"
        class="bl-mgr-repo-btn"
        :class="{ selected: selectedRepo === entry.path }"
        :data-testid="`backlot-repo-entry-${entry.name}`"
        @click="handleClick(entry)"
      >
        <span class="bl-mgr-row-main">
          <span class="bl-mgr-row-title">{{ entry.name }}</span>
          <span class="bl-mgr-badge">{{ entry.kind }}</span>
          <span v-if="entry.branch" class="bl-mgr-meta">{{ entry.branch }}</span>
        </span>
        <span v-if="entry.in_use_studio" class="bl-mgr-meta">{{ tl(`in ${entry.in_use_studio}`) }}</span>
        <span v-else-if="entry.members?.length" class="bl-mgr-meta">{{ tl(`${entry.members.length} members`) }}</span>
      </button>
    </div>
  </section>
</template>

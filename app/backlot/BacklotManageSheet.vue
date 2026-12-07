<script setup lang="ts">
// Studio Management overview sheet: launches New Studio, per-studio Finish/Prune/Delete, Prune-all, and Archived Restore.
import { computed, ref } from 'vue'
import type { BacklotArchivedStudio, BacklotCatalog, BacklotStudio } from '#shared/backlot'
import AppSheet from '~/components/AppSheet.vue'
import BacklotNewStudioSheet from '~/backlot/BacklotNewStudioSheet.vue'
import BacklotArchiveSheet from '~/backlot/BacklotArchiveSheet.vue'
import type { ArchiveSheetMode, BacklotQueueLike } from '~/backlot/archiveHelpers'
import { useInjectedBacklot } from '~/backlot/studioSheetContext'
import './manageSheet.css'

const open = defineModel<boolean>('open', { default: false })

const props = defineProps<{
  studios?: BacklotStudio[]
  catalog?: BacklotCatalog | null
  sessionLabel?: string
  stopped?: boolean
  target?: { machine?: string, session?: string }
  queue?: BacklotQueueLike
  refreshCatalog?: () => Promise<void> | void
}>()

const injected = useInjectedBacklot()
const effStudios = computed(() => props.studios ?? injected?.store?.summary.value?.studios ?? [])
const effCatalog = computed(() => props.catalog ?? injected?.store?.catalog.value ?? null)
const effArchived = computed<BacklotArchivedStudio[]>(() => effCatalog.value?.archived ?? [])
const effRunners = computed(() => effCatalog.value?.runners ?? [])
const effTarget = computed(() => {
  if (props.target) return props.target
  const tgt = injected?.store?.studioSheetTarget.value
  return tgt ? { machine: tgt.machine, ...(tgt.session !== undefined ? { session: tgt.session } : {}) } : {}
})
const effQueue = computed<BacklotQueueLike | undefined>(() => props.queue ?? injected?.queue ?? undefined)
const finishedCount = computed(() => effStudios.value.filter(s => (s.state === 'finished' || s.state === 'done') && !s.needs_upgrade).length)

const newStudioOpen = ref(false)
const archiveOpen = ref(false)
const archiveMode = ref<ArchiveSheetMode>('finish')
const archiveStudio = ref<BacklotStudio | null>(null)
const archiveAllFinished = ref(false)
const archiveInitialName = ref<string | null>(null)

function openArchive(mode: ArchiveSheetMode, studio: BacklotStudio | null = null, allFinished = false, initialArchived: string | null = null) {
  if (studio?.needs_upgrade) return
  archiveMode.value = mode
  archiveStudio.value = studio
  archiveAllFinished.value = allFinished
  archiveInitialName.value = initialArchived
  archiveOpen.value = true
}

function stateClass(s: BacklotStudio): string {
  if (s.needs_upgrade) return 'blocked'
  if (s.state === 'finished' || s.state === 'done') return 'done'
  if ((s.waiting ?? 0) > 0 || (s.open_reviews ?? 0) > 0) return 'blocked'
  return 'working'
}
</script>

<template>
  <AppSheet v-model:open="open" :title="t('Manage studios')" wide screen top>
    <div class="bl-mgr" data-testid="backlot-manage-sheet">
      <div class="bl-mgr-ctx">
        <span>{{ t('Session') }}: <b>{{ sessionLabel || effTarget.session || t('Default session') }}</b></span>
        <span v-if="effCatalog?.home">· {{ effCatalog.home }}</span>
      </div>

      <div class="bl-mgr-actions">
        <button
          type="button"
          class="bl-mgr-btn bl-mgr-btn-primary"
          :disabled="stopped"
          data-testid="backlot-manage-new-studio"
          @click="newStudioOpen = true"
        >
          {{ t('New studio…') }}
        </button>
        <button
          v-if="finishedCount > 0"
          type="button"
          class="bl-mgr-btn"
          :disabled="stopped"
          data-testid="backlot-manage-prune-all"
          @click="openArchive('prune', null, true)"
        >
          {{ tl(`Prune ${finishedCount} finished…`) }}
        </button>
        <button
          type="button"
          class="bl-mgr-btn"
          :disabled="stopped"
          data-testid="backlot-manage-restore"
          @click="openArchive('restore', null, false)"
        >
          {{ effArchived.length ? tl(`Archived (${effArchived.length})…`) : t('Archived…') }}
        </button>
      </div>

      <section class="bl-mgr-sec">
        <div class="bl-mgr-sec-head">
          <h4 class="bl-mgr-title">{{ t('Active studios') }}</h4>
          <span class="bl-mgr-meta">{{ effStudios.length }}</span>
        </div>

        <p v-if="!effStudios.length" class="bl-mgr-meta">{{ t('No active studios.') }}</p>
        <div v-else class="bl-mgr-list">
          <div
            v-for="s in effStudios"
            :key="s.id"
            class="bl-mgr-card"
            :data-testid="`backlot-manage-studio-${s.id}`"
          >
            <div class="bl-mgr-row">
              <div class="bl-mgr-row-main">
                <span class="card-state" :class="stateClass(s)" aria-hidden="true"><i /></span>
                <span class="bl-mgr-row-title">{{ s.title || s.id }}</span>
                <span class="bl-mgr-badge">{{ s.state }}</span>
                <span v-if="s.needs_upgrade" class="bl-mgr-badge" :data-testid="`backlot-manage-upgrade-${s.id}`">{{ t('Upgrade backlot') }}</span>
              </div>
              <div class="bl-mgr-actions">
                <button
                  type="button"
                  class="bl-mgr-btn"
                  :disabled="stopped || Boolean(s.needs_upgrade)"
                  :data-testid="`backlot-manage-finish-${s.id}`"
                  @click="openArchive(s.state === 'finished' || s.state === 'done' ? 'prune' : 'finish', s)"
                >
                  {{ s.state === 'finished' || s.state === 'done' ? t('Prune…') : t('Finish…') }}
                </button>
                <button
                  type="button"
                  class="bl-mgr-btn bl-mgr-btn-danger"
                  :disabled="stopped || Boolean(s.needs_upgrade)"
                  :data-testid="`backlot-manage-delete-${s.id}`"
                  @click="openArchive('delete', s)"
                >
                  {{ t('Delete…') }}
                </button>
              </div>
            </div>
            <div v-if="s.repo" class="bl-mgr-meta">{{ s.repo }}</div>
          </div>
        </div>
      </section>

      <section v-if="effArchived.length" class="bl-mgr-sec">
        <div class="bl-mgr-sec-head">
          <h4 class="bl-mgr-title">{{ t('Archived') }}</h4>
          <span class="bl-mgr-meta">{{ effArchived.length }}</span>
        </div>
        <div class="bl-mgr-list">
          <div v-for="a in effArchived.slice(0, 5)" :key="a.name" class="bl-mgr-card">
            <div class="bl-mgr-row">
              <div class="bl-mgr-row-main">
                <span class="bl-mgr-row-title">{{ a.studio }}</span>
                <span class="bl-mgr-badge">{{ a.stamp }}</span>
              </div>
              <button
                type="button"
                class="bl-mgr-btn"
                :disabled="stopped"
                :data-testid="`backlot-manage-restore-${a.name}`"
                @click="openArchive('restore', null, false, a.name)"
              >
                {{ t('Restore…') }}
              </button>
            </div>
            <div v-if="a.requirement || a.repo" class="bl-mgr-meta">{{ a.requirement || a.repo }}</div>
          </div>
        </div>
      </section>
    </div>

    <BacklotNewStudioSheet
      v-model:open="newStudioOpen"
      :runners="effRunners"
      :default-cast="effCatalog?.default_cast"
      :home="effCatalog?.home"
      :session-label="sessionLabel"
      :stopped="stopped"
      :target="effTarget"
      :queue="effQueue"
      :refresh-catalog="refreshCatalog"
      top
    />

    <BacklotArchiveSheet
      v-model:open="archiveOpen"
      :mode="archiveMode"
      :studio="archiveStudio"
      :studios="effStudios"
      :archived="effArchived"
      :initial-archived="archiveInitialName"
      :all-finished="archiveAllFinished"
      :stopped="stopped || Boolean(archiveStudio?.needs_upgrade)"
      :target="effTarget"
      :queue="effQueue"
      :refresh-catalog="refreshCatalog"
      top
    />
  </AppSheet>
</template>

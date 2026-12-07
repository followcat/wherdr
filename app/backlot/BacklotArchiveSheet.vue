<script setup lang="ts">
// Studio lifecycle & archive sheet: Finish, Prune, Delete (dirty-worktree Force gate), and Restore (always dry_run + exact confirm_token).
import { computed, nextTick, ref, watch } from 'vue'
import type { BacklotArchivedStudio, BacklotStudio } from '#shared/backlot'
import AppSheet from '~/components/AppSheet.vue'
import SettingsChoice, { type SettingsChoiceItem } from '~/components/SettingsChoice.vue'
import { extractDryRunConfirmToken } from '~/backlot/reqQueue'
import { buildArchiveAction, runToastRestoreFlow, type ArchiveSheetMode, type BacklotQueueLike } from '~/backlot/archiveHelpers'
import { useInjectedBacklot } from '~/backlot/studioSheetContext'
import {
  extractArchivedRestoreTarget,
  extractDryRunReportLines,
  extractRestoreRenamedFlag,
  hasDirtyWorktreeSignal,
} from '~/backlot/castToml'
import { toast } from '~/backlot/boot'
import './manageSheet.css'

const open = defineModel<boolean>('open', { default: false })

const props = defineProps<{
  mode?: ArchiveSheetMode
  studio?: BacklotStudio | null
  studios?: BacklotStudio[]
  archived?: BacklotArchivedStudio[]
  initialArchived?: string | null
  allFinished?: boolean
  stopped?: boolean
  top?: boolean
  target?: { machine?: string, session?: string }
  queue?: BacklotQueueLike
  refreshCatalog?: () => Promise<void> | void
}>()

const emit = defineEmits<{ mutated: [] }>()

const injected = useInjectedBacklot()
const effStudios = computed(() => props.studios ?? injected?.store?.summary.value?.studios ?? [])
const effArchived = computed(() => props.archived ?? injected?.store?.catalog.value?.archived ?? [])
const effQueue = computed<BacklotQueueLike | null>(() => props.queue ?? injected?.queue ?? null)
const effTarget = computed(() => {
  if (props.target) return props.target
  const tgt = injected?.store?.studioSheetTarget.value
  return tgt ? { machine: tgt.machine, ...(tgt.session !== undefined ? { session: tgt.session } : {}) } : {}
})

const activeMode = ref<ArchiveSheetMode>(props.mode ?? 'finish')
const selectedStudioId = ref(props.studio?.id ?? '')
const selectedArchivedName = ref('')
const prefilledArchived = ref<BacklotArchivedStudio | null>(null)
const allFinished = ref(Boolean(props.allFinished))
const finishReason = ref('')
const restoreName = ref('')
const force = ref(false)
const dirtyGateActive = ref(false)
const busy = ref(false)
const error = ref('')
const dryRunResult = ref<Record<string, unknown> | null>(null)
const dryRunLines = ref<string[]>([])
const confirmToken = ref<string | null>(null)
const restoreRenamed = ref(false)

const modeItems = computed<SettingsChoiceItem<ArchiveSheetMode>[]>(() => [
  { label: t('Finish'), value: 'finish' },
  { label: t('Prune'), value: 'prune' },
  { label: t('Delete'), value: 'delete' },
  { label: t('Restore'), value: 'restore' },
])

const selectedStudio = computed(() => effStudios.value.find(s => s.id === selectedStudioId.value) ?? props.studio ?? effStudios.value.find(s => !s.needs_upgrade) ?? effStudios.value[0] ?? null)
const selectedArchived = computed(() => {
  if (!selectedArchivedName.value) return effArchived.value[0] ?? null
  return effArchived.value.find(a => a.name === selectedArchivedName.value)
    ?? (prefilledArchived.value?.name === selectedArchivedName.value ? prefilledArchived.value : null)
})
const selectedStudioLocked = computed(() => activeMode.value !== 'restore' && !(activeMode.value === 'prune' && allFinished.value) && Boolean(selectedStudio.value?.needs_upgrade))
const pruneAllBlocked = computed(() => activeMode.value === 'prune' && allFinished.value && (() => {
  const done = effStudios.value.filter(s => s.state === 'finished' || s.state === 'done')
  return done.length > 0 && done.every(s => Boolean(s.needs_upgrade))
})())
const mutationLocked = computed(() => Boolean(props.stopped) || selectedStudioLocked.value || pruneAllBlocked.value)

const sheetTitle = computed(() => (
  activeMode.value === 'finish' ? t('Finish studio')
  : activeMode.value === 'prune' ? t('Prune worktrees')
  : activeMode.value === 'delete' ? t('Delete & archive studio')
  : t('Restore archived studio')
))

const needsToken = computed(() => activeMode.value === 'prune' || activeMode.value === 'delete' || (activeMode.value === 'restore' && restoreRenamed.value))
const hasTarget = computed(() => activeMode.value === 'restore'
  ? Boolean(selectedArchived.value)
  : activeMode.value === 'prune'
    ? (allFinished.value || Boolean(selectedStudio.value))
    : Boolean(selectedStudio.value))

const canCommit = computed(() => {
  if (mutationLocked.value || busy.value || !effQueue.value || !hasTarget.value) return false
  if (activeMode.value === 'finish') return true
  if (!dryRunResult.value) return false
  if (needsToken.value && !confirmToken.value) return false
  return !(dirtyGateActive.value && !force.value)
})

let dryRunSeq = 0

function resetDryRunState() {
  dryRunSeq += 1
  busy.value = false
  prefilledArchived.value = null
  dryRunResult.value = null
  dryRunLines.value = []
  confirmToken.value = null
  restoreRenamed.value = false
  dirtyGateActive.value = false
  error.value = ''
}

async function doRefresh() {
  if (props.refreshCatalog) await props.refreshCatalog()
  else if (injected) await injected.store.refresh(effTarget.value, { includeCatalog: true })
}

function currentAction(dryRun: boolean) {
  return buildArchiveAction({
    mode: activeMode.value,
    studioId: selectedStudio.value?.id,
    reason: finishReason.value,
    force: force.value,
    allFinished: allFinished.value,
    archivedName: selectedArchived.value?.name,
    restoreName: restoreName.value,
    dryRun,
  })
}

async function runDryRun() {
  if (activeMode.value === 'finish' || !effQueue.value || mutationLocked.value) return
  const action = currentAction(true)
  if (!action) return
  resetDryRunState()
  const seq = dryRunSeq
  busy.value = true
  try {
    const res = await effQueue.value.enqueue(action, { machine: effTarget.value.machine, session: effTarget.value.session, as: 'user' })
    if (seq !== dryRunSeq || !open.value) return
    const payload = (res.result ?? null) as Record<string, unknown> | null
    if (!res.ok) {
      error.value = res.error || t('Dry run failed.')
      if (hasDirtyWorktreeSignal(payload, error.value)) dirtyGateActive.value = true
      return
    }
    dryRunResult.value = payload ?? {}
    dryRunLines.value = extractDryRunReportLines(payload)
    confirmToken.value = extractDryRunConfirmToken(payload)
    restoreRenamed.value = activeMode.value === 'restore' ? extractRestoreRenamedFlag(payload) : false
    dirtyGateActive.value = hasDirtyWorktreeSignal(payload, null) && !force.value
  }
  finally {
    if (seq === dryRunSeq) busy.value = false
  }
}

let preservePrefill = false

function triggerToastRestore(archivedName: string) {
  if (!effQueue.value) return
  void runToastRestoreFlow({
    queue: effQueue.value,
    target: effTarget.value,
    archivedName,
    refresh: doRefresh,
    onError: (kind, detail) => toast(
      kind === 'dry' ? t('Could not preview restore') : t('Restore failed'),
      true,
      detail,
    ),
    onRestored: (name) => { emit('mutated'); toast(t('Studio restored'), false, name) },
    onNeedsConfirm: (s) => {
      preservePrefill = true
      activeMode.value = 'restore'
      selectedArchivedName.value = s.archivedName
      prefilledArchived.value = { name: s.archivedName, stamp: '', studio: s.archivedName, last_ms: 0 }
      restoreName.value = ''
      dryRunResult.value = s.payload
      dryRunLines.value = s.lines
      confirmToken.value = s.token
      restoreRenamed.value = true
      dirtyGateActive.value = false
      error.value = ''
      open.value = true
      void nextTick(() => { preservePrefill = false })
    },
  })
}

async function commitAction() {
  if (!canCommit.value || !effQueue.value) return
  const action = currentAction(false)
  if (!action) return
  busy.value = true
  error.value = ''
  const targetStudio = selectedStudio.value
  const beforeArchived = [...effArchived.value]
  try {
    const res = await effQueue.value.enqueue(action, {
      machine: effTarget.value.machine,
      session: effTarget.value.session,
      confirm_token: confirmToken.value,
      dryRunResult: dryRunResult.value,
      dryRunRenamed: restoreRenamed.value,
      as: 'user',
    })
    if (!res.ok) {
      error.value = res.error || t('Action failed.')
      if (hasDirtyWorktreeSignal(res.result as Record<string, unknown> | undefined, error.value)) dirtyGateActive.value = true
      return
    }
    await doRefresh()
    emit('mutated')
    if (activeMode.value === 'finish') toast(t('Studio finished'), false, targetStudio?.title || targetStudio?.id)
    else if (activeMode.value === 'restore') toast(t('Studio restored'), false, selectedArchived.value?.studio || selectedArchived.value?.name)
    else if (activeMode.value === 'delete') {
      const restoreTarget = targetStudio
        ? extractArchivedRestoreTarget(res.result as Record<string, unknown> | undefined, targetStudio.id, beforeArchived, effArchived.value)
        : null
      toast(
        t('Studio archived'),
        false,
        targetStudio?.title || targetStudio?.id,
        restoreTarget ? { label: t('Restore'), icon: 'i-lucide-rotate-ccw', run: () => triggerToastRestore(restoreTarget) } : undefined,
      )
    }
    else {
      toast(t('Studio pruned'), false, allFinished.value ? t('Finished studios') : (targetStudio?.title || targetStudio?.id))
    }
    open.value = false
  }
  finally {
    busy.value = false
  }
}

let syncingReset = false

watch(() => props.mode, (m) => { if (m) activeMode.value = m })
watch(() => props.studio?.id, (id) => { if (id) selectedStudioId.value = id })
watch(() => props.allFinished, (v) => { if (v !== undefined) allFinished.value = v })

watch(effArchived, (list) => {
  if (preservePrefill || prefilledArchived.value?.name === selectedArchivedName.value) return
  if (selectedArchivedName.value && !list.some(a => a.name === selectedArchivedName.value)) selectedArchivedName.value = list[0]?.name ?? ''
})

watch(open, async (v) => {
  if (!v) { resetDryRunState(); return }
  if (preservePrefill) return
  syncingReset = true
  try {
    if (props.mode) activeMode.value = props.mode
    allFinished.value = Boolean(props.allFinished)
    finishReason.value = ''
    restoreName.value = ''
    if (props.studio?.id) selectedStudioId.value = props.studio.id
    else if (!selectedStudioId.value || !effStudios.value.some(s => s.id === selectedStudioId.value)) {
      selectedStudioId.value = effStudios.value.find(s => !s.needs_upgrade)?.id ?? effStudios.value[0]?.id ?? ''
    }
    selectedArchivedName.value = props.initialArchived || effArchived.value[0]?.name || ''
    force.value = false
    resetDryRunState()
    await nextTick()
  }
  finally { syncingReset = false }
  if (open.value && activeMode.value !== 'finish') void runDryRun()
}, { immediate: true })

watch(activeMode, async (next) => {
  if (preservePrefill || syncingReset) return
  syncingReset = true
  try {
    force.value = false
    resetDryRunState()
    await nextTick()
  }
  finally {
    syncingReset = false
  }
  if (open.value && activeMode.value === next && next !== 'finish') void runDryRun()
})

watch([selectedStudioId, selectedArchivedName, allFinished, restoreName], () => { if (open.value && !preservePrefill && !syncingReset) resetDryRunState() })
watch(force, () => {
  if (!open.value || syncingReset || activeMode.value === 'finish') return
  resetDryRunState()
  if (activeMode.value === 'prune' || activeMode.value === 'delete') void runDryRun()
})
</script>
<template>
  <AppSheet v-model:open="open" :title="sheetTitle" wide screen :top="top">
    <div class="bl-mgr" data-testid="backlot-archive-sheet">
      <SettingsChoice v-model="activeMode" :items="modeItems" :label="t('Lifecycle action')" :disabled="busy" data-testid="backlot-archive-mode" />
      <div v-if="activeMode !== 'restore' && effStudios.length > 1 && !(activeMode === 'prune' && allFinished)" class="bl-mgr-sec">
        <span class="bl-mgr-label">{{ t('Studio') }}</span>
        <div class="bl-mgr-list">
          <button v-for="s in effStudios" :key="s.id" type="button" class="bl-mgr-repo-btn" :class="{ selected: selectedStudio?.id === s.id }" :disabled="busy || Boolean(s.needs_upgrade)" :data-testid="`backlot-archive-studio-${s.id}`" @click="selectedStudioId = s.id">
            <span class="bl-mgr-row-main">
              <span class="bl-mgr-row-title">{{ s.title || s.id }}</span>
              <span class="bl-mgr-badge">{{ s.state }}</span>
              <span v-if="s.needs_upgrade" class="bl-mgr-badge">{{ t('Upgrade backlot') }}</span>
            </span>
          </button>
        </div>
      </div>
      <div v-if="selectedStudioLocked || pruneAllBlocked" class="bl-mgr-warn" role="status" data-testid="backlot-archive-upgrade-banner">{{ t('Upgrade backlot') }}</div>
      <template v-if="activeMode === 'finish'">
        <p v-if="!selectedStudio" class="bl-mgr-meta">{{ t('No studio selected.') }}</p>
        <template v-else>
          <div class="bl-mgr-ctx">{{ selectedStudio.title || selectedStudio.id }} · {{ selectedStudio.state }}</div>
          <div class="bl-mgr-field">
            <label class="bl-mgr-label" for="bl-finish-reason">{{ t('Reason') }}</label>
            <input id="bl-finish-reason" v-model="finishReason" type="text" class="bl-mgr-input" :placeholder="t('Optional 1-line finish note')" maxlength="240" :disabled="busy || mutationLocked" data-testid="backlot-finish-reason">
          </div>
          <label class="bl-mgr-switch-row">
            <span class="bl-mgr-switch-copy">
              <span class="bl-mgr-switch-title">{{ t('Force finish') }}</span>
              <span class="bl-mgr-meta">{{ t('Finish even if tasks remain active.') }}</span>
            </span>
            <USwitch v-model="force" size="lg" :disabled="busy || mutationLocked" data-testid="backlot-archive-force" />
          </label>
        </template>
      </template>

      <template v-else-if="activeMode === 'prune' || activeMode === 'delete'">
        <label v-if="activeMode === 'prune'" class="bl-mgr-switch-row">
          <span class="bl-mgr-switch-copy">
            <span class="bl-mgr-switch-title">{{ t('Prune all finished studios') }}</span>
            <span class="bl-mgr-meta">{{ t('Clean up worktrees and merged branches across finished studios.') }}</span>
          </span>
          <USwitch v-model="allFinished" size="lg" :disabled="busy" data-testid="backlot-prune-all-switch" />
        </label>

        <div v-if="dirtyGateActive && !force" class="bl-mgr-warn" role="alert" data-testid="backlot-archive-dirty-warning">
          {{ t('Dirty or unmerged worktree detected. Inspect changes or enable Force below to continue.') }}
        </div>

        <label class="bl-mgr-switch-row">
          <span class="bl-mgr-switch-copy">
            <span class="bl-mgr-switch-title">{{ t('Force despite dirty or unmerged worktrees') }}</span>
            <span class="bl-mgr-meta">{{ t('Refreshes dry run and confirmation token with --force.') }}</span>
          </span>
          <USwitch v-model="force" size="lg" :disabled="busy || mutationLocked" data-testid="backlot-archive-force" />
        </label>
      </template>

      <template v-else>
        <p v-if="!effArchived.length" class="bl-mgr-meta" data-testid="backlot-archive-empty">{{ t('No archived studios.') }}</p>
        <template v-else>
          <div class="bl-mgr-list">
            <button v-for="a in effArchived" :key="a.name" type="button" class="bl-mgr-repo-btn" :class="{ selected: selectedArchived?.name === a.name }" :disabled="busy" :data-testid="`backlot-restore-entry-${a.name}`" @click="selectedArchivedName = a.name">
              <span class="bl-mgr-row-main">
                <span class="bl-mgr-row-title">{{ a.studio }}</span>
                <span class="bl-mgr-badge">{{ a.stamp }}</span>
              </span>
              <span class="bl-mgr-meta">{{ a.requirement || a.repo || a.name }}</span>
            </button>
          </div>
          <div class="bl-mgr-field">
            <label class="bl-mgr-label" for="bl-restore-name">{{ t('Restore under new studio ID (optional)') }}</label>
            <input id="bl-restore-name" v-model="restoreName" type="text" class="bl-mgr-input" :placeholder="selectedArchived?.studio || 'studio-name'" maxlength="64" :disabled="busy" data-testid="backlot-restore-name">
          </div>
        </template>
      </template>

      <div v-if="dryRunLines.length" class="bl-mgr-preview" data-testid="backlot-archive-preview">
        <div v-for="(line, i) in dryRunLines" :key="i">{{ line }}</div>
      </div>
      <p v-if="error" class="bl-mgr-err" role="alert" data-testid="backlot-archive-error">{{ error }}</p>

      <div class="bl-mgr-footer">
        <button type="button" class="bl-mgr-btn" :disabled="busy" @click="open = false">{{ t('Cancel') }}</button>
        <button v-if="activeMode !== 'finish'" type="button" class="bl-mgr-btn" :disabled="busy || !hasTarget || mutationLocked" data-testid="backlot-archive-dry-run" @click="runDryRun">
          {{ busy ? t('Checking…') : t('Dry run') }}
        </button>
        <button type="button" class="bl-mgr-btn" :class="activeMode === 'delete' ? 'bl-mgr-btn-danger' : 'bl-mgr-btn-primary'" :disabled="!canCommit" data-testid="backlot-archive-commit" @click="commitAction">
          {{
            activeMode === 'finish' ? t('Finish')
            : activeMode === 'prune' ? t('Confirm prune')
            : activeMode === 'delete' ? t('Confirm delete')
            : (restoreRenamed ? t('Confirm rename & restore') : t('Restore studio'))
          }}
        </button>
      </div>
    </div>
  </AppSheet>
</template>

<script setup lang="ts">
// New Studio sheet: session context, repository browser, cast editor, and `dry_run` preview + create.
import { computed, ref, watch } from 'vue'
import type { BacklotDefaultCast, BacklotReqAction, BacklotRunnerInfo } from '#shared/backlot'
import AppSheet from '~/components/AppSheet.vue'
import SettingsChoice, { type SettingsChoiceItem } from '~/components/SettingsChoice.vue'
import BacklotCastEditor from '~/backlot/BacklotCastEditor.vue'
import BacklotReposBrowser, { type RepoEntry } from '~/backlot/BacklotReposBrowser.vue'
import type { BacklotQueueLike } from '~/backlot/archiveHelpers'
import type { BacklotReqOutcome } from '~/backlot/reqQueue'
import { useInjectedBacklot } from '~/backlot/studioSheetContext'
import { extractDryRunReportLines, slugifyStudioId, titleFromSlug } from '~/backlot/castToml'
import { toast } from '~/backlot/boot'
import './manageSheet.css'

const open = defineModel<boolean>('open', { default: false })

const props = defineProps<{
  runners?: BacklotRunnerInfo[]
  defaultCast?: BacklotDefaultCast | null
  home?: string
  sessionLabel?: string
  stopped?: boolean
  top?: boolean
  target?: { machine?: string, session?: string }
  queue?: BacklotQueueLike
  refreshCatalog?: () => Promise<void> | void
}>()

const emit = defineEmits<{ created: [studioId: string] }>()

const injected = useInjectedBacklot()
const effRunners = computed(() => props.runners ?? injected?.store?.catalog.value?.runners ?? [])
const effDefaultCast = computed(() => props.defaultCast ?? injected?.store?.catalog.value?.default_cast ?? null)
const effHome = computed(() => props.home ?? injected?.store?.catalog.value?.home ?? '')
const effQueue = computed<BacklotQueueLike | null>(() => props.queue ?? injected?.queue ?? null)
const effTarget = computed(() => {
  if (props.target) return props.target
  const tgt = injected?.store?.studioSheetTarget.value
  return tgt ? { machine: tgt.machine, ...(tgt.session !== undefined ? { session: tgt.session } : {}) } : {}
})
const contextLabel = computed(() => props.sessionLabel || (effTarget.value.machine ? `${effTarget.value.machine}/${effTarget.value.session || 'default'}` : (effTarget.value.session || t('Default session'))))

const studioId = ref('')
const title = ref('')
const repoPath = ref('')
const idTouched = ref(false)
const titleTouched = ref(false)
const mode = ref<'standard' | 'experimental'>('standard')
const initGit = ref(false)
const noGit = ref(false)
const ask = ref('')
const castToml = ref('')

const submitBusy = ref(false)
const submitError = ref('')
const dryRunPreview = ref<string[]>([])
const dryRunReady = ref(false)

const modeItems = computed<SettingsChoiceItem<'standard' | 'experimental'>[]>(() => [
  { label: t('Standard'), value: 'standard', description: t('Standard stage cadence and review loop.') },
  { label: t('Experimental'), value: 'experimental', description: t('Experimental autonomous stage options.') },
])

const canSubmit = computed(() => {
  if (props.stopped || submitBusy.value || !effQueue.value) return false
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(studioId.value.trim())) return false
  return Boolean(title.value.trim() && repoPath.value.trim() && castToml.value.trim())
})

function invalidatePreview() {
  dryRunPreview.value = []
  dryRunReady.value = false
  submitError.value = ''
}

function onSelectRepo(entry: RepoEntry) {
  repoPath.value = entry.path
  if (!idTouched.value) studioId.value = slugifyStudioId(entry.name)
  if (!titleTouched.value) title.value = titleFromSlug(entry.name)
  invalidatePreview()
}

function enqueueAsUser(action: BacklotReqAction): Promise<BacklotReqOutcome> {
  if (!effQueue.value) return Promise.resolve({ ok: false, req_id: '', ts_ms: Date.now(), code: 'write_failed', error: t('Backlot request queue is unavailable.') })
  return effQueue.value.enqueue(action, { machine: effTarget.value.machine, session: effTarget.value.session, as: 'user' })
}

function buildAction(dryRun: boolean): BacklotReqAction {
  return {
    kind: 'studio-new',
    id: studioId.value.trim(),
    title: title.value.trim(),
    repo: repoPath.value.trim(),
    cast: castToml.value,
    mode: mode.value,
    ...(noGit.value ? { no_git: true } : initGit.value ? { init: true } : {}),
    ...(ask.value.trim() ? { ask: ask.value.trim() } : {}),
    ...(dryRun ? { dry_run: true } : {}),
  }
}

async function runDryRun() {
  if (!canSubmit.value) return
  submitBusy.value = true
  submitError.value = ''
  try {
    const res = await enqueueAsUser(buildAction(true))
    if (!res.ok) {
      submitError.value = res.error || t('Dry run failed.')
      dryRunPreview.value = []
      dryRunReady.value = false
      return
    }
    const lines = extractDryRunReportLines(res.result as Record<string, unknown>)
    dryRunPreview.value = lines.length ? lines : [tl(`Ready to create ${studioId.value.trim()}`)]
    dryRunReady.value = true
  }
  finally {
    submitBusy.value = false
  }
}

async function createStudio() {
  if (!canSubmit.value) return
  submitBusy.value = true
  submitError.value = ''
  try {
    const res = await enqueueAsUser(buildAction(false))
    if (!res.ok) {
      submitError.value = res.error || t('Could not create studio.')
      return
    }
    if (props.refreshCatalog) await props.refreshCatalog()
    else if (injected) await injected.store.refresh(effTarget.value, { includeCatalog: true })
    toast(t('Studio created'), false, title.value.trim())
    emit('created', studioId.value.trim())
    open.value = false
  }
  finally {
    submitBusy.value = false
  }
}

watch(noGit, (v) => { if (v) initGit.value = false; invalidatePreview() })
watch(initGit, (v) => { if (v) noGit.value = false; invalidatePreview() })
watch([mode, castToml], () => { if (open.value) invalidatePreview() })
watch(open, (v) => { if (v) invalidatePreview() }, { immediate: true })
</script>

<template>
  <AppSheet v-model:open="open" :title="t('New studio')" wide screen :top="top">
    <form class="bl-mgr" data-testid="backlot-new-studio-sheet" @submit.prevent="createStudio">
      <div class="bl-mgr-ctx" data-testid="backlot-new-studio-context">
        <span>{{ t('Session') }}: <b>{{ contextLabel }}</b></span>
        <span v-if="effHome">· {{ effHome }}</span>
      </div>

      <BacklotReposBrowser
        :active="open"
        :selected-repo="repoPath"
        :home="effHome"
        :stopped="stopped"
        :target="effTarget"
        :queue="effQueue"
        @select="onSelectRepo"
      />

      <div class="bl-mgr-field">
        <label class="bl-mgr-label" for="bl-ns-repo">{{ t('Repository path') }}</label>
        <input id="bl-ns-repo" v-model="repoPath" type="text" class="bl-mgr-input" :placeholder="effHome ? `${effHome}/code/my-repo` : '/home/user/code/my-repo'" maxlength="512" :disabled="submitBusy" data-testid="backlot-new-studio-repo" @input="invalidatePreview">
      </div>

      <div class="bl-mgr-field">
        <label class="bl-mgr-label" for="bl-ns-id">{{ t('Studio ID') }}</label>
        <input id="bl-ns-id" v-model="studioId" type="text" class="bl-mgr-input" placeholder="acme-docs" maxlength="64" :disabled="submitBusy" data-testid="backlot-new-studio-id" @input="idTouched = true; invalidatePreview()">
      </div>

      <div class="bl-mgr-field">
        <label class="bl-mgr-label" for="bl-ns-title">{{ t('Title') }}</label>
        <input id="bl-ns-title" v-model="title" type="text" class="bl-mgr-input" :placeholder="t('Studio title')" maxlength="256" :disabled="submitBusy" data-testid="backlot-new-studio-title" @input="titleTouched = true; invalidatePreview()">
      </div>

      <SettingsChoice v-model="mode" :items="modeItems" :label="t('Studio mode')" :disabled="submitBusy" data-testid="backlot-new-studio-mode" />

      <label class="bl-mgr-switch-row">
        <span class="bl-mgr-switch-copy">
          <span class="bl-mgr-switch-title">{{ t('Initialize new Git repository') }}</span>
          <span class="bl-mgr-meta">{{ t('Run git init if the folder is not initialized yet.') }}</span>
        </span>
        <USwitch v-model="initGit" size="lg" :disabled="submitBusy" data-testid="backlot-new-studio-init" />
      </label>

      <label class="bl-mgr-switch-row">
        <span class="bl-mgr-switch-copy">
          <span class="bl-mgr-switch-title">{{ t('Plain folder (no git)') }}</span>
          <span class="bl-mgr-meta">{{ t('Create without Git worktree management.') }}</span>
        </span>
        <USwitch v-model="noGit" size="lg" :disabled="submitBusy" data-testid="backlot-new-studio-nogit" />
      </label>

      <div class="bl-mgr-field">
        <label class="bl-mgr-label" for="bl-ns-ask">{{ t('Opening ask') }}</label>
        <input id="bl-ns-ask" v-model="ask" type="text" class="bl-mgr-input" :placeholder="t('Optional opening message to Producer')" maxlength="4000" :disabled="submitBusy" data-testid="backlot-new-studio-ask" @input="invalidatePreview">
      </div>

      <BacklotCastEditor v-model="castToml" :runners="effRunners" :default-cast="effDefaultCast" :disabled="submitBusy" />

      <div v-if="dryRunPreview.length" class="bl-mgr-preview" data-testid="backlot-new-studio-preview">
        <div v-for="(line, i) in dryRunPreview" :key="i">{{ line }}</div>
      </div>

      <p v-if="submitError" class="bl-mgr-err" role="alert" data-testid="backlot-new-studio-error">{{ submitError }}</p>

      <div class="bl-mgr-footer">
        <button type="button" class="bl-mgr-btn" :disabled="submitBusy" @click="open = false">{{ t('Cancel') }}</button>
        <button type="button" class="bl-mgr-btn" :disabled="!canSubmit" data-testid="backlot-new-studio-dry-run" @click="runDryRun">
          {{ submitBusy ? t('Checking…') : t('Dry run') }}
        </button>
        <button type="submit" class="bl-mgr-btn bl-mgr-btn-primary" :disabled="!canSubmit" data-testid="backlot-new-studio-submit">
          {{ submitBusy ? t('Creating…') : (dryRunReady ? t('Confirm create') : t('Create studio')) }}
        </button>
      </div>
    </form>
  </AppSheet>
</template>

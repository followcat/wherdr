<script setup lang="ts">
// Phone-first + 920 px 2-column desktop Hollywood Call Sheet inside AppSheet:
// stopped-server command banner, overseer strip / setup card, Waiting on you,
// Studios switcher, Round-8 Exchange, and sticky Tell Hollywood footer.
import { computed, onBeforeUnmount, ref } from 'vue'
import './callSheet.css'
import BacklotCallSheetExchange from './BacklotCallSheetExchange.vue'
import BacklotCallSheetSetup from './BacklotCallSheetSetup.vue'
import BacklotCallSheetStudios from './BacklotCallSheetStudios.vue'
import BacklotCallSheetWaiting from './BacklotCallSheetWaiting.vue'
import BacklotHollywoodOpsSheet from './BacklotHollywoodOpsSheet.vue'
import BacklotManageSheet from './BacklotManageSheet.vue'
import { useBacklotRuntime } from './boot'

const runtime = useBacklotRuntime()
const {
  enabled,
  callSheetOpen,
  callSheetBucket,
  summary,
  catalog,
  loading,
  hasData,
  stoppedServer,
  hollywoodUnconfigured,
  hollywoodState,
  buckets,
  waitingItems,
  exchange,
  tellSending,
  tellError,
  busyCards,
  cardErrors,
  setupBusy,
  setupError,
  hollywoodOpsBusy,
  hollywoodOpsError,
  hollywoodSwitchStatus,
  resolvedSession, store, queue,
  openRole,
  openHollywood,
  openStudioSheet,
  closeCallSheet,
  applyCard,
  cancelCard,
  tellHollywood,
  setupHollywood,
  switchHollywood,
  cancelHollywoodSwitch,
  checkHollywoodSwitchStatus,
  restartHollywood,
} = runtime

const openModel = computed({
  get: () => enabled.value && callSheetOpen.value,
  set: (v: boolean) => { if (!v) closeCallSheet() },
})

const hollywood = computed(() => summary.value?.hollywood ?? null)
const studios = computed(() => summary.value?.studios ?? [])
const runners = computed(() => catalog.value?.runners ?? [])
const hollywoodCfg = computed(() => catalog.value?.hollywood_cfg ?? null)
const manageOpen = ref(false)
const manageTarget = computed(() => (resolvedSession.value ? { session: resolvedSession.value } : {}))
const refreshBacklotCatalog = () => store.refresh(manageTarget.value, { includeCatalog: true })

const opsMode = ref<'agent' | 'restart' | null>(null)
function openOps(mode: 'agent' | 'restart') {
  hollywoodOpsError.value = ''
  opsMode.value = mode
}
async function submitSwitchAgent(input: { runner: string, model: string, effort?: string }) {
  if (await switchHollywood(input)) opsMode.value = null
}
async function submitCancelSwitch() {
  if (await cancelHollywoodSwitch()) opsMode.value = null
}
async function submitRestartHollywood(input: { fresh: boolean, reason?: string }) {
  if (await restartHollywood(input)) opsMode.value = null
}

const copiedCmd = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null
async function copyStartCommand() {
  const cmd = stoppedServer.value?.command
  if (!cmd) return
  try {
    await navigator.clipboard?.writeText(cmd)
    copiedCmd.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedCmd.value = false
      copyTimer = null
    }, 2000)
  }
  catch {
    copiedCmd.value = false
  }
}

onBeforeUnmount(() => {
  if (copyTimer) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
})

const tellDraft = ref('')
const tellDisabled = computed(() => Boolean(stoppedServer.value) || hollywoodUnconfigured.value || tellSending.value)

async function submitTell() {
  const text = tellDraft.value.trim()
  if (!text || tellDisabled.value) return
  const ok = await tellHollywood(text)
  if (ok) tellDraft.value = ''
}
</script>

<template>
  <AppSheet
    v-model:open="openModel"
    :title="t('Hollywood')"
    wide
    screen
    data-testid="backlot-call-sheet-modal"
  >
    <div class="bl-call-sheet" data-testid="backlot-call-sheet">
      <div v-if="loading && !hasData" class="bl-cs-skeleton" data-testid="backlot-call-skeleton">
        <USkeleton class="h-12 w-full" />
        <USkeleton class="h-24 w-full" />
        <USkeleton class="h-24 w-full" />
      </div>

      <template v-else>
        <section v-if="stoppedServer" class="bl-cs-stopped" data-testid="backlot-stopped-banner" role="alert">
          <div class="bl-cs-stopped-head">
            <span class="card-state blocked" aria-hidden="true"><i /></span>
            <b>{{ t('Backlot server is stopped') }}</b>
          </div>
          <p class="bl-cs-subtext">
            {{ tl(`Start the server for session “${stoppedServer.sessionName}”, then updates resume automatically.`) }}
          </p>
          <div class="bl-cs-cmd-row">
            <code class="bl-cs-code bl-cs-cmd" data-testid="backlot-stopped-cmd">{{ stoppedServer.command }}</code>
            <button
              type="button"
              class="bl-cs-btn"
              data-testid="backlot-copy-start-cmd"
              @click="copyStartCommand"
            >
              <UIcon :name="copiedCmd ? 'i-lucide-check' : 'i-lucide-copy'" aria-hidden="true" />
              {{ copiedCmd ? t('Copied') : t('Copy') }}
            </button>
          </div>
        </section>

        <div class="bl-cs-columns">
          <div class="bl-cs-col">
            <BacklotCallSheetSetup
              v-if="hollywoodUnconfigured"
              :runners="runners"
              :stopped="Boolean(stoppedServer)"
              :busy="setupBusy"
              :error="setupError"
              @setup="setupHollywood"
            />

            <section v-else-if="hollywood" class="bl-cs-card" data-testid="backlot-hollywood-strip">
              <div class="bl-cs-strip-head">
                <div class="bl-cs-strip-top">
                  <span class="card-state" :class="hollywoodState" aria-hidden="true"><i /></span>
                  <b>{{ t('Hollywood') }}</b>
                  <span class="bl-cs-state-word">{{ hollywood.state }}</span>
                  <span v-if="hollywood.runner" class="bl-cs-meta-tag">{{ hollywood.runner }}</span>
                  <span v-if="hollywood.model" class="bl-cs-meta-tag">{{ hollywood.model }}</span>
                  <span v-if="hollywood.effort" class="bl-cs-meta-tag">{{ hollywood.effort }}</span>
                </div>
                <div class="bl-cs-strip-actions">
                  <button type="button" class="bl-cs-btn bl-cs-strip-open" data-testid="backlot-hollywood-open" @click="openHollywood">{{ t('Open') }}</button>
                  <button type="button" class="bl-cs-btn" data-testid="backlot-hollywood-agent" :disabled="Boolean(stoppedServer)" @click="openOps('agent')">{{ t('Agent…') }}</button>
                  <button type="button" class="bl-cs-btn" data-testid="backlot-hollywood-restart" :disabled="Boolean(stoppedServer)" @click="openOps('restart')">{{ t('Restart…') }}</button>
                </div>
              </div>
              <p v-if="hollywood.headline" class="bl-cs-headline" data-testid="backlot-hollywood-headline">
                {{ hollywood.headline }}
              </p>
              <p v-if="hollywood.doing" class="bl-cs-subtext" data-testid="backlot-hollywood-doing">
                {{ hollywood.doing }}
              </p>
              <div class="bl-cs-bucket-bar">
                <span>{{ tl(`${buckets.studiosCount} ${buckets.studiosCount === 1 ? 'studio' : 'studios'}`) }}</span>
                <span v-if="buckets.urgentCount" :class="{ 'tone-blocking': buckets.blockingCount > 0, 'tone-warn': buckets.blockingCount === 0 }">
                  {{ tl(`${buckets.urgentCount} urgent`) }}
                </span>
                <span v-if="buckets.asksCount" class="tone-asks">{{ tl(`${buckets.asksCount} ${buckets.asksCount === 1 ? 'ask' : 'asks'}`) }}</span>
                <span v-if="buckets.cardsCount" class="tone-cards">{{ tl(`${buckets.cardsCount} ${buckets.cardsCount === 1 ? 'card' : 'cards'}`) }}</span>
                <span v-if="buckets.readyCount" class="tone-ready">{{ tl(`${buckets.readyCount} ready`) }}</span>
              </div>
            </section>

            <BacklotCallSheetWaiting
              :items="waitingItems"
              :active-bucket="callSheetBucket"
              :busy-cards="busyCards"
              :card-errors="cardErrors"
              @open-role="(id, role) => openRole(id, role)"
              @open-hollywood="openHollywood"
              @open-studio="(id, design) => openStudioSheet(id, Boolean(design))"
              @apply-card="applyCard"
              @cancel-card="cancelCard"
            />
          </div>

          <div class="bl-cs-col">
            <BacklotCallSheetStudios
              :studios="studios"
              @open-studio="id => openStudioSheet(id)"
              @manage="manageOpen = true"
            />

            <BacklotCallSheetExchange
              :exchange="exchange"
              :tell-error="tellError"
              @open-hollywood="openHollywood"
            />
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <form class="bl-cs-tell" data-testid="backlot-tell-hollywood-form" @submit.prevent="submitTell">
        <UInput
          v-model="tellDraft"
          :placeholder="t('Tell Hollywood…')"
          :disabled="tellDisabled"
          class="bl-cs-tell-input"
          data-testid="backlot-tell-hollywood-input"
        />
        <UButton
          type="submit"
          icon="i-lucide-arrow-up"
          :aria-label="t('Send')"
          :disabled="tellDisabled || !tellDraft.trim()"
          :loading="tellSending"
          class="bl-cs-tell-send"
          data-testid="backlot-tell-hollywood-send"
        >
          {{ t('Send') }}
        </UButton>
      </form>
    </template>
  </AppSheet>

  <BacklotHollywoodOpsSheet
    :mode="opsMode" :hollywood="hollywood" :hollywood-cfg="hollywoodCfg" :runners="runners"
    :busy="hollywoodOpsBusy" :error="hollywoodOpsError" :switch-status="hollywoodSwitchStatus"
    :stopped="Boolean(stoppedServer)" @close="opsMode = null" @switch-agent="submitSwitchAgent"
    @refresh-switch-status="checkHollywoodSwitchStatus" @cancel-switch="submitCancelSwitch"
    @restart="submitRestartHollywood"
  />
  <BacklotManageSheet
    v-model:open="manageOpen" :studios="studios" :catalog="catalog" :session-label="resolvedSession ?? ''"
    :stopped="Boolean(stoppedServer)" :target="manageTarget" :queue="queue" :refresh-catalog="refreshBacklotCatalog"
  />
</template>

<style scoped>
.bl-cs-strip-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bl-call-sheet {
  display: grid;
  gap: 14px;
  width: 100%;
  min-width: 0;
}
.bl-cs-skeleton {
  display: grid;
  gap: 10px;
}
.bl-cs-columns {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}
.bl-cs-col {
  display: grid;
  gap: 14px;
  align-content: start;
  min-width: 0;
}
@media (min-width: 900px) {
  .bl-cs-columns {
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
}
:global(.hw-sheet:has(.bl-call-sheet)) {
  max-width: 100vw;
}
@media (min-width: 900px) {
  :global(.hw-sheet:has(.bl-call-sheet)) {
    width: min(920px, 92vw);
    max-height: 88vh;
  }
}
.bl-cs-stopped,
.bl-cs-card {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  background: var(--surface);
  min-width: 0;
}
.bl-cs-stopped {
  border-color: var(--rose);
  background: color-mix(in srgb, var(--rose) 8%, var(--surface));
}
.bl-cs-strip-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 10px;
  min-width: 0;
}
.bl-cs-stopped-head,
.bl-cs-strip-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}
.bl-cs-strip-top {
  flex: 1 1 13rem;
}
.bl-cs-strip-top b,
.bl-cs-stopped-head b {
  font: 600 15px/1.25 var(--display);
}
.bl-cs-state-word {
  padding: 2px 5px;
  border: 1px solid var(--line);
  color: var(--muted);
  font: 500 10px/1.2 var(--mono);
  letter-spacing: .08em;
  text-transform: uppercase;
}
.bl-cs-strip-open {
  flex: none;
}
.bl-cs-headline {
  margin: 0;
  color: var(--text);
  font: 500 13.5px/1.4 var(--sans);
  overflow-wrap: anywhere;
}
.bl-cs-bucket-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font: 500 11px/1.2 var(--mono);
  color: var(--muted);
}
.bl-cs-cmd-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.bl-cs-cmd-row .bl-cs-cmd {
  flex: 1 1 12rem;
}
.bl-cs-tell {
  display: flex;
  align-items: stretch;
  gap: 8px;
  width: 100%;
  min-width: 0;
}
.bl-cs-tell-input { flex: 1 1 auto; min-width: 0; }
.bl-cs-tell-send { flex: none; min-height: 44px; min-width: 44px; border-radius: 0; }
</style>

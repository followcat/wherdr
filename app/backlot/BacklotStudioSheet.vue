<script setup lang="ts">
// Principle-1 studio detail sheet mounted over AppSheet (:routed="true") using
// BacklotHostAdapter + BacklotReqQueue. Zero permission-prompt or terminal-control actions.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { UIcon } from '#components'
import type { BacklotCard, BacklotReqAction, BacklotRole, BacklotVisualState } from '../../shared/backlot'
import { roleVisualState, studioVisualState, studioWaitingAttentions } from '../../shared/backlot'
import AppSheet from '../components/AppSheet.vue'
import BacklotDesignDecision from '../components/BacklotDesignDecision.vue'
import BacklotDesignDocSheet from '../components/BacklotDesignDocSheet.vue'
import { t, tl } from '../utils/i18n'
import type { BacklotHostAdapter } from './adapter'
import type { BacklotEnqueueOptions, BacklotReqOutcome, createBacklotReqQueue } from './reqQueue'
import type { createBacklotStore } from './state'
import {
  fallbackBacklotRuntime,
  formatReqOutcome,
  resolveStudioHit,
  useInjectedBacklot,
} from './studioSheetContext'

const props = defineProps<{
  adapter?: BacklotHostAdapter
  store?: ReturnType<typeof createBacklotStore>
  queue?: ReturnType<typeof createBacklotReqQueue>
}>()
const emit = defineEmits<{ closed: [] }>()

const injected = useInjectedBacklot()
const fallback = (!injected && !(props.adapter && props.store && props.queue))
  ? fallbackBacklotRuntime()
  : null
const adapter = computed(() => props.adapter ?? injected?.adapter ?? fallback!.adapter)
const store = computed(() => props.store ?? injected?.store ?? fallback!.store)
const queue = computed(() => props.queue ?? injected?.queue ?? fallback!.queue)

const target = computed(() => store.value.studioSheetTarget.value)
const open = computed<boolean>({
  get: () => Boolean(target.value),
  set: (v) => {
    if (!v && target.value) {
      store.value.closeStudioSheet()
      emit('closed')
    }
  },
})

const hit = computed(() => (target.value
  ? resolveStudioHit(store.value.docsByTarget.value, adapter.value.machines(), {
      studioId: target.value.studioId,
      machine: target.value.machine,
      session: target.value.session,
      strictSession: Boolean(target.value.session),
    })
  : null))
const studio = computed(() => hit.value?.studio ?? null)
const summary = computed(() => hit.value?.summary ?? null)
const docTarget = computed(() => ({
  machine: hit.value?.machine ?? target.value?.machine ?? '',
  ...((hit.value?.session ?? target.value?.session) !== undefined
    ? { session: hit.value?.session ?? target.value?.session }
    : {}),
}))
const sheetTitle = computed(() => studio.value?.title || target.value?.studioId || t('Studio'))

const STATE_LABEL: Record<BacklotVisualState, string> = {
  working: 'Working', blocked: 'Blocked', idle: 'Ready', done: 'Done', inactive: 'Closed', unknown: 'Unknown',
}

const attentions = computed(() => (studio.value ? studioWaitingAttentions(studio.value) : []))
const roles = computed(() => studio.value?.roles ?? [])
const tasks = computed(() => studio.value?.tasks ?? [])
const cards = computed(() => {
  const s = studio.value
  if (!s) return []
  return (summary.value?.hollywood?.cards ?? []).filter(c => c.studio === s.id || c.studio === s.title)
})

const busy = ref('')
const feedback = ref<{ ok: boolean, text: string } | null>(null)
const tellRole = ref('')
const tellText = ref('')
const docFile = ref<string | null>(null)
const docOpen = ref(false)
const hasProducer = computed(() => roles.value.some(r => r.role === 'producer'))
const studioLocked = computed(() => Boolean(studio.value?.needs_upgrade))

function openDoc(file: string) {
  docFile.value = file
  docOpen.value = true
}

function openProducerReply() {
  if (studioLocked.value || !hasProducer.value) return
  tellRole.value = 'producer'
  tellText.value = ''
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="backlot-role-producer"] input')
    input?.scrollIntoView?.({ block: 'nearest' })
    input?.focus?.()
  })
}

function roleAgent(role: BacklotRole) {
  if (!studio.value) return null
  return adapter.value.resolveRoleAgent(studio.value.id, role, docTarget.value.session ?? null)
}

function canOpenRole(role: BacklotRole) {
  return roleVisualState(role) !== 'inactive' && roleAgent(role) !== null
}

async function openRole(role: BacklotRole) {
  const agent = roleAgent(role)
  if (!agent || roleVisualState(role) === 'inactive') return
  store.value.closeStudioSheet()
  await nextTick()
  await adapter.value.open(agent.id)
}

async function runEnqueue(action: BacklotReqAction, opts: BacklotEnqueueOptions = {}): Promise<BacklotReqOutcome> {
  const merged: BacklotEnqueueOptions = {
    ...docTarget.value,
    as: 'user',
    ...opts,
  }
  const outcome = await queue.value.enqueue(action, merged)
  if (outcome.ok && store.value.enabled.value) {
    await store.value.refresh({
      machine: merged.machine ?? '',
      ...(merged.session !== undefined ? { session: merged.session } : {}),
    })
  }
  return outcome
}

async function act(key: string, action: BacklotReqAction) {
  busy.value = key
  feedback.value = null
  try {
    const outcome = await runEnqueue(action)
    feedback.value = formatReqOutcome(outcome, t('Done'), t('Failed'))
    return outcome.ok
  } catch (e) {
    feedback.value = { ok: false, text: (e as Error).message }
    return false
  } finally {
    busy.value = ''
  }
}

function clearAttention(role: BacklotRole) {
  if (!studio.value || studioLocked.value) return
  if (!role.role && role.attention_seq == null) return
  void act(`clear-${role.role}`, {
    kind: 'attention-clear',
    studio: studio.value.id,
    ...(role.role ? { target: role.role } : {}),
    ...(role.attention_seq != null ? { seq: role.attention_seq } : {}),
  })
}

async function tell(role: BacklotRole) {
  const text = tellText.value.trim()
  if (!studio.value || studioLocked.value || !text) return
  const ok = await act(`tell-${role.role}`, {
    kind: 'tell',
    studio: studio.value.id,
    role: role.role,
    text,
  })
  if (ok) {
    tellRole.value = ''
    tellText.value = ''
  }
}

function cardAction(card: BacklotCard, kind: 'card-apply' | 'card-cancel') {
  void act(`${kind}-${card.id}`, { kind, id: card.id })
}

watch(() => [target.value?.machine, target.value?.session, target.value?.studioId], () => {
  busy.value = ''
  feedback.value = null
  tellRole.value = ''
  tellText.value = ''
  docOpen.value = false
  docFile.value = null
})

watch(() => [target.value?.machine, target.value?.session, store.value.enabled.value] as const, ([m, s, isOn]) => {
  if (!isOn || !target.value) return
  if (!hit.value) {
    void store.value.refresh({
      machine: m ?? '',
      ...(s !== undefined ? { session: s } : {}),
    })
  }
}, { immediate: true })

let offDoc: (() => void) | null = null
watch(() => [adapter.value, store.value.enabled.value, Boolean(target.value)] as const, ([nextAdapter, isOn, isOpen]) => {
  offDoc?.()
  offDoc = null
  if (!isOn || !isOpen) return
  offDoc = nextAdapter.onDoc((ev) => {
    const tVal = target.value
    if (!tVal || !store.value.enabled.value) return
    if (ev.name !== 'backlot' && ev.name !== 'backlot-cat') return
    if ((ev.machine ?? '') !== (tVal.machine ?? '')) return
    if (tVal.session !== undefined && ev.session !== undefined && ev.session !== tVal.session) return
    void store.value.refresh({
      machine: tVal.machine ?? '',
      ...(tVal.session !== undefined ? { session: tVal.session } : {}),
    })
  })
}, { immediate: true })
onBeforeUnmount(() => {
  offDoc?.()
  offDoc = null
})
</script>

<template>
  <AppSheet v-model:open="open" :title="sheetTitle" wide screen routed>
    <div v-if="hit && studio" class="bls" data-testid="backlot-studio-sheet">
      <div class="bls-head">
        <span class="card-state" :class="studioVisualState(studio)" :title="t(STATE_LABEL[studioVisualState(studio)])" aria-hidden="true"><i /></span>
        <div class="bls-head-text">
          <p class="bls-head-line">
            <b>{{ t(studio.state === 'finished' ? 'Finished' : 'Live') }}</b>
            <span class="bl-meta">{{ tl(`Requirement r${studio.requirement_version}`) }}</span>
            <span v-if="hit.machine" class="bl-machine">{{ hit.machineLabel }}</span>
          </p>
          <p v-if="studio.next" class="bl-meta">{{ studio.next }}</p>
        </div>
      </div>

      <p v-if="feedback" :class="feedback.ok ? 'bl-note' : 'bl-error'" :role="feedback.ok ? 'status' : 'alert'" data-testid="backlot-feedback">{{ feedback.text }}</p>

      <BacklotDesignDecision
        :target="docTarget" :studio="studio" :external-reply="hasProducer" :disabled="!!busy"
        :queue="queue" :enqueue="runEnqueue"
        @read="openDoc" @reply="openProducerReply" @acted="feedback = $event"
      />

      <section v-if="attentions.length" class="bls-block" data-testid="backlot-attentions">
        <h3 class="bls-title">{{ t('Waiting for you') }}</h3>
        <div v-for="role in attentions" :key="`att-${role.role}`" class="bls-att" :data-testid="`backlot-attention-${role.role}`">
          <span class="card-state blocked" aria-hidden="true"><i /></span>
          <div class="bls-att-text">
            <p class="bls-row-top"><b>{{ role.name }}</b><span v-if="role.attention_user" class="bl-tag">{{ t('USER') }}</span></p>
            <p class="bl-line">{{ role.attention }}</p>
            <p v-if="role.attention_detail" class="bl-line">{{ role.attention_detail }}</p>
          </div>
          <div class="bls-actions">
            <button
              v-if="role.can_answer_prompt || role.attention === 'permission prompt'"
              type="button" class="mono-btn bl-btn" :disabled="!canOpenRole(role)"
              data-testid="backlot-open-terminal" @click="openRole(role)"
            >
              <UIcon name="i-lucide-terminal" />{{ t('Open terminal') }}
            </button>
            <button
              v-if="role.attention_seq != null || role.role"
              type="button" class="mono-btn bl-btn" :disabled="studioLocked || !!busy"
              data-testid="backlot-clear" @click="clearAttention(role)"
            >
              <UIcon name="i-lucide-eraser" />{{ t('Clear') }}
            </button>
          </div>
        </div>
      </section>

      <section v-if="roles.length" class="bls-block" data-testid="backlot-cast">
        <h3 class="bls-title">{{ t('Cast') }}</h3>
        <ul class="bls-list">
          <li v-for="role in roles" :key="role.role" class="bls-role" :data-testid="`backlot-role-${role.role}`">
            <button type="button" class="bls-role-main" :disabled="!canOpenRole(role)" @click="openRole(role)">
              <span class="card-state" :class="roleVisualState(role)" aria-hidden="true"><i /></span>
              <span class="bls-role-text">
                <span class="bls-row-top">
                  <b>{{ role.name }}</b>
                  <span class="bl-meta">{{ role.role }}</span>
                  <span v-if="role.standby" class="bl-pill">{{ t('Standby') }}</span>
                  <span v-else-if="role.waiting" class="bl-pill">{{ t('Waiting') }}</span>
                </span>
                <span v-if="role.runner || role.model || role.effort" class="bl-meta">{{ [role.runner, role.model, role.effort].filter(Boolean).join(' · ') }}</span>
                <span class="bl-meta">{{ t(STATE_LABEL[roleVisualState(role)]) }}<template v-if="role.task"> · {{ role.task }}</template></span>
                <span v-if="role.failed" class="bl-line error">{{ role.failed }}</span>
                <span v-else-if="role.doing" class="bl-line">{{ role.doing }}</span>
              </span>
            </button>
            <button type="button" class="mono-btn bl-btn" :disabled="studioLocked" :aria-expanded="tellRole === role.role" data-testid="backlot-role-tell" @click="tellRole = tellRole === role.role ? '' : role.role">
              <UIcon name="i-lucide-send" />{{ t('Tell') }}
            </button>
            <form v-if="tellRole === role.role" class="bls-tell" @submit.prevent="tell(role)">
              <input v-model="tellText" class="bl-input" :placeholder="tl(`Tell ${role.name}…`)" :aria-label="tl(`Tell ${role.name}…`)" maxlength="4000" :disabled="studioLocked">
              <button type="submit" class="mono-btn bl-btn" :disabled="studioLocked || !!busy || !tellText.trim()" data-testid="backlot-tell-send">{{ t('Send') }}</button>
            </form>
          </li>
        </ul>
      </section>

      <section v-if="tasks.length" class="bls-block" data-testid="backlot-tasks">
        <h3 class="bls-title">{{ t('Tasks') }}</h3>
        <ul class="bls-list">
          <li v-for="task in tasks" :key="task.id" class="bls-task" :data-testid="`backlot-task-${task.id}`">
            <p class="bl-meta"><b>{{ task.id }}</b><span>{{ task.status }}</span><span>{{ task.priority }}</span><span v-if="task.behind">{{ t('Behind') }}</span></p>
            <p class="bl-line">{{ task.title }}</p>
            <p v-if="task.actor_name" class="bl-meta"><span v-if="task.actor_role">{{ task.actor_role }}</span><span>{{ task.actor_name }}</span></p>
            <p v-if="task.latest_verdict || task.latest_delivery != null || task.latest_checks" class="bl-meta">
              <span v-if="task.latest_verdict">{{ task.latest_verdict }}</span>
              <span v-if="task.latest_checks">{{ task.latest_checks }}</span>
              <span v-if="task.latest_delivery != null">{{ task.latest_delivery }}</span>
            </p>
          </li>
        </ul>
      </section>

      <section v-if="cards.length" class="bls-block" data-testid="backlot-hollywood-cards">
        <h3 class="bls-title">{{ t('Hollywood cards') }}</h3>
        <ul class="bls-list">
          <li v-for="card in cards" :key="card.id" class="bls-card" :data-testid="`backlot-sheet-card-${card.id}`">
            <p class="bl-meta"><b>{{ card.id }}</b><span>{{ card.action }}</span></p>
            <p class="bl-line">{{ card.why }}</p>
            <div class="bls-actions">
              <button type="button" class="mono-btn bl-btn" :disabled="!!busy" data-testid="backlot-sheet-card-apply" @click="cardAction(card, 'card-apply')">
                <UIcon name="i-lucide-check" />{{ t('Apply') }}
              </button>
              <button type="button" class="mono-btn bl-btn" :disabled="!!busy" data-testid="backlot-sheet-card-cancel" @click="cardAction(card, 'card-cancel')">
                <UIcon name="i-lucide-ban" />{{ t('Cancel') }}
              </button>
            </div>
          </li>
        </ul>
      </section>
    </div>

    <div v-else-if="target" class="bls" data-testid="backlot-studio-sheet-empty">
      <p class="bl-meta">
        {{ !store.enabled.value
          ? t('Backlot is disabled in Settings.')
          : store.loading.value
            ? t('Loading studio…')
            : (store.lastError.value || t('Studio unavailable.')) }}
      </p>
    </div>

    <BacklotDesignDocSheet
      v-model:open="docOpen" :target="docTarget" :studio="studio" :file="docFile"
      :adapter="adapter"
    />
  </AppSheet>
</template>

<style scoped>
.bls { display: grid; gap: 14px; }
.bls-head { display: flex; gap: 10px; align-items: flex-start; }
.bls-head .card-state { margin-top: 3px; }
.bls-head-text { display: grid; gap: 4px; flex: 1; min-width: 0; }
.bls-head-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 0; }
.bls-head-line b { font: 600 16px/1.3 var(--display); }
.bl-machine { padding: 2px 5px; border: 1px solid var(--line); color: var(--muted); font: 500 9.5px/1.2 var(--mono); letter-spacing: .1em; text-transform: uppercase; }
.bl-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 0; color: var(--muted); font: 400 11px/1.35 var(--mono); }
.bl-meta b { color: var(--text-2); }
.bl-line { margin: 0; color: var(--text-2); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.bl-line.error, .bl-error { color: var(--blocked); }
.bl-error, .bl-note { margin: 0; font: 400 12px/1.35 var(--mono); overflow-wrap: anywhere; }
.bl-note { color: var(--done); }
.bl-tag, .bl-pill { padding: 1px 4px; border: 1px solid var(--line); color: var(--text-2); font: 600 9px/1.2 var(--mono); letter-spacing: .12em; }
.bl-tag { border-color: var(--blocked); color: var(--blocked); }
.bl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); background: var(--surface); color: var(--text); font: inherit; cursor: pointer; touch-action: manipulation; }
.bl-btn:hover:not(:disabled) { background: var(--surface-2); }
.bl-btn:disabled { color: var(--dim); cursor: default; }
.bl-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.bls-block { display: grid; gap: 8px; }
.bls-title { margin: 0; font: 500 10.5px/1 var(--mono); letter-spacing: .16em; text-transform: uppercase; color: var(--muted); }
.bls-list { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); }
.bls-att { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: flex-start; padding: 10px 12px; background: var(--surface); }
.bls-att + .bls-att, .bls-role + .bls-role, .bls-task + .bls-task, .bls-card + .bls-card { border-top: 1px solid var(--line-soft); }
.bls-att-text { display: grid; gap: 3px; flex: 1 1 12rem; min-width: 0; }
.bls-row-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; min-width: 0; }
.bls-row-top b { overflow: hidden; font: 600 14px/1.3 var(--display); text-overflow: ellipsis; white-space: nowrap; }
.bls-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bls-role { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 8px 6px 6px; background: var(--surface); }
.bls-role-main { display: flex; flex: 1 1 12rem; gap: 10px; align-items: flex-start; min-width: 0; min-height: 44px; padding: 6px; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.bls-role-main:disabled { opacity: .5; cursor: default; }
.bls-role-main:not(:disabled):hover { background: var(--surface-2); }
.bls-role-text { display: grid; gap: 3px; min-width: 0; }
.bls-tell { display: flex; flex-basis: 100%; gap: 6px; }
.bl-input { flex: 1 1 12rem; min-width: 0; min-height: 44px; padding: 0 10px; border: 1px solid var(--line); background: var(--bg); color: var(--text); font: 400 13px/1.4 var(--mono); }
.bl-input:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.bls-task, .bls-card { display: grid; gap: 4px; padding: 10px 12px; background: var(--surface); }
</style>

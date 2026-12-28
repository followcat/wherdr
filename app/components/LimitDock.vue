<script setup lang="ts">
// Resume at reset (WHR-750, task 3): the card docked above the composer while
// the pane shows a live usage limit (Pane.usageLimit) or has an arm
// (Pane.resumeAt, server/utils/resumeAtReset.ts). States:
// - armed: "Resumes at 15:01" (the text that will be typed) or "Snoozed until 15:01", Cancel;
// - Claude continues by itself: its own resume is mirrored, Cancel sends Esc (never a second resume);
// - reset known: Snooze until reset, Resume at reset… (a confirm showing exactly what is typed);
// - reset unknown: no timer; Check limits (Codex) and Dismiss.
// A task's worker or reviewer also gets Continue with… (another agent takes its
// step, useContinueWith.ts): once picked, "Starting <agent>…" until its pane goes.
// A change of the composer draft cancels a resume, like a message would.
import type { Pane } from '#shared/types'
import { RESUME_TEXT, type ResumeMode } from '#shared/resumeAtReset'
import { resetText } from '~/utils/quotas'

const props = defineProps<{ pane: Pane }>()
const draft = useDraft(props.pane.id)
const busy = ref(false)
const confirmOpen = ref(false)
const source = ref<'continue' | 'draft'>('continue')
const text = ref(RESUME_TEXT)
// Dismissed (reset unknown): until the pane shows another limit.
const dismissed = ref<string | null>(null)

const limit = computed(() => props.pane.usageLimit)
// Cancelled here: hidden at once, before the next state shows the arm gone.
const gone = ref<number | null>(null)
const arm = computed(() => props.pane.resumeAt?.armedAt === gone.value ? undefined : props.pane.resumeAt)
const limitKey = computed(() => limit.value ? `${limit.value.program}:${limit.value.resetsAt}` : null)
const clock = (ms: number) => new Date(ms).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
const resetLabel = (ms: number) => resetText({ used: 100, minutes: 0, resetsAt: ms }, Date.now(), language) || clock(ms)
const next = computed(() => props.pane.task ? switching.value[props.pane.task] : undefined)
const other = computed(() => canContinueWith(props.pane) && !arm.value)
const state = computed(() => {
  if (next.value && props.pane.usageLimit) return 'switching'
  if (arm.value) return 'armed'
  const l = limit.value
  if (!l || props.pane.status === 'working') return null
  if (l.automatic) return 'automatic'
  if (l.resetsAt === null) return dismissed.value === limitKey.value ? null : 'unknown'
  return l.resetsAt > Date.now() ? 'offer' : null
})
const reset = computed(() => {
  const at = arm.value?.resetsAt ?? limit.value?.resetsAt
  return at ? resetLabel(at) : ''
})
const title = computed(() => {
  if (state.value === 'switching') return tl(`Starting ${kindLabel(next.value)}…`)
  if (state.value === 'armed') return arm.value!.mode === 'resume' ? tl(`Resumes at ${reset.value}`) : tl(`Snoozed until ${reset.value}`)
  if (state.value === 'automatic') return reset.value ? tl(`Claude continues by itself at ${reset.value}`) : tl('Claude continues by itself at the reset')
  return reset.value ? tl(`Usage limit reached · resets ${reset.value}`) : tl('Usage limit reached · reset time unknown')
})
const detail = computed(() => {
  if (state.value === 'armed') {
    const set = tl(`set at ${clock(arm.value!.armedAt)}`)
    return arm.value!.mode === 'resume' ? `“${arm.value!.text}” · ${set}` : `${tl('You are told when it lifts')} · ${set}`
  }
  if (state.value === 'switching') return tl('This agent stops; the new one goes on in the same worktree.')
  if (state.value === 'automatic') return tl('Cancel stops it (Esc in its terminal).')
  if (state.value === 'unknown') return tl('No timer without a reset time.')
  return tl('Sending now fails until then.')
})

async function call(fn: () => Promise<unknown>): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  try { await fn(); haptic(); return true } catch (e) { toast((e as Error).message, true); return false } finally { busy.value = false }
}
const armIt = (mode: ResumeMode, body?: string) => call(() => api('/api/resume-at-reset', { pane_id: props.pane.id, mode, ...(body ? { text: body } : {}) }))
async function cancel(quiet = false) {
  const at = arm.value?.armedAt
  if (at === undefined) return
  const r = await fetch(`/api/resume-at-reset?pane_id=${encodeURIComponent(props.pane.id)}`, { method: 'DELETE' }).catch(() => null)
  const ok = Boolean(r?.ok && (await r.json()).ok)
  if (ok) { gone.value = at; haptic() } else if (!quiet) toast(tl('Already being sent'), true)
}
const esc = () => call(() => api('/api/input', { pane_id: props.pane.id, keys: ['esc'] }))
const checkLimits = () => call(() => api('/api/quotas/refresh', { machine: props.pane.machine ?? '' }))

function openConfirm() {
  source.value = 'continue'
  text.value = RESUME_TEXT
  confirmOpen.value = true
}
// The draft is copied when chosen, then only what the field shows is sent.
watch(source, (s) => { text.value = s === 'draft' ? draft.text : RESUME_TEXT })
const sources = computed(() => [
  { label: tl('Continue'), value: 'continue' as const, icon: 'i-lucide-play' },
  { label: tl('My draft'), value: 'draft' as const, icon: 'i-lucide-pencil-line', disabled: !draft.text.trim() },
])
async function confirm() {
  const body = text.value.trim()
  if (!body || !await armIt('resume', body)) return
  confirmOpen.value = false
  // The draft moved into the resume: it is not left to be sent twice.
  if (source.value === 'draft') draft.text = ''
}
// Typing in the composer after the arm cancels a resume (the server sees sends, not drafts).
watch(() => draft.text, (now) => {
  if (arm.value?.mode === 'resume' && now.trim()) void cancel(true)
})
</script>

<template>
  <div v-if="state" class="limit-dock" :class="state" role="status" data-testid="limit-dock" :data-state="state">
    <UIcon :name="state === 'armed' ? 'i-lucide-alarm-clock' : 'i-lucide-gauge'" class="limit-dock-icon" />
    <div class="limit-dock-text">
      <b>{{ title }}</b>
      <small>{{ detail }}</small>
    </div>
    <div class="limit-dock-actions">
      <template v-if="state === 'switching'" />
      <template v-else-if="state === 'armed'">
        <UButton size="sm" color="neutral" variant="outline" class="mono-btn" data-testid="limit-cancel" @click="cancel()">{{ t('Cancel') }}</UButton>
      </template>
      <template v-else-if="state === 'automatic'">
        <UButton v-if="other" size="sm" color="neutral" variant="outline" class="mono-btn" data-testid="limit-other" @click="openContinueWith(pane as Pane & { task: string })">{{ tl('Continue with…') }}</UButton>
        <UButton size="sm" color="neutral" variant="outline" class="mono-btn" :loading="busy" data-testid="limit-esc" @click="esc">{{ t('Cancel') }}</UButton>
      </template>
      <template v-else-if="state === 'unknown'">
        <UButton v-if="limit?.program === 'codex'" size="sm" color="neutral" variant="outline" class="mono-btn" :loading="busy" data-testid="limit-check" @click="checkLimits">{{ tl('Check limits') }}</UButton>
        <UButton v-if="other" size="sm" color="neutral" variant="outline" class="mono-btn" data-testid="limit-other" @click="openContinueWith(pane as Pane & { task: string })">{{ tl('Continue with…') }}</UButton>
        <UButton size="sm" color="neutral" variant="ghost" class="mono-btn" data-testid="limit-dismiss" @click="dismissed = limitKey">{{ tl('Dismiss') }}</UButton>
      </template>
      <template v-else>
        <UButton v-if="other" size="sm" color="neutral" variant="outline" class="mono-btn" data-testid="limit-other" @click="openContinueWith(pane as Pane & { task: string })">{{ tl('Continue with…') }}</UButton>
        <UButton size="sm" color="neutral" variant="outline" class="mono-btn" :loading="busy" data-testid="limit-snooze" @click="armIt('snooze')">{{ tl('Snooze') }}</UButton>
        <UButton size="sm" color="primary" variant="solid" class="mono-btn hw-cta" data-testid="limit-resume" @click="openConfirm">{{ tl('Resume at reset…') }}</UButton>
      </template>
    </div>
    <AppSheet v-model:open="confirmOpen" :title="tl('Resume at reset')">
      <div class="limit-confirm">
        <p>{{ tl(`At ${reset}, wherdr types this once in this conversation:`) }}</p>
        <SettingsChoice v-model="source" :items="sources" :label="tl('Message to send')" />
        <UTextarea v-model="text" :rows="3" autoresize :maxrows="8" class="w-full" data-testid="limit-text" />
        <small class="muted">{{ tl('Cancelled if you write in this conversation before then, or if the reset moves.') }}</small>
        <div class="rename-actions">
          <UButton color="neutral" variant="ghost" class="sheet-btn" @click="confirmOpen = false">{{ t('Cancel') }}</UButton>
          <UButton color="primary" variant="solid" class="sheet-btn hw-cta" :disabled="!text.trim()" :loading="busy" data-testid="limit-confirm" @click="confirm">{{ tl(`Resume at ${reset}`) }}</UButton>
        </div>
      </div>
    </AppSheet>
  </div>
</template>

<style scoped>
.limit-dock { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 8px 10px 8px 12px; border: 1px solid var(--line); border-left: 3px solid var(--ochre); background: var(--surface); }
.limit-dock.armed { border-left-color: var(--accent); }
.limit-dock-icon { flex: none; width: 16px; height: 16px; color: var(--ochre); }
.limit-dock.armed .limit-dock-icon { color: var(--accent); }
.limit-dock-text { display: grid; flex: 1 1 180px; gap: 2px; min-width: 0; }
.limit-dock-text b { font-size: 13px; font-weight: 600; }
.limit-dock-text small { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.limit-dock-actions { display: flex; flex: none; gap: 8px; margin-left: auto; }
.limit-dock-actions :deep(button) { min-height: 44px; }
/* Phone: the buttons take the row under the text and share it, wrapping rather than overflowing. */
@media (max-width: 699px) {
  .limit-dock-actions { flex: 1 1 100%; flex-wrap: wrap; }
  .limit-dock-actions > :deep(button) { flex: 1 1 auto; justify-content: center; }
}
.limit-confirm { display: grid; gap: 12px; min-width: 0; }
.limit-confirm .rename-actions { margin-top: 4px; }
/* By touch: the window's choice and buttons reach 44 px too. */
@media (pointer: coarse) { .limit-confirm .rename-actions > button, .limit-confirm :deep([data-slot="item"]) { min-height: 44px; } }
</style>

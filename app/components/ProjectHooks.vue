<script setup lang="ts">
// A project's inbound webhooks (Settings › Projects › KEY › Webhooks): create
// one (name and kind), its token shown once with Copy; each hook with its kind,
// Revoke, its calls a day, and for task hooks its Start tasks automatically switch
// (off by default; turning it on asks first) and manual merge approval (turning it off asks first).
import { HOOK_NAME_MAX, HOOK_PER_DAY_MAX, HOOK_PROJECT_PER_DAY, hookPerDay, manualMergeOn, type Hook, type HookKind } from '#shared/pm/hooks'

const props = defineProps<{ project: string, name: string }>()
const list = ref<Hook[]>([])
const loaded = ref(false)
const error = ref('')
const busy = ref('')
const newName = ref('')
const newKind = ref<HookKind>('message')
// The token just created: shown until the user dismisses it, never read again.
const fresh = ref<{ name: string, token: string } | null>(null)
const KIND_LABEL: Record<HookKind, string> = { message: 'Message the coordinator', task: 'Propose a task' }
const kindItems = computed(() => (Object.keys(KIND_LABEL) as HookKind[]).map(k => ({ value: k, label: tl(KIND_LABEL[k]) })))

// Only the newest read lands: an older answer never undoes a later action.
let seq = 0
async function load() {
  const mine = ++seq
  if (!loaded.value) error.value = ''
  try {
    const { hooks } = await api<{ hooks: Hook[] }>(`/api/pm/hooks?project=${encodeURIComponent(props.project)}`)
    if (mine !== seq) return
    list.value = hooks
    loaded.value = true
  }
  catch (e) { if (mine === seq) error.value = (e as Error).message }
}
onMounted(load)

async function run(what: string, fn: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = what
  error.value = ''
  try { await fn(); await load() }
  catch (e) { error.value = (e as Error).message }
  finally { busy.value = '' }
}
const create = () => run('create', async () => {
  const r = await api<{ hook: Hook, token: string }>('/api/pm/hooks', { project: props.project, create: { name: newName.value, kind: newKind.value } })
  fresh.value = { name: r.hook.name, token: r.token }
  newName.value = ''
})
const copy = async () => {
  if (!fresh.value) return
  try { await navigator.clipboard.writeText(fresh.value.token); toast(tl('Token copied')) }
  catch { toast(tl('Copy failed: select the token instead')) }
}
const revoke = async (h: Hook) => {
  if (!(await askConfirm(tl(`Revoke ${h.name}? Calls with its token are refused from now on.`), tl('Revoke')))) return
  await run(`revoke:${h.id}`, () => api('/api/pm/hooks', { project: props.project, id: h.id, revoke: true }))
}
const setManual = async (h: Hook, on: boolean) => {
  if (!on && !(await askConfirm(tl(`Turn off manual merge approval for ${h.name}? Its tasks will then merge as the project's workflow decides, possibly with no review by you. You accept the risk of an outside service's task merging on its own.`), tl('Turn off')))) return
  await run(`merge:${h.id}`, () => api('/api/pm/hooks', { project: props.project, id: h.id, manualMerge: on }))
}
const setAutoStart = async (h: Hook, on: boolean) => {
  if (on && !(await askConfirm(tl(`Start ${h.name}'s tasks automatically? An outside service's tasks will then start agents without your Start, within the autopilot's limits and pace.`), tl('Turn on')))) return
  await run(`start:${h.id}`, () => api('/api/pm/hooks', { project: props.project, id: h.id, autoStart: on }))
}
// Saved when the field is left with another whole number; anything else shows the saved one again.
const setPerDay = async (h: Hook, e: Event) => {
  const el = e.target as HTMLInputElement, n = Number(el.value)
  if (n === hookPerDay(h)) return
  if (!Number.isInteger(n) || n < 1 || n > HOOK_PER_DAY_MAX) { el.value = String(hookPerDay(h)); return }
  await run(`cap:${h.id}`, () => api('/api/pm/hooks', { project: props.project, id: h.id, perDay: n }))
}
</script>

<template>
  <section class="ph" :data-testid="`hooks-${project}`">
    <span class="mono-label ph-head">{{ name }}<template v-if="loaded"> · {{ list.length }}</template></span>
    <p class="muted">{{ tl('An outside service (a health check, a tracker) can message the coordinator or propose a task with a webhook\'s token. What it sends is treated as untrusted.') }}</p>
    <form class="ph-new" data-testid="hook-new" @submit.prevent="create">
      <UInput v-model="newName" size="lg" :maxlength="HOOK_NAME_MAX" :placeholder="tl('Name, e.g. Health check')" :aria-label="tl('Webhook name')" data-testid="hook-name" />
      <USelect v-model="newKind" :items="kindItems" size="lg" :aria-label="tl('Kind')" data-testid="hook-kind" />
      <UButton class="hit-44" type="submit" size="lg" icon="i-lucide-plus" :loading="busy === 'create'" :disabled="!!busy || !newName.trim()" data-testid="hook-create">{{ tl('Create') }}</UButton>
    </form>
    <div v-if="fresh" class="settings-card ph-token" role="status" data-testid="hook-token">
      <p>{{ tl(`Token for ${fresh.name}: copy it now, it is not shown again.`) }}</p>
      <code class="ph-token-value" data-testid="hook-token-value">{{ fresh.token }}</code>
      <div class="ph-token-actions">
        <UButton class="hit-44" size="lg" icon="i-lucide-copy" data-testid="hook-copy" @click="copy">{{ tl('Copy') }}</UButton>
        <UButton class="hit-44" color="neutral" variant="ghost" size="lg" data-testid="hook-token-done" @click="fresh = null">{{ tl('Done') }}</UButton>
      </div>
    </div>
    <SettingsSkeleton v-if="!loaded" :rows="2" :error="error" @retry="load" />
    <ul v-else-if="list.length" class="ph-list">
      <li v-for="h in list" :key="h.id" data-testid="hook">
        <div class="ph-row">
          <div class="ph-id">
            <b>{{ h.name }}</b>
            <small class="mono-label">{{ tl(KIND_LABEL[h.kind]) }}</small>
          </div>
          <UButton class="hit-44" color="error" variant="ghost" size="lg" icon="i-lucide-trash-2" :loading="busy === `revoke:${h.id}`" :disabled="!!busy" :aria-label="tl(`Revoke ${h.name}`)" data-testid="hook-revoke" @click="revoke(h)" />
        </div>
        <label class="ph-switch">
          <UInput :model-value="hookPerDay(h)" class="hit-44 ph-cap" type="number" size="lg" :min="1" :max="HOOK_PER_DAY_MAX" :disabled="!!busy" :aria-label="tl(`Calls a day for ${h.name}`)" data-testid="hook-per-day" @change="(e: Event) => setPerDay(h, e)" />
          <span>{{ tl('Calls a day') }}<small class="muted">{{ tl(`Past that, calls are refused until midnight. All of this project's webhooks together: at most ${HOOK_PROJECT_PER_DAY}.`) }}</small></span>
        </label>
        <label v-if="h.kind === 'task'" class="ph-switch">
          <USwitch :model-value="!!h.autoStart" class="hit-44" size="lg" :disabled="!!busy" data-testid="hook-auto-start" @update:model-value="v => setAutoStart(h, v)" />
          <span>{{ tl('Start tasks automatically') }}<small class="muted">{{ h.autoStart ? tl('The engine starts its tasks within the autopilot\'s limits and pace.') : tl('Off: its tasks wait in To do until you press Start.') }}</small></span>
        </label>
        <label v-if="h.kind === 'task'" class="ph-switch">
          <USwitch :model-value="manualMergeOn(h)" class="hit-44" size="lg" :disabled="!!busy" data-testid="hook-manual-merge" @update:model-value="v => setManual(h, v)" />
          <span>{{ tl('Manual merge approval') }}<small class="muted">{{ manualMergeOn(h) ? tl('Its tasks wait for your approval before merging.') : tl('Off: the project\'s workflow decides the merge.') }}</small></span>
        </label>
      </li>
    </ul>
    <p v-else class="muted" data-testid="hooks-empty">{{ tl('No webhook yet.') }}</p>
    <p v-if="error && loaded" class="form-error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.ph { display: grid; gap: 8px; padding: 10px 16px; min-width: 0; }
.ph p { margin: 0; overflow-wrap: anywhere; }
.ph-head { color: var(--text); }
.ph-new { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; }
@media (max-width: 599px) { .ph-new { grid-template-columns: minmax(0, 1fr); } }
.ph-token { display: grid; gap: 6px; }
.ph-token-value { font-family: var(--mono); overflow-wrap: anywhere; user-select: all; color: var(--text); }
.ph-token-actions { display: flex; gap: 8px; }
.ph-list { list-style: none; margin: 0; padding: 0; }
.ph-list > li { display: grid; gap: 6px; padding: 6px 0 10px; border-top: 1px solid var(--line-soft); min-width: 0; }
.ph-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; }
.ph-id { display: grid; gap: 1px; min-width: 0; overflow-wrap: anywhere; }
.ph-id .mono-label { color: var(--accent); }
.ph-switch { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; min-height: 44px; }
.ph-switch span { display: grid; gap: 1px; }
.ph-cap { width: 88px; }
/* By touch, the buttons, switches and the calls field reach 44 × 44 px through .hit-44's
   invisible area (main.css), drawn as on the desktop. A tap on the field's area lands on
   its label, which focuses it. */
</style>

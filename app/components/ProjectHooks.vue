<script setup lang="ts">
// A project's inbound webhooks (Settings › Projects › KEY › Webhooks): create
// one (name and kind), its token shown once with Copy; each hook with its kind,
// its manual merge approval switch (task hooks; turning it off asks first) and Revoke.
import { HOOK_NAME_MAX, manualMergeOn, type Hook, type HookKind } from '#shared/pm/hooks'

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

async function load() {
  if (!loaded.value) error.value = ''
  try { ({ hooks: list.value } = await api<{ hooks: Hook[] }>(`/api/pm/hooks?project=${encodeURIComponent(props.project)}`)); loaded.value = true }
  catch (e) { error.value = (e as Error).message }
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
</script>

<template>
  <section class="ph" :data-testid="`hooks-${project}`">
    <span class="mono-label ph-head">{{ name }}<template v-if="loaded"> · {{ list.length }}</template></span>
    <p class="muted">{{ tl('An outside service (a health check, a tracker) can message the coordinator or propose a task with a webhook\'s token. What it sends is treated as untrusted.') }}</p>
    <form class="ph-new" data-testid="hook-new" @submit.prevent="create">
      <UInput v-model="newName" size="lg" :maxlength="HOOK_NAME_MAX" :placeholder="tl('Name, e.g. Health check')" :aria-label="tl('Webhook name')" data-testid="hook-name" />
      <USelect v-model="newKind" :items="kindItems" size="lg" :aria-label="tl('Kind')" data-testid="hook-kind" />
      <UButton type="submit" size="lg" icon="i-lucide-plus" :loading="busy === 'create'" :disabled="!!busy || !newName.trim()" data-testid="hook-create">{{ tl('Create') }}</UButton>
    </form>
    <div v-if="fresh" class="settings-card ph-token" role="status" data-testid="hook-token">
      <p>{{ tl(`Token for ${fresh.name}: copy it now, it is not shown again.`) }}</p>
      <code class="mono-label">{{ fresh.token }}</code>
      <div class="ph-token-actions">
        <UButton size="lg" icon="i-lucide-copy" data-testid="hook-copy" @click="copy">{{ tl('Copy') }}</UButton>
        <UButton color="neutral" variant="ghost" size="lg" data-testid="hook-token-done" @click="fresh = null">{{ tl('Done') }}</UButton>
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
          <UButton color="error" variant="ghost" size="lg" icon="i-lucide-trash-2" :loading="busy === `revoke:${h.id}`" :disabled="!!busy" :aria-label="tl(`Revoke ${h.name}`)" data-testid="hook-revoke" @click="revoke(h)" />
        </div>
        <label v-if="h.kind === 'task'" class="ph-merge">
          <USwitch :model-value="manualMergeOn(h)" size="lg" :disabled="!!busy" data-testid="hook-manual-merge" @update:model-value="v => setManual(h, v)" />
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
.ph-token code { overflow-wrap: anywhere; user-select: all; color: var(--text); }
.ph-token-actions { display: flex; gap: 8px; }
.ph-list { list-style: none; margin: 0; padding: 0; }
.ph-list > li { display: grid; gap: 6px; padding: 6px 0 10px; border-top: 1px solid var(--line-soft); min-width: 0; }
.ph-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; }
.ph-id { display: grid; gap: 1px; min-width: 0; overflow-wrap: anywhere; }
.ph-id .mono-label { color: var(--accent); }
.ph-merge { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; }
.ph-merge span { display: grid; gap: 1px; }
</style>

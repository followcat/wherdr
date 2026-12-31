<script setup lang="ts">
// An agent's `ui action` button in its reply (shared/uiActions.ts), mounted by
// ChatMarkdown in place of its `action <id>` line. It reads the card from the
// server (never what the agent wrote); only this click runs it, through
// POST /api/ui/act, which checks again that the task still waits the same way.
// After: the outcome line; changed since: nothing runs, the task opens instead.
// A task's card says what is decided (its id and title, what the button does)
// and lets the user look first: its sheet, its screenshots (as `ui show shots`).
// Both read live from the server (useBoardCard); looking never runs the action.
// A proposed setting change (kind 'setting'): before → after and the user's
// message behind it, Show me (highlights the setting), Cancel and Apply. A
// proposed project change (kind 'change'): the lines of its dry run instead;
// several projects (`v2 import`, change.picks): a checkbox per project (on as
// the command asked, none for one that cannot be added) and one to start their
// coordinators; the outcome then lists each project. Proposed while project
// management was off (change.pm): a "Turn on project management" checkbox,
// on, that the Apply needs. A proposed theme (kind 'theme'): its swatches and
// sample in the current mode with the contrast check, Edit in editor (opens it
// unsaved), Cancel and Apply (saves and picks it; refused at the limit).
import { defaultChoice, stepDoes, type UiCard } from '#shared/uiActions'
import { appRoute } from '#shared/appLinks'
import { shotMode, shotSet } from '#shared/pm/shots'
import { uiTargetLink } from '#shared/uiTargets'
import { CUSTOM_THEMES_MAX, readThemeFile } from '~/utils/customThemes'

const props = defineProps<{ id: string }>()
const card = ref<UiCard | null | undefined>(undefined)
const busy = ref<'' | 'run' | 'cancel'>('')
const router = useRouter()
const value = (v?: string) => (v === undefined ? t('default') : v === '1' ? t('on') : v === '0' ? t('off') : v)
// The proposal (a setting, a project change or a theme) and its target, if any.
const proposal = computed(() => card.value?.setting ?? card.value?.change ?? card.value?.theme)
function showMe() {
  const p = proposal.value, target = card.value?.theme ? 'appearance.theme' : p && 'target' in p ? p.target : undefined
  router.push(appRoute(target ? uiTargetLink(target, card.value?.change?.project) : '#/settings'))
}
const error = ref('')
// A proposed theme as the app reads it (the server checked it), shown in the current mode.
const theme = computed(() => {
  const th = card.value?.theme ? readThemeFile(card.value.theme.file, 'proposed') : null
  return typeof th === 'string' ? null : th
})
const themeShown = computed(() => theme.value && themeVariant(theme.value, activeTheme.value.light))
const SWATCHES = ['bg', 'surface', 'line', 'text', 'muted', 'accent', 'green', 'ochre', 'rose'] as const
const themesFull = computed(() => !!card.value?.theme && customThemes.value.length >= CUSTOM_THEMES_MAX)
const editorOpen = ref(false)
// The checkboxes of a several-projects card: the keys to add, and whether to start their coordinators.
const picked = ref<string[]>([])
const start = ref(true)
const pm = ref(true)
watch(() => card.value?.change?.picks, () => { const c = defaultChoice(card.value?.change ?? {}); picked.value = c.picks; start.value = c.start; pm.value = c.pm }, { immediate: true })

async function load() {
  try {
    const read = (await api<{ card: UiCard }>(`/api/ui/card?id=${encodeURIComponent(props.id)}`)).card
    if (card.value?.state !== 'done') card.value = read // a read sent before the click never undoes it
  }
  catch { card.value = null }
}
const onShow = () => { if (!document.hidden && card.value?.state === 'open') load() }
onMounted(() => { load(); document.addEventListener('visibilitychange', onShow) })
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onShow))

// The task as it stands now: undefined until read, null when unknown or unreadable.
const live = useBoardCard(() => card.value?.task ?? '')
const waiting = computed(() => card.value?.state === 'open' && card.value.kind !== 'open')
const does = computed(() => (!waiting.value || !live.value ? '' : card.value!.kind === 'resume' ? RESUME_MEANING.continue : stepDoes(live.value) ?? ''))
// The task moved on: is the button still good?
watch(() => live.value && `${live.value.state?.at}:${live.value.state?.since}:${live.value.stopped?.at}`, (now, was) => { if (was && now && !busy.value && card.value?.state === 'open') load() })
// Its screenshots as UiShowShots shows them: each step's, else the images of its folder.
const stepShots = computed(() => (live.value?.plan ?? []).reduce((n, s) => n + shotSet('', live.value!.state?.shots?.[s.id] ?? [], shotMode(s)).length, 0))
const folderShots = ref(0)
watch(() => (waiting.value && live.value && !stepShots.value ? live.value.id : ''), async (id) => {
  folderShots.value = 0
  if (id) folderShots.value = (await api<{ files: string[] }>(`/api/pm/shots-folder?task=${encodeURIComponent(id)}`).catch(() => null))?.files?.length ?? 0
}, { immediate: true })
const shots = computed(() => stepShots.value || folderShots.value)
const showShots = () => { uiShown.value = { type: 'ui-show', pane: curPane.value || '', what: 'shots', arg: card.value!.shown, by: card.value!.by } }

async function act(cancel = false) {
  const c = card.value
  if (!c || busy.value) return
  if (c.kind === 'open') return openTaskSheet(c.shown)
  busy.value = cancel ? 'cancel' : 'run'
  error.value = ''
  try {
    const choice = c.change?.picks && !cancel ? { picks: picked.value, start: start.value, pm: pm.value } : {}
    card.value = (await api<{ card: UiCard }>('/api/ui/act', { id: c.id, ...(cancel ? { cancel } : {}), ...choice })).card
    if (!c.setting && !c.change) taskChanged()
  }
  catch (e) { error.value = (e as Error).message; load() }
  finally { busy.value = '' }
}
</script>

<template>
  <div class="action-card" :class="[card?.state ?? 'off', { 'for-task': card?.task }]" data-testid="action-card">
    <span class="action-by">{{ !card ? t('Action') : card.setting ? tl(`Setting change proposed · by ${card.by}`) : card.theme ? tl(`Theme proposed · by ${card.by}`) : card.change ? tl(`Change proposed · by ${card.by}`) : tl(`${card.by} suggests`) }}</span>
    <p v-if="card === undefined" class="action-line">{{ t('Loading…') }}</p>
    <p v-else-if="!card" class="action-line">{{ t('This action is no longer available') }}</p>
    <template v-else-if="proposal">
      <span class="action-task">{{ card.label }}</span>
      <p v-if="card.setting" class="action-change" data-testid="setting-change"><span>{{ value(card.setting.before) }}</span><UIcon name="i-lucide-arrow-right" /><b>{{ value(card.setting.after) }}</b></p>
      <div v-else-if="card.theme" class="action-theme" data-testid="theme-proposal">
        <template v-if="themeShown && card.state === 'open'">
          <div class="action-swatches"><i v-for="k in SWATCHES" :key="k" :title="k" :style="{ background: themeShown.c[k] }" /></div>
          <ThemeSample :variant="themeShown" />
        </template>
        <ThemeEditor v-if="theme" v-model:open="editorOpen" :base="theme" />
      </div>
      <div v-else-if="card.change!.picks && card.state === 'open'" class="action-picks" data-testid="change-picks">
        <label v-for="(l, i) in card.change!.lines" :key="i" class="action-pick" :class="{ off: !card.change!.picks[i] }">
          <input v-if="card.change!.picks[i]" v-model="picked" type="checkbox" :value="card.change!.picks[i]">
          <UIcon v-else name="i-lucide-circle-slash" />
          <span>{{ l }}</span>
        </label>
        <label class="action-pick action-start"><input v-model="start" type="checkbox" data-testid="change-start"><span>{{ t('Start their coordinators') }}</span></label>
        <label v-if="card.change!.pm" class="action-pick action-start"><input v-model="pm" type="checkbox" data-testid="change-pm"><span>{{ tl('Turn on project management') }}</span></label>
      </div>
      <ul v-else class="action-lines" data-testid="change-lines"><li v-for="(l, i) in card.change!.lines" :key="i">{{ l }}</li></ul>
      <p v-if="proposal.said" class="action-line">{{ t('After your message:') }} “{{ proposal.said }}”</p>
      <p v-if="themesFull && card.state === 'open'" class="action-line" data-testid="theme-full">{{ tl(`At most ${CUSTOM_THEMES_MAX} custom themes: delete one in the theme editor (Settings › Appearance) first`) }}</p>
      <div v-if="card.state === 'open'" class="action-row">
        <UButton v-if="card.theme" color="neutral" variant="outline" size="lg" icon="i-lucide-palette" data-testid="theme-edit" @click="editorOpen = true">{{ tl('Edit in editor') }}</UButton>
        <UButton v-if="card.setting || themesFull || ('target' in proposal && proposal.target)" color="neutral" variant="ghost" size="lg" icon="i-lucide-locate-fixed" data-testid="setting-show" @click="showMe">{{ t('Show me') }}</UButton>
        <span class="action-gap" />
        <UButton color="neutral" variant="outline" size="lg" :loading="busy === 'cancel'" :disabled="busy !== ''" data-testid="setting-cancel" @click="act(true)">{{ t('Cancel') }}</UButton>
        <UButton color="primary" size="lg" :loading="busy === 'run'" :disabled="busy !== '' || themesFull || (!!card.change?.picks && (!picked.length || (!!card.change.pm && !pm)))" data-testid="setting-apply" @click="act()">{{ t('Apply') }}</UButton>
      </div>
      <p v-else-if="card.state === 'stale'" class="action-line" data-testid="action-stale">{{ card.setting ? t('This setting changed since: nothing was applied') : t('This changed since: nothing was applied') }}</p>
      <p v-else class="action-outcome" :class="{ no: card.state === 'dismissed' }" :title="fmtDateTime(card.outcome?.at ?? card.at)" data-testid="action-outcome">
        <UIcon :name="card.state === 'done' ? 'i-lucide-check' : 'i-lucide-x'" />{{ card.outcome?.text }} · {{ fmtTime(card.outcome?.at ?? card.at) }}
      </p>
      <ul v-if="card.outcome?.lines" class="action-lines" data-testid="change-outcome"><li v-for="(l, i) in card.outcome.lines" :key="i">{{ l }}</li></ul>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    </template>
    <template v-else>
      <p class="action-about"><span class="action-task">{{ card.shown }}</span> <span v-if="live" data-testid="action-title">{{ live.title }}</span></p>
      <p v-if="does" class="action-line" data-testid="action-does">{{ tl(does) }}</p>
      <p v-if="card.state === 'done'" class="action-outcome" :title="fmtDateTime(card.outcome?.at ?? card.at)" data-testid="action-outcome">
        <UIcon name="i-lucide-check" />{{ card.outcome?.text ?? t('Done by you') }} · {{ fmtTime(card.outcome?.at ?? card.at) }}
      </p>
      <p v-else-if="card.state !== 'open'" class="action-line" data-testid="action-stale">{{ t('This changed since') }}</p>
      <div class="action-choose">
        <div v-if="card.state !== 'open' || waiting" class="action-look">
          <UButton color="neutral" variant="outline" size="lg" icon="i-lucide-square-arrow-out-up-right" trailing-icon="i-lucide-chevron-right" data-testid="action-open-task" @click="openTaskSheet(card.shown)">{{ t('Open the task') }}</UButton>
          <UButton v-if="waiting && shots" color="neutral" variant="outline" size="lg" icon="i-lucide-images" trailing-icon="i-lucide-chevron-right" data-testid="action-shots" @click="showShots">{{ tl(`Screenshots (${shots})`) }}</UButton>
        </div>
        <UButton v-if="card.state === 'open'" color="primary" size="lg" class="action-main" :loading="busy !== ''" :disabled="busy !== '' || live === undefined" data-testid="action-card-run" @click="act()">{{ card.label }}</UButton>
      </div>
      <p v-if="card.state === 'open' && (error || card.refused)" class="form-error" role="alert" data-testid="action-refused">{{ error || card.refused }}</p>
    </template>
  </div>
</template>

<style scoped>
.action-card { display: grid; gap: 6px; min-width: 0; padding: 10px 12px; border: 1px solid var(--line); border-left: 3px solid var(--blocked); background: var(--surface); }
.action-card:not(.open) { border-left-color: var(--line); }
.action-by { font: 500 11px/1.4 var(--font-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--text-2); overflow-wrap: anywhere; }
.action-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.action-task { font: 600 14px/1.4 var(--font-mono); overflow-wrap: anywhere; }
.action-about { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
/* Looking first, the one filled button last, at the right. */
.action-choose, .action-look { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.action-main { margin-left: auto; }
.action-line { margin: 0; color: var(--text-2); overflow-wrap: anywhere; }
.action-change { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; font: 13px/1.4 var(--font-mono); overflow-wrap: anywhere; }
.action-change > span { color: var(--text-2); }
.action-lines { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; font: 13px/1.4 var(--font-mono); overflow-wrap: anywhere; }
.action-gap { flex: 1 1 0; }
.action-theme { display: grid; gap: 8px; min-width: 0; }
.action-swatches { display: flex; flex-wrap: wrap; gap: 4px; }
.action-swatches i { width: 24px; height: 24px; border: 1px solid var(--line); }
.action-picks { display: grid; min-width: 0; font: 13px/1.4 var(--font-mono); }
.action-pick { display: flex; align-items: center; gap: 10px; min-height: 44px; min-width: 0; overflow-wrap: anywhere; cursor: pointer; }
.action-pick > input, .action-pick > .iconify { width: 21px; height: 21px; flex: none; accent-color: var(--accent); }
.action-pick.off { color: var(--muted); cursor: default; }
.action-start { border-top: 1px solid var(--line); font-family: var(--font-sans); }
.action-outcome.no { color: var(--muted); }
.action-outcome { display: flex; align-items: center; gap: 6px; margin: 0; font: 12px/1.4 var(--font-mono); color: var(--green); overflow-wrap: anywhere; }
@media (max-width: 599px), (pointer: coarse) { .action-choose :deep(button), .action-main { min-height: 44px; } }
/* On a phone, what to look at is full-width rows (as MenuSheet's), the main button under them. */
@media (max-width: 599px) {
  .action-look { flex: 1 0 100%; gap: 0; }
  .action-look > :deep(button) { width: 100%; min-height: 52px; }
  .action-look > :deep(button + button) { margin-top: -1px; }
  .action-look > :deep(button > :last-child) { margin-left: auto; }
}
@media (max-width: 599px) { .action-row > :deep(button) { flex: 1 1 auto; } .action-gap { display: none; } }
</style>

<script setup lang="ts">
// Add a task from the board: a GitHub issue or pull request link that fills the
// project, title and description (never adds, never starts), its project (the board's when filtered on one),
// title, type (each with its steps in one line), weight (Auto: its type's),
// description (markdown), the tasks of the same project it starts after, and Start now. The board reloads
// at once; a refused start is said there, the task stays added.
import type { BoardProject, Card } from '#shared/pm/board'
import type { Task } from '#shared/pm/run'
import { WEIGHTS, type Weight } from '#shared/pm/workflow'
import { DESCRIPTION_MAX, TITLE_MAX, parseGithubLink, type GithubFill } from '#shared/pm/githubLink'
import { projectOption } from '~/utils/projectOption'

const AUTO = 'auto'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ projects: Pick<BoardProject, 'key' | 'label' | 'color' | 'name' | 'kind' | 'types'>[], cards: Pick<Card, 'id' | 'project' | 'phase' | 'shown' | 'title'>[], project?: string }>()
const emit = defineEmits<{ added: [task: Task, refused?: string] }>()

const project = ref(props.project ?? '')
const title = ref('')
const type = ref('')
const description = ref('')
const weight = ref<Weight | typeof AUTO>(AUTO)
const after = ref<string[]>([])
const startNow = ref(false)
const busy = ref(false)
const error = ref('')
const tried = ref(false) // the field errors show once the user tried to add

const projectPick = noneModel(project)
const projectItems = computed(() => [{ label: tl('Pick a project', 'Choisis un projet'), value: NONE, disabled: true }, ...props.projects.map(p => projectOption(p))])
const feature = computed(() => props.projects.find(p => p.key === project.value)?.kind === 'workspace') // a workspace's task: a feature, no agent
const types = computed(() => props.projects.find(p => p.key === project.value)?.types ?? [])
const typeItems = computed(() => types.value.map(x => ({ label: x.id, value: x.id, description: x.plan })))
const plan = computed(() => types.value.find(x => x.id === type.value)?.plan)
const WEIGHT_LABELS: Record<Weight, string> = { light: tl('Light'), standard: tl('Standard'), heavy: tl('Heavy') }
const weightItems = computed(() => {
  const auto = types.value.find(x => x.id === type.value)?.weight
  return [{ label: auto ? `${tl('Auto')}: ${auto}` : tl('Auto'), value: AUTO }, ...WEIGHTS.map(w => ({ label: WEIGHT_LABELS[w], value: w }))]
})
const afterItems = computed(() => props.cards.filter(c => c.project === project.value && c.phase !== 'done').map(c => ({ label: `${c.shown} · ${c.title}`, value: c.id })))
// A new project: its first type, and no 'after' from another project.
watch(project, () => { type.value = types.value[0]?.id ?? ''; after.value = [] }, { immediate: true })

// The GitHub link: read once it stands still, an older answer dropped as soon as
// the link changes. Each text the user typed (not what a link filled, or changed
// while it was read) is kept until they ask for GitHub's.
type Texts = Pick<GithubFill, 'title' | 'description'>
const link = ref('')
const reading = ref(false)
const linkError = ref('')
const canRetry = ref(false)
const filled = ref<Texts & { cut: boolean }>({ title: '', description: '', cut: false })
const held = ref<Partial<Texts>>({}) // GitHub's texts not put over the user's
const several = ref<string[]>([]) // the names of the projects of this repository, when more than one
const texts = { title, description }
const heldText = computed(() => {
  const keys = Object.keys(held.value)
  return keys.length === 2 ? tl('Your title and description are kept.') : keys[0] === 'title' ? tl('Your title is kept.') : keys.length ? tl('Your description is kept.') : ''
})
const cut = computed(() => filled.value.cut && description.value === filled.value.description)
let wait: ReturnType<typeof setTimeout> | undefined
let asking: AbortController | undefined
function dropRead() {
  clearTimeout(wait)
  asking?.abort()
  asking = undefined
  reading.value = canRetry.value = false
  linkError.value = ''
  held.value = {}
  several.value = []
}
onBeforeUnmount(dropRead)
watch(link, () => { dropRead(); if (link.value.trim()) wait = setTimeout(readLink, 300) })

function use(key: keyof Texts, text: string) {
  texts[key].value = text
  filled.value[key] = text
}
function useHeld() {
  for (const [k, text] of Object.entries(held.value)) use(k as keyof Texts, text)
  held.value = {}
}
async function readLink() {
  dropRead()
  const from = parseGithubLink(link.value)
  if (!from) { linkError.value = tl('Not a GitHub issue or pull request link'); return }
  const mine = asking = new AbortController(), before = { project: project.value, title: title.value, description: description.value }
  reading.value = true
  try {
    const got = await api<GithubFill>(`/api/pm/github-link?url=${encodeURIComponent(from.url)}`, undefined, mine.signal)
    if (asking !== mine) return
    const found = props.projects.filter(p => got.projects.includes(p.key))
    if (found.length > 1) several.value = found.map(p => p.name)
    if (project.value === before.project && !found.some(p => p.key === project.value)) project.value = found.length === 1 ? found[0]!.key : ''
    filled.value.cut = got.cut
    for (const k of ['title', 'description'] as const) {
      const now = texts[k].value
      if (now === got[k]) filled.value[k] = now
      else if (now !== before[k] || (now.trim() && now !== filled.value[k])) held.value[k] = got[k]
      else use(k, got[k])
    }
  }
  catch (e) { if (asking === mine) { linkError.value = (e as Error).message; canRetry.value = true } }
  finally { if (asking === mine) reading.value = false }
}

const problems = computed(() => ({
  project: !project.value ? tl('Pick a project', 'Choisis un projet') : '',
  title: !title.value.trim() ? tl('Give it a title', 'Donne-lui un titre') : title.value.trim().length > TITLE_MAX ? tl('200 characters at most', '200 caractères au plus') : '',
  type: project.value && !type.value ? tl('This project has no task type: pick a template in Settings › Projects', 'Ce projet n’a aucun type de tâche : choisis un modèle dans Réglages › Projets') : '',
}))
const valid = computed(() => !Object.values(problems.value).some(Boolean))
const shown = (k: keyof typeof problems.value) => (tried.value ? problems.value[k] : '')

async function add() {
  tried.value = true
  if (!valid.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const { task } = await api<{ task: Task }>('/api/pm/task', {
      project: project.value, title: title.value.trim(), type: type.value, description: description.value,
      ...(parseGithubLink(link.value) ? { github: link.value.trim() } : {}),
      ...(weight.value !== AUTO && !feature.value ? { weight: weight.value } : {}),
      ...(after.value.length && !feature.value ? { after: after.value.join(',') } : {}),
    })
    let refused: string | undefined
    if (startNow.value && !after.value.length && !feature.value) await startTaskApi(task.id).catch((e: Error) => { refused = e.message })
    emit('added', task, refused)
    open.value = false
  }
  catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
</script>

<template>
  <AppSheet v-model:open="open" :title="tl('Add a task', 'Ajouter une tâche')" tall>
    <form id="add-task" class="sheet-form" data-testid="add-task" novalidate @submit.prevent="add">
      <KeyWord word="task" class="add-task-word" />
      <label class="field-label" for="add-task-link">{{ tl('GitHub link') }} <span class="muted">{{ tl('(optional)', '(facultatif)') }}</span></label>
      <UInput id="add-task-link" v-model="link" size="xl" class="w-full" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" :placeholder="tl('Issue or pull request URL')" data-testid="add-task-link" />
      <div role="status">
        <p v-if="reading" class="muted add-task-note" data-testid="add-task-reading">{{ tl('Reading it from GitHub…') }}</p>
        <p v-else-if="linkError" class="form-error" data-testid="add-task-link-error">{{ linkError }}</p>
        <p v-if="heldText" class="muted add-task-note" data-testid="add-task-kept">{{ heldText }}</p>
      </div>
      <UButton v-if="canRetry" color="neutral" variant="outline" size="xl" class="mono-btn hit-44 add-task-link-btn" icon="i-lucide-refresh-cw" data-testid="add-task-retry" @click="readLink">{{ tl('Try again') }}</UButton>
      <UButton v-if="heldText" color="neutral" variant="outline" size="xl" class="mono-btn hit-44 add-task-link-btn" icon="i-lucide-replace" data-testid="add-task-replace" @click="useHeld">{{ tl('Replace with GitHub’s') }}</UButton>

      <label class="field-label">{{ tl('Project', 'Projet') }}</label>
      <ProjectSelect v-model="projectPick" :items="projectItems" size="xl" class="w-full" :aria-label="tl('Project', 'Projet')" data-testid="add-task-project" />
      <p v-if="several.length" class="muted add-task-note" data-testid="add-task-several">{{ tl(`Several projects use this repository: ${several.join(', ')}. Pick the right one.`) }}</p>
      <p v-if="shown('project')" class="form-error" data-testid="add-task-error">{{ shown('project') }}</p>

      <label class="field-label" for="add-task-title">{{ tl('Title', 'Titre') }}</label>
      <UInput id="add-task-title" v-model="title" size="xl" class="w-full" :maxlength="TITLE_MAX" data-testid="add-task-title" />
      <p v-if="shown('title')" class="form-error" data-testid="add-task-error">{{ shown('title') }}</p>

      <template v-if="project">
        <label class="field-label">{{ tl('Type', 'Type') }}</label>
        <USelect v-if="typeItems.length" v-model="type" :items="typeItems" size="xl" class="w-full" :aria-label="tl('Type', 'Type')" data-testid="add-task-type" />
        <p v-if="plan" class="muted add-task-plan mono" data-testid="add-task-plan">{{ plan }}</p>
        <p v-if="problems.type" class="form-error" data-testid="add-task-error">{{ problems.type }}</p>

        <template v-if="!feature">
          <label class="field-label">{{ tl('Weight') }}</label>
          <USelect v-model="weight" :items="weightItems" size="xl" class="w-full" :aria-label="tl('Weight')" data-testid="add-task-weight" />
        </template>
      </template>

      <label class="field-label" for="add-task-description">{{ tl('Description', 'Description') }} <span class="muted">{{ tl('(optional, markdown)', '(facultatif, markdown)') }}</span></label>
      <UTextarea id="add-task-description" v-model="description" :rows="4" autoresize :maxrows="12" size="xl" class="w-full" :maxlength="DESCRIPTION_MAX" data-testid="add-task-description" />
      <p v-if="cut" class="muted add-task-note" data-testid="add-task-cut">{{ tl('GitHub’s text was too long: it is cut to fit here.') }}</p>

      <template v-if="afterItems.length && !feature">
        <label class="field-label">{{ tl('After', 'Après') }} <span class="muted">{{ tl('(optional)', '(facultatif)') }}</span></label>
        <USelect v-model="after" :items="afterItems" multiple size="xl" class="w-full" :placeholder="tl('Starts once these are done', 'Démarre une fois celles-ci terminées')" :aria-label="tl('After', 'Après')" data-testid="add-task-after" />
      </template>

      <label v-if="!feature" class="toggle-row">
        <span><b>{{ tl('Start now', 'Lancer tout de suite') }}</b><small>{{ after.length ? tl('it starts once the tasks above are done', 'elle démarre une fois les tâches ci-dessus terminées') : tl('its agent starts on the first step', 'son agent démarre sur la première étape') }}</small></span>
        <USwitch v-model="startNow" :disabled="!!after.length" size="xl" data-testid="add-task-start" />
      </label>
    </form>
    <template #footer>
      <div class="sheet-form">
        <p v-if="error" class="form-error" role="alert" data-testid="add-task-refused">{{ error }}</p>
        <UButton type="submit" form="add-task" block size="xl" color="primary" class="hw-cta" icon="i-lucide-plus" :loading="busy" data-testid="add-task-submit">
          {{ startNow && !after.length && !feature ? tl('Add and start', 'Ajouter et lancer') : tl('Add the task', 'Ajouter la tâche') }}
        </UButton>
      </div>
    </template>
  </AppSheet>
</template>

<style scoped>
.add-task-plan { margin: 6px 2px 0; font-size: 12px; overflow-wrap: anywhere; }
.add-task-note { margin: 8px 2px 0; font-size: 13px; overflow-wrap: anywhere; }
.add-task-link-btn { margin-top: 10px; }
.add-task-word { margin: 0 2px 10px; }
</style>

<script setup lang="ts">
// New agent (Claude, Codex) or terminal: folder (browser + recent ones),
// conversation resume, first message. With project management on, also a
// project: open or start its coordinator, or add one (NewProjectForm), not in a new tab;
// or, its Workspace side, a workspace (WorkspaceForm, as in Settings), the
// sheet's machine checked first.
// Several machines: choice of the machine, its folders and recent ones.
// "New tab" (`newTabSpace`): a new terminal labelled for that space, on its
// machine. "Split with agent…" (`splitAgentPane`): the new agent goes to the right of that
// pane in its tab, on its machine, in its folder by default. "New agent" on a
// selected passage (`newAgentQuote`, quote mode): the same split, "Ask in a new
// agent", the source's program picked and the quote in the first message, drawn
// as in the composer (utils/quoteMirror.ts); on a phone Launch opens the new
// conversation instead of the tab.
// On the phone it opens full screen, Launch pinned at the bottom.
import type { MachineConfig, Pane, QueuedMessage } from '#shared/types'
import { shortHome, type ProjectDraft } from '#shared/pm/newProject'
import { machineOf } from '#shared/ids'
import { selectedAgentKind, visibleAgentKinds } from '~/utils/agentChoices'
import { newTerminalSize } from '~/utils/viewerGrid'
import type { SplitResult } from '~/composables/useSpaces'
import { quotesIn } from '~/utils/questionReply'
import { attachQuoteMirror } from '~/utils/quoteMirror'

const open = newAgentOpen
const kind = ref<string>('')
const dir = ref<string | null>(null)
const resume = ref(false)
const prompt = ref('')
// Typed as the user wants it (spaces too): the new space's name, or the
// pane's in an existing space. The server derives Herdr's agent id from it.
const name = ref('')
const proxy = ref('')
const error = ref<string | null>(null)
const launching = ref(false)
const browsing = ref(false)
const coordinator = ref(false)
const coordProject = ref('')
const coordAgent = ref('')
const draft = ref<ProjectDraft | null>(null)
// Project › Project | Workspace.
const workspace = ref(false)
const ws = reactive({ busy: false, error: '', browsing: false })
const wsSide = computed(() => coordinator.value && workspace.value)
const splitFrom = splitAgentPane
const quote = newAgentQuote
const canCoordinate = computed(() => !newTabSpace.value && !splitFrom.value && coordinators.value.length > 0)
watch(canCoordinate, (can) => { if (!can && !newProjectOpen.value) coordinator.value = false })

// Settings › Agents: the offered agents of this machine, in the user's order (the first is the default).
const kinds = computed(() => visibleAgentKinds(machineCfg.value?.kinds || appConfig.value.kinds || [], hiddenAgents.value, agentOrder.value))
const shell = computed(() => kind.value === 'shell')
const canResume = computed(() => kind.value === 'claude' || kind.value === 'codex' || kind.value === 'opencode' || kind.value === 'kilo' || kind.value === 'gemini' || kind.value === 'qwen' || kind.value === 'copilot')

// ------------------------------------------------------------ tab to create
const targetWs = computed(() => (newTabSpace.value ? herdrState.value.workspaces.find(w => w.id === newTabSpace.value) : undefined))
// Tab to create or pane to split: machine imposed.
const fixedMachine = computed(() => newTabSpace.value || splitFrom.value?.workspace || null)
// Folder suggested for the new tab: that of a pane of its space.
const spaceCwd = (ws: string) => herdrState.value.panes.find(p => p.workspace === ws && p.cwd)?.cwd || null
watch(newAgentOpen, (o) => {
  if (!o) {
    if (quote.value !== null) prompt.value = ''
    newTabSpace.value = null; splitFrom.value = null; quote.value = null; newAgentMachine.value = null; newProjectOpen.value = false
  }
})

// ------------------------------------------------------------ machine
// `machines` only exists with several machines; otherwise everything is local, as before.
const machineList = machineChoices
const machine = ref('')
const machineCfg = computed(() => (machineList.value ? machineList.value.find(m => m.key === machine.value) : undefined))
const online = machineOnline
const home = computed(() => (machineCfg.value ? machineCfg.value.home : appConfig.value.home))
const recents = computed(() => (machineCfg.value ? machineCfg.value.dirs : appConfig.value.dirs) || [])

// The saved proxies offered on the chosen machine, "None" first; the
// machine's remembered choice is preselected (server: DATA_DIR/proxies.json).
// 'none' is the picker's None: USelect takes no empty-string value.
const proxyItems = computed(() => proxiesOn(machine.value).map(p => ({ value: p.id, label: p.name })))
function syncProxy() { proxy.value = rememberedProxy(machine.value) || 'none' }

function syncKind() {
  const list = machineList.value
  if (fixedMachine.value) machine.value = machineOf(fixedMachine.value)
  else if (list && !isOnline(machine.value)) setMachine(defaultMachine())
  else if (!list && machine.value) setMachine('')
  kind.value = selectedAgentKind(kind.value, kinds.value)
  if (!dir.value) dir.value = recents.value[0] || home.value || '~'
}
const isOnline = (k: string) => !!machineList.value?.some(m => m.key === k && online(m))
// The current machine tab's first online machine (utils/machineBar.ts).
const defaultMachine = () => tabMachine(machineBarSelection.value, isOnline)
function setMachine(k: string) {
  if (machine.value === k) return
  machine.value = k
  dir.value = recents.value[0] || home.value || '~'
  browsing.value = false
  kind.value = ''
  syncKind()
  syncProxy()
}
function pickMachine(m: MachineConfig) {
  setMachine(m.key)
  lastMachine.value = m.key
}
watch(newAgentOpen, async (open) => {
  if (!open) return
  if (fixedMachine.value) {
    machine.value = machineOf(fixedMachine.value)
    dir.value = splitFrom.value?.cwd || (newTabSpace.value ? spaceCwd(newTabSpace.value) : null) || dir.value
  }
  error.value = null
  browsing.value = false
  launching.value = false
  draft.value = null
  workspace.value = false
  ws.browsing = false
  // Each opening starts on the user's first agent, or on a new project; a
  // quote on its source's program, the caret under the quote.
  kind.value = (quote.value !== null && splitFrom.value?.agent) || ''
  if (quote.value !== null) {
    prompt.value = quote.value
    void nextTick(caretAtEnd)
  }
  if (newProjectOpen.value) coordinator.value = true
  if (!newTabSpace.value && !splitFrom.value) loadCoordinators()
  syncKind()
  await Promise.all([loadConfig(), loadProxies()])
  syncProxy()
  // Opened from a machine's "…" menu: that machine, once its config (home) is in.
  const want = newAgentMachine.value
  if (!fixedMachine.value && machineList.value) setMachine(want !== null && isOnline(want) ? want : defaultMachine())
  syncKind()
})
// A machine (re)connects while the sheet is open: its home folder.
watch(() => machines.value.map(m => `${m.key}:${m.status}`).join(','), async () => {
  if (!newAgentOpen.value || !machineList.value) return
  await loadConfig()
  syncKind()
})
watch(kinds, syncKind)
function pickCoordinator() {
  coordinator.value = true
  draft.value = null
  coordProject.value = ''
  workspace.value = false
}
function pickSide(w: boolean) {
  workspace.value = w
  ws.browsing = false
}
// The workspace's coordinator started: its conversation, as for a project.
function workspaceDone(p: Pane | undefined) {
  open.value = false
  if (p) { haptic(); navigateTo(panePath(p.id)) }
}
function pickKind(k: string) {
  coordinator.value = false
  kind.value = k
}

// ------------------------------------------------------------ navigateur de dossiers
function chooseDir(d: string) {
  if (coordinator.value && draft.value) draft.value.path = shortHome(d, home.value || '')
  else dir.value = d
  browsing.value = false
}

// ------------------------------------------------------------ quote mode
// The first message's reference lines drawn as tokens, as in the composer.
const promptBox = ref<HTMLElement | null>(null)
const promptTa = () => promptBox.value?.querySelector('textarea') ?? null
let mirror: ReturnType<typeof attachQuoteMirror> | null = null
watch([() => quotesIn(prompt.value).length > 0, promptBox], ([on]) => {
  const ta = promptTa()
  if (mirror && (!on || !ta)) { mirror.destroy(); mirror = null }
  if (on && ta && !mirror) mirror = attachQuoteMirror(ta)
}, { flush: 'post' })
watch(prompt, () => nextTick(() => mirror?.render()), { flush: 'post' })
onBeforeUnmount(() => { mirror?.destroy(); mirror = null })
function caretAtEnd() {
  const ta = promptTa()
  if (!ta) return
  ta.focus()
  ta.setSelectionRange(ta.value.length, ta.value.length)
}

function resetForm() {
  resume.value = false
  name.value = ''
  prompt.value = ''
}

// herdr-core answers once the first message was typed ('sent') or not ('skipped': a dialog
// to answer, a blocked or busy program). Sent: the chat shows it at once; else say so.
// Held on the server (Codex installing or updating itself): shown as waiting in the
// conversation, and back into its field if Codex exits (composables/useOutbox.ts).
function afterFirstMessage(r: { pane_id: string, first_message?: string | null, queued?: QueuedMessage }, text: string) {
  if (r.first_message === 'sent') rememberFirstPrompt(r.pane_id, text)
  else if (r.queued) outboxAdd(r.pane_id, r.queued)
  else if (r.first_message === 'queued') {
    toast(tl('The first message will be sent once you have answered the prompt.', 'Le premier message partira dès que tu auras répondu à la question.'))
  } else if (r.first_message === 'uncertain') {
    toast(t('herdr-core did not confirm the first message was typed: check the conversation before sending it again.'), true)
  } else if (r.first_message === 'skipped') {
    toast(tl('The first message was not sent: answer the prompt in the terminal, then send it again.', 'Le premier message n’est pas parti : réponds à la question dans le terminal, puis renvoie-le.'), true)
  }
}

async function launch() {
  launching.value = true
  error.value = null
  const stay = whileHere()
  try {
    // A new tab is a new terminal labelled for its space (no layout call).
    const sent = prompt.value
    const beside = splitFrom.value
    const alone = quote.value !== null && !desk.value
    const r = await api<SplitResult & { first_message?: string | null, queued?: QueuedMessage }>('/api/agents', {
      ...(machine.value ? { machine: machine.value } : {}),
      kind: kind.value,
      cwd: dir.value,
      name: name.value.trim(),
      ...(newTabSpace.value ? { workspace: newTabSpace.value } : {}),
      ...(beside ? { beside: beside.id } : {}),
      prompt: prompt.value,
      resume: resume.value && canResume.value,
      ...(proxyItems.value.length ? { proxy: proxy.value === 'none' ? '' : proxy.value } : {}),
      ...newTerminalSize(beside ? 'right' : undefined),
    })
    afterFirstMessage(r, sent)
    resetForm()
    newAgentOpen.value = false
    haptic()
    if (beside) splitDone(beside, r, 'right', stay, alone)
    else stay(() => navigateTo(panePath(r.pane_id)))
    loadConfig()
  } catch (err) {
    error.value = (err as Error).message
  } finally {
    launching.value = false
  }
}
</script>

<template>
  <AppSheet v-model:open="open" :title="newTabSpace ? t('Start in a new tab') : quote !== null ? t('Ask in a new agent') : splitFrom ? t('Split with agent') : coordinator ? tl('Project', 'Projet') : t(shell ? 'New terminal' : 'New agent')" tall screen>
    <!-- Kept mounted while browsing: the project form then sees the chosen folder. -->
    <div v-show="!browsing && !ws.browsing" class="sheet-form">
      <div v-if="newTabSpace" class="into-pane">
        <span class="tabmap" aria-hidden="true"><i class="cur" style="inset: 0" /></span>
        <span>
          <b>{{ t('New tab') }}</b>
          <small>{{ [targetWs?.label, machineList ? machineName(machine) : null].filter(Boolean).join(' · ') }}</small>
        </span>
      </div>
      <div v-else-if="splitFrom" class="into-pane">
        <span class="tabmap" aria-hidden="true"><i style="inset: 0 50% 0 0" /><i class="cur" style="inset: 0 0 0 50%" /></span>
        <span>
          <b>{{ t('Right of this pane') }}</b>
          <small>{{ [paneTitle(splitFrom), machineList ? machineName(machine) : null].filter(Boolean).join(' · ') }}</small>
        </span>
      </div>
      <template v-else-if="machineList && !coordinator">
        <label class="field-label">{{ t('Machine') }}</label>
        <MachineChoice :machines="machineList" :model-value="machine" @pick="pickMachine" />
      </template>

      <label class="field-label">{{ t('Type') }}</label>
      <div class="segmented agent-kinds" :style="{ '--segment-count': kinds.length + (canCoordinate ? 1 : 0) }">
        <button v-for="k in kinds" :key="k" type="button" :class="{ on: !coordinator && k === kind }" :data-kind="k" @click="pickKind(k)">
          <AgentAvatar :agent="k === 'shell' ? null : k" /><span>{{ k === 'shell' ? 'Terminal' : kindLabel(k) }}</span>
        </button>
        <button v-if="canCoordinate" type="button" :class="{ on: coordinator }" data-kind="project" @click="pickCoordinator">
          <span class="avatar"><UIcon name="i-lucide-folder-git-2" /></span><span>{{ tl('Project', 'Projet') }}</span>
        </button>
      </div>

      <div v-if="coordinator" class="segmented project-side" role="radiogroup" :aria-label="tl('Project')" style="--segment-count: 2" data-testid="project-side">
        <button type="button" role="radio" :class="{ on: !workspace }" :aria-checked="!workspace" data-side="project" @click="pickSide(false)">{{ tl('Project') }}</button>
        <button type="button" role="radio" :class="{ on: workspace }" :aria-checked="workspace" data-side="workspace" @click="pickSide(true)">{{ tl('Workspace') }}</button>
      </div>

      <NewProjectForm
        v-if="coordinator && !workspace" v-model:project="coordProject" v-model:agent="coordAgent" v-model:draft="draft" :machine="machine" :machines="machineList"
        @browse="browsing = true" @machine="pickMachine"
      />
      <template v-else-if="!coordinator">
        <label class="field-label">{{ t('Folder') }}</label>
        <DirField :key="machine" v-model="dir" :recents="recents" @browse="browsing = true" />

        <template v-if="proxyItems.length">
          <label class="field-label" for="newProxy">{{ t('Proxy') }}</label>
          <USelect
            id="newProxy" v-model="proxy" size="xl" class="w-full" data-testid="new-proxy"
            :items="[{ value: 'none', label: t('None') }, ...proxyItems]" :aria-label="t('Proxy')"
          />
        </template>

        <label v-if="canResume" class="toggle-row">
          <span><b>{{ t('Resume the last conversation') }}</b><small>{{ t('for this agent in this folder') }}</small></span>
          <USwitch v-model="resume" size="xl" />
        </label>

        <label class="field-label" for="newPrompt">{{ t(shell ? 'Command to run' : 'First message') }} <span class="muted">{{ t('(optional)') }}</span></label>
        <div ref="promptBox" class="contents">
          <UTextarea
            id="newPrompt" v-model="prompt" :rows="2" autoresize size="xl" class="w-full" :class="{ mono: shell }"
            :placeholder="t(shell ? 'E.g. npm run dev' : 'E.g. Summarize the project TODOs')"
          />
        </div>

        <template v-if="!shell">
          <label class="field-label" for="newName">{{ t('Name') }} <span class="muted">{{ t('(optional)') }}</span></label>
          <UInput
            id="newName" v-model="name" size="xl" class="w-full" autocapitalize="none" autocorrect="off"
            :spellcheck="false" placeholder="reviewer" maxlength="60"
          />
        </template>
      </template>
    </div>

    <WorkspaceForm
      v-if="wsSide" id="new-workspace" v-model:busy="ws.busy" v-model:error="ws.error" v-model:browsing="ws.browsing"
      :taken="coordinators.map(c => c.project)" :machine="machine" @done="workspaceDone"
    />

    <DirBrowser v-if="browsing" :start="coordinator && draft ? (draft.probe?.exists ? draft.probe.path : null) : dir" :machine="machine" @choose="chooseDir" @cancel="browsing = false" />

    <template #footer>
      <div v-if="wsSide" v-show="!ws.browsing" class="sheet-form">
        <p v-if="ws.error" class="form-error" role="alert">{{ ws.error }}</p>
        <UButton type="submit" form="new-workspace" block size="xl" color="primary" class="hw-cta" icon="i-lucide-plus" :loading="ws.busy" data-testid="new-workspace-submit">{{ tl('Create') }}</UButton>
      </div>
      <NewProjectActions
        v-else-if="coordinator && !browsing" :project="coordProject" :agent="coordAgent" :draft="draft"
        @done="open = false" @added="k => { draft = null; coordProject = k }"
      />
      <div v-else-if="!browsing" class="sheet-form">
        <p v-if="error" class="form-error">{{ t(error) }}</p>
        <UButton block size="xl" color="primary" variant="solid" class="launch-btn hw-cta" icon="i-lucide-play" :loading="launching" :disabled="!kind" @click="launch">
          {{ launching ? t('Starting…') : t('Launch') }}
        </UButton>
      </div>
    </template>
  </AppSheet>
</template>

<style scoped>
.project-side { margin-top: 12px; }
.project-side button { padding: 14px 6px 13px; }
</style>

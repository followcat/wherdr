<script setup lang="ts">
// The COORDINATORS section under Alfred (AlfredRow, which coordinates all projects) at
// the top of the agent list: the project coordinators that run, or whose
// conversation stopped (its terminal ended), or that never started (Start), those the home tab picked shows
// (useMachineBar.projectOnBar). One tap opens its conversation, or asks whether
// to resume the stopped one or start a new one. Its menu (right click, or long
// press on a touch screen) opens its board, its settings or autopilot tab,
// renames it inline, mutes it, restarts it with another agent (which becomes
// its default) or stops it. Hidden while project management is off.
// A workspace's coordinator (workspaces.md) shows as its workspace's row, under
// its tab group: its members' tasks working and waiting for the user, and their
// key badges (a small square on one with a task waiting), which a tap expands into
// the list (one tap opens a member's board), each member with its own counts.
// "n waiting for you" leads to the waiting task (openWaiting).
// Each row is one line (#1174): its state square, key badge and name, then a
// play icon while stopped or not started (no chevron: the whole card opens it,
// WHR-755); its agent and state are in its tooltip.
// Their order is the user's (drag a row by its handle, or long press it on a
// phone). Every coordinator shows (WHR-739): to see fewer, a project tab or a
// group of projects (useProjectBar.ts, Add to group… in a row's menu) focuses
// the list, under COORDINATOR for a single project.
// An active row lists its tasks at work or waiting for the user as chips under
// it (CoordinatorChips.vue), on the machine tab's machines.
import { canResume, liveCounts, type CoordinatorView } from '#shared/pm/coordinator'
import type { Pane } from '#shared/types'
import { orderKeys, placeShown } from '#shared/pm/coordinatorOrder'
import { coordinatorActive, workChips } from '~/utils/coordinatorChips'

const busy = ref('')
const error = ref('')
const rows = computed(() => projectCoordinators.value.filter(c => (coordinatorPane(c) || coordinatorStopped(c) || coordinatorNotStarted(c)) && projectOnBar(c.project) && projectInFocus(c.project)))

// The user's order.
const sorted = computed(() => {
  const by = new Map(rows.value.map(c => [c.project, c]))
  return orderKeys([...by.keys()], coordinatorOrder.value).map(k => by.get(k)!)
})
// Active: its agent at work or waiting for the user, or its project's tasks (a workspace's: its members' too).
const active = (c: CoordinatorView) => {
  const p = coordinatorPane(c), w = c.workspace ?? c.work, n = w ? liveCounts(w, taskAgentWorking) : undefined
  return coordinatorActive({ status: p && !paneOfflineLabel(p) ? statusKey(p) : undefined, working: n?.working, waiting: n?.waiting.length })
}
// Its chips: active rows only (a workspace's: its members' tasks too).
const livePanes = computed(() => (herdrState.value?.panes ?? []).filter(p => !paneStale(p)))
const chipSource = computed(() => ({
  agentOf: (p: Pane) => taskAgentOf(p) || undefined,
  base: (p: Pane) => { const m = machineInfo(p.machine); return m ? m.baseKey ?? m.key : p.machine || '' },
  machineLabel: (p: Pane) => machineName(p.machine),
  selection: machineBarSelection.value,
}))
const chipsOf = (c: CoordinatorView) => (c.main || !active(c) ? [] : workChips(livePanes.value, new Set([c.project, ...(c.workspace?.members.map(m => m.key) ?? [])]), chipSource.value))
const shownChips = computed(() => sorted.value.map(c => ({ c, chips: chipsOf(c) })))
const list = ref<HTMLElement | null>(null)
// A drop: the rows shown (a tab may show only some) swap places among themselves.
const dnd = useDragOrder(list, (slots) => {
  const keys = sorted.value.map(c => c.project), saved = coordinatorOrder.value
  coordinatorOrder.value = placeShown(orderKeys([...new Set([...saved, ...keys])], saved), slots)
})

async function run(c: CoordinatorView, fn: () => Promise<unknown>) {
  busy.value = c.project
  error.value = ''
  try { await fn() }
  catch (e) { showError(c, e) }
  finally { busy.value = '' }
}
// A failed start is said on its row, not a second time under the list.
const showError = (c: CoordinatorView, e: unknown) => {
  const message = (e as Error).message
  if (coordinatorStartErrors.value[c.project] !== message) error.value = message
}
function open(c: CoordinatorView) {
  if (busy.value || rowMenu.swallowClick() || dnd.swallowClick()) return
  if (coordinatorStopped(c)) { stopped.value = c; return }
  void run(c, () => openCoordinator(c))
}

// A right click on the chips line (WHR-746) opens its row's own menu, at the
// pointer: the dropdown hangs on the name line (UContextMenu), so the line hands
// it the click. The sheet (touch, narrow) comes from rowMenu.on on the line.
function menuFromChips(e: MouseEvent) {
  if (sheetMenus.value) return
  const row = (e.target as Element).closest('.coord-item')?.querySelector('.coord-row')
  if (!row) return
  e.preventDefault()
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }))
}

// A stopped conversation: resume it (with the agent that ran it), or a new one.
const stopped = ref<CoordinatorView | null>(null)
const stoppedOpen = computed({ get: () => !!stopped.value, set: (v) => { if (!v) stopped.value = null } })
function restartStopped(how: 'resume' | 'new') {
  const c = stopped.value
  if (!c || busy.value) return
  stopped.value = null
  const stay = whileHere()
  void run(c, async () => {
    const p = await launchCoordinator(c.project, how === 'resume' ? 'resume' : coordinatorAgent(c))
    if (p) await stay(() => navigateTo(panePath(p.id)))
  })
}

// Its conversation is the one open: the same selected style as agent cards.
const selected = (c: CoordinatorView) => { const id = coordinatorPane(c)?.id; return !!id && id === curPane.value }
// Its machine offline: a muted dot and "Offline · mac-mini" in place of its last state,
// before an undelivered first message (Send again cannot reach it until the machine is back).
const sub = (c: CoordinatorView) => {
  const p = coordinatorPane(c)
  const program = kindLabel((c.ran ?? coordinatorAgent(c))?.program)
  if (!p && startError(c)) return `${tl('Did not start')}: ${startError(c)}`
  if (p && paneOfflineLabel(p)) return paneOfflineLabel(p)
  if (c.undelivered) return tl('First message not delivered: Send again in its menu')
  if (p) return `${program} · ${statusLabel(p)}`
  if (coordinatorStopped(c)) return `${program} · ${tl('Stopped')}`
  return `${program} · ${tl('Not started')}`
}
const startError = (c: CoordinatorView) => coordinatorStartErrors.value[c.project]
const state = (c: CoordinatorView) => (busy.value === c.project ? tl('Starting…', 'Lancement…') : sub(c))
// Its state square, as on agent cards: hollow grey while stopped or not started.
const tone = (c: CoordinatorView) => {
  const p = coordinatorPane(c)
  if (busy.value === c.project) return 'working'
  if (!p) return 'inactive'
  return paneOfflineLabel(p) ? 'offline' : statusKey(p)
}
// What the user must act on stays under its row: a failed start, an undelivered first message.
const notice = (c: CoordinatorView) => { const p = coordinatorPane(c); return (!p && startError(c)) || (c.undelivered && !(p && paneOfflineLabel(p))) ? sub(c) : '' }
// "n waiting for you" tapped: one task opens its sheet; several, a member's open
// Tasks to review on that project, a workspace's its board (Tasks to review has no workspace filter).
function openWaiting(ids: string[], project: string, member: boolean) {
  if (dnd.swallowClick()) return
  if (ids.length === 1) return openTaskSheet(ids[0]!)
  if (!member) return navigateTo(coordinatorBoardPath(project))
  reviewFilter.value = `p:${project}`
  reviewOpen.value = true
}
// Under a workspace's row: its members' badges, and its counts (its own features' too, members or not).
const hasStrip = (c: CoordinatorView) => !!c.workspace && (!!c.workspace.members.length || !!c.workspace.working || !!c.workspace.waiting.length)
// The workspace whose members are listed (one at a time).
const membersOpen = ref('')
function toggleMembers(c: CoordinatorView) {
  if (dnd.swallowClick()) return
  membersOpen.value = membersOpen.value === c.project ? '' : c.project
}

// Restart with…: the offered agents that can run this project's coordinator.
const rowMenu = useRowMenu()
const restarting = ref<CoordinatorView | null>(null)
const pick = ref('')
const choices = computed(() => (restarting.value ? offerCoordinators(undefined, restarting.value.project) : []))
const menu = (c: CoordinatorView) => (): MenuItem[] => {
  const p = coordinatorPane(c)
  return [
    // Its first message never reached its session (coordinatorFirst.ts): typed again once it is
    // ready; its session ended: a new conversation that gets it.
    ...(c.undelivered ? [{ label: tl('Send again'), icon: 'i-lucide-send', run: () => run(c, async () => { await api('/api/pm/coordinator-start', { project: c.project, resend: true }); await loadCoordinators() }) }, { kind: 'separator' as const }] : []),
    ...coordinatorPlaceItems(c),
    { kind: 'separator' },
    { label: t('Rename…'), icon: 'i-lucide-pencil', run: () => startRename(c) },
    // The conversation header's mute: a coordinator's exception, kept across its restarts.
    ...(p ? [notificationMenuItem({ ...p, title: coordinatorName(c) }, true)] : []),
    { label: tl('Add to group…'), icon: 'i-lucide-group', run: () => { grouping.value = c } },
    { kind: 'separator' },
    { label: tl('Restart with…', 'Relancer avec…'), icon: 'i-lucide-refresh-cw', run: () => choose(c) },
    ...(p ? [{ label: t('Stop the coordinator'), icon: 'i-lucide-square', danger: true, run: () => stop(c, p) }] : []),
  ]
}

// Add to group…: its project filed in a project group (ProjectGroupSheet.vue).
const grouping = ref<CoordinatorView | null>(null)
const groupingOpen = computed({ get: () => !!grouping.value, set: (v) => { if (!v) grouping.value = null } })

// Rename…: its name in place, empty = the project's.
const renaming = ref('')
const newName = ref('')
function startRename(c: CoordinatorView) {
  renaming.value = c.project
  newName.value = c.coordinatorName ?? ''
  nextTick(() => (document.querySelector('[data-testid="coordinator-rename"] input') as HTMLInputElement | null)?.select())
}
function rename(c: CoordinatorView) {
  if (renaming.value !== c.project) return
  renaming.value = ''
  const v = newName.value.trim()
  if (v === (c.coordinatorName ?? '')) return
  void run(c, async () => { await api('/api/pm/project-update', { key: c.project, coordinatorName: v === c.name ? '' : v }); await loadCoordinators() })
}

// Stop: its agent ends; the next message or wake starts it again.
async function stop(c: CoordinatorView, p: Pane) {
  if (!(await askConfirm(tl(`Stop ${coordinatorName(c)}? It starts again on the next message or wake.`), t('Stop')))) return
  // Somewhere else by the time it answers (Settings opened beside it): stays there.
  const stay = whileHere()
  void run(c, async () => {
    await api('/api/close', { pane_id: p.id })
    if (curPane.value === p.id) await stay(() => navigateTo('/'))
  })
}
function choose(c: CoordinatorView) {
  restarting.value = c
  const now = (c.ran ?? coordinatorAgent(c))?.program
  pick.value = now && choices.value.includes(now) ? now : defaultProjectChoice(choices.value)
}
async function restart() {
  const c = restarting.value
  const program = choices.value.find(p => p === pick.value)
  if (!c || !program || busy.value) return
  restarting.value = null
  busy.value = c.project
  error.value = ''
  // The same program keeps its model.
  const agent = c.agent?.program === program ? c.agent : { program }
  const stay = whileHere()
  try {
    await api('/api/pm/coordinator-agent', { project: c.project, ...agent })
    // The agent that ran its conversation again: that conversation carries on.
    const p = await launchCoordinator(c.project, c.ran?.program === program && canResume(program) ? 'resume' : agent)
    if (p) await stay(() => navigateTo(panePath(p.id)))
  }
  catch (e) { showError(c, e) }
  finally { busy.value = '' }
}
// Restart with… the agent that ran its conversation: that conversation resumes (restart's rule).
const resumes = computed(() => { const c = restarting.value; return !!c && !!pick.value && !!c.ran && c.ran.program === pick.value && canResume(c.ran.program) })
const sheetOpen = computed({ get: () => !!restarting.value, set: (v) => { if (!v) restarting.value = null } })

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { loadCoordinators(); timer = setInterval(loadCoordinators, 30_000) })
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <section v-if="rows.length" class="agent-group coord-list" data-testid="coordinators">
    <h2 class="group-title coord-title">
      <span>{{ projectFocus && rows.length === 1 ? tl('Coordinator') : tl('Coordinators', 'Coordinateurs') }}</span><span class="count">{{ rows.length }}</span>
    </h2>
    <div ref="list" class="card-list coord-box" :class="{ dragging: !!dnd.drag.value }">
      <div
        v-for="{ c, chips } in shownChips" :key="c.project" class="coord-item press-row" :class="{ sel: selected(c), moving: dnd.drag.value?.id === c.project }" :data-order-id="c.project"
        data-testid="coordinator-card"
        :style="{ transform: dnd.shift(c.project) }" @pointerdown="dnd.hold(c.project, $event)"
      >
        <UContextMenu :disabled="sheetMenus" :items="rowMenu.dropdown(menu(c))" :press-open-delay="700" :ui="{ content: 'hw-dropdown' }" @update:open="rowMenu.opened">
        <form v-if="renaming === c.project" class="coord-row coord-rename" data-testid="coordinator-rename" @submit.prevent="rename(c)">
          <span class="card-state" :class="tone(c)"><i /></span>
          <UInput v-model="newName" autofocus size="md" class="w-full" maxlength="80" :placeholder="c.name" :aria-label="t('Coordinator name')" @blur="rename(c)" @keydown.esc.prevent="renaming = ''" />
        </form>
        <button
          v-else type="button" class="coord-row" :class="{ joined: hasStrip(c) || chips.length }" :aria-current="selected(c) ? 'page' : undefined"
          :disabled="!!busy" data-testid="coordinator-row" :title="`${tl(`Coordinator of ${c.name}`)} · ${state(c)}`" :aria-label="`${coordinatorName(c)}: ${state(c)}`"
          v-on="rowMenu.on(menu(c), coordinatorName(c))" @click="open(c)"
        >
          <span class="card-state" :class="tone(c)" data-testid="coordinator-state"><i /></span>
          <ProjectBadge v-if="!c.main" :text="c.label ?? c.project" :color="c.color" />
          <b class="coord-name" data-testid="coordinator-name">{{ coordinatorName(c) }}</b>
          <UIcon v-if="!coordinatorPane(c)" name="i-lucide-play" class="coord-go play" :data-testid="coordinatorNotStarted(c) ? 'coordinator-start' : undefined" />
          <small v-if="notice(c)" class="coord-notice" data-testid="coordinator-notice">{{ notice(c) }}</small>
        </button>
        </UContextMenu>
        <template v-if="c.workspace && hasStrip(c)">
          <div class="ws-strip">
          <button
            v-if="c.workspace.members.length" type="button" class="ws-members" :aria-expanded="membersOpen === c.project"
            :aria-label="tl(`Members of ${coordinatorName(c)}`)" data-testid="workspace-members" @click="toggleMembers(c)"
          >
            <span v-for="m in c.workspace.members" :key="m.key" class="ws-badge" :class="{ waits: liveCounts(m, taskAgentWorking).waiting.length }"><ProjectBadge :text="m.label ?? m.key" :color="m.color" /></span>
            <UIcon name="i-lucide-chevron-down" class="ws-chevron" :class="{ open: membersOpen === c.project }" />
          </button>
          <WorkspaceCounts :counts="c.workspace" class="ws-counts" @open="ids => openWaiting(ids, c.project, false)" />
          </div>
          <ul v-if="membersOpen === c.project" class="ws-member-list" data-testid="workspace-member-list">
            <li v-for="m in c.workspace.members" :key="m.key" class="ws-member-row" data-testid="workspace-member">
              <NuxtLink :to="coordinatorBoardPath(m.key)" class="ws-member"><ProjectBadge :text="m.label ?? m.key" :color="m.color" /><span>{{ m.name }}</span></NuxtLink>
              <WorkspaceCounts :counts="m" class="ws-member-counts" @open="ids => openWaiting(ids, m.key, true)" />
            </li>
          </ul>
        </template>
        <CoordinatorChips v-if="chips.length" :chips="chips" v-on="rowMenu.on(menu(c), coordinatorName(c))" @open="open(c)" @menu="menuFromChips" />
        <button
          type="button" data-grip class="coord-grip" :aria-label="tl(`Move ${coordinatorName(c)}: up and down arrows`)" :title="t('Drag to reorder')"
          @pointerdown.stop="dnd.grab(c.project, $event)" @keydown="dnd.key(c.project, $event)"
        >⠿</button>
      </div>
    </div>
    <p v-if="error" class="error coord-error">{{ error }}</p>
  </section>

  <ProjectGroupSheet v-model:open="groupingOpen" :project="grouping?.project ?? ''" :name="grouping ? coordinatorName(grouping) : ''" />

  <AppSheet v-model:open="stoppedOpen" :title="stopped ? coordinatorName(stopped) : ''">
    <div class="sheet-form coord-stopped" data-testid="coordinator-stopped">
      <p class="coord-note">{{ tl('Its conversation stopped (its terminal ended, for example when its machine restarted).') }}</p>
      <UButton block size="xl" color="primary" icon="i-lucide-history" data-testid="coordinator-stopped-resume" @click="restartStopped('resume')">{{ tl('Resume the conversation') }}</UButton>
      <UButton block size="xl" color="neutral" variant="outline" icon="i-lucide-plus" data-testid="coordinator-stopped-new" @click="restartStopped('new')">{{ tl('New conversation') }}</UButton>
    </div>
  </AppSheet>

  <AppSheet v-model:open="sheetOpen" :title="restarting ? tl(`Restart ${coordinatorName(restarting)} with…`, `Relancer ${coordinatorName(restarting)} avec…`) : ''">
    <div class="sheet-form" data-testid="coordinator-sheet">
      <p class="coord-note">{{ tl('Its folder and memory stay; the current session stops. The agent you pick becomes its default.', 'Son dossier et sa mémoire restent ; la session en cours s’arrête. L’agent choisi devient son défaut.') }}</p>
      <p v-if="resumes" class="muted coord-word coord-resumes" data-testid="coordinator-resumes">{{ tl('The agent that ran it: its conversation resumes. Another agent starts a new one.') }}</p>
      <KeyWord v-else word="session" class="coord-word" />
      <label class="field-label">{{ tl('Agent', 'Agent') }}</label>
      <AgentPicker v-model="pick" :programs="choices" />
    </div>
    <template #footer>
      <div class="sheet-form">
        <UButton block size="xl" color="primary" class="hw-cta" icon="i-lucide-play" :disabled="!choices.some(p => p === pick)" data-testid="coordinator-restart" @click="restart">
          {{ resumes ? tl('Resume') : tl('Restart', 'Relancer') }}
        </UButton>
      </div>
    </template>
  </AppSheet>
</template>

<style scoped>
/* Never wider than the sidebar: a long member line ellipsizes its name (WHR-755). */
.coord-list { display: grid; grid-template-columns: minmax(0, 1fr); }
/* The card (#1174, WHR-755): one box, whatever lines it holds (name, notice,
   members, member list, chips, chip tip), owns every state: the selected tone
   and accent bar over its full height, hover, focus and press. Its lines stay
   transparent; a chip, a member row and the grip keep their own. Only the open
   one gets the active machine tab's tone, the accent bar and text. */
.coord-item { position: relative; background: var(--bg-2); transition: background .12s ease; }
.coord-item + .coord-item { border-top: 1px solid var(--line-soft); }
.coord-item::before { content: ''; position: absolute; z-index: 2; left: -1px; top: 0; bottom: 0; width: 2px; background: transparent; pointer-events: none; }
.coord-item.sel { background: color-mix(in srgb, var(--accent) 9%, var(--bg-2)); }
.coord-item.sel::before { background: var(--accent); }
.coord-item.sel .coord-name { color: var(--accent); }
/* Hover anywhere on the card lights it all; on a chip or a member row (they
   open something else) only that one changes. */
@media (hover: hover) {
  .coord-item:not(.sel, .moving):hover:not(:has(.coord-row:disabled, .coord-rename, .wchip:hover, .ws-member-list:hover)) { background: var(--surface); }
}
/* Pressed on a phone: the agent cards' feedback, on the card. */
.coord-item:not(.moving):active:not(:has(.coord-row:disabled, .coord-rename, .wchip:active, .ws-member-list:active, .ws-members:active)) { background: var(--surface-2); }
/* Keyboard focus on its main button rings the whole card. */
.coord-item:has(.coord-row:focus-visible) { outline: 1px solid var(--accent); outline-offset: -1px; }
.coord-row { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 0 8px; width: 100%; min-height: 30px; padding: 4px 10px 4px 12px; border: 0; background: none; color: var(--text); text-align: left; cursor: pointer; }
@media (pointer: coarse) { .coord-row { min-height: 44px; } }
.coord-row:focus-visible { outline: none; }
.dragging .coord-item { transition: transform .15s; }
.coord-item.moving { z-index: 3; transition: none; box-shadow: 0 4px 12px rgb(0 0 0 / .25); }
.coord-grip { position: absolute; z-index: 1; left: 0; top: 0; bottom: 0; width: 22px; border: 0; background: var(--surface-2); color: var(--dim); cursor: grab; opacity: 0; touch-action: none; }
.coord-item:hover .coord-grip, .coord-grip:focus-visible { opacity: 1; }
.coord-grip:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.dragging .coord-grip { cursor: grabbing; }
@media (hover: none) { .coord-grip { display: none; } }
@media (prefers-reduced-motion: reduce) {
  .coord-item, .dragging .coord-item, .ws-chevron { transition: none; }
}
.coord-row:disabled { cursor: progress; }
.coord-name { flex: 1; min-width: 0; overflow: hidden; font: 600 13.5px/1.25 var(--display); text-overflow: ellipsis; white-space: nowrap; }
.coord-go { flex: none; width: 14px; height: 14px; color: var(--text-2); }
/* A failed start or an undelivered first message: under the name, until handled. */
.coord-notice { flex: 0 0 100%; padding: 2px 0 2px 18px; color: var(--blocked); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
.coord-rename { cursor: default; }
/* A workspace's members: badges under its name, in the row's box. */
.coord-row.joined { padding-bottom: 2px; }
.ws-strip { display: flex; flex-wrap: wrap; align-items: flex-start; }
.ws-members { display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; padding: 0 0 6px 30px; border: 0; background: none; cursor: pointer; }
/* A member with a task waiting for the user: a small square on its badge, seen collapsed. */
.ws-badge { position: relative; display: inline-flex; }
.ws-badge.waits::after { content: ''; position: absolute; top: -2px; right: -2px; width: 5px; height: 5px; background: var(--blocked); box-shadow: 0 0 0 1px var(--bg-2); }
/* Beside the strip's button, which cannot hold the link. */
.ws-counts { flex: none; margin-left: auto; padding: 0 10px 6px 8px; line-height: 20px; }
.ws-members:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.ws-chevron { color: var(--dim); transition: transform .15s; }
.ws-chevron.open { transform: rotate(180deg); }
.ws-member-list { margin: 0; padding: 0 0 4px; list-style: none; }
.ws-member-row { display: flex; align-items: center; }
@media (hover: hover) { .ws-member-row:hover { background: var(--surface); } }
.ws-member-counts { flex: none; padding-right: 10px; }
.ws-member { display: flex; flex: 1; align-items: center; gap: var(--badge-gap); min-width: 0; min-height: 40px; padding: 4px 12px 4px 30px; color: var(--text-2); font-size: 13px; }
.ws-member > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-member:hover { color: var(--text); }
/* By touch: the members toggle and each member row are 44 px tall, the counts centered beside the toggle. */
@media (pointer: coarse) {
  .ws-strip { align-items: center; }
  .ws-members { min-height: 44px; padding-bottom: 0; }
  .ws-counts { padding-bottom: 0; }
  .ws-member { min-height: 44px; }
}
.coord-error { margin: 6px 0 0; }
.coord-stopped { display: grid; gap: 10px; }
.coord-stopped .coord-note { margin-bottom: 4px; }
.coord-note { margin: 0 2px 14px; color: var(--text-2); font-size: 14px; }
.coord-word { margin: -8px 2px 14px; }
.coord-resumes { font-size: 13px; line-height: 1.45; }
</style>

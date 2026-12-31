<script setup lang="ts">
// Tasks to review, one at a time (a sheet on the phone, a window on a computer):
// what waits for the user on the board (Your turn), under the filter at the top
// (useReview.ts). A task to approve shows its key, title and project, its TL;DR
// (TaskTldr), what to review under it (TaskReview: its links, no screenshots chip above the
// gallery, not its PR), its newest screenshots (TaskShots, the task sheet's viewer), its PR
// and the review's verdict in one line, then Approve (the To do tab's Accept: it
// leaves the list, the engine merges it in its own order) and Reject (ReviewReject:
// a note and screenshots back to its worker; it leaves the list too). Anything
// else that waits (a question, a failure, a decision, another step of the user's)
// shows its To do tab's answers (TaskTodo, the same actions as the task's sheet,
// useTaskActions), and Open the task. An agent's question (ReviewQuestion, with its TaskReview)
// is answered here, a permission request allowed or denied, a person's ask ended (Done, go on),
// an ended worker started again (Start the worker), each then leaving the list; a block says what happened in plain words, with only the buttons that end it
// (TaskTodo, blockSaid: Try again, Ask the agent to fix it when the fix is its, Continue with the
// same model on a model refusal, Open the PR; the recommended one first). Asked to fix it, it leaves with The agent is
// fixing it, back only once its badge changes (the agent's question, a new failure);: its choices or another answer go
// to the agent (POST /api/pm/answer), it leaves the list like an approved one;
// Open the task stays. Open the agent (AgentButton) is on every task, whatever
// its step, disabled once its agent ended. Answered elsewhere (a coordinator's
// tell, the agent's conversation): read again as the agent works (watchTaskAgents). "3 of 12"
// with previous and next (a task passed over stays in the list); on a computer
// → next, ← previous, A approve, R reject. After the last one: All done.
// Approve and Send back say so on their button for a moment (DONE_MS), then the
// next task slides in from the right (the arrows slide too, in their direction;
// a fade under prefers-reduced-motion, and into All done). A failure stays put.
// On a computer: one fixed size, only the task's content scrolls. While open,
// the list keeps its order: what arrives goes at the end, and the task on screen
// never changes by itself (handled elsewhere, it stays with a muted line).
// Snooze (a clock: 1 hour, 4 hours, until tomorrow) and Dismiss (an eye) hide an
// item for the user only, never the task, its step or its agent: kept on the
// server (POST /api/pm/review-hide), so the counts and every device follow. A
// snooze ends at its time; a dismissal until something new happens on the task.
// Under the filter, "N hidden: Show" brings them all back.
// The ⋯ menu, last in the footer, has the task's other actions, as its sheet does (taskEndings):
// Stop and Mark done, confirmed here (TaskEnd), Resume now on one paused for room, Open the task.
// Follow tab (the default) lists what Home's card counts: the machine tab's
// projects and, opened from that card, the project tab's (reviewShows). On All
// done, "N more in other projects: Show" adds the others after them, grouped
// by project, until it closes.
// A task merged on GitHub before the user looked (unseenMerge): done, its badge, screenshots and
// report as for an approval, and only Approve, which takes it off the list (POST /api/pm/seen).
// Opens at once: skeletons until the board is read.
import { linkLabel, mayAccept, prLink, taskRow, unseenMerge, UNSEEN, type Board, type Card, type ToHandle } from '#shared/pm/board'
import { reviewLine, reviewNote, workerNote } from '#shared/pm/report'
import { shotMode } from '#shared/pm/shots'
import type { MenuItem } from '~/composables/useUi'
import type { TaskEnding } from '~/utils/pmStop'
import { projectOption, type ProjectOption } from '~/utils/projectOption'
import { focusSplit } from '~/utils/projectTabs'

const emit = defineEmits<{ closed: [] }>()
const open = ref(true)
const data = ref<Board | null>(null)
// Only the newest read lands: an older answer arriving late never replaces it.
let reads = 0
function load() {
  const n = ++reads
  return api<Board>('/api/pm/board').then((b) => { if (n === reads) data.value = b }, () => {})
}
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { load(); timer = setInterval(() => { if (!document.hidden) load() }, 10_000); addEventListener('keydown', onKey) })
onBeforeUnmount(() => { clearInterval(timer); removeEventListener('keydown', onKey) })
watch(taskSheetTick, load)

const projects = computed(() => data.value?.projects ?? [])
// Each filter option counts what waits under it (the list's own cards, before the
// filter); groups then projects, those with tasks first.
const counted = (o: ProjectOption) => ({ ...o, count: waiting.value.filter(c => reviewShows(o.value, c.project)).length })
const busyFirst = (os: ProjectOption[]) => [...os.filter(o => o.count), ...os.filter(o => !o.count)]
const filterItems = computed(() => [
  counted({ label: tl('Follow tab'), value: REVIEW_FOLLOW }),
  counted({ label: tl('All'), value: REVIEW_ALL }),
  ...busyFirst(machineGroups.value.map(g => counted({ label: g.name, value: g.id }))),
  ...busyFirst(projects.value.map(p => counted(projectOption(p, `p:${p.key}`)))),
])
const known = (v: string) => filterItems.value.some(i => i.value === v) || (!data.value && v.startsWith('p:'))
const filter = computed({ get: () => reviewPick(known), set: (v: string) => { reviewFilter.value = v } })

// Marked done here: off the list for good.
const handled = ref<string[]>([])
// Handed to its agent here (Ask the agent to fix it): its badge then, off the list until it changes.
const fixing = ref<Record<string, string>>({})
// Ended here (approved, sent back, answered, Try again or the step's button, snoozed or dismissed):
// off the list with the wait it was ended on, until a read shows it left that wait; a new wait
// (the agent's next permission, a later failure, something new on a dismissed one) brings it back.
const passed = ref<Record<string, string>>({})
const pressedOn = (c: Card) => [c.yourTurn ?? '', c.asks?.text ?? '', c.needsHuman?.at ?? '', c.state?.unseen?.at ?? ''].join('|')
const stillPassed = (c: Card | undefined) => !!c && reviewWaits(c) && passed.value[c.id] === pressedOn(c)
// Pressed and not confirmed yet: the ones a read showed out of their wait meanwhile (a failure
// arriving during the confirmation is then a new wait, never hidden).
const starting = new Set<string>()
const departed = new Set<string>()
watch(data, (b) => {
  for (const id of starting) { const c = b?.cards.find(x => x.id === id); if (!c || !reviewWaits(c)) departed.add(id) }
  const keep = Object.entries(passed.value).filter(([id]) => stillPassed(b?.cards.find(x => x.id === id)))
  if (keep.length !== Object.keys(passed.value).length) passed.value = Object.fromEntries(keep)
})
// Answered here from its To do (Try again, a choice): it leaves as the board says, not as handled
// elsewhere. Only the task on screen, after an action that went through (a refusal clears it).
let acted = ''
// Tasks that need the user now (a login, a payment… NeedsYouCard) come first, the rest keep the board's order.
const waiting = computed(() => (data.value?.cards ?? []).filter(c => reviewWaits(c) && !handled.value.includes(c.id) && !stillPassed(c) && fixing.value[c.id] !== (c.yourTurn ?? '')).sort((a, b) => +!!b.needsHuman - +!!a.needsHuman))
// The project tab's focus, read live: a tab changed while open applies at once.
const focus = computed(() => (reviewFocused.value ? projectFocus.value : null))
const showOthers = ref(false)
// Only Follow tab has others: a group or a project picked shows just that.
const follows = computed(() => filter.value === REVIEW_FOLLOW)
const shows = (project: string) => reviewShows(filter.value, project) || (follows.value && showOthers.value)
const split = computed(() => (follows.value
  ? focusSplit(waiting.value, c => reviewShows(REVIEW_FOLLOW, c.project), c => c.project)
  : { focused: waiting.value.filter(c => reviewShows(filter.value, c.project)), others: [] }))
const live = computed(() => (showOthers.value ? [...split.value.focused, ...split.value.others] : split.value.focused))
const otherProject = computed(() => (card.value && follows.value && !reviewShows(REVIEW_FOLLOW, card.value.project) ? projects.value.find(p => p.key === card.value!.project)?.name ?? card.value.project : ''))
// What the user hid under this filter (Card.hidden): off the list and the counts, one tap to bring back.
const hiddenCards = computed(() => (data.value?.cards ?? []).filter(c => ((c.yourTurn && !c.state?.done) || unseenMerge(c)) && c.hidden && shows(c.project)))
// The list while the sheet is open, in a stable order (the board's again once
// closed): a task that arrives goes at the end, one that leaves drops out, but
// the one on screen stays, as last read, with its Handled elsewhere line until
// the user moves on.
const order = ref<string[]>([])
const seen = shallowRef<Record<string, Card>>({})
const items = computed(() => order.value.map(id => seen.value[id]!))
// items.length: past the last one, All done.
const at = ref(0)
const index = computed(() => Math.min(at.value, items.value.length))
function sync() {
  const cur = items.value[index.value]?.id
  const ids = new Set(live.value.map(c => c.id))
  const next = order.value.filter(id => !handled.value.includes(id) && !(id in passed.value) && (ids.has(id) || (id === cur && id !== acted)))
  for (const c of live.value) if (!next.includes(c.id)) next.push(c.id)
  seen.value = { ...seen.value, ...Object.fromEntries(live.value.map(c => [c.id, c])) }
  // One that left the list takes its pending action's state with it.
  for (const id of order.value) if (!next.includes(id)) forget(id)
  order.value = next
  const i = cur ? next.indexOf(cur) : -1
  at.value = i >= 0 ? i : Math.min(at.value, next.length)
}
watch(live, sync)
// Approved or sent back: kept on screen with its confirmation, whatever the board reads meanwhile.
const held = ref<Card>()
const done = ref<'' | 'approved' | 'sent' | 'answered' | 'fixing'>('')
const heldAt = ref('')
const card = computed<Card | undefined>(() => held.value ?? items.value[index.value])
// What happened to the one on screen, once it left the list elsewhere.
const gone = computed(() => (card.value && !held.value && !live.value.some(c => c.id === card.value!.id) ? handledElsewhere(card.value, data.value?.cards.find(c => c.id === card.value!.id)) : ''))
// Another filter, or another home tab followed: the list again, from its first one.
// The focus by its keys: projectFocus is a new Set each time the coordinators reload (every 30 s).
const focusKey = computed(() => (focus.value ? [...focus.value].sort().join(' ') : null))
watch([filter, machineBarPick, focusKey], () => { order.value = []; at.value = 0; showOthers.value = false; sync() })
const dir = ref(1)
const go = (step: number) => {
  if (done.value) return
  dir.value = step
  at.value = Math.max(0, Math.min(index.value + step, items.value.length))
  sync()
}
const progress = computed(() => (held.value ? heldAt.value : tl(`${index.value + 1} of ${items.value.length}`)))
const still = ref(false)
onMounted(() => { still.value = matchMedia('(prefers-reduced-motion: reduce)').matches })
const motion = computed(() => (still.value || !card.value ? 'review-fade' : dir.value > 0 ? 'review-slide-next' : 'review-slide-prev'))

const kind = computed(() => (card.value ? taskTodo(card.value) : undefined))
// Only a merge to accept: another step of the user's (Create these tasks…) keeps its own button, in the task's sheet.
const approves = computed(() => !!card.value && (kind.value === 'merge' || kind.value === 'step') && mayAccept(card.value))
const acts = computed(() => approves.value && !gone.value)
const unseen = computed(() => !!card.value && unseenMerge(card.value))
const row = computed<ToHandle | undefined>(() => (card.value ? taskRow(card.value) : undefined))
const shotStep = computed(() => (card.value ? shotSteps(card.value)[0] : undefined))
const shots = computed(() => (shotStep.value ? card.value!.state!.shots![shotStep.value.id]! : []))
const pr = computed(() => (card.value ? prLink(card.value) : undefined))
const state = computed(() => card.value?.state)
const verdict = computed(() => (card.value && state.value ? reviewLine(card.value.plan, state.value.at, state.value.rounds) : undefined))
const notes = computed(() => (card.value && state.value ? { worker: workerNote(card.value.plan, state.value), review: reviewNote(card.value.plan, state.value) } : {}))

const pane = computed(() => (card.value?.terminal ? herdrState.value?.panes.find(p => p.coreAddress === card.value!.terminal) : undefined))
// Each task's own busy, error and refusal: an action still running on one never shows on the next.
const { busy, error, pressing, refused, failed, setError, forget, moved, press, start, resume, decide, sendBack, restartReview, startWorker, askCoordinator, askFix, continueModel, permit, humanDone, stop, markDone } = useTaskActions(() => card.value, (id) => { acted = !failed(id) ? id : ''; taskChanged() })
const rejecting = ref(false)
// Stop or Mark done picked in the ⋯ menu: its confirmation shown.
const ending = ref<TaskEnding>()
// The phone scrolls the sheet's body, outside the task: the next one starts at its top.
const root = ref<HTMLElement>()
watch(() => card.value?.id, async () => {
  rejecting.value = false; ending.value = undefined; acted = ''
  await nextTick()
  const body = root.value?.closest<HTMLElement>('[data-slot="body"]')
  if (body) body.scrollTop = 0
})
// Watched from its press to its end: a read showing it out of its wait meanwhile marks it departed.
async function watched(c: Card, fn: () => Promise<void>) {
  departed.delete(c.id)
  starting.add(c.id)
  try { await fn() }
  finally { starting.delete(c.id); departed.delete(c.id) }
}
// Off the list with the wait it was ended on, while it never left it; once seen out of it, it just drops out.
function pass(c: Card) {
  const now = data.value?.cards.find(x => x.id === c.id)
  if (!departed.has(c.id) && now && reviewWaits(now) && pressedOn(now) === pressedOn(c)) passed.value = { ...passed.value, [c.id]: pressedOn(c) }
}
// Done with one: its confirmation while it is still on screen, then off the list, the next one shows.
// A late answer on a task the user moved away from only takes it off the list.
async function leave(c: Card, how: 'approved' | 'sent' | 'answered' | 'fixing') {
  if (failed(c.id)) return
  const shown = card.value?.id === c.id && !held.value
  if (shown) {
    heldAt.value = progress.value
    held.value = c
    done.value = how
    // The agent at work: a sentence to read, not a button's word.
    await new Promise(r => setTimeout(r, how === 'fixing' ? 3 * DONE_MS : DONE_MS))
    dir.value = 1
  }
  if (how === 'fixing') fixing.value = { ...fixing.value, [c.id]: c.yourTurn ?? '' }
  else pass(c)
  if (shown) { held.value = undefined; done.value = '' }
  if (card.value?.id === c.id) acted = c.id
  sync()
}
async function approve() {
  if (unseen.value) return see()
  const c = card.value
  if (!c || !acts.value || ending.value || busy.value || done.value) return
  await watched(c, async () => { await press(); await leave(c, 'approved') })
}
// Answer, Seen, Snooze or Dismiss: running and failed on the task it was started on, never the one shown now.
const doing = ref<Record<string, 'answer' | 'seen' | 'hide'>>({})
const doingNow = (what: string) => computed(() => !!card.value && doing.value[card.value.id] === what)
async function own(c: Card, what: 'answer' | 'seen' | 'hide', fn: () => Promise<unknown>) {
  doing.value = { ...doing.value, [c.id]: what }
  setError(c.id, '')
  try { await fn(); taskChanged(); return true }
  catch (e) { setError(c.id, (e as Error).message); return false }
  finally { const { [c.id]: _, ...rest } = doing.value; doing.value = rest }
}
// Approve on a task merged before the user looked: written to the task's log, off the list.
const seeing = doingNow('seen')
async function see() {
  const c = card.value
  if (!c || gone.value || ending.value || seeing.value || done.value) return
  await watched(c, async () => { if (await own(c, 'seen', () => api('/api/pm/seen', { id: c.id }))) await leave(c, 'approved') })
}
// The step's button or Try again: a step action runs to its end in its request (a merge waits
// for its checks), so it went through once the task is seen to leave the list (Handled elsewhere):
// a check on the button, then the next one. A failure later brings it back to the list.
watch(gone, (g) => { if (g && card.value) moved(card.value.id) })
async function pressStep() {
  const c = card.value
  if (!c || busy.value || done.value) return
  await watched(c, async () => { await press(); await leave(c, 'answered') })
}
async function reject(note: string, shots: string[]) {
  const c = card.value
  if (!c || busy.value || done.value) return
  await watched(c, async () => {
    await sendBack(note, shots)
    if (!failed(c.id) && card.value?.id === c.id) rejecting.value = false
    await leave(c, 'sent')
  })
}
// How the one on screen may end now: read again with the board, so a question whose
// task was stopped or finished meanwhile goes away, and its answer is never sent.
const endings = computed(() => (card.value && !gone.value ? taskEndings(card.value) : []))
watch(endings, (e) => { if (ending.value && !e.includes(ending.value)) ending.value = undefined })
// The task's other actions: none while one runs, or once it was handled elsewhere (but its sheet).
const more = (): MenuItem[] => {
  const c = card.value
  if (!c) return []
  const can = busy.value || done.value || answering.value ? [] : endings.value
  const ask = (how: TaskEnding) => () => { if (card.value?.id === c.id) askEnd(how) }
  return [
    ...(can.includes('done') ? [{ label: tl('Mark done'), icon: 'i-lucide-check', run: ask('done') }] : []),
    ...(can.length && c.parked?.room ? [{ label: tl('Resume now'), icon: 'i-lucide-play', run: () => resume('continue') }] : []),
    { label: tl('Open the task'), icon: 'i-lucide-square-arrow-out-up-right', run: answer },
    ...(can.includes('stop') ? [{ label: tl('Stop'), icon: 'i-lucide-square', danger: true, run: ask('stop') }] : []),
  ]
}
// Stop or Mark done asks first (TaskEnd), from the ⋯ menu or the To do's own Mark done (a pipeline watch past its limit).
function askEnd(how: TaskEnding) {
  if (!endings.value.includes(how) || busy.value || done.value) return
  ending.value = how
}
// Marked done: off the list at once. Closes only the confirmation it started on: moved to another task meanwhile, that one's stays.
async function end(act: () => Promise<void>) {
  const c = card.value
  const how = ending.value
  if (!c || !how || !endings.value.includes(how) || busy.value || done.value) return
  await act()
  if (failed(c.id)) return
  if (how === 'done') { handled.value = [...handled.value, c.id]; sync() }
  if (card.value?.id === c.id && ending.value === how) ending.value = undefined
}
// Snooze or dismiss the one on screen: off the list at once, the server keeps it.
const hiding = doingNow('hide')
function tomorrow() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return d.getTime()
}
const snoozes = [
  { label: tl('1 hour'), until: () => Date.now() + 3_600_000 },
  { label: tl('4 hours'), until: () => Date.now() + 4 * 3_600_000 },
  { label: tl('Until tomorrow'), until: tomorrow },
]
const snoozeItems = (): MenuItem[] => snoozes.map(s => ({ label: s.label, icon: 'i-lucide-alarm-clock', run: () => hide({ until: s.until() }) }))
async function hide(how: { until: number } | { dismiss: true }) {
  const c = card.value
  if (!c || hiding.value || busy.value || done.value || answering.value) return
  if (!await own(c, 'hide', () => api('/api/pm/review-hide', { id: c.id, ...how }))) return
  if (card.value?.id === c.id) dir.value = 1
  passed.value = { ...passed.value, [c.id]: pressedOn(c) }
}
async function showHidden() {
  const list = hiddenCards.value
  try {
    await Promise.all(list.map(c => api('/api/pm/review-hide', { id: c.id, show: true })))
    passed.value = Object.fromEntries(Object.entries(passed.value).filter(([id]) => !list.some(c => c.id === id)))
  }
  catch (e) { error.value = (e as Error).message }
  taskChanged()
}
async function fix() {
  const c = card.value
  if (!c || busy.value || done.value || gone.value) return
  await askFix()
  await leave(c, 'fixing')
}

// Allow or Deny a permission, Done, go on, Start the worker: once through, off the list like an answer.
async function answerWith(act: () => Promise<void>) {
  const c = card.value
  if (!c || busy.value || done.value || gone.value) return
  await watched(c, async () => { await act(); await leave(c, 'answered') })
}

// An agent's question answered here: typed to the agent, then the next one.
const asked = computed(() => card.value?.asks?.kind === 'question')
const answering = doingNow('answer')
// The answer sent, said on its own task only.
const sent = ref<{ id: string, text: string }>()
const answered = computed(() => (sent.value && sent.value.id === card.value?.id ? sent.value.text : undefined))
async function reply(text: string) {
  const c = card.value
  if (!c || answering.value || done.value || gone.value) return
  await watched(c, async () => {
    if (!await own(c, 'answer', () => api('/api/pm/answer', { id: c.id, text, asked: c.asks?.text ?? '' }))) return
    sent.value = { id: c.id, text }
    await leave(c, 'answered')
    if (sent.value?.id === c.id) sent.value = undefined
  })
}

// Where the user answers anything else: the task's sheet.
function answer() {
  const c = card.value
  if (!c) return
  open.value = false
  openTaskSheet(c.id)
}

function onKey(e: KeyboardEvent) {
  // The screenshot viewer (← →) or a menu open over it has its own keys.
  if (e.defaultPrevented || lightboxSrc.value || menuState.open || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"]')) return
  const k = e.key.toLowerCase()
  if (k === 'arrowright') go(1)
  else if (k === 'arrowleft') go(-1)
  else if (k === 'a') approve()
  else if (k === 'r' && acts.value && !ending.value && !done.value) rejecting.value = true
  else return
  e.preventDefault()
}
</script>

<template>
  <AppSheet v-model:open="open" :title="tl('Tasks to review')" tall @closed="emit('closed')">
    <div ref="root" class="review review-sheet" data-testid="review-sheet">
      <ProjectSelect v-model="filter" :items="filterItems" size="lg" class="review-filter" :aria-label="tl('Tasks shown')" data-testid="review-filter" />

      <p v-if="hiddenCards.length" class="muted review-hidden" data-testid="review-hidden">
        <span>{{ tl(`${hiddenCards.length} hidden`) }}</span>
        <UButton color="neutral" variant="link" size="lg" data-testid="review-show-hidden" @click="showHidden">{{ tl('Show') }}</UButton>
      </p>

      <div class="review-stage" :data-motion="still ? 'fade' : 'slide'" data-testid="review-stage">
        <Transition :name="motion">
      <article v-if="card && row" :key="card.id" class="review-item" :data-task="card.id" :data-kind="approves ? 'approve' : 'answer'" data-testid="review-item">
        <header class="review-head">
          <ProjectBadge :text="card.shown" :color="card.color" copy />
          <h3>{{ card.title }}</h3>
          <SpaceMenu v-if="!gone" :items="snoozeItems" :title="tl('Snooze')" icon="i-lucide-alarm-clock" :label="tl('Snooze')" size="lg" data-testid="review-snooze" />
          <UButton v-if="!gone" icon="i-lucide-eye-off" color="neutral" variant="ghost" size="lg" class="icon-btn" :disabled="hiding" :aria-label="tl('Dismiss')" :title="tl('Dismiss until something new happens')" data-testid="review-dismiss" @click="hide({ dismiss: true })" />
        </header>
        <p v-if="otherProject" class="muted review-other" data-testid="review-other-project">{{ tl(`Other project: ${otherProject}`) }}</p>
        <p v-if="gone" class="muted review-gone" data-testid="review-gone">{{ tl(`Handled elsewhere: ${gone}`) }}</p>
        <p v-if="card.needsHuman" class="review-needs" data-testid="review-needs">
          <b>{{ tl(`Needs you now: ${card.needsHuman.kind}`) }}</b>
          <a v-if="/^https?:\/\//.test(card.needsHuman.url ?? '')" :href="card.needsHuman.url" target="_blank" rel="noopener" data-testid="review-needs-url">{{ card.needsHuman.url }}</a>
        </p>
        <div class="review-scroll">
        <TaskReplied v-if="card.replied" :replied="card.replied" />
        <template v-if="approves || unseen">
          <p v-if="unseen" class="review-unseen" role="status" data-testid="review-unseen"><UIcon name="i-lucide-git-merge" />{{ tl(UNSEEN) }}</p>
          <LookAgainBanner v-else-if="card.state?.lookAgain" :look="card.state.lookAgain" />
          <TaskTldr :card="card" :worker="notes.worker" :review="notes.review" @comments="answer()">
            <template #review><TaskReview :card="card" :gallery="!!(shots.length && shotStep)" /></template>
            <ShotsSince v-if="shotStep" :task="card.id" :state="state" :step="shotStep.id" />
            <TaskShots v-if="shots.length && shotStep" :task="card.id" :shots="shots" :mode="shotMode(shotStep)" :head="state?.shotsHead?.[shotStep.id]" />
          </TaskTldr>
          <p class="review-meta">
            <a v-if="pr" :href="pr.url" target="_blank" rel="noopener" data-testid="review-pr">{{ linkLabel(pr) }}</a>
            <span v-if="verdict" data-testid="review-verdict">{{ tl(verdict) }}</span>
          </p>
        </template>
        <ReviewQuestion v-else-if="asked" :card="card" :busy="answering || !!gone" :sent="answered" @send="reply" />
        <TaskTodo v-else-if="kind" :card="card" :kind="kind" :pane="pane" :busy="busy || !!gone" :pressing="pressing" :refused="refused" :failed="!!error || !!refused"
          @press="pressStep" @start="start" @resume="resume" @decide="decide" @back="reject($event, [])" @review="restartReview" @ask="askCoordinator" @fix="fix" @continue="continueModel" @permission="answerWith(() => permit($event))" @human="answerWith(humanDone)" @worker="answerWith(startWorker)" @done="askEnd('done')" @comments="answer()" />
        <!-- Hidden, not closed, while Mark done or Stop asks: its note stays. -->
        <ReviewReject v-if="acts && rejecting" v-show="!ending" :card="card" :busy="busy" @send="reject" @cancel="rejecting = false" />
        <TaskEnd v-if="ending && endings.includes(ending)" :key="ending" :card="card" :how="ending" :busy="busy" :cards="data?.cards" @stop="why => end(() => stop(why))" @done="end(markDone)" @cancel="ending = undefined" />
        <p v-if="error" class="error" role="alert" data-testid="review-error">{{ error }}</p>
        <p v-if="approves && refused" class="error" role="alert" data-testid="review-refused">{{ stepRefusalText(refused) }}</p>
        </div>
      </article>

      <div v-else-if="data" key="done" class="review-done" data-testid="review-done">
        <UIcon name="i-lucide-check-check" class="review-done-icon" />
        <p><b>{{ tl('All done') }}</b></p>
        <p class="muted">{{ items.length ? tl(`${items.length} passed over, still in the list.`) : tl('The engine takes over: approved tasks merge in their own order.') }}</p>
        <UButton v-if="items.length" color="neutral" variant="outline" size="xl" icon="i-lucide-rotate-ccw" data-testid="review-restart" @click="at = 0">{{ tl('Back to the first') }}</UButton>
        <p v-if="split.others.length && !showOthers" class="muted review-more" data-testid="review-more">
          <span>{{ tl(`${split.others.length} more in other projects`) }}</span>
          <UButton color="neutral" variant="link" size="lg" data-testid="review-show-others" @click="showOthers = true">{{ tl('Show') }}</UButton>
        </p>
      </div>

      <div v-else key="loading" class="review-loading" aria-hidden="true" data-testid="review-loading">
        <USkeleton class="review-skel-head" />
        <USkeleton class="review-skel-body" />
      </div>
        </Transition>
      </div>
    </div>

    <template #footer>
      <div v-if="card" class="review-foot">
        <p v-if="done === 'fixing'" class="muted review-fixing" role="status" data-testid="review-fixing">{{ tl('The agent is fixing it') }}</p>
        <div class="review-buttons">
          <div class="review-choices" aria-live="polite">
            <template v-if="acts || unseen">
              <UButton color="primary" size="xl" :icon="done === 'approved' ? 'i-lucide-check-check' : 'i-lucide-check'" :class="{ confirmed: done === 'approved' }" :loading="unseen ? seeing : busy && !rejecting && !ending" :disabled="rejecting || !!ending || done === 'sent' || (unseen && !!gone)" class="review-approve" data-testid="review-approve" @click="approve">{{ done === 'approved' ? tl('Approved') : tl('Approve') }}</UButton>
              <UButton v-if="!unseen" color="error" variant="outline" size="xl" :icon="done === 'sent' ? 'i-lucide-check' : 'i-lucide-undo-2'" class="review-reject" :class="{ confirmed: done === 'sent' }" :disabled="busy || rejecting || !!ending || done === 'approved'" data-testid="review-reject-open" @click="!done && (rejecting = true)">{{ done === 'sent' ? tl('Sent back') : tl('Reject') }}</UButton>
            </template>
            <template v-else>
              <UButton color="neutral" variant="outline" size="xl" icon="i-lucide-square-arrow-out-up-right" data-testid="review-answer" @click="answer()">{{ tl('Open the task') }}</UButton>
            </template>
            <AgentButton :card="card" :primary="card.asks?.unread" @opened="open = false" />
          </div>
          <span class="review-actions" data-testid="review-actions"><SpaceMenu :items="more" :title="card.title" :label="tl('More actions')" size="lg" /></span>
        </div>
        <nav class="review-nav" :aria-label="tl('Progress')">
          <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" size="lg" class="icon-btn" :disabled="index === 0 || !!done" :aria-label="tl('Previous')" data-testid="review-prev" @click="go(-1)" />
          <span class="mono-label" data-testid="review-progress">{{ progress }}</span>
          <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" size="lg" class="icon-btn" :disabled="!!done" :aria-label="tl('Next')" data-testid="review-next" @click="go(1)" />
        </nav>
      </div>
    </template>
  </AppSheet>
</template>

<style scoped>
.review { display: flex; flex-direction: column; gap: 12px; flex: 1 0 auto; min-width: 0; padding: 0 16px; }
.review p { margin: 0; }
.review-filter { width: 100%; }
.review-stage { display: grid; min-width: 0; overflow-x: clip; }
.review-stage > * { grid-area: 1 / 1; min-width: 0; }
.review-item, .review-scroll { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.review-scroll > * { flex: none; }
/* The next task slides in, the current one out (prev: the other way). */
.review-slide-next-enter-active, .review-slide-next-leave-active, .review-slide-prev-enter-active, .review-slide-prev-leave-active { transition: transform .25s cubic-bezier(.2, .8, .2, 1); }
.review-fade-enter-active, .review-fade-leave-active { transition: opacity .15s ease-out; }
.review-slide-next-leave-active, .review-slide-prev-leave-active, .review-fade-leave-active { pointer-events: none; }
.review-slide-next-enter-from, .review-slide-prev-leave-to { transform: translateX(100%); }
.review-slide-next-leave-to, .review-slide-prev-enter-from { transform: translateX(-100%); }
.review-fade-enter-from, .review-fade-leave-to { opacity: 0; }
.review-choices .confirmed { pointer-events: none; border-color: var(--done); background: var(--done); color: var(--bg); }
.review-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.review-head h3 { flex: 1; min-width: 0; margin: 0; font: 600 16px/1.3 var(--display); overflow-wrap: anywhere; }
.review-gone { font: 12px/1.4 var(--mono); }
.review-head .icon-btn { flex: none; }
@media (pointer: coarse) { .review-head .icon-btn { width: 44px; height: 44px; } .review-hidden button, .review-more button { min-height: 44px; min-width: 44px; } }
.review-other { font: 12px/1.4 var(--mono); }
.review-unseen { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 8px 12px; border: 1px solid var(--line); border-left: 3px solid var(--done); background: var(--surface); font: 12px/1.4 var(--mono); text-transform: uppercase; letter-spacing: .12em; }
.review-unseen svg, .review-unseen .iconify { flex: none; color: var(--done); }
.review-loading { display: grid; gap: 10px; }
.review-skel-head { height: 24px; width: 60%; }
.review-skel-body { height: 160px; }
.review-more { display: flex; align-items: center; justify-content: center; gap: 8px; font: 12px/1.4 var(--mono); }
.review-hidden { display: flex; align-items: center; justify-content: space-between; gap: 8px; font: 12px/1.4 var(--mono); }
.review-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--muted); font: 12px/1.4 var(--mono); }
.review-needs { display: flex; flex-wrap: wrap; gap: 4px 12px; min-width: 0; color: var(--blocked); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
.review-needs a { color: var(--accent); }
.review-meta a { color: var(--accent); }
/* All done: icon, title, line and button grouped, centred in the body; the button at its own size. */
.review-done { display: flex; flex-direction: column; align-items: center; justify-content: center; align-self: center; gap: 8px; padding: 32px 0; text-align: center; }
.review-done > * { flex: none; }
.review:has(> .review-stage > .review-done) { min-height: 100%; }
.review-stage:has(> .review-done) { flex: 1 0 auto; }
.review-done .review-restart { margin-top: 4px; }
.review-done-icon { width: 32px; height: 32px; color: var(--done); }
.review-foot { display: grid; gap: 8px; padding: 12px 16px 0; border-top: 1px solid var(--line-soft); }
/* The ⋯ menu beside the buttons, never alone on a line of its own when they wrap (phone). */
.review-buttons { display: flex; align-items: flex-start; gap: 8px; }
.review-choices { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; min-width: 0; }
/* By touch, the 40 px ⋯ gets an invisible 44 × 44 px hit area, inside its own 44 px box (docs/design.md). */
@media (pointer: coarse) {
  .review-actions { display: grid; place-items: center; width: 44px; height: 44px; flex: none; }
  .review-actions :deep(.space-menu) { position: relative; }
  .review-actions :deep(.space-menu)::before { content: ''; position: absolute; left: 50%; top: 50%; width: 44px; height: 44px; transform: translate(-50%, -50%); }
}
.review-fixing { margin: 0; }
.review-nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
@media (max-width: 699px) {
  /* Phone: a grid. Each button gets a full row, Approve and Reject share one in
     halves; the last button (Open the agent) shares its row with the ⋯, a framed
     square as tall as the xl buttons, so the ⋯ never narrows a row above it.
     Reject spans the ⋯ column: both halves stay equal. */
  .review-buttons { display: grid; grid-template-columns: calc(50% - 4px) 1fr 2.5rem; align-items: start; }
  .review-choices { display: contents; }
  .review-choices > * { grid-column: 1 / -1; justify-content: center; }
  .review-choices > .review-approve:has(+ .review-reject) { grid-column: 1; }
  .review-choices > .review-reject { grid-column: 2 / -1; }
  .review-choices > :last-child:not(:first-child, .review-reject) { grid-column: 1 / 3; }
  .review-actions { grid-column: 3; display: grid; place-items: center; width: 2.5rem; height: 2.5rem; }
  .review-actions :deep(.space-menu) { width: 2.5rem; height: 2.5rem; border-color: var(--ui-border-accented); }
  /* A field typed in (Reject's note, AppSheet `.typing`): the pinned choices
     hide, so they never cover the text; Send back stays under its field. */
  :global(.hw-sheet:has(> .typing) > [data-slot="footer"]:has(.review-foot)) { display: none; }
}
</style>

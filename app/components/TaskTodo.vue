<script setup lang="ts">
// The task sheet's "To do" tab: what a task waiting for the user needs from
// them, and the buttons for it, nothing else (taskTodo picks the case). A
// visual merge shows its TL;DR (TaskTldr: else the worker's and the reviewer's notes), its
// screenshots large (swipe between them, tap to zoom), the link to the full reports, then
// Merge or Send back with a note. A step the user ends shows the TL;DR too. A step to merge
// or a refused one has Open the PR when a link proof is a pull request (any host).
// Accept is there as soon as the review passed, whatever the PR's state: while the engine
// updates it, what goes on is said under it (prUpdating). Once accepted, it stays loading until
// the merge ends, what it waits for said under it; while its checks are red, it is on hold
// instead, with why (the worker fixes them, or waits to). A step the coordinator holds that
// waits on the user says what waits, and Ask the coordinator sends it the user's message.
// A permission request (the folder trust prompt too) shows what is asked, whole, with Allow and Deny (no Allow
// when its screen could not be read), and when it ends by itself (EndsItself); work handed to an
// ended worker has Start the worker at any step; a task that needs a person has Done, go on
// (never Ask the agent to fix it: the agent waits for them); a reviewer that never started says so.
// The button pressed alone shows it sends (loading) until the server answered, the others
// disabled meanwhile; once through, a check on it for a moment (DONE_MS), Send back's says Sent back,
// Try again's and Watch again's Started; Mark done opens the sheet's confirmation. A step action (Try again's merge) is through once the task left that wait
// (useTaskActions), not when its request ends after the PR's checks.
// Under the step's line, below the TL;DR (its `review` slot), every step that is not a stop or a decision
// shows TaskReview: the task's links and screenshots to look at, one tap each (no screenshots chip above a gallery).
import { adviceChoices } from '#shared/pm/decisions'
import { canStart, coordinatorWait, workerEnded, mayAccept, mergeGoesNow, mergeStuck, mergeWaits, prLink, prUpdating, type Card } from '#shared/pm/board'
import { sendBackTo, stepLabels } from '#shared/pm/steps'
import { RESUMES, stoppedText, type Resume } from '#shared/pm/stop'
import { earlierCommit, shotUrl } from '#shared/pm/shots'
import { reviewNote, workerNote } from '#shared/pm/report'
import { agentCatchingUp, blockSaid, type BlockAct } from '#shared/pm/refusal'
import type { Choice } from '#shared/pm/verdict'
import type { Pane } from '#shared/types'
import type { WaitKind } from '#shared/pm/run'
import type { TodoKind } from '~/utils/taskTodo'

const props = defineProps<{ card: Card, kind: TodoKind, pane?: Pane, busy: boolean, pressing: boolean, refused: string, failed?: boolean, waitsFor?: string[], stepAbove?: boolean }>()
const emit = defineEmits<{ press: [], start: [], resume: [how: Resume], decide: [choice: Choice], back: [note: string], review: [], worker: [], ask: [], fix: [], continue: [], comments: [], done: [], permission: [allow: boolean], human: [] }>()

// Where the engine's catch-up of a conflict stands: the agent on it, or done.
const told = computed(() => agentCatchingUp(props.card))
// An approved merge on its way (server state, the same after a reload): what it waits for.
const waits = computed(() => mergeWaits(props.card))
// It waits on something the engine cannot do alone: said plainly, with Start the worker, no spinner.
const stuck = computed(() => mergeStuck(props.card))
// Start the worker: a stuck merge, or work handed to a worker that ended, at any step.
const startsWorker = computed(() => !!stuck.value || workerEnded(props.card))
// Otherwise it goes on now (Merge loading), or it is held: red checks the worker fixes or waits to fix.
const goes = computed(() => !stuck.value && mergeGoesNow(props.card))
// Not the user's turn yet the engine updates its PR: Accept with the step's own badge, what goes on under it.
const open = computed(() => mayAccept(props.card))
const accepts = computed(() => !props.card.yourTurn && open.value)
const updating = computed(() => (accepts.value ? prUpdating(props.card) : undefined))
const badge = computed(() => (!stuck.value && startsWorker.value ? tl('Its worker ended before finishing the work handed to it. Start it again to finish; the step then goes on.') : stuck.value ? tl(waits.value !== undefined ? 'Merge approved: it waits for its worker' : 'The merge waits for its worker') : goes.value ? tl('Merge approved: it merges by itself') : waits.value !== undefined ? `${tl('Merge approved, on hold')}: ${waits.value}` : accepts.value ? tl(stepLabels(props.card.plan[props.card.state!.at]!).badge) : stepRefusalText(props.card.yourTurn ?? '', told.value)))
const advice = computed(() => props.card.state?.yourTurn?.advice)
const choices = computed(() => (advice.value ? adviceChoices(advice.value) : { options: [] }))

// Visual merge: the newest step's screenshots of the result (after a rework, its new set).
const latest = computed(() => { const s = shotSteps(props.card)[0]; return s ? props.card.state!.shots![s.id]!.filter(x => x.phase === 'after') : [] })
const shots = computed(() => latest.value.map(x => shotUrl(props.card.id, x.file)))
// Shots of the result taken before the step's newest commit: marked, not hidden.
const older = computed(() => { const s = shotSteps(props.card)[0]; const head = s && props.card.state!.shotsHead?.[s.id]; return latest.value.map(x => earlierCommit(x, head)) })
const reworked = computed(() => latest.value.some(x => x.rework))
// Phone or desktop, from the image's shape once loaded.
const shape = ref<Record<string, 'phone' | 'desktop'>>({})
const loaded = (src: string, e: Event) => { const i = e.target as HTMLImageElement; shape.value = { ...shape.value, [src]: i.naturalWidth < i.naturalHeight ? 'phone' : 'desktop' } }
// The notes before the user's step: the worker's report and the review's verdict.
const notes = computed(() => (props.kind === 'merge' || props.kind === 'step') && props.card.state
  ? { worker: workerNote(props.card.plan, props.card.state), review: reviewNote(props.card.plan, props.card.state) }
  : {})
const pr = computed(() => (props.kind === 'merge' || props.kind === 'step' || props.kind === 'refused' ? prLink(props.card) : undefined))
const note = ref('')
// stepAbove: the step's own button (StepButton) is in the sheet's header, not here.
// Send back with a note on every step that waits for the user (the engine refuses it on any other step, or one running).
const sendsBack = computed(() => sendBackTo(props.card.plan, props.card.state?.at ?? 0) >= 0
  && (props.kind === 'merge' || (!!props.card.userLabel && !props.card.state?.acting && props.kind !== 'stopped' && props.kind !== 'decide')))
// A stalled review in one plain sentence: its reviewer gone, or still there past the step's time limit.
// A reviewer that never started: said so, the engine's reason under Details.
const notStarted = computed(() => (props.kind === 'review' ? reviewNotStarted(props.card) : undefined))
const reviewSay = computed(() => (notStarted.value
  ? tl('The reviewer never started. Restart the review once what stopped it is fixed.')
  : props.card.terminal
  ? tl(`The review has run over ${props.card.plan[props.card.state?.at ?? 0]?.timeout ?? 'its time limit'} without a verdict. Restart it to review the PR's latest commit from the start.`)
  : tl('The reviewer stopped without giving a verdict. Restart the review to review the PR\'s latest commit again.')))

// A step the coordinator holds, waiting on the user: since when (to the minute), its last `step wait` reason, asked yet.
const coord = computed(() => (props.kind === 'coordinator' ? coordinatorWait(props.card) : undefined))
const coordFor = computed(() => (coord.value ? fmtDuration(Math.floor((Date.now() - coord.value.since) / 60_000) * 60) : ''))

// A block its worker could fix: Ask the agent to fix it, the step's first button
// unless the failure may be outside the code (fixFirst: Try again first).
const fixes = computed(() => fixable(props.card, props.kind))
const fixesFirst = computed(() => fixFirst(props.card, props.kind))
// A failed engine action or a model refusal: a Blocked label, one plain sentence
// (the raw text under Details), and only the buttons that can end it, the
// recommended one first (blockSaid). Try again is here, not at the sheet's top.
const block = computed(() => (props.kind === 'refused' || props.kind === 'blocked') && !stuck.value
  ? blockSaid({ error: props.kind === 'refused' ? props.card.state?.yourTurn?.error ?? props.card.yourTurn ?? '' : undefined, waiting: props.card.yourTurn, fixable: fixes.value, pr: !!pr.value, told: told.value })
  : undefined)
const ACT: Record<BlockAct, { label: string, icon: string, fire?: () => void }> = {
  continue: { label: 'Continue with the same model', icon: 'i-lucide-play', fire: () => emit('continue') },
  retry: { label: 'Try again', icon: 'i-lucide-rotate-ccw', fire: () => emit('press') },
  fix: { label: 'Ask the agent to fix it', icon: 'i-lucide-wrench', fire: () => emit('fix') },
  pr: { label: 'Open the PR', icon: 'i-lucide-square-arrow-out-up-right' },
  done: { label: 'Mark done', icon: 'i-lucide-check', fire: () => emit('done') },
  watch: { label: 'Watch again', icon: 'i-lucide-rotate-ccw', fire: () => emit('press') },
}
// Watch again names how long it waits (the step's timeout).
const actLabel = (a: BlockAct) => (a === 'watch' && block.value?.limit ? tl(`Watch again, up to ${block.value.limit}`) : tl(ACT[a].label))

// The button pressed on this task: loading while its action runs, then done for a moment.
const pressed = ref('')
const confirmed = ref('')
const act = (key: string, fire: () => void) => { if (props.busy || confirmed.value) return; pressed.value = key; fire() }
const sending = (key: string) => props.busy && pressed.value === key
let doneTimer: ReturnType<typeof setTimeout> | undefined
watch(() => props.busy, (b, was) => {
  if (b || !was || !pressed.value) return
  if (!props.failed) {
    confirmed.value = pressed.value
    if (pressed.value === 'back') note.value = ''
    clearTimeout(doneTimer)
    doneTimer = setTimeout(() => { confirmed.value = '' }, DONE_MS)
  }
  pressed.value = ''
})
watch(() => props.card.id, () => { pressed.value = ''; confirmed.value = '' })
onBeforeUnmount(() => clearTimeout(doneTimer))

const ASK_LABEL: Record<WaitKind, [string, string]> = { question: ['Its agent asks a question', 'Son agent pose une question'], permission: ['Its agent asks for a permission', 'Son agent demande une autorisation'], auth: ['Its agent needs its login again', 'Son agent doit se reconnecter'] }
</script>

<template>
  <div class="todo" :data-todo="kind" data-testid="task-todo">
    <template v-if="kind === 'merge'">
      <LookAgainBanner v-if="card.state?.lookAgain" :look="card.state.lookAgain" />
      <p class="todo-say" data-testid="task-badge">{{ badge }}</p>
      <TaskTldr :card="card" :worker="notes.worker" :review="notes.review" @comments="emit('comments')">
        <template #review><TaskReview :card="card" gallery /></template>
        <ShotsSince v-if="shotSteps(card)[0]" :task="card.id" :state="card.state" :step="shotSteps(card)[0]!.id" />
        <span v-if="reworked" class="mono-label muted" data-testid="todo-rework">{{ tl('Screenshots after rework') }}</span>
        <ul class="todo-shots" data-testid="todo-shots">
          <li v-for="(src, i) in shots" :key="src">
            <button type="button" class="todo-shot" :aria-label="tl(`Screenshot ${i + 1}, full size`)" data-testid="shot" @click="openLightbox(shots, i)">
              <img :src="src" alt="" decoding="async" @load="loaded(src, $event)">
            </button>
            <span v-if="shape[src]" class="mono-label muted">{{ shape[src] === 'phone' ? tl('Phone', 'Téléphone') : tl('Desktop', 'Ordinateur') }}</span>
            <span v-if="older[i]" class="mono-label muted" data-testid="todo-earlier">{{ tl('Earlier commit') }}</span>
          </li>
        </ul>
      </TaskTldr>
    </template>

    <template v-else-if="kind === 'decide' && advice">
      <p class="todo-say" data-testid="task-badge">{{ card.yourTurn }}</p>
      <p class="muted">{{ advice.why }}</p>
    </template>

    <p v-else-if="kind === 'stopped'" class="todo-say" data-testid="task-badge">{{ stoppedText(card.stopped!) }} · {{ fmtDateTime(card.stopped!.at) }}</p>

    <template v-else-if="kind === 'login'">
      <p class="todo-say" data-testid="task-badge">{{ tl(`Stopped: its login expired on ${card.loginStop} again, right after wherdr restarted it`) }}</p>
      <p class="muted">{{ tl('Log in there again, then start it again: its agent goes on where it stopped. I logged in on the login notice restarts it too.') }}</p>
    </template>

    <template v-else-if="kind === 'ask'">
      <p class="mono-label">{{ tl(...ASK_LABEL[card.asks!.kind]) }}</p>
      <PromptDetailBlock v-if="card.asks!.prompt" :detail="card.asks!.prompt" data-testid="todo-prompt" />
      <p v-else-if="!card.asks!.unread || /^approve /i.test(card.asks!.text)" class="todo-say task-desc" data-testid="task-badge">{{ card.asks!.text }}</p>
      <p v-if="card.asks!.unread" class="todo-say" data-testid="todo-unread">{{ tl('What it asks cannot be read here: open the agent to see it and answer.') }}</p>
      <EndsItself v-if="card.asks!.until !== undefined" :until="card.asks!.until" class="muted" />
      <p v-if="!pane" class="muted">{{ tl('Its agent is not on screen here: open it from its machine.') }}</p>
      <TaskReview :card="card" />
    </template>

    <template v-else-if="kind === 'coordinator' && coord">
      <p class="todo-say" data-testid="task-badge">{{ tl(`Waiting for the coordinator to check the ${coord.step}`) }}</p>
      <p class="muted" data-testid="todo-coordinator-wait">{{ tl(`At this step for ${coordFor}`) }}<template v-if="coord.reason"> · {{ tl('Coordinator:') }} {{ coord.reason }}</template></p>
      <TaskReview :card="card" />
    </template>

    <template v-else-if="kind === 'review'">
      <p class="todo-say" data-testid="task-badge">{{ reviewSay }}</p>
      <details v-if="notStarted" class="todo-block-detail" data-testid="todo-review-detail">
        <summary>{{ tl('Details') }}</summary>
        <p>{{ notStarted }}</p>
      </details>
      <TaskReview :card="card" />
    </template>

    <template v-else-if="block && !refused">
      <div class="todo-block" data-testid="todo-block">
        <p class="todo-block-label"><UIcon name="i-lucide-triangle-alert" class="todo-block-icon" aria-hidden="true" />{{ tl('Blocked') }}</p>
        <p data-testid="task-badge">{{ tl(block.say) }}</p>
        <details v-if="block.detail" class="todo-block-detail" data-testid="todo-block-detail">
          <summary>{{ tl('Details') }}</summary>
          <p>{{ block.detail }}</p>
        </details>
      </div>
      <TaskTldr :card="card" :worker="notes.worker" :review="notes.review" @comments="emit('comments')">
        <template #review><TaskReview :card="card" /></template>
      </TaskTldr>
    </template>

    <template v-else-if="!refused">
      <p class="todo-say" data-testid="task-badge">{{ badge }}</p>
      <TaskTldr :card="card" :worker="notes.worker" :review="notes.review" @comments="emit('comments')">
        <template #review><TaskReview :card="card" /></template>
      </TaskTldr>
    </template>

    <div class="todo-actions">
      <template v-if="kind === 'decide'">
        <div v-for="o in choices.options" :key="o" class="todo-choice">
          <UButton size="xl" :color="o === choices.recommend ? 'primary' : 'neutral'" :variant="o === choices.recommend ? 'solid' : 'outline'" :class="{ confirmed: confirmed === `decide:${o}` }" :icon="confirmed === `decide:${o}` ? 'i-lucide-check' : undefined" :loading="sending(`decide:${o}`)" :disabled="busy" :data-choice="o" @click="act(`decide:${o}`, () => emit('decide', o))">
            {{ tl(...CHOICE_LABEL[o]) }}<template v-if="o === choices.recommend"> · {{ tl('recommended', 'conseillé') }}</template>
          </UButton>
          <small class="muted">{{ tl(CHOICE_MEANING[o]) }}</small>
        </div>
      </template>
      <UButton v-else-if="kind === 'login'" color="primary" size="xl" :icon="confirmed === 'resume:continue' ? 'i-lucide-check' : 'i-lucide-play'" :class="{ confirmed: confirmed === 'resume:continue' }" :loading="sending('resume:continue')" :disabled="busy" data-testid="todo-login-start" @click="act('resume:continue', () => emit('resume', 'continue'))">{{ tl('Start again') }}</UButton>
      <template v-else-if="kind === 'stopped'">
        <div v-for="how in RESUMES" :key="how" class="todo-choice">
          <UButton size="xl" :color="how === 'continue' ? 'primary' : 'neutral'" :variant="how === 'continue' ? 'solid' : 'outline'" :class="{ confirmed: confirmed === `resume:${how}` }" :icon="confirmed === `resume:${how}` ? 'i-lucide-check' : undefined" :loading="sending(`resume:${how}`)" :disabled="busy" :data-resume="how" @click="act(`resume:${how}`, () => emit('resume', how))">{{ tl(...RESUME_LABEL[how]) }}</UButton>
          <small class="muted">{{ tl(RESUME_MEANING[how]) }}</small>
        </div>
      </template>
      <div v-else class="task-sheet-actions todo-buttons">
        <template v-if="block">
          <UButton v-for="(a, i) in block.acts" :key="a" :color="i === 0 ? 'primary' : 'neutral'" :variant="i === 0 ? 'solid' : 'outline'" size="xl" :icon="confirmed === a ? 'i-lucide-check' : ACT[a].icon" :class="['hit-44', { confirmed: confirmed === a }]"
            :loading="a === 'retry' || a === 'watch' ? pressing : sending(a)" :disabled="a !== 'pr' && busy" :to="a === 'pr' ? pr?.url : undefined" :target="a === 'pr' ? '_blank' : undefined" :data-testid="`todo-${a}`" :data-act="a" @click="ACT[a].fire && act(a, ACT[a].fire)">{{ confirmed === a && (a === 'retry' || a === 'watch') ? tl('Started') : actLabel(a) }}</UButton>
        </template>
        <UButton v-else-if="fixes" :color="fixesFirst ? 'primary' : 'neutral'" :variant="fixesFirst ? 'solid' : 'outline'" size="xl" :icon="confirmed === 'fix' ? 'i-lucide-check' : 'i-lucide-wrench'" :class="{ confirmed: confirmed === 'fix' }" :loading="sending('fix')" :disabled="busy" data-testid="todo-fix" @click="act('fix', () => emit('fix'))">{{ tl('Ask the agent to fix it') }}</UButton>
        <StepButton v-if="card.userLabel && kind !== 'refused' && !stepAbove" :card="card" :busy="busy" :loading="sending('press')" @press="act('press', () => emit('press'))" />
        <UButton v-if="pr && !block" color="neutral" variant="outline" size="xl" icon="i-lucide-square-arrow-out-up-right" :to="pr.url" target="_blank" data-testid="todo-pr">{{ tl('Open the PR') }}</UButton>
        <template v-if="kind === 'ask' && card.asks?.kind === 'permission' && !refused">
          <UButton v-if="!card.asks.unread" color="primary" size="xl" :icon="confirmed === 'allow' ? 'i-lucide-check' : 'i-lucide-shield-check'" :class="{ confirmed: confirmed === 'allow' }" :loading="sending('allow')" :disabled="busy" data-testid="todo-allow" @click="act('allow', () => emit('permission', true))">{{ tl('Allow') }}</UButton>
          <UButton color="neutral" variant="outline" size="xl" :icon="confirmed === 'deny' ? 'i-lucide-check' : 'i-lucide-shield-x'" :class="{ confirmed: confirmed === 'deny' }" :loading="sending('deny')" :disabled="busy" data-testid="todo-deny" @click="act('deny', () => emit('permission', false))">{{ tl('Deny') }}</UButton>
        </template>
        <UButton v-if="card.needsHuman" color="primary" size="xl" :icon="confirmed === 'human' ? 'i-lucide-check' : 'i-lucide-check-check'" :class="{ confirmed: confirmed === 'human' }" :loading="sending('human')" :disabled="busy" data-testid="todo-human-done" @click="act('human', () => emit('human'))">{{ tl('Done, go on') }}</UButton>
        <UButton v-if="startsWorker" color="primary" size="xl" :icon="confirmed === 'worker' ? 'i-lucide-check' : 'i-lucide-play'" :class="{ confirmed: confirmed === 'worker' }" :loading="sending('worker')" :disabled="busy" data-testid="todo-worker-start" @click="act('worker', () => emit('worker'))">{{ tl('Start the worker') }}</UButton>
        <UButton v-if="kind === 'review'" color="primary" size="xl" :icon="confirmed === 'review' ? 'i-lucide-check' : 'i-lucide-rotate-ccw'" :class="{ confirmed: confirmed === 'review' }" :loading="sending('review')" :disabled="busy" data-testid="todo-review-restart" @click="act('review', () => emit('review'))">{{ tl('Restart the review') }}</UButton>
        <UButton v-if="coord" color="primary" size="xl" :icon="coord.asked ? 'i-lucide-check' : 'i-lucide-message-circle'" :loading="sending('ask')" :disabled="busy || coord.asked !== undefined" data-testid="todo-ask-coordinator" @click="act('ask', () => emit('ask'))">{{ coord.asked ? tl('Asked') : tl('Ask the coordinator') }}</UButton>
        <UButton v-if="kind === 'blocked' && canStart(card) && !waitsFor?.length" color="primary" size="xl" :icon="confirmed === 'start' ? 'i-lucide-check' : 'i-lucide-play'" :class="{ confirmed: confirmed === 'start' }" :loading="sending('start')" :disabled="busy" data-testid="task-start" @click="act('start', () => emit('start'))">{{ tl('Start', 'Lancer') }}</UButton>
        <!-- Open the agent: next to the task's other buttons (AgentButton), not here. -->
      </div>
    </div>
    <p v-if="pressing" class="muted" role="status" data-testid="step-user-busy">{{ tl('Running this step… A merge waits for the PR\'s checks, which can take a few minutes.', 'Étape en cours… Une fusion attend les vérifications de la PR, ce qui peut prendre quelques minutes.') }}</p>
    <p v-else-if="stuck" class="error" role="alert" data-testid="step-user-stuck">{{ tl(stuck) }}</p>
    <p v-else-if="waits !== undefined" class="muted" role="status" data-testid="step-user-waits">{{ tl('Waiting:') }} {{ waits }}</p>
    <p v-else-if="updating" class="muted" role="status" data-testid="step-user-updating">{{ tl(`${updating[0]!.toUpperCase()}${updating.slice(1)}: accept now, it merges once the PR is ready.`) }}</p>
    <p v-else-if="coord?.asked" class="muted" role="status" data-testid="todo-asked">{{ tl('Sent as your message. The coordinator checks it now; the task comes back here at its next time limit.') }}</p>
    <p v-else-if="refused" class="error" role="alert" :title="refused" data-testid="step-user-refused">{{ stepRefusalText(refused, told) }}</p>

    <form v-if="sendsBack" class="todo-back" data-testid="todo-back" @submit.prevent="note.trim() && act('back', () => emit('back', note.trim()))">
      <UTextarea v-model="note" :rows="2" autoresize maxlength="2000" size="xl" :placeholder="tl('What to change')" data-testid="todo-back-note" />
      <UButton type="submit" color="neutral" variant="outline" size="xl" :icon="confirmed === 'back' ? 'i-lucide-check' : 'i-lucide-undo-2'" :class="{ confirmed: confirmed === 'back' }" :loading="sending('back')" :disabled="busy || (!note.trim() && confirmed !== 'back')" data-testid="todo-back-send">{{ confirmed === 'back' ? tl('Sent back') : tl('Send back') }}</UButton>
    </form>
  </div>
</template>

<style scoped>
.todo { display: flex; flex-direction: column; gap: 12px; flex: 1 0 auto; }
.todo p { margin: 0; }
/* The sheet scrolls, never the command in it. */
.todo .prompt-detail { margin: 0; }
.todo :deep(.prompt-detail-code) { max-height: none; overflow: hidden; }
.todo :deep(.prompt-detail-code.collapsed) { max-height: calc(6 * 1.5em + 16px); }
.todo-say { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
/* Same band as the TL;DR (TaskTldr), in the blocked colour. */
.todo-block { display: grid; gap: 6px; min-width: 0; padding: 10px 12px; border: 1px solid var(--line); border-left: 2px solid var(--blocked); background: color-mix(in srgb, var(--blocked) 9%, var(--bg)); }
/* A little of --text keeps the label AA on the tint in every theme. */
.todo-block-label { display: flex; align-items: center; gap: 6px; color: color-mix(in srgb, var(--blocked) 75%, var(--text)); font: 600 12px/1.4 var(--mono); text-transform: uppercase; letter-spacing: .04em; }
.todo-block-icon { width: 14px; height: 14px; flex: none; }
.todo-block-detail summary { display: inline-flex; align-items: center; min-height: 44px; color: var(--muted); font: 12px/1.4 var(--mono); cursor: pointer; }
.todo-block-detail summary::before { content: '▸'; margin-right: 6px; }
.todo-block-detail[open] summary::before { content: '▾'; }
@media (pointer: fine) { .todo-block-detail summary { min-height: 0; } }
.todo-block-detail p { color: var(--muted); font: 12px/1.5 var(--mono); overflow-wrap: anywhere; }
.todo-actions { display: flex; flex-direction: column; gap: 10px; }
.todo-choice { display: grid; gap: 4px; justify-items: start; }
/* The step's button beside Open the PR: one row, wrapping on the phone. */
.todo-actions .task-sheet-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
/* The screenshots large, one per screen width on the phone: swipe between
   them (a thin bar under the row). On a computer they wrap as a grid. */
.todo-shots { display: flex; gap: 12px; margin: 0; padding: 0 0 6px; list-style: none; overflow-x: auto; scroll-snap-type: x mandatory; overscroll-behavior-x: contain; }
.todo-shots li { flex: 0 0 auto; max-width: 100%; display: grid; gap: 4px; align-content: start; scroll-snap-align: start; }
.todo-shot { display: block; max-width: 100%; padding: 0; border: 1px solid var(--line); background: var(--surface); cursor: zoom-in; }
/* Large, yet leaving Merge in view. */
.todo-shot img { display: block; height: auto; max-height: min(40vh, 420px); max-width: 100%; width: auto; }
/* On the phone the step's buttons (Merge…) stay pinned at the bottom of the
   sheet while its content scrolls: always in reach, flush with the sheet's edge,
   the home bar's room inside the bar (--sheet-safe). The sheet's body then adds
   no padding below it (main.css), so nothing shows under it; the bar comes last
   (order), under the step's status and Send back, and at the bottom of a short tab.
   While a field of the sheet is typed in, it hides (below). */
@media (max-width: 699px) {
  .todo :deep(.prompt-detail-code.collapsed) { max-height: calc(3 * 1.5em + 16px); }
  .todo-shot img { max-height: 26vh; }
  .todo-actions .task-sheet-actions > * { flex: 1 1 auto; justify-content: center; }
  :global(.hw-sheet > [data-slot="body"]:not(.typing):has(.todo-actions > .todo-buttons:not(:empty))) { padding-bottom: 0; }
  .todo-actions:has(> .todo-buttons:not(:empty)) { order: 1; margin-top: auto; position: sticky; bottom: 0; z-index: 1; padding: 10px 0 calc(10px + var(--sheet-safe, 0px)); background: var(--sheet-bg, var(--bg)); border-top: 1px solid var(--line-soft); }
  /* A field typed in (Send back's note, AppSheet `.typing`): the bar hides, so
     it never covers the text; Send back stays right under its field. */
  :global(.hw-sheet:has(> .typing) .todo-actions:has(> .todo-buttons:not(:empty))) { display: none; }
}
/* On a computer the screenshots wrap as a grid. */
@media (min-width: 700px) {
  .todo-shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); overflow: visible; padding: 0; }
  .todo-shots li { min-width: 0; justify-items: start; }
}
.todo-back { display: grid; gap: 8px; }
/* Done (DONE_MS): as Approve in Tasks to review. */
.todo .confirmed { pointer-events: none; border-color: var(--done); background: var(--done); color: var(--bg); }
.todo-back > button { justify-self: start; }
</style>

<script setup lang="ts">
// Task list for BacklotStudioSheet with priority/status/verdict metadata and MenuSheet trigger.
import { UIcon } from '#components'
import type { BacklotTask } from '../../shared/backlot'
import { t, tl } from '../utils/i18n'
import { taskHasMenu } from './backlotOps'

defineProps<{
  tasks: BacklotTask[]
  locked: boolean
  busy: boolean
  finished: boolean
}>()

const emit = defineEmits<{
  openMenu: [task: BacklotTask]
}>()
</script>

<template>
  <section v-if="tasks.length" class="bls-block" data-testid="backlot-tasks">
    <h3 class="bls-title">{{ t('Tasks') }}</h3>
    <ul class="bls-list">
      <li v-for="task in tasks" :key="task.id" class="bls-task" :data-testid="`backlot-task-${task.id}`">
        <div class="bls-task-head">
          <p class="bl-meta"><b>{{ task.id }}</b><span>{{ task.status }}</span><span>{{ task.priority }}</span><span v-if="task.behind">{{ t('Behind') }}</span></p>
          <button
            v-if="taskHasMenu(task, finished)"
            type="button" class="mono-btn bl-btn bl-icon-btn"
            :disabled="locked || busy"
            :aria-label="tl(`Actions for ${task.id}`)"
            data-testid="backlot-task-menu"
            @click="emit('openMenu', task)"
          >
            <UIcon name="i-lucide-ellipsis" />
          </button>
        </div>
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
</template>

<style scoped>
.bls-block { display: grid; gap: 8px; }
.bls-title { margin: 0; font: 500 10.5px/1 var(--mono); letter-spacing: .16em; text-transform: uppercase; color: var(--muted); }
.bls-list { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); }
.bls-task { display: grid; gap: 4px; padding: 10px 12px; background: var(--surface); }
.bls-task + .bls-task { border-top: 1px solid var(--line-soft); }
.bls-task-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.bl-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 0; color: var(--muted); font: 400 11px/1.35 var(--mono); }
.bl-meta b { color: var(--text-2); }
.bl-line { margin: 0; color: var(--text-2); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.bl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); background: var(--surface); color: var(--text); font: inherit; cursor: pointer; touch-action: manipulation; }
.bl-btn:hover:not(:disabled) { background: var(--surface-2); }
.bl-btn:disabled { color: var(--dim); cursor: default; }
.bl-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.bl-icon-btn { min-width: 44px; padding: 0 10px; }
</style>

<script setup lang="ts">
// Text of a user message: each reference ("↳ … —" line, see
// shared/reference.ts) shown as a quote, its answer below it. A tap on a quote
// of the conversation shows the agent message it names. Runs of "> " lines,
// as quotes were written before, show as quotes too. A task id of a known
// project (WHR-12, utils/taskIds.ts) shows as its key badge, a tap opening the
// task's sheet; a reference line stays as written.
import { refSegments, type Reference } from '#shared/reference'
import { plainTaskIdParts } from '~/utils/taskIds'

const props = defineProps<{ text: string }>()
// Blank lines around a quote only set it apart in the message as sent.
const segments = computed(() => refSegments(props.text)
  .map(s => (s.kind === 'ref' ? s : { ...s, text: s.text.replace(/^\n+|\n+$/g, '') }))
  .filter(s => s.kind === 'ref' || s.text))
const parts = (text: string) => plainTaskIdParts(text, key => Boolean(projectBadgeOf(key)))
function openTask(e: MouseEvent, id: string) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  e.stopPropagation()
  openTaskSheet(id)
}
const goto = inject<((ref: Reference, el: HTMLElement) => void) | null>('gotoRef', null)
// What a quote names, before its excerpt: "11:37", "11:37 · #3", "Decision",
// and the conversation it was taken from: "11:37 · api-review".
const meta = (r: Reference) => (r.kind === 'task' ? r.label.replace(/\s*:$/, '') : [r.time, r.n ? `#${r.n}` : '', r.src?.name].filter(Boolean).join(' · '))
</script>

<template>
  <template v-for="(s, i) in segments" :key="i">
    <component
      :is="goto && s.ref.kind !== 'task' ? 'button' : 'span'" v-if="s.kind === 'ref'" class="msg-ref" :data-kind="s.ref.kind"
      :type="goto && s.ref.kind !== 'task' ? 'button' : undefined" :aria-label="goto && s.ref.kind !== 'task' ? `${t('Show original message')}: ${s.ref.excerpt}` : undefined"
      @click="goto && s.ref.kind !== 'task' && goto(s.ref, $event.currentTarget as HTMLElement)"
    >
      <span class="msg-ref-mark" aria-hidden="true">↳</span><span v-if="meta(s.ref)" class="msg-ref-meta">{{ meta(s.ref) }}</span><span class="msg-ref-text">{{ s.ref.excerpt }}</span>
    </component>
    <span v-else :class="{ 'msg-q': s.kind === 'quote' }">
      <template v-for="(p, j) in parts(s.text)" :key="j">
        <template v-if="typeof p === 'string'">{{ p }}</template>
        <NoteBadge v-else :badge="{ kind: 'project', key: p.key, task: p.id }" @click="openTask($event, p.id)" />
      </template>
    </span>
  </template>
</template>

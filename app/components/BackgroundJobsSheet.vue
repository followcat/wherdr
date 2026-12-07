<script setup lang="ts">
// Claude Code's background jobs (WHR-625), opened from the conversation's
// "1 shell running in the background" line: each job's description and command, its latest
// output and Stop, which goes through Claude's own Background dialog.
import type { BackgroundJob } from '#shared/types'

const props = defineProps<{ paneId: string }>()
const open = defineModel<boolean>('open', { default: false })
const jobs = ref<BackgroundJob[] | null>(null)
const error = ref('')
const stopping = ref<string | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null
// The clock of the elapsed times, moved on each refresh.
const now = ref(Date.now())

// The first read of a long conversation can take a while (claudeJobs.ts reads its end first):
// past SLOW_MS the sheet says so, past FIRST_MS it gives up with Try again. The server keeps
// what it read, so Try again goes on from there.
const SLOW_MS = 1500
const FIRST_MS = 20_000
const slow = ref(false)
let slowTimer: ReturnType<typeof setTimeout> | null = null
function quiet() {
  if (slowTimer) clearTimeout(slowTimer)
  slowTimer = null
  slow.value = false
}

// One request at a time: a refresh during one waits for its answer; opening the sheet or
// Try again cancels it and starts over, so a stalled refresh never holds the first read.
let request: AbortController | null = null
async function load(restart = false) {
  if (timer) clearTimeout(timer)
  timer = null
  if (request && !restart) return
  request?.abort()
  const mine = request = new AbortController()
  const first = jobs.value === null
  let deadline: ReturnType<typeof setTimeout> | null = null
  if (first) {
    quiet()
    slowTimer = setTimeout(() => { slow.value = true }, SLOW_MS)
    deadline = setTimeout(() => mine.abort(new DOMException('Timed out', 'TimeoutError')), FIRST_MS)
  }
  try {
    const got = (await api<{ jobs: BackgroundJob[] }>(`/api/jobs?pane=${encodeURIComponent(props.paneId)}`, undefined, mine.signal)).jobs
    if (request !== mine) return
    jobs.value = got
    error.value = ''
    now.value = Date.now()
  } catch (e) {
    if (request !== mine) return
    error.value = (e as Error).name === 'TimeoutError' ? t('Reading the conversation took too long.') : (e as Error).message
  } finally { if (deadline) clearTimeout(deadline) }
  request = null
  if (first) quiet()
  if (open.value) timer = setTimeout(load, 2000)
}
function retry() {
  error.value = ''
  void load(true)
}
watch(open, (v) => {
  if (v) { jobs.value = null; error.value = ''; void load(true) } else {
    if (timer) { clearTimeout(timer); timer = null }
    request?.abort()
    request = null
    quiet()
  }
}, { immediate: true })
onBeforeUnmount(() => { if (timer) clearTimeout(timer); request?.abort(); quiet() })

const KIND = { shell: 'Shell', agent: 'Agent', teammate: 'Teammate', monitor: 'Monitor' } as const
function since(at: number | null) {
  if (!at) return ''
  const s = Math.max(0, Math.round((now.value - at) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`
}

async function stop(j: BackgroundJob) {
  if (!(await askConfirm(t('Stop this job? Claude Code stops it from its Background list.'), t('Stop'), 'error', j.title || j.command))) return
  stopping.value = j.id
  try {
    await api('/api/jobs', { pane_id: props.paneId, id: j.id })
    toast(t('Job stopped'))
    jobs.value = jobs.value?.filter(x => x.id !== j.id) ?? null
  } catch (e) { toast((e as Error).message, true) } finally { stopping.value = null }
  void load()
}
</script>

<template>
  <AppSheet v-model:open="open" :title="t('Background jobs')" wide>
    <div class="bg-jobs">
      <template v-if="jobs === null && !error">
        <USkeleton v-for="i in 2" :key="i" class="bg-job-skel" />
        <p v-if="slow" class="bg-jobs-note">{{ t('Reading the conversation…') }}</p>
      </template>
      <p v-else-if="error && !jobs" class="bg-jobs-note">{{ error }} <UButton color="neutral" variant="link" @click="retry">{{ t('Try again') }}</UButton></p>
      <p v-else-if="!jobs?.length" class="bg-jobs-note">{{ t('No job left running in the background.') }}</p>
      <section v-for="j in jobs" v-else :key="j.id" class="bg-job">
        <div class="bg-job-head">
          <span class="bg-job-kind">{{ t(KIND[j.kind]) }}<template v-if="j.startedAt"> · {{ since(j.startedAt) }}</template></span>
          <UButton icon="i-herdr-stop" color="error" variant="outline" size="sm" class="bg-job-stop" :loading="stopping === j.id" :disabled="!!stopping" @click="stop(j)">{{ t('Stop') }}</UButton>
        </div>
        <p v-if="j.title" class="bg-job-title">{{ j.title }}</p>
        <code class="bg-job-cmd">{{ j.command || j.id }}</code>
        <pre v-if="j.lines.length" class="bg-job-out">{{ j.lines.join('\n') }}</pre>
        <p v-else class="bg-job-empty">{{ t('No output yet') }}</p>
      </section>
    </div>
  </AppSheet>
</template>

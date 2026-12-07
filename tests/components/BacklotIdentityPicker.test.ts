// Component tests for BacklotIdentityPicker cascading runner -> model -> effort selection.
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, expect, it } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import BacklotIdentityPicker from '~/backlot/BacklotIdentityPicker.vue'
import type { BacklotRunnerInfo } from '#shared/backlot'
import { segPick, segValue } from '../helpers/select'

let w: Awaited<ReturnType<typeof mountSuspended>> | null = null

afterEach(() => {
  w?.unmount()
  w = null
  document.body.innerHTML = ''
})

const BASE_RUNNERS: BacklotRunnerInfo[] = [
  {
    runner: 'claude',
    status: 'available',
    needs_path: false,
    models: ['sonnet', 'opus'],
    efforts: ['high', 'medium'],
  },
  {
    runner: 'codex',
    status: 'available',
    needs_path: false,
    models: ['gpt-5.4', 'gpt-5.3-codex'],
    efforts: ['xhigh', 'high', 'medium'],
  },
  {
    runner: 'local',
    status: 'needs_path',
    needs_path: true,
    models: [],
    efforts: [],
  },
]

it('cascades runner -> model -> effort defaults via SettingsChoice and supports empty-model fallback', async () => {
  const runner = ref('')
  const model = ref('')
  const effort = ref('')

  const Host = defineComponent({
    components: { BacklotIdentityPicker },
    setup: () => ({ runners: BASE_RUNNERS, runner, model, effort }),
    template: `
      <BacklotIdentityPicker
        v-model:runner="runner"
        v-model:model="model"
        v-model:effort="effort"
        :runners="runners"
        test-id-prefix="picker"
      />
    `,
  })

  w = await mountSuspended(Host, { attachTo: document.body })
  await nextTick()

  expect(runner.value).toBe('claude')
  expect(model.value).toBe('sonnet')
  expect(effort.value).toBe('high')
  expect(segValue(w, 'picker-runner')).toBe('claude')
  expect(segValue(w, 'picker-model')).toBe('sonnet')
  expect(segValue(w, 'picker-effort')).toBe('high')

  // Switching runner resets incompatible model to new runner default and keeps compatible effort.
  await segPick(w, 'picker-runner', 'codex')
  await nextTick()
  expect(runner.value).toBe('codex')
  expect(model.value).toBe('gpt-5.4')
  expect(effort.value).toBe('high')

  // Selecting runner with empty models shows text fallback input and hides effort picker.
  await segPick(w, 'picker-runner', 'local')
  await nextTick()
  expect(runner.value).toBe('local')
  expect(model.value).toBe('')
  expect(effort.value).toBe('')
  expect(w.find('[data-testid="picker-effort"]').exists()).toBe(false)
  expect(w.find('[data-testid="picker-runner-note"]').exists()).toBe(true)

  const input = w.get<HTMLInputElement>('[data-testid="picker-model-input"]')
  await input.setValue('qwen3-coder')
  expect(model.value).toBe('qwen3-coder')
})

it('uses USelect automatically when runner or model options exceed four items', async () => {
  const manyRunners: BacklotRunnerInfo[] = [
    {
      runner: 'r1',
      status: 'available',
      needs_path: false,
      models: ['m1', 'm2', 'm3', 'm4', 'm5'],
      efforts: ['low', 'high'],
    },
    { runner: 'r2', status: 'available', needs_path: false, models: ['m2'], efforts: [] },
    { runner: 'r3', status: 'available', needs_path: false, models: ['m3'], efforts: [] },
    { runner: 'r4', status: 'available', needs_path: false, models: ['m4'], efforts: [] },
    { runner: 'r5', status: 'available', needs_path: false, models: ['m5'], efforts: [] },
  ]

  const Host = defineComponent({
    components: { BacklotIdentityPicker },
    setup: () => ({
      runners: manyRunners,
      runner: ref('r1'),
      model: ref('m2'),
      effort: ref('high'),
    }),
    template: `
      <BacklotIdentityPicker
        v-model:runner="runner"
        v-model:model="model"
        v-model:effort="effort"
        :runners="runners"
        test-id-prefix="many"
      />
    `,
  })

  w = await mountSuspended(Host, { attachTo: document.body })
  await nextTick()

  // SettingsChoice swaps UToggleGroup (.hw-seg) for USelect when items > 4.
  expect(w.find('[data-testid="many-runner"] .hw-seg').exists()).toBe(false)
  expect(w.find('[data-testid="many-runner"] button').exists()).toBe(true)
  expect(w.find('[data-testid="many-model"] .hw-seg').exists()).toBe(false)
  expect(w.find('[data-testid="many-model"] button').exists()).toBe(true)
  expect(w.find('[data-testid="many-effort"] .hw-seg').exists()).toBe(true)
})

it('treats wire runner status "found" as ready alongside "available", "ok", and "ready"', async () => {
  const runner = ref('')
  const model = ref('')
  const effort = ref('')
  const runners: BacklotRunnerInfo[] = [
    {
      runner: 'local-unavailable',
      status: 'needs_path',
      needs_path: true,
      models: [],
      efforts: [],
    },
    {
      runner: 'codex',
      status: 'found',
      needs_path: false,
      models: ['gpt-5.4'],
      efforts: ['xhigh', 'high'],
    },
  ]

  const Host = defineComponent({
    components: { BacklotIdentityPicker },
    setup: () => ({ runners, runner, model, effort }),
    template: `
      <BacklotIdentityPicker
        v-model:runner="runner"
        v-model:model="model"
        v-model:effort="effort"
        :runners="runners"
        test-id-prefix="found"
      />
    `,
  })

  w = await mountSuspended(Host, { attachTo: document.body })
  await nextTick()

  expect(runner.value).toBe('codex')
  expect(model.value).toBe('gpt-5.4')
  expect(effort.value).toBe('xhigh')
  expect(w.find('[data-testid="found-runner-note"]').exists()).toBe(false)
})

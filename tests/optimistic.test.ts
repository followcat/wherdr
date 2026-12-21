import { expect, it } from 'vitest'
import { ref } from 'vue'
import { optimistic } from '../app/utils/optimistic'

// A server that answers each write when told, and keeps the last value it accepted.
function server(fail = false) {
  const saved = ref(false)
  const sent: boolean[] = []
  const answers: (() => void)[] = []
  const write = (v: boolean) => new Promise<void>((resolve, reject) => {
    sent.push(v)
    answers.push(() => { if (fail) reject(new Error('no')); else { saved.value = v; resolve() } })
  })
  return { saved, sent, answers, write }
}
const tick = () => new Promise(r => setTimeout(r, 0))

it('shows a tap at once, sends one write at a time, and sends only the latest of the taps made meanwhile', async () => {
  const s = server()
  const v = optimistic(() => s.saved.value, s.write)
  v.value = true
  expect(v.value).toBe(true)
  v.value = false
  v.value = true // on, off, on: the last tap means on
  expect(v.value).toBe(true)
  expect(s.sent).toEqual([true])
  s.answers[0]!()
  await tick()
  expect(s.sent).toEqual([true, true])
  v.value = false
  expect(v.value).toBe(false) // a newer tap: the late answer does not override it
  s.answers[1]!()
  await tick()
  expect(v.value).toBe(false)
  s.answers[2]!()
  await tick()
  expect([v.value, s.saved.value, s.sent]).toEqual([false, false, [true, true, false]])
})

it('goes back to the saved value when the write fails', async () => {
  const s = server(true)
  const v = optimistic(() => s.saved.value, s.write)
  v.value = true
  expect(v.value).toBe(true)
  s.answers[0]!()
  await tick()
  expect(v.value).toBe(false)
})

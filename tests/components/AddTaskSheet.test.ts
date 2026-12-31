import { afterEach, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery, readBody, setResponseStatus } from 'h3'
import AddTaskSheet from '~/components/AddTaskSheet.vue'
import { select, selectValue } from '../helpers/select'

// The GitHub link of Add a task: what it fills, what it keeps, what it says.
const A = 'https://github.com/acme/shop/issues/1', B = 'https://github.com/acme/shop/pull/2'
const fill = (n: number, more = {}) => ({ projects: ['WEB'], title: `Title ${n}`, description: `Quoted ${n}`, cut: false, ...more })
let answer: (url: string) => unknown = () => ({})
const asked: string[] = [], posts: Record<string, unknown>[] = []
registerEndpoint('/api/pm/github-link', async (e) => {
  const url = String(getQuery(e).url)
  asked.push(url)
  const out = await answer(url)
  if (typeof out === 'string') { setResponseStatus(e, 400); return { error: out, code: 'x' } }
  return out
})
registerEndpoint('/api/pm/task', { method: 'POST', handler: async (e) => { posts.push(await readBody(e)); return { task: { id: 'WEB-1' } } } })

const types = [{ id: 'feature', plan: 'work → merge' }]
const projects = [{ key: 'API', name: 'Api', types }, { key: 'WEB', name: 'Web', types }, { key: 'WEB2', name: 'Web two', types }]
let mounted: { unmount: () => void } | undefined
afterEach(() => { mounted?.unmount(); mounted = undefined; asked.length = posts.length = 0 })
const q = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const field = (id: string) => { const el = q(`add-task-${id}`)!; return (el.matches('input, textarea') ? el : el.querySelector('input, textarea')) as HTMLInputElement }
const type = (id: string, text: string) => { const el = field(id); el.value = text; el.dispatchEvent(new Event('input')) }
const text = (id: string) => q(`add-task-${id}`)?.textContent?.trim()
const open = async (project?: string) => {
  const w = await mountSuspended(AddTaskSheet, { props: { open: true, projects, cards: [], project } as never })
  mounted = w
  await vi.waitFor(() => expect(q('add-task-link')).not.toBeNull())
  return w
}

it('a link fills the sheet and adds nothing; the task the user adds carries it', async () => {
  answer = () => fill(1, { cut: true })
  const w = await open('API')
  type('link', `${A}#issuecomment-5`)
  await vi.waitFor(() => expect(field('title').value).toBe('Title 1'))
  expect([field('description').value, selectValue(w, 'add-task-project')]).toEqual(['Quoted 1', 'WEB'])
  expect(text('cut')).toContain('cut to fit')
  expect(w.findComponent({ name: 'USwitch' }).props('modelValue')).toBe(false)
  expect([asked, posts]).toEqual([[A], []])
  q('add-task-submit')!.click()
  await vi.waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toMatchObject({ project: 'WEB', title: 'Title 1', description: 'Quoted 1', github: `${A}#issuecomment-5` })
})

it('keeps what the user typed, before or during the read, until they ask for GitHub\'s', async () => {
  let go = (_: unknown) => {}
  answer = () => new Promise((r) => { go = r })
  await open()
  type('title', 'Mine')
  type('link', A)
  await vi.waitFor(() => expect(text('reading')).toBeTruthy())
  await vi.waitFor(() => expect(asked).toEqual([A]))
  type('description', 'Typed meanwhile')
  go(fill(1))
  await vi.waitFor(() => expect(text('kept')).toBe('Your title and description are kept.'))
  expect([field('title').value, field('description').value]).toEqual(['Mine', 'Typed meanwhile'])
  q('add-task-replace')!.click()
  await vi.waitFor(() => expect([field('title').value, field('description').value]).toEqual(['Title 1', 'Quoted 1']))
  expect(q('add-task-kept')).toBeNull()
})

it('a late answer never replaces a newer link\'s, nor a project picked meanwhile', async () => {
  const go: Record<string, (v: unknown) => void> = {}
  answer = url => new Promise((r) => { go[url] = r })
  const w = await open()
  type('link', A)
  await vi.waitFor(() => expect(go[A]).toBeTruthy())
  type('link', B)
  await vi.waitFor(() => expect(go[B]).toBeTruthy())
  select(w, 'add-task-project').vm.$emit('update:modelValue', 'API')
  go[B]!(fill(2))
  await vi.waitFor(() => expect(field('title').value).toBe('Title 2'))
  go[A]!(fill(1))
  await new Promise(r => setTimeout(r, 50))
  expect([field('title').value, selectValue(w, 'add-task-project')]).toEqual(['Title 2', 'API'])
})

it('several matching projects: the user picks', async () => {
  answer = () => fill(1, { projects: ['WEB', 'WEB2'] })
  const w = await open('API')
  type('link', A)
  await vi.waitFor(() => expect(text('several')).toContain('Web, Web two'))
  expect(['API', 'WEB', 'WEB2']).not.toContain(selectValue(w, 'add-task-project'))
})

it('says what is wrong, reads no other address, and leaves the sheet as it was', async () => {
  await open('API')
  type('link', 'https://example.com/acme/shop/issues/1')
  await vi.waitFor(() => expect(text('link-error')).toBe('Not a GitHub issue or pull request link'))
  expect(asked).toEqual([])
  // The server's own words, whichever they are (their cases: tests/githubLink.test.ts).
  for (const [i, said] of ['No project in wherdr uses this repository', 'Not found on GitHub, or this machine’s account has no access to it', 'GitHub’s gh command is not installed on this project’s machine', 'gh is signed out on this project’s machine: run gh auth login there'].entries()) {
    answer = () => said
    type('link', `https://github.com/acme/shop/issues/${i + 10}`)
    await vi.waitFor(() => expect(text('link-error')).toBe(said))
  }
  expect(field('title').value).toBe('')
  answer = () => fill(1)
  q('add-task-retry')!.click()
  await vi.waitFor(() => expect(field('title').value).toBe('Title 1'))
  expect(q('add-task-link-error')).toBeNull()
})

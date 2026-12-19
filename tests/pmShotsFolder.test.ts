// WHR-618: a study task's shots/ folder, listed and read one image at a time.
// WHR-697: the task folder's other files (its To review row, FilesView's task source).
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { localMachine } from '../server/utils/machines'
import { readPreviewUnder } from '../server/utils/files'
import { folderShot, folderShots } from '../server/utils/pmShotsFolder'
import { taskFileAt, taskFiles } from '../server/utils/pmTaskFiles'
import { taskFile } from '../shared/pm/taskFiles'

let home = ''
const task = { id: 'WEB-3', project: 'WEB', run: undefined }
const deps = { store: { projects: async () => [] }, machine: async () => ({ ...localMachine, home }) }
beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'shots-folder-'))
  const dir = path.join(home, '.wherdr/pm/tasks/WEB-3')
  await mkdir(path.join(dir, 'shots/phone'), { recursive: true })
  await mkdir(path.join(dir, 'mockups'))
  for (const f of ['shots/page-10.png', 'shots/page-2.JPG', 'shots/phone/home.webp', 'shots/notes.txt', 'shots/.hidden.png', 'report.md', 'instructions.md', 'mockups/home.html', '.env'])
    await writeFile(path.join(dir, f), f)
  await writeFile(path.join(home, 'outside.png'), 'secret')
  await symlink(path.join(home, 'outside.png'), path.join(dir, 'shots/link.png'))
})
afterAll(() => rm(home, { recursive: true, force: true }))

it('lists the images of shots/ and its subfolders, and reads only those', async () => {
  expect(await folderShots(deps, task)).toEqual({ files: ['page-2.JPG', 'page-10.png', 'phone/home.webp'], cut: false })
  expect(await folderShots(deps, { ...task, id: 'WEB-4' })).toEqual({ files: [], cut: false })
  const img = await folderShot(deps, task, 'phone/home.webp')
  expect([img.type, img.body.toString()]).toEqual(['image/webp', 'shots/phone/home.webp'])
  for (const file of ['../report.md', '../../../../outside.png', '.hidden.png', 'notes.txt', 'link.png'])
    await expect(folderShot(deps, task, file)).rejects.toThrow()
})

it('lists the task\'s own files and reads them, nothing outside its folder', async () => {
  const fdeps = { ...deps, store: { ...deps.store, task: async (id: string) => (id === task.id ? task : null) } } as unknown as Parameters<typeof taskFiles>[1]
  expect(await taskFiles(task.id, fdeps)).toEqual({ files: ['mockups/home.html', 'report.md'] })
  const t = await taskFileAt(task.id, 'mockups/home.html', fdeps)
  expect((await readPreviewUnder(t.m, t.root, t.rel)).text).toBe('mockups/home.html')
  for (const file of ['../../../../outside.png', 'mockups/../../WEB-4/report.md', '/etc/hostname', 'shots/link.png', 'instructions.md', '.env', ''])
    await expect(taskFileAt(task.id, file, fdeps)).rejects.toThrow()
  await expect(taskFileAt('WEB-9', 'report.md', fdeps)).rejects.toThrow('Unknown task')
})

it('keeps the engine\'s files and shots/ out whatever their case (a case-insensitive disk opens them)', () => {
  for (const rel of ['INSTRUCTIONS.md', 'Verdict.json', 'SHOTS/x.png', 'Shots/a/b.png']) expect(taskFile(rel)).toBeNull()
  expect(taskFile('docs/INSTRUCTIONS.md')).toBe('docs/INSTRUCTIONS.md')
})

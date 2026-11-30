// WHR-618: a study task's shots/ folder, listed and read one image at a time.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { localMachine } from '../server/utils/machines'
import { folderShot, folderShots } from '../server/utils/pmShotsFolder'

let home = ''
const task = { id: 'WEB-3', project: 'WEB', run: undefined }
const deps = { store: { projects: async () => [] }, machine: async () => ({ ...localMachine, home }) }
beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'shots-folder-'))
  const dir = path.join(home, '.wherdr/pm/tasks/WEB-3')
  await mkdir(path.join(dir, 'shots/phone'), { recursive: true })
  for (const f of ['shots/page-10.png', 'shots/page-2.JPG', 'shots/phone/home.webp', 'shots/notes.txt', 'shots/.hidden.png', 'report.md'])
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

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NOTIFICATION_EVENTS, parseNotificationSettings } from '../shared/notificationRules'
import { loadSettings } from '../server/utils/settings'

vi.mock('../server/utils/machines', () => ({ getMachine: () => undefined, machineOfPane: () => undefined }))
vi.mock('../server/utils/push', () => ({ SUBS_FILE: '' }))
const { keepUnsavedNotifications } = await import('../server/utils/notificationRules')

let dir = ''
const files = () => ({ settings: path.join(dir, 'settings.json'), push: path.join(dir, 'push.json') })
const saved = async () => parseNotificationSettings((await loadSettings(files().settings)).notificationRules).default
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notifications-kept-')) })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('an install that never saved a choice keeps every type; a new one gets the quieter default, for good', async () => {
  await fs.writeFile(files().settings, JSON.stringify({ v: 1, settings: { privateNotifications: '1' } }))
  await keepUnsavedNotifications(files())
  expect(await saved()).toMatchObject({ level: 'custom', events: [...NOTIFICATION_EVENTS] })
  await fs.rm(files().settings)
  await fs.writeFile(files().push, '{"subs":[]}')
  await keepUnsavedNotifications(files())
  expect((await saved()).events).toEqual([...NOTIFICATION_EVENTS])

  await fs.rm(files().settings)
  await fs.rm(files().push)
  await keepUnsavedNotifications(files())
  expect(await saved()).toMatchObject({ level: 'custom', events: ['ask', 'review', 'stuck', 'finished'] })
  await keepUnsavedNotifications(files()) // the settings file now exists: still a new install
  expect((await saved()).events).toEqual(['ask', 'review', 'stuck', 'finished'])
})

it('never touches a saved choice', async () => {
  const rules = JSON.stringify({ version: 2, default: { events: ['needs-you'] }, exceptions: [] })
  await fs.writeFile(files().settings, JSON.stringify({ v: 1, settings: { notificationRules: rules } }))
  await keepUnsavedNotifications(files())
  expect((await loadSettings(files().settings)).notificationRules).toBe(rules)
})

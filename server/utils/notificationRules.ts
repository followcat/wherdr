import fs from 'node:fs/promises'
import { coordinatorTarget, defaultNotifications, notifies, NOTIFICATION_EVENTS, NotificationPresence, paneNotificationSource, parseNotificationSettings, type NotificationEvent, type NotificationSource } from '../../shared/notificationRules'
import { machineOf } from '../../shared/ids'
import { loadSettings, patchSettings, SETTINGS_FILE } from './settings'
import { SUBS_FILE } from './push'
import { getMachine, machineOfPane } from './machines'
import type { HerdrState, Pane } from '../../shared/types'

export const notificationPresence = new NotificationPresence()
// The rules last read: an unreadable settings file (logged by loadSettings)
// keeps them, never the defaults in their place. None read yet (undefined):
// nothing is notified until the file can be read.
let lastRules: string | null | undefined

// Rules are saved only once the user changes them. An install from before None,
// All and Custom (a settings file, or a device subscribed to pushes) that never
// did keeps what it sent then, every type; only a new install gets the quieter
// default. Written down at startup (plugins/settings.ts), so a settings file
// created later does not make a new install read as an older one.
export async function keepUnsavedNotifications(files = { settings: SETTINGS_FILE, push: SUBS_FILE }) {
  const exists = (f: string) => fs.access(f).then(() => true, () => false)
  const older = (await exists(files.settings)) || (await exists(files.push))
  const rules = defaultNotifications(older ? NOTIFICATION_EVENTS : undefined)
  await patchSettings({ notificationRules: JSON.stringify(rules) }, { onlyMissing: true, file: files.settings })
}
// Once per start; an unreadable settings file (nothing written) tries again at the next push.
let kept: Promise<void> | undefined
export const notificationsKept = () => (kept ||= keepUnsavedNotifications().catch(() => { kept = undefined }))

export async function notificationAllowed(event: NotificationEvent, state: Pick<HerdrState, 'workspaces' | 'machines'>,
  pane?: Pick<Pane, 'id' | 'workspace' | 'backlotRole' | 'machine'>, fallback?: NotificationSource): Promise<boolean> {
  await notificationsKept()
  const rules = await loadSettings().then(s => (lastRules = s.notificationRules ?? null), () => lastRules)
  if (rules === undefined) return false
  const settings = parseNotificationSettings(rules)
  const info = pane ? (machineOfPane(pane.id)?.info() ?? state.machines?.find(m => m.key === (pane.machine ?? machineOf(pane.id)))) : undefined
  const source = pane ? paneNotificationSource(pane, state, [],
    info?.baseKey ?? info?.key ?? fallback?.machine) : fallback
  if (!source) return false
  // Resolve session machine keys to the base machine used by the menus. A
  // board event keeps its task's conversation (for visibility) but is not a
  // sub-agent's message: it follows the default or its project coordinator.
  const boardEvent = fallback?.board === true
  const resolved = { ...source, project: source.project ?? fallback?.project, session: source.session ?? fallback?.session, board: boardEvent,
    subagent: !boardEvent && Boolean(source.subagent || fallback?.subagent), coordinator: boardEvent ? undefined : source.coordinator ?? fallback?.coordinator,
    machine: getMachine(source.machine)?.info().baseKey ?? state.machines?.find(m => m.key === source.machine)?.baseKey ?? source.machine }
  return notifies(settings, resolved, event)
    && !(source.conversation && notificationPresence.viewed(source.conversation))
}

// A project's own push (what waits for the user, a coordinator not answering):
// its coordinator's exception decides (None, a timed mute…), else the default.
export const projectNotificationAllowed = (project: string, event: NotificationEvent) =>
  notificationAllowed(event, { workspaces: [] }, undefined, { machine: '', project, coordinator: coordinatorTarget(project) })
